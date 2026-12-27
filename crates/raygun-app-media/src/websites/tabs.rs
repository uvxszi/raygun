//! The tabs open in the built-in browser (Android), kept when a site is left so it opens with
//! them again, at the one shown last (`WebsitePrefs::keep_tabs`). The browser reports them with
//! where the site is; only their address, title and scroll are kept, on this device, and only the
//! tab shown loads when the site opens.

use raygun_db::{Db, DbError};
use serde::{Deserialize, Serialize};

const KEY: &str = "websites.tabs.";
/// The browser opens this many tabs at most; one is left for a page asked for.
const MOST: usize = 99;
const MAX_TITLE: usize = 300;
const MAX_URL: usize = 4096;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTab {
    pub id: i32,
    /// The tab whose link opened it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opener: Option<i32>,
    #[serde(default)]
    pub title: String,
    pub url: String,
    #[serde(default)]
    pub scroll_y: i32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTabs {
    /// The tab shown.
    pub shown: i32,
    pub list: Vec<OpenTab>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub closed: Vec<OpenTab>,
    /// A page to open besides them (or go to, when a tab has it): a bookmark.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open_at: Option<String>,
}

fn key(site: &str) -> String {
    format!("{KEY}{site}")
}

/// Only web pages at a sane length; the tab shown always stays among those kept.
fn checked(mut open: OpenTabs) -> OpenTabs {
    open.open_at = None;
    let valid = |tab: &OpenTab| {
        tab.url.len() <= MAX_URL
            && url::Url::parse(&tab.url).is_ok_and(|address| {
                matches!(address.scheme(), "http" | "https")
                    && address.username().is_empty()
                    && address.password().is_none()
            })
    };
    open.list.retain(valid);
    open.closed.retain(valid);
    open.closed.truncate(10);
    for tab in open.list.iter_mut().chain(open.closed.iter_mut()) {
        if tab.title.chars().count() > MAX_TITLE {
            tab.title = tab.title.chars().take(MAX_TITLE).collect();
        }
    }
    while open.list.len() > MOST {
        let first = usize::from(open.list[0].id == open.shown);
        open.list.remove(first);
    }
    open
}

fn preference(site: &str) -> String {
    format!("{KEY}override.{site}")
}

pub async fn enabled(db: &Db, site: &str, default: bool) -> bool {
    raygun_db::local_value(db, &preference(site))
        .await
        .ok()
        .flatten()
        .and_then(|s| s.parse().ok())
        .unwrap_or(default)
}

pub async fn set_enabled(db: &Db, site: &str, on: bool, default: bool) -> Result<(), DbError> {
    if !on {
        forget(db, site).await?;
    }
    if on == default {
        raygun_db::remove_local_value(db, &preference(site)).await
    } else {
        raygun_db::set_local_value(db, &preference(site), &on.to_string()).await
    }
}

pub async fn reset_site(db: &Db, site: &str) -> Result<(), DbError> {
    forget(db, site).await?;
    forget_preference(db, site).await
}

pub async fn forget_preference(db: &Db, site: &str) -> Result<(), DbError> {
    raygun_db::remove_local_value(db, &preference(site)).await
}

/// Keeps the tabs of a site as the browser reported them; none left forgets them.
pub async fn keep(db: &Db, site: &str, open: OpenTabs) -> Result<(), DbError> {
    let on = crate::settings::load(db)
        .await
        .map(|settings| settings.websites.keep_tabs)
        .unwrap_or(true);
    // A report that arrives after the site was removed.
    let known = raygun_db::websites::get(db, site).await?.is_some();
    let open = checked(open);
    if !known || !enabled(db, site, on).await || (open.list.is_empty() && open.closed.is_empty()) {
        return forget(db, site).await;
    }
    let value = serde_json::to_string(&open).unwrap_or_default();
    raygun_db::set_local_value(db, &key(site), &value).await
}

pub async fn forget(db: &Db, site: &str) -> Result<(), DbError> {
    raygun_db::remove_local_value(db, &key(site)).await
}

/// Every site's tabs (Clear website data).
pub async fn forget_all(db: &Db) -> Result<(), DbError> {
    for key in raygun_db::local_values_with_prefix(db, KEY).await?.keys() {
        raygun_db::remove_local_value(db, key).await?;
    }
    Ok(())
}

/// The tabs a site opens with, at `url`: where it was left, or a page `asked` for. A site left
/// elsewhere since (on a linked device) opens there, beside its tabs. None: it opens at `url`
/// alone.
pub async fn to_open(db: &Db, site: &str, on: bool, url: &str, asked: bool) -> Option<OpenTabs> {
    if !on {
        // Turned off: the ones kept before don't come back later.
        if let Err(error) = forget(db, site).await {
            tracing::warn!(%error, "a site's tabs weren't forgotten");
        }
        return None;
    }
    let stored = raygun_db::local_value(db, &key(site))
        .await
        .ok()
        .flatten()?;
    let mut open = checked(serde_json::from_str(&stored).ok()?);
    if open.list.is_empty() && !open.closed.is_empty() {
        open.open_at = Some(url.to_owned());
        return Some(open);
    }
    let last = open.list.last()?.id;
    let shown = match open.list.iter().find(|tab| tab.id == open.shown) {
        Some(tab) => tab,
        None => {
            open.shown = last;
            open.list.last()?
        }
    };
    if asked || shown.url != url {
        open.open_at = Some(url.to_owned());
    }
    Some(open)
}

#[cfg(test)]
mod tests {
    use raygun_db::websites as store;
    use raygun_model::WebsitePrefs;

    use super::*;

    fn tab(id: i32, url: &str) -> OpenTab {
        OpenTab {
            id,
            opener: None,
            title: format!("Page {id}"),
            url: url.to_owned(),
            scroll_y: 0,
        }
    }

    fn open(shown: i32, list: Vec<OpenTab>) -> OpenTabs {
        OpenTabs {
            shown,
            list,
            closed: vec![],
            open_at: None,
        }
    }

    async fn site() -> (tempfile::TempDir, Db, String) {
        let temp = tempfile::TempDir::new().unwrap();
        let db = Db::open(&temp.path().join("raygun.db")).await.unwrap();
        let id = store::add(&db, "Archive", "https://archive.org/")
            .await
            .unwrap();
        (temp, db, id)
    }

    #[tokio::test]
    async fn a_site_opens_with_the_tabs_it_was_left_with() {
        let (_temp, db, id) = site().await;
        let (one, two) = ("https://archive.org/a", "https://archive.org/b");
        assert_eq!(to_open(&db, &id, true, one, false).await, None);

        let mut second = tab(4, two);
        second.opener = Some(1);
        second.scroll_y = 320;
        let left = open(4, vec![tab(1, one), second]);
        keep(&db, &id, left.clone()).await.unwrap();
        assert_eq!(to_open(&db, &id, true, two, false).await, Some(left));

        // A bookmark, or a page the site was left at on another device, opens beside them.
        let asked = to_open(&db, &id, true, one, true).await.unwrap();
        assert_eq!(asked.open_at.as_deref(), Some(one));
        assert_eq!(asked.list.len(), 2);
        let elsewhere = to_open(&db, &id, true, "https://archive.org/c", false).await;
        assert_eq!(
            elsewhere.unwrap().open_at.as_deref(),
            Some("https://archive.org/c")
        );

        // The last tab closed by hand leaves none.
        keep(&db, &id, open(4, Vec::new())).await.unwrap();
        assert_eq!(to_open(&db, &id, true, two, false).await, None);
    }

    #[tokio::test]
    async fn turned_off_no_tabs_are_kept_and_earlier_ones_go() {
        let (_temp, db, id) = site().await;
        let url = "https://archive.org/a";
        keep(&db, &id, open(1, vec![tab(1, url)])).await.unwrap();
        assert_eq!(to_open(&db, &id, false, url, false).await, None);
        assert_eq!(to_open(&db, &id, true, url, false).await, None);

        let prefs = WebsitePrefs {
            keep_tabs: false,
            ..WebsitePrefs::default()
        };
        crate::settings::update(&db, raygun_model::SettingChange::Websites(prefs))
            .await
            .unwrap();
        keep(&db, &id, open(1, vec![tab(1, url)])).await.unwrap();
        assert_eq!(to_open(&db, &id, true, url, false).await, None);
    }

    #[tokio::test]
    async fn removed_and_cleared_sites_keep_no_tabs() {
        let (_temp, db, id) = site().await;
        let url = "https://archive.org/a";
        keep(&db, &id, open(1, vec![tab(1, url)])).await.unwrap();
        forget_all(&db).await.unwrap();
        assert_eq!(to_open(&db, &id, true, url, false).await, None);

        store::remove(&db, &id).await.unwrap();
        keep(&db, &id, open(1, vec![tab(1, url)])).await.unwrap();
        assert_eq!(to_open(&db, &id, true, url, false).await, None);
    }

    #[tokio::test]
    async fn closed_tabs_are_bounded_and_follow_the_site_preference() {
        let (_temp, db, id) = site().await;
        let url = "https://archive.org/a";
        let mut tabs = open(1, vec![]);
        tabs.closed.push(tab(1, "data:text/html,old"));
        tabs.closed.extend((2..20).map(|i| tab(i, url)));
        keep(&db, &id, tabs.clone()).await.unwrap();
        let left = to_open(&db, &id, true, url, false).await.unwrap();
        assert_eq!(left.closed.len(), 10);
        assert_eq!(left.closed[0].id, 2);
        assert_eq!(left.open_at.as_deref(), Some(url));
        set_enabled(&db, &id, false, true).await.unwrap();
        assert!(!enabled(&db, &id, true).await);
        keep(&db, &id, tabs).await.unwrap();
        assert!(to_open(&db, &id, true, url, false).await.is_none());
        reset_site(&db, &id).await.unwrap();
        assert!(enabled(&db, &id, true).await);
    }

    #[test]
    fn only_web_pages_are_kept_and_the_shown_one_always() {
        let mut list = vec![
            tab(1, "https://a.example/"),
            tab(2, "about:blank"),
            tab(3, "data:text/html,x"),
        ];
        list.extend((4..120).map(|id| tab(id, "https://a.example/more")));
        let kept = checked(open(1, list));
        assert_eq!(kept.list.len(), MOST);
        assert_eq!(kept.list[0].id, 1);
        assert_eq!(kept.list.last().unwrap().id, 119);
    }
}
