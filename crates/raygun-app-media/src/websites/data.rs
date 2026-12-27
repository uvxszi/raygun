//! A site's browsing data belongs to its browser profile, while tabs, bookmarks and
//! preferences live in Raygun. Downloads have their own lifetime and stay available.
use std::path::{Path, PathBuf};
use std::sync::Arc;

use raygun_db::{Db, websites as store};
use raygun_ext_host::package::sha256_hex;
use raygun_model::WebsiteDataOptions;
use serde::{Deserialize, Serialize};
use tauri::Manager;
use tauri_specta::Event;

use super::{WebsiteService, tabs, website_pin};
use crate::catalog::to_message;
use crate::website_downloads::WebsiteDownloadService;

const EVERYTHING: WebsiteDataOptions = WebsiteDataOptions {
    browser: true,
    history: true,
    bookmarks: true,
    preferences: true,
};

/// Old installations share a browser profile. Keep those sign-ins until the user clears
/// the site. Rotate the session on every clear so stale native reports can't undo it,
/// including when Android's browser process outlives the main app.
#[derive(Default, Deserialize, Serialize)]
pub(super) struct Profile {
    pub(super) isolated: bool,
    pub(super) session: String,
}

fn key(id: &str) -> String {
    format!("websites.profile.{id}")
}

pub(super) async fn profile(db: &Db, id: &str) -> Result<Profile, String> {
    match raygun_db::local_value(db, &key(id))
        .await
        .map_err(to_message)?
    {
        Some(value) => serde_json::from_str(&value).map_err(to_message),
        None => Ok(Profile::default()),
    }
}

async fn rotate(db: &Db, id: &str, isolated: bool) -> Result<(), String> {
    let value = serde_json::to_string(&Profile {
        isolated,
        session: uuid::Uuid::new_v4().to_string(),
    })
    .map_err(to_message)?;
    raygun_db::set_local_value(db, &key(id), &value)
        .await
        .map_err(to_message)
}

pub(super) async fn new_profile(db: &Db, id: &str) -> Result<(), String> {
    rotate(db, id, true).await
}

pub(super) async fn current(db: &Db, id: &str, session: &str) -> bool {
    profile(db, id).await.is_ok_and(|p| p.session == session)
        && store::get(db, id).await.is_ok_and(|site| site.is_some())
}

/// Keep isolated profiles under the root already erased by the global clear command.
/// Never interpret a site ID (including imported IDs) as a path.
pub(super) fn profile_path(dir: &Path, id: &str, isolated: bool) -> PathBuf {
    let root = dir.join("desktop");
    if isolated && !cfg!(target_vendor = "apple") {
        root.join(format!("site-{}", sha256_hex(id.as_bytes())))
    } else {
        root
    }
}

impl WebsiteService {
    pub async fn remove(&self, id: &str) -> Result<(), String> {
        self.clear(id, EVERYTHING, true).await
    }

    pub async fn clear_site(&self, id: &str, options: WebsiteDataOptions) -> Result<(), String> {
        if options == WebsiteDataOptions::default() {
            return Err("Choose which website data to clear".into());
        }
        self.clear(id, options, false).await
    }

    async fn clear(
        &self,
        id: &str,
        options: WebsiteDataOptions,
        remove: bool,
    ) -> Result<(), String> {
        let _guard = self.lifecycle.lock().await;
        let db = self.db();
        let site = store::get(&db, id)
            .await
            .map_err(to_message)?
            .ok_or("The site was removed")?;
        let previous = profile(&db, id).await?;
        // Close even for selective resets. A live window holds copies of tabs, bookmarks and
        // settings. If the browser cannot clear the data, keep the site so the user can retry.
        #[cfg(target_os = "android")]
        {
            let app = self.app.clone();
            let (id, url) = (site.id.clone(), site.url.clone());
            tauri::async_runtime::spawn_blocking(move || {
                app.state::<tauri_plugin_raygun_audio::NativeAudio<tauri::Wry>>()
                    .website_clear_site(&id, &url, options.browser, previous.isolated)
            })
            .await
            .map_err(to_message)??;
        }
        #[cfg(not(target_os = "android"))]
        super::desktop::clear_site(
            &self.app,
            &self.dir,
            &site,
            previous.isolated,
            options.browser,
        )
        .await?;

        if let Some(downloads) = self.app.try_state::<Arc<WebsiteDownloadService>>() {
            if options.browser {
                downloads
                    .forget_browser_cookies(Some((id, &site.url)))
                    .await?;
            }
            if options.preferences {
                downloads.forget_site_choice(&site.url).await?;
            }
        }
        if clear_saved(&db, &site, options, previous.isolated, remove).await? {
            let _ = crate::events::SettingsChangedEvent("websites".into()).emit(&self.app);
        }
        if remove {
            let pin = website_pin(id, "");
            crate::quick_access::remove(&self.app, &pin.to, &pin.search).await;
        }
        Ok(())
    }
}

/// Returns whether global settings subscribers need to refresh the per-site script switches.
async fn clear_saved(
    db: &Db,
    site: &store::Website,
    options: WebsiteDataOptions,
    isolated: bool,
    remove: bool,
) -> Result<bool, String> {
    let id = &site.id;
    let mut changed = false;
    if options.history {
        tabs::forget(db, id).await.map_err(to_message)?;
    }
    if options.preferences {
        tabs::forget_preference(db, id).await.map_err(to_message)?;
        let mut prefs = crate::settings::load(db)
            .await
            .map_err(to_message)?
            .websites;
        if prefs.scripts_off.remove(id).is_some() {
            crate::settings::update(db, raygun_model::SettingChange::Websites(prefs))
                .await
                .map_err(to_message)?;
            changed = true;
        }
    }
    if remove {
        store::remove(db, id).await.map_err(to_message)?;
        raygun_db::remove_local_value(db, &key(id))
            .await
            .map_err(to_message)?;
    } else {
        if options.bookmarks {
            raygun_db::website_bookmarks::remove_site(db, id)
                .await
                .map_err(to_message)?;
        }
        if options.history || options.preferences {
            let last_url = if options.history {
                None
            } else {
                site.last_url.as_deref()
            };
            store::set_state(db, id, last_url, options.preferences || site.block_ads)
                .await
                .map_err(to_message)?;
        }
        rotate(db, id, isolated || options.browser).await?;
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use raygun_db::website_bookmarks as bookmarks;

    const HOME: &str = "https://example.org/";
    const LAST: &str = "https://example.org/last";
    const OTHER: &str = "https://other.example/";
    const DOWNLOADS: &str = "web.downloads";

    async fn seed(db: &Db) -> (String, String) {
        let id = store::add(db, "Test", HOME).await.unwrap();
        let other = store::add(db, "Other", OTHER).await.unwrap();
        let mut prefs = raygun_model::WebsitePrefs {
            keep_tabs: false,
            ..Default::default()
        };
        for (site, page) in [(&id, LAST), (&other, OTHER)] {
            store::set_state(db, site, Some(page), false).await.unwrap();
            bookmarks::add(db, site, page, "Saved").await.unwrap();
            prefs
                .scripts_off
                .insert(site.clone(), vec!["extension".into()]);
            tabs::set_enabled(db, site, true, false).await.unwrap();
            tabs::keep(
                db,
                site,
                tabs::OpenTabs {
                    shown: 1,
                    list: vec![tabs::OpenTab {
                        id: 1,
                        opener: None,
                        title: "Open".into(),
                        url: page.into(),
                        scroll_y: 12,
                    }],
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        }
        crate::settings::update(db, raygun_model::SettingChange::Websites(prefs))
            .await
            .unwrap();
        raygun_db::set_local_value(db, DOWNLOADS, "saved receipt")
            .await
            .unwrap();
        (id, other)
    }

    async fn unaffected(db: &Db, other: &str) {
        let site = store::get(db, other).await.unwrap().unwrap();
        assert_eq!(site.last_url.as_deref(), Some(OTHER));
        assert!(!site.block_ads);
        assert!(
            crate::settings::load(db)
                .await
                .unwrap()
                .websites
                .scripts_off
                .contains_key(other)
        );
        assert_eq!(bookmarks::list(db, other).await.unwrap().len(), 1);
        assert!(tabs::enabled(db, other, false).await);
        assert!(tabs::to_open(db, other, true, OTHER, false).await.is_some());
        assert_eq!(
            raygun_db::local_value(db, DOWNLOADS)
                .await
                .unwrap()
                .as_deref(),
            Some("saved receipt")
        );
    }

    #[tokio::test]
    async fn checkboxes_clear_only_the_selected_data_and_ignore_late_reports() {
        for mask in 1..16 {
            let dir = tempfile::tempdir().unwrap();
            let db = Db::open(&dir.path().join("test.db")).await.unwrap();
            let (id, other) = seed(&db).await;
            let options = WebsiteDataOptions {
                browser: mask & 1 != 0,
                history: mask & 2 != 0,
                bookmarks: mask & 4 != 0,
                preferences: mask & 8 != 0,
            };
            let site = store::get(&db, &id).await.unwrap().unwrap();
            assert!(current(&db, &id, "").await);
            assert_eq!(
                clear_saved(&db, &site, options, false, false)
                    .await
                    .unwrap(),
                options.preferences
            );
            let saved = store::get(&db, &id).await.unwrap().unwrap();
            assert_eq!(saved.url, HOME);
            assert_eq!(saved.block_ads, options.preferences);
            assert_eq!(
                saved.last_url.as_deref(),
                (!options.history).then_some(LAST)
            );
            assert_eq!(
                tabs::to_open(&db, &id, true, LAST, false).await.is_none(),
                options.history
            );
            assert_eq!(
                bookmarks::list(&db, &id).await.unwrap().is_empty(),
                options.bookmarks
            );
            assert_eq!(tabs::enabled(&db, &id, false).await, !options.preferences);
            assert_eq!(
                crate::settings::load(&db)
                    .await
                    .unwrap()
                    .websites
                    .scripts_off
                    .contains_key(&id),
                !options.preferences
            );
            let next = profile(&db, &id).await.unwrap();
            assert_eq!(next.isolated, options.browser);
            assert!(!current(&db, &id, "").await);
            assert!(current(&db, &id, &next.session).await);
            unaffected(&db, &other).await;
        }
    }

    #[tokio::test]
    async fn removal_keeps_downloads_and_does_not_carry_data_to_a_readded_site() {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::open(&dir.path().join("test.db")).await.unwrap();
        let (id, other) = seed(&db).await;
        new_profile(&db, &id).await.unwrap();
        let old = profile(&db, &id).await.unwrap();
        assert!(old.isolated);
        let saved = store::get(&db, &id).await.unwrap().unwrap();
        clear_saved(&db, &saved, EVERYTHING, true, true)
            .await
            .unwrap();
        assert!(store::get(&db, &id).await.unwrap().is_none());
        assert!(bookmarks::list(&db, &id).await.unwrap().is_empty());
        assert!(tabs::to_open(&db, &id, true, LAST, false).await.is_none());
        assert!(!tabs::enabled(&db, &id, false).await);
        assert!(!current(&db, &id, &old.session).await);
        assert!(!current(&db, &id, "").await);
        assert!(
            !crate::settings::load(&db)
                .await
                .unwrap()
                .websites
                .scripts_off
                .contains_key(&id)
        );
        assert!(
            raygun_db::local_value(&db, &key(&id))
                .await
                .unwrap()
                .is_none()
        );
        let added = store::add(&db, "Test", HOME).await.unwrap();
        assert_ne!(added, id);
        assert!(
            store::get(&db, &added)
                .await
                .unwrap()
                .unwrap()
                .last_url
                .is_none()
        );
        unaffected(&db, &other).await;
    }
}
