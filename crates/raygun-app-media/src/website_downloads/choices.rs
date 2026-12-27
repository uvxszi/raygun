//! Device-local video defaults survive removing download receipts. Keep only the origin and
//! the user's three choices, never the page path, stream address or request headers.

use super::{Destination, WebsiteDownloadService, video::Format};
use serde::{Deserialize, Serialize};

const KEY: &str = "web.video.choices";
const LIMIT: usize = 100;

type Choice = (String, Format, Destination);

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Site {
    origin: String,
    value: Choice,
}

#[derive(Default)]
pub(super) struct Choices {
    sites: Vec<Site>,
    dirty: bool,
    cleared: bool,
    loaded: bool,
}

fn origin(page: &str) -> Option<String> {
    let url = url::Url::parse(page).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none())
    .then(|| url.origin().ascii_serialization())
}

impl Choices {
    pub(super) fn remember(
        &mut self,
        page: &str,
        label: &str,
        format: Format,
        destination: &Destination,
    ) {
        let Some(origin) = origin(page) else { return };
        self.sites.retain(|s| s.origin != origin);
        self.sites.insert(
            0,
            Site {
                origin,
                value: (
                    label.chars().take(80).collect(),
                    format,
                    destination.clone(),
                ),
            },
        );
        self.sites.truncate(LIMIT);
        self.dirty = true;
    }

    fn forget(&mut self, page: &str) {
        if let Some(origin) = origin(page) {
            let before = self.sites.len();
            self.sites.retain(|entry| entry.origin != origin);
            self.dirty |= before != self.sites.len();
        }
    }

    fn restore(&mut self, previous: Vec<Site>) {
        self.loaded = true;
        if self.cleared {
            return;
        }
        // A picker can be used before the initial read finishes.
        for entry in previous {
            if self.sites.len() >= LIMIT {
                break;
            }
            if !self.sites.iter().any(|s| s.origin == entry.origin) {
                self.sites.push(entry);
            }
        }
    }

    fn get(&self, page: &str) -> Option<Choice> {
        let origin = origin(page)?;
        self.sites
            .iter()
            .find(|s| s.origin == origin)
            .map(|item| item.value.clone())
    }
}

impl WebsiteDownloadService {
    pub(super) async fn read_choices(&self) -> Result<(), String> {
        let _guard = self.choices_io.lock().await;
        if self.choices.lock().expect("choices poisoned").loaded {
            return Ok(());
        }
        let sites = raygun_db::local_value(&self.db(), KEY)
            .await
            .map_err(crate::catalog::to_message)?
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default();
        self.choices
            .lock()
            .expect("choices poisoned")
            .restore(sites);
        Ok(())
    }

    pub(crate) async fn forget_site_choice(&self, page: &str) -> Result<(), String> {
        self.read_choices().await?;
        self.choices.lock().expect("choices poisoned").forget(page);
        self.write_choices().await
    }

    pub(super) async fn write_choices(&self) -> Result<(), String> {
        let _guard = self.choices_io.lock().await;
        let sites = {
            let mut saved = self.choices.lock().expect("choices poisoned");
            if !std::mem::take(&mut saved.dirty) {
                return Ok(());
            }
            saved.sites.clone()
        };
        let json = serde_json::to_string(&sites).map_err(crate::catalog::to_message)?;
        if let Err(error) = raygun_db::set_local_value(&self.db(), KEY, &json).await {
            self.choices.lock().expect("choices poisoned").dirty = true;
            return Err(error.to_string());
        }
        Ok(())
    }

    pub(crate) fn last_choice(&self, page: &str) -> Option<Choice> {
        if crate::privacy::incognito(&self.app) {
            return None;
        }
        self.choices.lock().expect("choices poisoned").get(page)
    }

    pub(crate) fn forget_choices(&self) {
        {
            let mut choices = self.choices.lock().expect("choices poisoned");
            choices.sites.clear();
            choices.dirty = true;
            choices.cleared = true;
        }
        self.save.notify_one();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forgetting_one_sites_defaults_keeps_other_origins() {
        let mut choices = Choices::default();
        for url in [
            "https://example.org/movies",
            "https://other.org/",
            "https://example.org:8080/",
        ] {
            choices.remember(url, "480p", Format::Original, &Destination::Downloads);
        }
        choices.dirty = false;
        choices.forget("https://EXAMPLE.org:443/");
        assert!(choices.dirty);
        assert!(choices.get("https://example.org/").is_none());
        assert!(choices.get("https://other.org/").is_some());
        assert!(choices.get("https://example.org:8080/").is_some());
    }

    #[test]
    fn remembers_an_origin_without_saving_urls_or_crossing_sites() {
        let mut choices = Choices::default();
        let folder = Destination::Folder {
            uri: "sd".into(),
            name: "Movies".into(),
        };
        choices.remember(
            "https://EXAMPLE.org:443/watch?personal=1",
            "720p",
            Format::Mp4,
            &folder,
        );
        assert!(
            !serde_json::to_string(&choices.sites)
                .unwrap()
                .contains("personal")
        );
        assert_eq!(
            choices.get("https://example.org/next"),
            Some(("720p".into(), Format::Mp4, folder))
        );
        for other in [
            "http://example.org/",
            "https://example.org:8443/",
            "https://embed.example.org/",
            "file:///movie",
        ] {
            assert!(choices.get(other).is_none());
        }
        let old = choices.sites.clone();
        choices.remember(
            "https://example.org/watch",
            "Audio",
            Format::Mp3,
            &Destination::Downloads,
        );
        choices.restore(old);
        assert_eq!(choices.sites.len(), 1);
        assert_eq!(choices.get("https://example.org/").unwrap().1, Format::Mp3);
        for n in 0..LIMIT + 1 {
            choices.remember(
                &format!("https://{n}.example.org"),
                "480p",
                Format::Original,
                &Destination::Downloads,
            );
        }
        assert_eq!(choices.sites.len(), LIMIT);
        assert!(choices.get("https://example.org").is_none());
    }
}
