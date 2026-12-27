//! Website download history is a list of receipts. Only the explicit Delete action
//! touches a finished file. Interrupted and queued work always keeps its entry.

use std::collections::HashSet;
use std::sync::Arc;

use raygun_model::WebsiteDownloadState as State;

use super::{Entry, Stored, WebsiteDownloadService, browser, now_ms, trim};

const WEEK_MS: i64 = 7 * 24 * 60 * 60 * 1000;

impl Stored {
    pub(super) fn refresh_page(&mut self) {
        // Restore older rows from the original request. Never expose cookies or data URLs.
        self.item.page_url = self
            .item
            .page_url
            .as_deref()
            .or(self.origin.referer.as_deref())
            .and_then(|address| url::Url::parse(address).ok())
            .filter(|url| {
                matches!(url.scheme(), "https" | "http")
                    && url.has_host()
                    && url.username().is_empty()
                    && url.password().is_none()
            })
            .map(String::from);
        self.item.page_only =
            self.origin.local_file.is_some() || self.origin.url.starts_with("blob:");
    }

    fn belongs_to(&self, id: &str, home: &url::Url) -> bool {
        if let Some(owner) = &self.site_id {
            return owner == id;
        }
        // Older receipts predate site IDs. Use their top-level page, not the CDN host.
        let url = self
            .item
            .page_url
            .as_deref()
            .or(self.origin.referer.as_deref())
            .unwrap_or(&self.origin.url);
        let site = crate::websites::default_name(home);
        let site = site.trim_end_matches('.');
        !site.is_empty()
            && url::Url::parse(url).is_ok_and(|page| {
                page.host_str().is_some_and(|host| {
                    host.trim_end_matches('.')
                        .strip_suffix(site)
                        .is_some_and(|prefix| prefix.is_empty() || prefix.ends_with('.'))
                })
            })
    }

    fn forget_cookies(&mut self) {
        self.origin.cookies = None;
        if let Some(video) = &mut self.video {
            video.cookies.clear();
        }
    }

    fn check_path(&self, now: i64) -> Option<&str> {
        let finished = self.finished_at.unwrap_or(self.item.created_at as i64);
        if self.item.state != State::Done
            || finished <= 0
            || now.saturating_sub(finished) <= WEEK_MS
        {
            return None;
        }
        self.saved.as_deref().filter(|saved| !saved.is_empty())
    }

    fn repeated(&mut self) -> Result<Self, String> {
        if self.item.state != State::Done {
            return Err("Only a completed download can be downloaded again".into());
        }
        if self.item.page_only {
            return Err("Open the original page to download this temporary file again".into());
        }
        let mut copy = self.clone();
        // The browser follows the new transfer under the same ticket. Files still lists both.
        self.ticket = None;
        copy.saved = None;
        copy.finished_at = None;
        copy.validator = Default::default();
        copy.item.id = uuid::Uuid::now_v7().to_string();
        copy.item.state = State::Queued;
        copy.item.created_at = now_ms() as f64;
        copy.item.shown = None;
        copy.item.done_bytes = 0.0;
        copy.item.total_bytes = None;
        copy.item.resumable = false;
        copy.item.converting = None;
        copy.item.bytes_per_second = None;
        copy.item.error = None;
        Ok(copy)
    }
}

fn take_finished(entries: &mut Vec<Entry>, selected: impl Fn(&Stored) -> bool) -> Vec<Stored> {
    entries
        .extract_if(.., |entry| {
            entry.cancel.is_none()
                && matches!(
                    entry.stored.item.state,
                    State::Done | State::Failed | State::Cancelled
                )
                && selected(&entry.stored)
        })
        .map(|entry| entry.stored)
        .collect()
}

#[cfg(not(target_os = "android"))]
fn missing(saved: &str) -> bool {
    use std::{io::ErrorKind, path::Path};
    let path = Path::new(saved);
    // An offline drive or a backup from another device isn't evidence of deletion.
    path.is_absolute()
        && path
            .symlink_metadata()
            .is_err_and(|err| err.kind() == ErrorKind::NotFound)
        && path
            .parent()
            .is_some_and(|parent| parent.read_dir().is_ok())
}

impl WebsiteDownloadService {
    pub(super) async fn read_history(&self) -> Result<(), String> {
        let mut loaded = self.history_loaded.lock().await;
        if *loaded {
            return Ok(());
        }
        let kept: Vec<Stored> = raygun_db::local_value(&self.db(), super::STORE_KEY)
            .await
            .map_err(crate::catalog::to_message)?
            .map(|json| serde_json::from_str(&json))
            .transpose()
            .map_err(crate::catalog::to_message)?
            .unwrap_or_default();
        let mut entries = self.entries.lock().expect("downloads poisoned");
        // Entries added before the restore finishes are already at the front.
        entries.extend(kept.into_iter().map(|mut stored| {
            if stored.item.state == State::Downloading {
                stored.item.state = State::Queued;
            }
            stored.refresh_page();
            stored.item.bytes_per_second = None;
            Entry {
                stored,
                cancel: None,
            }
        }));
        *loaded = true;
        Ok(())
    }

    pub(super) async fn write_history(&self) -> Result<(), String> {
        let _guard = self.history_loaded.lock().await;
        let snapshot: Vec<Stored> = self
            .entries
            .lock()
            .expect("downloads poisoned")
            .iter()
            .map(|e| e.stored.clone())
            .collect();
        let json = serde_json::to_string(&snapshot).map_err(crate::catalog::to_message)?;
        raygun_db::set_local_value(&self.db(), super::STORE_KEY, &json)
            .await
            .map_err(crate::catalog::to_message)
    }

    /// The files, progress and source links stay. A future retry must not reuse a
    /// signed-out session. Jobs already running keep their own in-flight request.
    pub(crate) async fn forget_browser_cookies(
        &self,
        site: Option<(&str, &str)>,
    ) -> Result<(), String> {
        let site = site
            .map(|(id, home)| url::Url::parse(home).map(|url| (id, url)))
            .transpose()
            .map_err(crate::catalog::to_message)?;
        self.read_history().await?;
        for entry in self.entries.lock().expect("downloads poisoned").iter_mut() {
            if site
                .as_ref()
                .is_none_or(|(id, home)| entry.stored.belongs_to(id, home))
            {
                entry.stored.forget_cookies();
            }
        }
        self.write_history().await
    }

    pub fn redownload(self: &Arc<Self>, id: &str) -> Result<String, String> {
        let new_id = {
            let mut entries = self.entries.lock().expect("downloads poisoned");
            let previous = entries
                .iter_mut()
                .find(|entry| entry.stored.item.id == id)
                .ok_or("That download isn't in the list any more")?;
            let stored = previous.stored.repeated()?;
            let new_id = stored.item.id.clone();
            entries.insert(
                0,
                Entry {
                    stored,
                    cancel: None,
                },
            );
            trim(&mut entries);
            new_id
        };
        self.changed(&new_id);
        self.pump();
        Ok(new_id)
    }

    fn clear_matching(&self, selected: impl Fn(&Stored) -> bool) -> u32 {
        let removed = take_finished(
            &mut self.entries.lock().expect("downloads poisoned"),
            selected,
        );
        if removed.is_empty() {
            return 0;
        }
        for stored in &removed {
            if let Some(ticket) = &stored.ticket {
                self.feed.say(browser::BrowserDownload::gone(ticket));
            }
            // Only scratch space for abandoned jobs. Never follow the saved file path.
            if stored.item.state != State::Done && uuid::Uuid::parse_str(&stored.item.id).is_ok() {
                self.drop_partial(&stored.item.id);
            }
        }
        self.changed("");
        removed.len() as u32
    }

    pub(super) fn clear_ids(&self, ids: &[String]) -> u32 {
        let selected: HashSet<_> = ids.iter().collect();
        self.clear_matching(|row| selected.contains(&row.item.id))
    }

    pub fn clear_tickets(&self, tickets: &[String]) {
        let selected: HashSet<_> = tickets.iter().collect();
        self.clear_matching(|row| {
            row.ticket
                .as_ref()
                .is_some_and(|ticket| selected.contains(ticket))
        });
    }

    pub(super) async fn prune_missing(self: &Arc<Self>) {
        let now = now_ms();
        let candidates: Vec<_> = self
            .entries
            .lock()
            .expect("downloads poisoned")
            .iter()
            .filter_map(|entry| {
                Some((
                    entry.stored.item.id.clone(),
                    entry.stored.check_path(now)?.to_owned(),
                ))
            })
            .collect();
        if candidates.is_empty() {
            return;
        }
        #[cfg(target_os = "android")]
        let app = self.app.clone();
        // File providers and removable drives may block. Don't hold the queue lock while checking.
        let Ok(absent) = tauri::async_runtime::spawn_blocking(move || {
            #[cfg(target_os = "android")]
            let missing = |uri: &str| {
                use tauri::Manager;
                app.state::<tauri_plugin_raygun_audio::NativeAudio<tauri::Wry>>()
                    .saved_missing(uri)
            };
            candidates
                .into_iter()
                .filter(|(_, path)| missing(path))
                .collect::<std::collections::HashMap<_, _>>()
        })
        .await
        else {
            return;
        };
        self.clear_matching(|row| {
            absent
                .get(&row.item.id)
                .is_some_and(|path| row.check_path(now) == Some(path.as_str()))
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::website_downloads::tests::stored;

    #[test]
    fn clearing_site_data_scrubs_receipt_cookies_but_keeps_the_download_and_link() {
        use crate::website_downloads::video::{Format, Pick, VideoPick};
        let home = url::Url::parse("https://example.org/movies").unwrap();
        let mut row = stored("video", State::Done, None);
        row.saved = Some("file.mp4".into());
        row.item.page_url = Some("https://example.org/watch".into());
        row.origin.url = "https://media.example/clip.mp4".into();
        row.origin.cookies = Some("login=secret".into());
        row.video = Some(VideoPick {
            pick: Pick::Page {
                url: row.origin.url.clone(),
            },
            quality: "Original".into(),
            format: Format::Original,
            cookies: [("media.example".into(), "session=secret".into())]
                .into_iter()
                .collect(),
        });
        assert!(row.belongs_to("a", &home));
        row.item.page_url = Some("https://m.example.org/watch".into());
        assert!(row.belongs_to("a", &url::Url::parse("https://www.example.org").unwrap()));
        row.item.page_url = Some("https://notexample.org/".into());
        assert!(!row.belongs_to("a", &home));
        row.site_id = Some("a".into());
        assert!(row.belongs_to("a", &home));
        assert!(!row.belongs_to("b", &home));
        row.forget_cookies();
        assert!(!serde_json::to_string(&row).unwrap().contains("secret"));
        assert_eq!(row.saved.as_deref(), Some("file.mp4"));
        let retry = row.repeated().unwrap();
        assert_eq!(retry.origin.url, "https://media.example/clip.mp4");
        assert!(retry.origin.cookies.is_none());
        assert!(retry.video.unwrap().cookies.is_empty());
    }

    #[test]
    fn clear_removes_receipts_only_and_keeps_active_jobs() {
        let temp = tempfile::tempdir().unwrap();
        let saved = temp.path().join("kept.pdf");
        std::fs::write(&saved, b"book").unwrap();
        let mut entries: Vec<_> = [
            State::Done,
            State::Failed,
            State::Queued,
            State::Downloading,
            State::Cancelled,
        ]
        .into_iter()
        .map(|state| Entry {
            stored: stored("file", state, None),
            cancel: None,
        })
        .collect();
        entries[0].stored.saved = Some(saved.to_string_lossy().into_owned());
        assert_eq!(take_finished(&mut entries, |_| true).len(), 3);
        assert_eq!(entries.len(), 2);
        assert_eq!(std::fs::read(saved).unwrap(), b"book");
    }

    #[test]
    fn repeats_keep_the_original_and_start_fresh() {
        let mut old = stored("old", State::Done, Some("ticket"));
        old.saved = Some("book.pdf".into());
        old.origin.referer = Some("https://books.example/title?id=5".into());
        old.validator.ranges = true;
        old.refresh_page();
        let new = old.repeated().unwrap();
        assert_eq!(old.saved.as_deref(), Some("book.pdf"));
        assert_ne!(old.item.id, new.item.id);
        assert_eq!(
            new.item.page_url.as_deref(),
            Some("https://books.example/title?id=5")
        );
        assert!(new.saved.is_none() && !new.validator.ranges && new.item.done_bytes == 0.0);
        assert_eq!(new.ticket.as_deref(), Some("ticket"));
        assert!(old.ticket.is_none());
        old.item.page_url = Some("https://reader.example/story".into());
        old.refresh_page();
        assert_eq!(
            old.item.page_url.as_deref(),
            Some("https://reader.example/story")
        );
        old.item.page_url = None;
        old.origin.local_file = Some("temporary".into());
        old.origin.referer = Some("data:text/html,unavailable".into());
        old.refresh_page();
        assert!(old.repeated().is_err() && old.item.page_url.is_none());
    }

    #[test]
    fn page_and_image_actions_survive_reopening_the_download_history() {
        use crate::website_downloads::video::{Format, Pick, VideoPick};

        let original = "https://www.youtube.com/shorts/TestClip_01";
        let url = "https://www.youtube.com/watch?v=TestClip_01";
        let mut row = stored("clip", State::Done, None);
        row.item.page_url = Some(original.into());
        row.origin.url = url.into();
        row.video = Some(VideoPick {
            pick: Pick::Page { url: url.into() },
            quality: "From page link".into(),
            format: Format::Mp4,
            cookies: Default::default(),
        });
        let again = |row: &Stored| {
            let json = serde_json::to_vec(row).unwrap();
            let mut loaded: Stored = serde_json::from_slice(&json).unwrap();
            loaded.refresh_page();
            let repeat = loaded.repeated().unwrap();
            assert_ne!(repeat.item.id, row.item.id);
            assert_eq!(repeat.item.page_url.as_deref(), Some(original));
            assert!(!repeat.item.page_only);
            assert_eq!(repeat.origin.url, row.origin.url);
            assert_eq!(repeat.video, row.video);
            assert_eq!(repeat.image, row.image);
        };
        again(&row);
        row.video = None;
        row.image = true;
        row.origin.url = "https://images.example.org/original.gif".into();
        again(&row);
    }

    #[test]
    fn only_absent_finished_files_older_than_seven_days_expire() {
        let mut old = stored("old", State::Done, None);
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("gone");
        old.saved = Some(path.to_string_lossy().into_owned());
        old.item.created_at = 10.0;
        assert!(old.check_path(10 + WEEK_MS).is_none());
        assert!(old.check_path(11 + WEEK_MS).is_some());
        #[cfg(not(target_os = "android"))]
        {
            assert!(missing(old.check_path(11 + WEEK_MS).unwrap()));
            std::fs::write(&path, b"present").unwrap();
            assert!(!missing(old.saved.as_deref().unwrap()));
            assert!(!missing("relative"));
            assert!(!missing(
                &temp.path().join("unmounted/file").to_string_lossy()
            ));
        }
        old.finished_at = Some(100);
        assert!(old.check_path(11 + WEEK_MS).is_none());
        old.item.state = State::Failed;
        assert!(old.check_path(101 + WEEK_MS).is_none());
    }
}
