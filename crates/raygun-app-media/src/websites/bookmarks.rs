//! The built-in browser's bookmarks (M46.59), kept per site in `raygun-db::website_bookmarks`.
//! The browser gets a site's list when it opens (`bookmarks` in its request), keeps its own copy
//! and reports each change (`{"bookmark": {site, action, url, title}}`); the app lists them on the
//! site's menu, opens and removes them.

use std::sync::Arc;

use raygun_db::website_bookmarks as store;
use raygun_model::WebsiteBookmark;
use serde::Deserialize;
use tauri::{AppHandle, Manager};

use super::{PAGE_PREFIX, WebsiteService};
use crate::catalog::to_message;
use crate::startup::AppDb;

/// The longest title and address kept.
const MAX_TITLE: usize = 300;
const MAX_URL: usize = 4096;

fn db(app: &AppHandle) -> Arc<raygun_db::Db> {
    app.state::<AppDb>().inner().0.clone()
}

/// A site's bookmarks, in the order they were added.
pub async fn list(db: &raygun_db::Db, site: &str) -> Result<Vec<WebsiteBookmark>, String> {
    Ok(store::list(db, site)
        .await
        .map_err(to_message)?
        .into_iter()
        .map(|bookmark| WebsiteBookmark {
            url: bookmark.url,
            title: bookmark.title,
            added_at: bookmark.added_at as f64,
        })
        .collect())
}

/// A change the browser reports.
#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", tag = "action")]
enum Change {
    Add { url: String, title: String },
    Rename { url: String, title: String },
    Remove { url: String },
}

#[derive(Debug, Deserialize)]
struct Report {
    site: String,
    #[serde(flatten)]
    change: Change,
}

/// Only web addresses, at a sane length; a blank title becomes the address's host.
fn checked(change: Change) -> Option<Change> {
    let web = |url: &str| {
        (url.starts_with("https://") || url.starts_with("http://")) && url.len() <= MAX_URL
    };
    let title = |title: String, url: &str| {
        let title = title.trim();
        let title = if title.is_empty() {
            url::Url::parse(url)
                .ok()
                .and_then(|url| url.host_str().map(str::to_owned))
                .unwrap_or_else(|| url.to_owned())
        } else {
            title.to_owned()
        };
        title.chars().take(MAX_TITLE).collect::<String>()
    };
    match change {
        Change::Add { url, title: name } if web(&url) => Some(Change::Add {
            title: title(name, &url),
            url,
        }),
        Change::Rename { url, title: name } if web(&url) => Some(Change::Rename {
            title: title(name, &url),
            url,
        }),
        Change::Remove { url } => Some(Change::Remove { url }),
        _ => None,
    }
}

async fn apply(db: &raygun_db::Db, report: Report) -> Result<(), String> {
    // Pages opened for sources aren't the user's sites: nothing is kept for them.
    if report.site.is_empty() || report.site.starts_with(PAGE_PREFIX) {
        return Ok(());
    }
    let site = report.site.as_str();
    match checked(report.change).ok_or("not a web address")? {
        Change::Add { url, title } => store::add(db, site, &url, &title).await,
        Change::Rename { url, title } => store::rename(db, site, &url, &title).await,
        Change::Remove { url } => store::remove(db, site, &url).await,
    }
    .map_err(to_message)
}

/// The browser's report of a bookmark change (`bookmark`); true when it was one.
pub fn take_report(
    app: &AppHandle,
    fields: &mut serde_json::Map<String, serde_json::Value>,
) -> bool {
    let Some(change) = fields.remove("bookmark") else {
        return false;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let report = match serde_json::from_value::<Report>(change) {
            Ok(report) => report,
            Err(error) => {
                tracing::warn!(%error, "unreadable bookmark change");
                return;
            }
        };
        if let Err(error) = apply(&db(&app), report).await {
            tracing::warn!(%error, "a bookmark change wasn't kept");
        }
    });
    true
}

/// A site's bookmarks, for its menu in the app.
#[tauri::command]
#[specta::specta]
pub async fn website_bookmarks(app: AppHandle, id: String) -> Result<Vec<WebsiteBookmark>, String> {
    list(&db(&app), &id).await
}

/// Removes one of a site's bookmarks.
#[tauri::command]
#[specta::specta]
pub async fn website_bookmark_remove(
    app: AppHandle,
    id: String,
    url: String,
) -> Result<(), String> {
    store::remove(&db(&app), &id, &url)
        .await
        .map_err(to_message)
}

/// Opens a site in the built-in browser at one of its bookmarks.
#[tauri::command]
#[specta::specta]
pub async fn website_bookmark_open(
    websites: tauri::State<'_, Arc<WebsiteService>>,
    id: String,
    url: String,
) -> Result<(), String> {
    websites.open_at(&id, &url).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report(json: serde_json::Value) -> Report {
        serde_json::from_value(json).unwrap()
    }

    #[test]
    fn reports_are_read_and_checked() {
        let added = report(serde_json::json!({
            "site": "s", "action": "add", "url": "https://a.org/x", "title": "  "
        }));
        assert_eq!(added.site, "s");
        assert_eq!(
            checked(added.change),
            Some(Change::Add {
                url: "https://a.org/x".into(),
                title: "a.org".into()
            })
        );
        let removed = report(serde_json::json!({
            "site": "s", "action": "remove", "url": "https://a.org/x"
        }));
        assert_eq!(
            checked(removed.change),
            Some(Change::Remove {
                url: "https://a.org/x".into()
            })
        );
        // Only web addresses are kept.
        let script = report(serde_json::json!({
            "site": "s", "action": "add", "url": "javascript:alert(1)", "title": "x"
        }));
        assert_eq!(checked(script.change), None);
        let long = "x".repeat(MAX_TITLE + 10);
        let renamed = report(serde_json::json!({
            "site": "s", "action": "rename", "url": "https://a.org/", "title": long
        }));
        match checked(renamed.change) {
            Some(Change::Rename { title, .. }) => assert_eq!(title.chars().count(), MAX_TITLE),
            other => panic!("{other:?}"),
        }
    }
}
