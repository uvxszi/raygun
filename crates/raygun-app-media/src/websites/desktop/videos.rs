//! "Download video" in a site window: a right click on a video (Shift with it keeps the page's
//! own menu), or the bar's Videos menu, asks Raygun what the video can be saved as; a menu then
//! lists the qualities with their formats, and the pick goes on to the usual question about where
//! a download is saved. Pages describe their videos through WebView2's web messages, frames'
//! included, so this is Windows only.
#![cfg_attr(not(windows), allow(dead_code))]

use std::collections::BTreeMap;
use std::sync::Arc;

use serde::Deserialize;
use tauri::menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, Url, WebviewWindow, Wry};

use super::{Site, menu_safe, shorten};
use crate::website_downloads::video::{Address, Quality, VideoAnswer, VideoAsk, VideoPick};
use crate::website_downloads::{WebsiteDownloadService, desktop::offer};

/// Videos kept of one frame, frames kept, and videos the menu lists.
const MAX_VIDEOS: usize = 20;
const MAX_FRAMES: usize = 32;
const MENU_VIDEOS: usize = 10;
/// The longest address taken from a page.
const MAX_ADDRESS: usize = 4096;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Source {
    url: String,
    label: String,
    mime: String,
}

/// A video as its page describes it (`page_videos.js`); Raygun looks at its addresses itself.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(super) struct PageVideo {
    id: u32,
    title: String,
    sources: Vec<Source>,
    streams: Vec<String>,
    width: u32,
    height: u32,
    seconds: Option<f64>,
    live: bool,
    protected: bool,
    playing: bool,
    area: f64,
    /// The frame it's in and that frame's address, from the message.
    #[serde(skip)]
    frame: String,
    #[serde(skip)]
    page: String,
}

/// What a window knows of its page's videos.
#[derive(Default)]
pub(super) struct Videos {
    frames: Vec<(String, Vec<PageVideo>)>,
    /// Frames with a video that has no address until it's played.
    waiting: Vec<String>,
    menu: Option<Submenu<Wry>>,
    /// The video last looked at with what it can be saved as, and its menu, kept for the pick.
    offered: Option<(u64, PageVideo, Vec<Quality>)>,
    popup: Option<Menu<Wry>>,
    /// Counts the looks, so a menu's pick finds the video it was made for.
    looks: u64,
}

fn web_address(address: &str) -> bool {
    address.len() <= MAX_ADDRESS
        && (address.starts_with("https://") || address.starts_with("http://"))
}

/// `1:02:03`, `4:05`.
fn length_text(seconds: f64) -> String {
    let whole = seconds.round() as u64;
    let (hours, minutes, rest) = (whole / 3600, whole / 60 % 60, whole % 60);
    if hours > 0 {
        format!("{hours}:{minutes:02}:{rest:02}")
    } else {
        format!("{minutes}:{rest:02}")
    }
}

impl PageVideo {
    /// Read from a message; `source` is the address WebView2 says it came from.
    fn read(value: serde_json::Value, frame: &str, page: &str) -> Option<Self> {
        let mut video: Self = serde_json::from_value(value).ok()?;
        video.sources.retain(|source| web_address(&source.url));
        video.streams.retain(|address| web_address(address));
        video.title = video.title.trim().chars().take(200).collect();
        video.seconds = video
            .seconds
            .filter(|seconds| seconds.is_finite() && *seconds > 0.0);
        frame.clone_into(&mut video.frame);
        page.clone_into(&mut video.page);
        Some(video)
    }

    fn name(&self) -> &str {
        if self.title.is_empty() {
            "Video"
        } else {
            &self.title
        }
    }

    /// Its line in the Videos menu: "Big Buck Bunny · 720p · 9:56".
    fn line(&self) -> String {
        let height = self.height.min(self.width);
        let mut parts = vec![shorten(self.name(), 60)];
        if height > 0 {
            parts.push(format!("{height}p"));
        }
        if self.live {
            parts.push("Live".into());
        } else if let Some(seconds) = self.seconds {
            parts.push(length_text(seconds));
        }
        parts.join(" · ")
    }

    fn addresses(&self) -> impl Iterator<Item = &str> {
        self.sources
            .iter()
            .map(|source| source.url.as_str())
            .chain(self.streams.iter().map(String::as_str))
    }
}

impl Videos {
    /// The videos the menu lists: the one playing first, then the largest.
    fn listed(&self) -> Vec<&PageVideo> {
        let mut list: Vec<&PageVideo> = self.frames.iter().flat_map(|(_, videos)| videos).collect();
        list.sort_by(|a, b| b.playing.cmp(&a.playing).then(b.area.total_cmp(&a.area)));
        list.truncate(MENU_VIDEOS);
        list
    }

    fn report(&mut self, frame: &str, videos: Vec<PageVideo>) {
        self.frames.retain(|(known, _)| known != frame);
        if !videos.is_empty() {
            self.frames.push((frame.to_owned(), videos));
        }
        if self.frames.len() > MAX_FRAMES {
            self.frames.remove(0);
        }
    }
}

/// `Cookie` headers of a window for these addresses, by host. Waits on the UI thread, so it's
/// never called there.
fn cookies<'a>(
    window: &WebviewWindow,
    addresses: impl Iterator<Item = &'a str>,
) -> BTreeMap<String, String> {
    let mut found = BTreeMap::new();
    for address in addresses {
        let Ok(url) = Url::parse(address) else {
            continue;
        };
        let Some(host) = url.host_str().map(str::to_owned) else {
            continue;
        };
        if found.contains_key(&host) {
            continue;
        }
        let header = window
            .cookies_for_url(url)
            .unwrap_or_default()
            .iter()
            .map(|cookie| format!("{}={}", cookie.name(), cookie.value()))
            .collect::<Vec<_>>()
            .join("; ");
        if !header.is_empty() {
            found.insert(host, header);
        }
    }
    found
}

fn host_of(address: &str) -> Option<String> {
    Url::parse(address)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
}

impl Site {
    /// A page's word on its videos; false for any other message.
    pub(super) fn take_video_message(
        self: &Arc<Self>,
        window: &WebviewWindow,
        source: &str,
        message: &serde_json::Map<String, serde_json::Value>,
    ) -> bool {
        let kind = message.get("type").and_then(serde_json::Value::as_str);
        if !matches!(kind, Some("videos" | "videoMenu")) {
            return false;
        }
        let frame: String = message
            .get("frame")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .chars()
            .filter(char::is_ascii_alphanumeric)
            .take(64)
            .collect();
        // WebView2 names the sender; the page's own word isn't needed.
        let page = source;
        if frame.is_empty() || !web_address(page) {
            return true;
        }
        if kind == Some("videoMenu") {
            if let Some(video) = message
                .get("video")
                .and_then(|video| PageVideo::read(video.clone(), &frame, page))
            {
                self.look_at_video(window, video);
            }
            return true;
        }
        let videos = message
            .get("videos")
            .and_then(serde_json::Value::as_array)
            .map(|list| {
                list.iter()
                    .take(MAX_VIDEOS)
                    .filter_map(|video| PageVideo::read(video.clone(), &frame, page))
                    .collect()
            })
            .unwrap_or_default();
        let mut state = self.videos.lock().expect("site poisoned");
        state.report(&frame, videos);
        state.waiting.retain(|waiting| *waiting != frame);
        if message.get("waiting") == Some(&serde_json::Value::Bool(true))
            && state.waiting.len() < MAX_VIDEOS
        {
            state.waiting.push(frame);
        }
        self.show_videos(window, &mut state);
        true
    }

    /// A new page: the old one's videos go with it.
    pub(super) fn clear_videos(&self, window: &WebviewWindow) {
        let mut state = self.videos.lock().expect("site poisoned");
        if state.frames.is_empty() && state.waiting.is_empty() {
            return;
        }
        state.frames.clear();
        state.waiting.clear();
        self.show_videos(window, &mut state);
    }

    /// The bar's Videos menu, there only while the page has videos.
    fn show_videos(&self, window: &WebviewWindow, state: &mut Videos) {
        if let (Some(menu), Some(bar)) = (state.menu.take(), window.menu()) {
            let _ = bar.remove(&menu);
        }
        let listed = state.listed();
        let waits = !state.waiting.is_empty();
        if listed.is_empty() && !waits {
            return;
        }
        let made = self.videos_menu(window.app_handle(), &listed, waits);
        match made {
            Ok(menu) => {
                if let Some(bar) = window.menu()
                    && bar.append(&menu).is_ok()
                {
                    state.menu = Some(menu);
                }
            }
            Err(error) => tracing::debug!(%error, "the browser's Videos menu wasn't made"),
        }
    }

    fn videos_menu(
        &self,
        app: &AppHandle,
        list: &[&PageVideo],
        waits: bool,
    ) -> tauri::Result<Submenu<Wry>> {
        let menu = Submenu::with_id(app, format!("{}:videos", self.label), "Videos", true)?;
        for video in list {
            menu.append(&MenuItem::with_id(
                app,
                format!("{}:video:{}:{}", self.label, video.frame, video.id),
                menu_safe(&format!("Download {}…", video.line())),
                true,
                None::<&str>,
            )?)?;
        }
        if waits {
            menu.append(&MenuItem::with_id(
                app,
                format!("{}:videos-wait", self.label),
                "Play a video on the page first, then you can download it",
                false,
                None::<&str>,
            )?)?;
        }
        Ok(menu)
    }

    /// A video picked from the Videos menu (`<frame>:<id>`).
    pub(super) fn video_chosen(self: &Arc<Self>, window: &WebviewWindow, which: &str) {
        let video = {
            let state = self.videos.lock().expect("site poisoned");
            state
                .frames
                .iter()
                .flat_map(|(_, videos)| videos)
                .find(|video| format!("{}:{}", video.frame, video.id) == which)
                .cloned()
        };
        if let Some(video) = video {
            self.look_at_video(window, video);
        }
    }

    /// Asks Raygun what a video can be saved as, then shows it. The window's title says so
    /// meanwhile.
    fn look_at_video(self: &Arc<Self>, window: &WebviewWindow, video: PageVideo) {
        let look = {
            let mut state = self.videos.lock().expect("site poisoned");
            state.looks += 1;
            state.looks
        };
        let _ = window.set_title("Looking at the video…");
        let (site, window) = (self.clone(), window.clone());
        std::thread::spawn(move || {
            let sent = cookies(&window, video.addresses());
            let address = |url: &str, label: &str, mime: &str| Address {
                url: url.to_owned(),
                label: label.to_owned(),
                mime: mime.to_owned(),
                cookies: host_of(url).and_then(|host| sent.get(&host).cloned()),
            };
            let ask = VideoAsk {
                ticket: String::new(),
                page: video.page.clone(),
                user_agent: site.user_agent.lock().expect("site poisoned").clone(),
                sources: video
                    .sources
                    .iter()
                    .map(|source| address(&source.url, &source.label, &source.mime))
                    .collect(),
                streams: video
                    .streams
                    .iter()
                    .map(|url| address(url, "", ""))
                    .collect(),
                seconds: video.seconds,
                width: video.width,
                height: video.height,
                live: video.live,
                protected: video.protected,
            };
            let Some(service) = window.try_state::<Arc<WebsiteDownloadService>>() else {
                return;
            };
            let service = service.inner().clone();
            let answer = tauri::async_runtime::block_on(service.inspect(&ask));
            site.show_title(&window);
            // Another video was asked about since.
            if site.videos.lock().expect("site poisoned").looks != look {
                return;
            }
            site.show_answer(&window, look, video, answer);
        });
    }

    fn show_answer(
        &self,
        window: &WebviewWindow,
        look: u64,
        video: PageVideo,
        answer: VideoAnswer,
    ) {
        if let Some(error) = answer.error {
            rfd::MessageDialog::new()
                .set_level(rfd::MessageLevel::Info)
                .set_title("Download video")
                .set_description(error)
                .set_buttons(rfd::MessageButtons::Ok)
                .set_parent(window)
                .show();
            return;
        }
        let menu = match self.answer_menu(window.app_handle(), look, &video, &answer.qualities) {
            Ok(menu) => menu,
            Err(error) => {
                tracing::warn!(%error, "the video's menu wasn't made");
                return;
            }
        };
        {
            let mut state = self.videos.lock().expect("site poisoned");
            state.offered = Some((look, video, answer.qualities));
            // Kept while it's open and until its click is heard.
            state.popup = Some(menu.clone());
        }
        if let Err(error) = window.popup_menu(&menu) {
            tracing::warn!(%error, "the video's menu didn't open");
        }
    }

    /// The video's name, then each quality with its formats (one quality's formats at once).
    fn answer_menu(
        &self,
        app: &AppHandle,
        look: u64,
        video: &PageVideo,
        qualities: &[Quality],
    ) -> tauri::Result<Menu<Wry>> {
        let menu = Menu::new(app)?;
        menu.append(&MenuItem::new(
            app,
            menu_safe(&format!("Download {}", shorten(video.name(), 60))),
            false,
            None::<&str>,
        )?)?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        for (index, quality) in qualities.iter().enumerate() {
            let words = quality_text(quality);
            let items = quality
                .formats
                .iter()
                .enumerate()
                .map(|(place, format)| {
                    let kind = if format.sound {
                        format!("{} (sound only)", format.label)
                    } else {
                        format.label.clone()
                    };
                    let text = if qualities.len() == 1 {
                        format!("{kind} · {words}")
                    } else {
                        kind
                    };
                    MenuItem::with_id(
                        app,
                        format!("{}:video-pick:{look}:{index}:{place}", self.label),
                        menu_safe(&text),
                        true,
                        None::<&str>,
                    )
                })
                .collect::<tauri::Result<Vec<_>>>()?;
            if qualities.len() == 1 {
                for item in &items {
                    menu.append(item)?;
                }
                continue;
            }
            let items: Vec<&dyn IsMenuItem<Wry>> = items
                .iter()
                .map(|item| item as &dyn IsMenuItem<Wry>)
                .collect();
            menu.append(&Submenu::with_items(app, menu_safe(&words), true, &items)?)?;
        }
        Ok(menu)
    }

    /// A quality and format picked (`<look>:<quality>:<format>`): asked where, then downloaded.
    pub(super) fn video_picked(self: &Arc<Self>, window: &WebviewWindow, which: &str) {
        let mut numbers = which.split(':').map(str::parse::<usize>);
        let (Some(Ok(look)), Some(Ok(quality)), Some(Ok(format))) =
            (numbers.next(), numbers.next(), numbers.next())
        else {
            return;
        };
        let picked = {
            let state = self.videos.lock().expect("site poisoned");
            state
                .offered
                .as_ref()
                .filter(|(number, ..)| *number == look as u64)
                .and_then(|(_, video, qualities)| {
                    let quality = qualities.get(quality)?.clone();
                    let format = quality.formats.get(format)?.id;
                    Some((video.clone(), quality, format))
                })
        };
        let Some((video, quality, format)) = picked else {
            return;
        };
        let (site, window) = (self.clone(), window.clone());
        std::thread::spawn(move || {
            let url = quality.pick.url().to_owned();
            let audio = match &quality.pick {
                crate::website_downloads::video::Pick::Hls { audio, .. } => audio.clone(),
                _ => None,
            };
            let wanted = std::iter::once(url.as_str())
                .chain(audio.as_deref())
                .chain(video.addresses());
            let pick = VideoPick {
                pick: quality.pick.clone(),
                format,
                cookies: cookies(&window, wanted),
            };
            let size = quality.bytes.filter(|_| pick.plain());
            let mut request =
                site.download_request(url, Some(video.name().to_owned()), None, size, None);
            request.referer = Some(video.page.clone());
            request.video = Some(pick);
            offer(window.app_handle().clone(), site.label.clone(), request);
        });
    }
}

/// "1080p · about 120 MB".
fn quality_text(quality: &Quality) -> String {
    match &quality.size {
        Some(size) => format!("{} · {size}", quality.label),
        None => quality.label.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn video(id: u32, area: f64, playing: bool) -> serde_json::Value {
        serde_json::json!({
            "id": id,
            "title": "  Big Buck Bunny ",
            "sources": [
                { "url": "https://media.example.org/bbb.mp4", "label": "720p", "mime": "video/mp4" },
                { "url": "file:///C:/secret.mp4", "label": "", "mime": "" },
            ],
            "streams": ["https://media.example.org/bbb.m3u8", "blob:https://example.org/1"],
            "blob": null,
            "poster": null,
            "width": 1280,
            "height": 720,
            "seconds": 596.4,
            "live": false,
            "protected": false,
            "playing": playing,
            "area": area,
        })
    }

    #[test]
    fn only_web_addresses_of_a_video_are_kept() {
        let read = PageVideo::read(video(1, 10.0, false), "a1", "https://example.org/").unwrap();
        assert_eq!(read.sources.len(), 1);
        assert_eq!(read.streams, ["https://media.example.org/bbb.m3u8"]);
        assert_eq!(read.line(), "Big Buck Bunny · 720p · 9:56");
        assert!(PageVideo::read(serde_json::json!("no"), "a1", "https://example.org/").is_none());
    }

    #[test]
    fn the_playing_video_leads_then_the_largest() {
        let read = |id, area, playing| {
            PageVideo::read(video(id, area, playing), "a1", "https://example.org/").unwrap()
        };
        let mut videos = Videos::default();
        videos.report("a1", vec![read(1, 10.0, false), read(2, 90.0, false)]);
        videos.report("b2", vec![read(3, 5.0, true)]);
        let ids: Vec<u32> = videos.listed().iter().map(|video| video.id).collect();
        assert_eq!(ids, [3, 2, 1]);
        // A frame's next word replaces its last, and nothing takes it out.
        videos.report("a1", vec![read(4, 1.0, false)]);
        videos.report("b2", Vec::new());
        let ids: Vec<u32> = videos.listed().iter().map(|video| video.id).collect();
        assert_eq!(ids, [4]);
    }

    #[test]
    fn lengths_read_as_on_players() {
        assert_eq!(length_text(245.0), "4:05");
        assert_eq!(length_text(3723.0), "1:02:03");
    }
}
