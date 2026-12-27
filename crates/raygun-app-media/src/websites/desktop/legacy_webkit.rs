//! WebKit groups browser data into records by domain. In a shared data store only remove the
//! record for the requested site. In particular, never clear all of the app's default WK store.

use std::path::Path;
use std::time::Duration;
use tauri::AppHandle;
use tokio::sync::oneshot;
use url::Url;

type Completion = oneshot::Sender<Result<(), String>>;

/// WebKit may show the registrable domain instead of the full host. Trust its grouping and
/// match on a label boundary, never a substring or an arbitrary subdomain of a supplied URL.
fn matches_site(host: &str, record: &str) -> bool {
    let host = host.trim_end_matches('.');
    let Ok(record) = url::Host::parse(record.trim_matches('.')) else {
        return false;
    };
    match record {
        url::Host::Domain(name) => {
            name == host
                || (name.contains('.')
                    && host
                        .strip_suffix(&name)
                        .is_some_and(|part| part.ends_with('.')))
        }
        address => address.to_string() == host,
    }
}

async fn wait(done: oneshot::Receiver<Result<(), String>>) -> Result<(), String> {
    tokio::time::timeout(Duration::from_secs(20), done)
        .await
        .map_err(|_| "Timed out clearing the site's browser data")?
        .map_err(|_| "The browser closed before it could clear the site's data")?
}

#[cfg(not(target_vendor = "apple"))]
pub(super) async fn clear(app: &AppHandle, profile: &Path, home: &Url) -> Result<(), String> {
    if !profile.try_exists().map_err(|error| error.to_string())? {
        return Ok(());
    }
    let host = home.host_str().ok_or("Missing site address")?.to_owned();
    clear_gtk(app, profile, Some(host)).await
}

#[cfg(not(target_vendor = "apple"))]
pub(super) async fn clear_isolated(app: &AppHandle, profile: &Path) -> Result<(), String> {
    // Tauri retains GTK WebContexts by directory for the lifetime of the process. Deleting
    // the files alone would leave cookies and cache alive when the site is reopened.
    clear_gtk(app, profile, None).await
}

#[cfg(not(target_vendor = "apple"))]
async fn clear_gtk(app: &AppHandle, profile: &Path, host: Option<String>) -> Result<(), String> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    use webkit2gtk::{
        WebViewExt, WebsiteDataManagerExt, WebsiteDataManagerExtManual, WebsiteDataTypes,
        gio::Cancellable, glib::TimeSpan,
    };

    // A blank view gets Wry's existing WebContext for this directory, including its cookie
    // manager, even when another site is still using it. No page on the network is opened.
    let blank = Url::parse("about:blank").expect("constant blank URL");
    let window = WebviewWindowBuilder::new(
        app,
        format!("clear-site-{}", uuid::Uuid::new_v4()),
        WebviewUrl::External(blank),
    )
    .visible(false)
    .focused(false)
    .data_directory(profile.to_owned())
    .build()
    .map_err(|error| error.to_string())?;
    let (sender, done) = oneshot::channel();
    let expected = profile.to_owned();
    let started = window.with_webview(move |view| {
        let Some(manager) = view.inner().website_data_manager() else {
            let _ = sender.send(Err("The browser's website data is unavailable".into()));
            return;
        };
        if let Some(host) = host {
            remove_records(manager, host, sender);
        } else if manager.base_data_directory().as_deref().map(Path::new)
            == Some(expected.as_path())
        {
            // Never clear an entire store if WebKit ignored the isolated directory.
            manager.clear(
                WebsiteDataTypes::ALL,
                TimeSpan::from_seconds(0),
                None::<&Cancellable>,
                move |result| {
                    let _ = sender.send(result.map_err(|error| error.to_string()));
                },
            );
        } else {
            let _ = sender.send(Err("Couldn't verify this site's browser profile".into()));
        }
    });
    let result = match started {
        Ok(()) => wait(done).await,
        Err(error) => Err(error.to_string()),
    };
    let _ = window.destroy();
    result
}

#[cfg(not(target_vendor = "apple"))]
fn remove_records(manager: webkit2gtk::WebsiteDataManager, host: String, sender: Completion) {
    use webkit2gtk::{
        WebsiteDataManagerExt, WebsiteDataManagerExtManual, WebsiteDataTypes, gio::Cancellable,
    };

    let types = WebsiteDataTypes::ALL;
    manager
        .clone()
        .fetch(types, None::<&Cancellable>, move |result| {
            let records = match result {
                Ok(records) => records,
                Err(error) => {
                    let _ = sender.send(Err(error.to_string()));
                    return;
                }
            };
            let selected: Vec<_> = records
                .iter()
                .filter(|record| record.name().is_some_and(|name| matches_site(&host, &name)))
                .collect();
            if selected.is_empty() {
                let _ = sender.send(Ok(()));
                return;
            }
            manager.remove(types, &selected, None::<&Cancellable>, move |result| {
                let _ = sender.send(result.map_err(|error| error.to_string()));
            });
        });
}

#[cfg(target_vendor = "apple")]
pub(super) async fn clear(app: &AppHandle, _profile: &Path, home: &Url) -> Result<(), String> {
    // Wry ignores data_directory on Apple platforms and uses the default WKWebsiteDataStore.
    let host = home.host_str().ok_or("Missing site address")?.to_owned();
    let (sender, done) = oneshot::channel();
    app.run_on_main_thread(move || remove_records(host, sender))
        .map_err(|error| error.to_string())?;
    wait(done).await
}

#[cfg(target_vendor = "apple")]
fn remove_records(host: String, sender: Completion) {
    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_foundation::NSArray;
    use objc2_web_kit::{WKWebsiteDataRecord, WKWebsiteDataStore};
    use std::{cell::RefCell, ptr::NonNull};

    let Some(main) = MainThreadMarker::new() else {
        let _ = sender.send(Err("The browser's main thread is unavailable".into()));
        return;
    };
    let pending = RefCell::new(Some(sender));
    let complete = RcBlock::new(move || {
        if let Some(sender) = pending.take() {
            let _ = sender.send(Ok(()));
        }
    });
    // SAFETY: all calls run on WebKit's main thread. The framework retains the completion
    // blocks until delivery. Its records array is valid for the callback, and to_vec retains
    // the records we pass back to the same store.
    unsafe {
        let store = WKWebsiteDataStore::defaultDataStore(main);
        let types = WKWebsiteDataStore::allWebsiteDataTypes(main);
        let reader = store.clone();
        let query = types.clone();
        let found = RcBlock::new(move |records: NonNull<NSArray<WKWebsiteDataRecord>>| {
            let mut selected = records.as_ref().to_vec();
            selected.retain(|record| matches_site(&host, &record.displayName().to_string()));
            if selected.is_empty() {
                complete.call(());
                return;
            }
            store.removeDataOfTypes_forDataRecords_completionHandler(
                &types,
                &NSArray::from_retained_slice(&selected),
                &complete,
            );
        });
        reader.fetchDataRecordsOfTypes_completionHandler(&query, &found);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_only_a_webkit_record_for_this_host() {
        assert!(matches_site("example.org", "Example.org"));
        assert!(matches_site("www.example.org.", ".example.org"));
        assert!(matches_site("www.xn--bcher-kva.org", "bücher.org"));
        assert!(matches_site("127.0.0.1", "127.0.0.1"));
        assert!(!matches_site("notexample.org", "example.org"));
        assert!(!matches_site("example.org", "example.org.evil.net"));
        assert!(!matches_site("example.org", "org"));
        assert!(!matches_site("co.uk", "other.co.uk"));
        assert!(!matches_site("a.example.org", "b.example.org"));
        assert!(!matches_site("example.org", ""));
    }
}
