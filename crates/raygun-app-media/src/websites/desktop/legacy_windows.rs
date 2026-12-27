//! Older releases shared one WebView2 profile. Delete only data belonging to the
//! saved site, using an empty, hidden WebView2. Never navigate to the site, or
//! fall back to a profile-wide clear when a scoped operation fails.
use std::collections::BTreeSet;
use std::path::Path;
use std::time::Duration;

use tauri::{AppHandle, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::oneshot;
use url::Url;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2_2, ICoreWebView2CookieList, ICoreWebView2CookieManager, ICoreWebView2Environment7,
};
use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, GetCookiesCompletedHandler};
use windows::core::{HSTRING, Interface, PCWSTR, PWSTR, w};

const FAILED: &str =
    "Couldn't clear this site's saved browser data. Close its windows and try again.";

pub(super) async fn clear(app: &AppHandle, profile: &Path, home: &Url) -> Result<(), String> {
    if !profile.try_exists().map_err(|_| FAILED)? {
        return Ok(());
    }
    let host = home
        .host_str()
        .filter(|_| matches!(home.scheme(), "https" | "http"))
        .ok_or(FAILED)?;
    let blank = Url::parse("about:blank").expect("a valid URL");
    let window = WebviewWindowBuilder::new(
        app,
        format!("forget-{}", uuid::Uuid::new_v4()),
        WebviewUrl::External(blank),
    )
    .visible(false)
    .focused(false)
    .skip_taskbar(true)
    .on_navigation(|url| url.as_str() == "about:blank")
    .data_directory(profile.to_owned())
    .build()
    .map_err(|_| FAILED)?;
    let result = tokio::time::timeout(Duration::from_secs(30), async {
        let mut origins = clear_cookies(&window, profile, host).await?;
        origins.insert(home.origin().ascii_serialization());
        for origin in origins {
            clear_origin(&window, &origin).await?;
        }
        Ok(())
    })
    .await;
    let _ = window.destroy();
    result.map_err(|_| FAILED)?
}

fn within(child: &str, parent: &str) -> bool {
    child == parent
        || child
            .strip_suffix(parent)
            .is_some_and(|prefix| prefix.ends_with('.'))
}

/// A leading dot denotes a domain cookie, which can also come from a parent.
/// A host-only parent cookie and sibling sites do not belong to this host.
fn applies(host: &str, cookie: &str) -> bool {
    let domain = cookie.trim_start_matches('.');
    !domain.is_empty()
        && (within(domain, host) || (cookie.starts_with('.') && within(host, domain)))
        // This name will also form a storage origin. Only accept a complete
        // canonical host, never an address with credentials, port or path.
        && url::Host::parse(domain).is_ok_and(|parsed| parsed.to_string() == domain)
}

fn erase(
    manager: &ICoreWebView2CookieManager,
    cookies: &ICoreWebView2CookieList,
    host: &str,
) -> windows::core::Result<BTreeSet<String>> {
    let mut hosts = BTreeSet::from([host.to_owned()]);
    // SAFETY: The list and its cookies stay inside the UI-thread callback. Only
    // read domains, never values. Delete by native identity for all paths,
    // including HttpOnly cookies that a page itself cannot see.
    unsafe {
        let mut count = 0;
        cookies.Count(&mut count)?;
        for index in 0..count {
            let cookie = cookies.GetValueAtIndex(index)?;
            let mut raw = PWSTR::null();
            cookie.Domain(&mut raw)?;
            let domain = webview2_com::take_pwstr(raw).to_ascii_lowercase();
            if applies(host, &domain) {
                manager.DeleteCookie(&cookie)?;
                let name = domain.trim_start_matches('.');
                if within(name, host) {
                    hosts.insert(name.to_owned());
                }
            }
        }
    }
    Ok(hosts
        .into_iter()
        .flat_map(|name| [format!("http://{name}"), format!("https://{name}")])
        .collect())
}

async fn clear_cookies(
    window: &WebviewWindow,
    profile: &Path,
    host: &str,
) -> Result<BTreeSet<String>, String> {
    let expected = profile.canonicalize().map_err(|_| FAILED)?;
    let host = host.to_owned();
    let (tx, rx) = oneshot::channel();
    window
        .with_webview(move |platform| {
            // SAFETY: COM objects are accessed only on WebView2's owning thread.
            // Check the actual directory first in case a WebView2 policy overrides
            // data_directory. A failed setup drops the sender and fails the clear.
            unsafe {
                let Ok(env) = platform.environment().cast::<ICoreWebView2Environment7>() else {
                    return;
                };
                let mut raw = PWSTR::null();
                if env.UserDataFolder(&mut raw).is_err() {
                    return;
                }
                let path = webview2_com::take_pwstr(raw);
                if std::fs::canonicalize(path).ok().as_ref() != Some(&expected) {
                    return;
                }
                let Ok(manager) = platform
                    .controller()
                    .CoreWebView2()
                    .and_then(|web| web.cast::<ICoreWebView2_2>()?.CookieManager())
                else {
                    return;
                };
                let worker = manager.clone();
                let callback = GetCookiesCompletedHandler::create(Box::new(move |status, list| {
                    if status.is_ok()
                        && let Some(cookies) = list
                    {
                        let _ = tx.send(erase(&worker, &cookies, &host)?);
                    }
                    Ok(())
                }));
                let _ = manager.GetCookies(PCWSTR::null(), &callback);
            }
        })
        .map_err(|_| FAILED)?;
    rx.await.map_err(|_| FAILED.to_owned())
}

/// WebView2's profile API clears every origin. The storage domain of its
/// built-in protocol can instead remove this origin's localStorage, IndexedDB,
/// service workers, Cache Storage and other site storage in one operation.
async fn clear_origin(window: &WebviewWindow, origin: &str) -> Result<(), String> {
    let params = serde_json::json!({ "origin": origin, "storageTypes": "all" }).to_string();
    let (tx, rx) = oneshot::channel();
    window
        .with_webview(move |platform| {
            let callback = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |status, reply| {
                    if status.is_ok()
                        && serde_json::from_str::<serde_json::Value>(&reply)
                            .is_ok_and(|value| value.is_object() && value.get("error").is_none())
                    {
                        let _ = tx.send(());
                    }
                    Ok(())
                },
            ));
            // SAFETY: Call and callback both run on the WebView2 UI thread.
            unsafe {
                if let Ok(web) = platform.controller().CoreWebView2() {
                    let _ = web.CallDevToolsProtocolMethod(
                        w!("Storage.clearDataForOrigin"),
                        &HSTRING::from(params),
                        &callback,
                    );
                }
            }
        })
        .map_err(|_| FAILED)?;
    rx.await.map_err(|_| FAILED.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_cookies_for_this_site() {
        let host = "shop.example.org";
        for domain in [
            host,
            ".shop.example.org",
            ".example.org",
            "cdn.shop.example.org",
        ] {
            assert!(applies(host, domain), "{domain}");
        }
        for domain in [
            "example.org",
            "other.example.org",
            "badshop.example.org",
            "shop.example.org.evil",
            "outside.org/path.shop.example.org",
            "outside.org#.shop.example.org",
            "",
        ] {
            assert!(!applies(host, domain), "{domain}");
        }
    }

    /// Two loopback origins share a throwaway profile; the page cannot read the
    /// HttpOnly cookie, so the local server checks it on a non-root path.
    /// Also test localStorage and Cache Storage on these two secure origins.
    #[test]
    #[ignore = "uses the real Windows WebView2 runtime"]
    fn clears_only_the_selected_legacy_site() {
        use axum::{Router, http::HeaderMap, response::Html, routing::get};
        let temp = tempfile::tempdir().unwrap();
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let home = runtime.block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let home = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
            let setup = || async {
                (
                    [("set-cookie", "testCookie=1; Path=/private; HttpOnly")],
                    Html("<script>localStorage.saved='yes';caches.open('test').then(()=>document.title='test:ready')</script>"),
                )
            };
            let probe = |headers: HeaderMap| async move {
                let cookie = headers.get("cookie").is_some_and(|v| v == "testCookie=1");
                let script = format!(
                    "<script>caches.has('test').then(ok=>document.title='test:{cookie}:'+!!localStorage.saved+':'+ok)</script>"
                );
                ([("cache-control", "no-store")], Html(script))
            };
            let router = Router::new().route("/", get(setup)).route("/private/check", get(probe));
            tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
            home
        });
        let mut other = home.clone();
        other.set_host(Some("localhost")).unwrap();
        let app = tauri::Builder::default()
            .any_thread()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let profile = temp.path().join("profile");
        let window =
            WebviewWindowBuilder::new(&app, "legacy-test", WebviewUrl::External(home.clone()))
                .data_directory(profile.clone())
                .visible(false)
                .on_document_title_changed(move |_, title| {
                    if title.starts_with("test:") {
                        let _ = tx.send(title);
                    }
                })
                .build()
                .unwrap();
        let handle = app.handle().clone();
        let worker = std::thread::spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let title = || rx.recv_timeout(Duration::from_secs(10)).unwrap();
                let check = |site: &Url, expected: &str| {
                    window
                        .navigate(site.join("private/check").unwrap())
                        .unwrap();
                    assert_eq!(title(), expected);
                };
                assert_eq!(title(), "test:ready");
                check(&home, "test:true:true:true");
                window.navigate(other.clone()).unwrap();
                assert_eq!(title(), "test:ready");
                check(&other, "test:true:true:true");
                runtime.block_on(clear(&handle, &profile, &home)).unwrap();
                check(&home, "test:false:false:false");
                check(&other, "test:true:true:true");
            }));
            handle.exit(0);
            if let Err(error) = result {
                std::panic::resume_unwind(error);
            }
        });
        app.run_return(|_, _| {});
        worker.join().unwrap();
    }
}
