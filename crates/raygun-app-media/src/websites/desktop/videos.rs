//! "Download video" in a site window: choosing Download video from the right-click menu
//! or the bar's Videos menu asks Raygun what the video can be saved as. A menu then
//! lists the qualities with their formats, and the pick goes on to the usual question about where
//! a download is saved. Pages describe their videos through WebView2's web messages, frames'
//! included, so this is Windows only.
#![cfg_attr(not(windows), allow(dead_code))]

mod player;

use std::collections::BTreeMap;
use std::sync::Arc;

use base64::Engine;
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
    bytes: Option<u64>,
}

/// A video as its page describes it (`page_videos.js`); Raygun looks at its addresses itself.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(super) struct PageVideo {
    id: u32,
    version: u32,
    title: String,
    record: String,
    image: bool,
    inline: bool,
    image_type: String,
    blob: Option<String>,
    blob_type: Option<String>,
    blob_size: Option<u64>,
    tracks: Vec<Source>,
    sources: Vec<Source>,
    streams: Vec<String>,
    width: u32,
    height: u32,
    seconds: Option<f64>,
    live: bool,
    protected: bool,
    playing: bool,
    preview: String,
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
    pictures: Vec<(String, Vec<PageVideo>)>,
    /// Frames with a video that has no address until it's played.
    waiting: Vec<String>,
    menu: Option<Submenu<Wry>>,
    /// The right-click target, pending an explicit "Download video" choice.
    context: Option<PageVideo>,
    /// The video last looked at with what it can be saved as, and its menu, kept for the pick.
    offered: Option<(u64, PageVideo, Vec<Quality>)>,
    popup: Option<Menu<Wry>>,
    /// Counts the looks, so a menu's pick finds the video it was made for.
    looks: u64,
    player: Option<player::Active>,
}

impl Videos {
    pub(super) fn saving_media(&self) -> bool {
        self.player.is_some()
    }

    fn reset_menu(&mut self, context: Option<PageVideo>) -> u64 {
        self.looks += 1;
        self.context = context;
        self.offered = None;
        self.looks
    }

    fn take_context(&mut self, look: u64) -> Option<PageVideo> {
        if self.looks != look {
            return None;
        }
        self.context.take()
    }
}

fn web_address(address: &str) -> bool {
    address.len() <= MAX_ADDRESS
        && (address.starts_with("https://") || address.starts_with("http://"))
        && Url::parse(address).is_ok_and(|url| {
            url.has_host() && url.username().is_empty() && url.password().is_none()
        })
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
        if video.protected || video.preview.len() != 48 * 27 * 4 {
            video.preview.clear();
        }
        video.sources.retain(|source| web_address(&source.url));
        video.sources.truncate(8);
        if video.tracks.len() > 2 || video.tracks.iter().any(|track| !web_address(&track.url)) {
            video.tracks.clear();
        }
        if video.protected || !matches!(video.record.as_str(), "mp4" | "webm") {
            video.record.clear();
        }
        video.blob = video.blob.filter(|url| {
            !video.protected
                && url.len() <= MAX_ADDRESS
                && url.starts_with("blob:")
                && video.blob_size.is_some_and(|bytes| bytes > 0)
        });
        if video.image {
            if video.sources.is_empty() && !video.inline {
                return None;
            }
            video.record.clear();
            video.blob = None;
            if !video.image_type.starts_with("image/")
                || video.image_type.len() > 32
                || !video
                    .image_type
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"/+-".contains(&b))
            {
                video.image_type.clear();
            }
        }
        video.streams.retain(|address| web_address(address));
        video.streams.truncate(8);
        video.title = video.title.trim().chars().take(200).collect();
        video.seconds = video
            .seconds
            .filter(|seconds| seconds.is_finite() && *seconds > 0.0);
        frame.clone_into(&mut video.frame);
        page.clone_into(&mut video.page);
        Some(video)
    }

    fn icon(&self) -> Option<tauri::image::Image<'static>> {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(&self.preview)
            .ok()?;
        if bytes.len() != 48 * 27 * 3 {
            return None;
        }
        let rgba = bytes
            .as_chunks::<3>()
            .0
            .iter()
            .flat_map(|&[r, g, b]| [r, g, b, 255])
            .collect();
        Some(tauri::image::Image::new_owned(rgba, 48, 27))
    }

    fn name(&self) -> &str {
        if self.title.is_empty() {
            if self.image { "Image" } else { "Video" }
        } else {
            &self.title
        }
    }

    /// Its line in the Videos menu: "Big Buck Bunny · 720p · 9:56".
    fn line(&self) -> String {
        if self.image {
            let kind = if self.image_type == "image/gif" {
                "GIF · "
            } else {
                ""
            };
            let title = shorten(self.name(), 56);
            return if self.width > 0 && self.height > 0 {
                format!("{kind}{title} · {}×{}", self.width, self.height)
            } else {
                format!("{kind}{title}")
            };
        }
        let height = self.height.min(self.width);
        let mut parts = Vec::new();
        if self.playing {
            parts.push("Playing".into());
        }
        parts.push(shorten(self.name(), 60));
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

    /// Only WebView2's own document URL is eligible for page extraction.
    /// Never let page scripts supply an arbitrary address to a local program.
    fn page_link(&self) -> Option<String> {
        if self.protected || self.live || self.image || !web_address(&self.page) {
            return None;
        }
        crate::ytdlp::video_page(&self.page)
    }

    fn addresses(&self) -> impl Iterator<Item = &str> {
        self.sources
            .iter()
            .map(|source| source.url.as_str())
            .chain(self.streams.iter().map(String::as_str))
            .chain(self.tracks.iter().map(|track| track.url.as_str()))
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

    fn images(&self) -> Vec<&PageVideo> {
        let mut seen = std::collections::HashSet::new();
        self.pictures
            .iter()
            .rev()
            .flat_map(|(_, images)| images)
            .filter(|item| {
                item.sources
                    .first()
                    .is_none_or(|s| seen.insert(s.url.as_str()))
            })
            .take(24)
            .collect()
    }

    fn report(&mut self, frame: &str, videos: Vec<PageVideo>) {
        Self::update(&mut self.frames, frame, videos);
    }

    fn update(frames: &mut Vec<(String, Vec<PageVideo>)>, frame: &str, items: Vec<PageVideo>) {
        frames.retain(|(known, _)| known != frame);
        if !items.is_empty() {
            frames.push((frame.to_owned(), items));
        }
        if frames.len() > MAX_FRAMES {
            frames.remove(0);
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
        if kind == Some("playerFile") {
            self.player_message(source, message);
            return true;
        }
        if !matches!(kind, Some("videos" | "videoMenu" | "images" | "imageMenu")) {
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
        let image = matches!(kind, Some("images" | "imageMenu"));
        if matches!(kind, Some("videoMenu" | "imageMenu")) {
            if let Some(video) = message
                .get("video")
                .and_then(|video| PageVideo::read(video.clone(), &frame, page))
                && image == video.image
            {
                if image {
                    self.look_at_video(window, video);
                } else if self.video_menu_enabled() && !video.protected {
                    self.offer_video_context(window, video);
                }
            }
            return true;
        }
        let videos = message
            .get(if image { "images" } else { "videos" })
            .and_then(serde_json::Value::as_array)
            .map(|list| {
                list.iter()
                    .take(if image { 24 } else { MAX_VIDEOS })
                    .filter_map(|video| PageVideo::read(video.clone(), &frame, page))
                    .filter(|video| video.image == image)
                    .collect()
            })
            .unwrap_or_default();
        let mut state = self.videos.lock().expect("site poisoned");
        if image {
            Videos::update(&mut state.pictures, &frame, videos);
            self.show_videos(window, &mut state);
            return true;
        }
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
        self.close_player(window);
        let mut state = self.videos.lock().expect("site poisoned");
        state.reset_menu(None);
        state.popup = None;
        if state.frames.is_empty()
            && state.waiting.is_empty()
            && state.pictures.is_empty()
            && state.menu.is_none()
        {
            return;
        }
        state.frames.clear();
        state.pictures.clear();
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
        let images = state.images();
        if listed.is_empty() && images.is_empty() && !waits && state.player.is_none() {
            return;
        }
        let made = self.videos_menu(
            window.app_handle(),
            &listed,
            &images,
            waits,
            state.player.as_ref(),
        );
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
        images: &[&PageVideo],
        waits: bool,
        player: Option<&player::Active>,
    ) -> tauri::Result<Submenu<Wry>> {
        let title = match player {
            Some(active) if active.recording => "● Recording",
            Some(_) => "Saving file…",
            None if !images.is_empty() && list.is_empty() && !waits => "Images and GIFs",
            None if !images.is_empty() => "Videos and images",
            None => "Videos",
        };
        let menu = Submenu::with_id(app, format!("{}:videos", self.label), title, true)?;
        if let Some(active) = player {
            menu.append(&MenuItem::new(
                app,
                menu_safe(&shorten(&active.title, 60)),
                false,
                None::<&str>,
            )?)?;
            if active.recording {
                menu.append(&MenuItem::with_id(
                    app,
                    format!("{}:player-save", self.label),
                    "Stop and save",
                    true,
                    None::<&str>,
                )?)?;
            }
            menu.append(&MenuItem::with_id(
                app,
                format!("{}:player-discard", self.label),
                if active.recording {
                    "Discard recording"
                } else {
                    "Cancel save"
                },
                true,
                None::<&str>,
            )?)?;
            return Ok(menu);
        }
        let add = |target: &Submenu<Wry>, video: &PageVideo| -> tauri::Result<()> {
            let id = format!("{}:video:{}:{}", self.label, video.frame, video.id);
            let label = menu_safe(&format!("{} · Download…", video.line()));
            if let Some(icon) = video.icon() {
                target.append(&tauri::menu::IconMenuItem::with_id(
                    app,
                    id,
                    label,
                    true,
                    Some(icon),
                    None::<&str>,
                )?)
            } else {
                target.append(&MenuItem::with_id(app, id, label, true, None::<&str>)?)
            }
        };
        for video in list {
            add(&menu, video)?;
        }
        if !images.is_empty() {
            if list.is_empty() && !waits {
                for image in images {
                    add(&menu, image)?;
                }
            } else {
                let pictures =
                    Submenu::new(app, format!("Images and GIFs ({})", images.len()), true)?;
                for image in images {
                    add(&pictures, image)?;
                }
                menu.append(&PredefinedMenuItem::separator(app)?)?;
                menu.append(&pictures)?;
            }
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

    /// Don't inspect the player, start network requests or ask about capture on right-click.
    fn offer_video_context(self: &Arc<Self>, window: &WebviewWindow, video: PageVideo) {
        let look = {
            let mut state = self.videos.lock().expect("site poisoned");
            if state.saving_media() {
                return;
            }
            state.reset_menu(Some(video))
        };
        // Let the WebView2 message callback return before showing the modal native menu.
        let (site, window) = (self.clone(), window.clone());
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = site.video_context_menu(&window, look) {
                tracing::warn!(%error, "the video's context menu didn't open");
            }
        });
    }

    fn video_context_menu(&self, window: &WebviewWindow, look: u64) -> tauri::Result<()> {
        let app = window.app_handle();
        let menu = Menu::new(app)?;
        menu.append(&MenuItem::with_id(
            app,
            format!("{}:video-context:{look}", self.label),
            "Download video…",
            true,
            None::<&str>,
        )?)?;
        menu.append(&MenuItem::new(
            app,
            "Shift + right-click for the site's menu",
            false,
            None::<&str>,
        )?)?;
        {
            let mut state = self.videos.lock().expect("site poisoned");
            if !self.video_menu_enabled() || state.looks != look {
                return Ok(());
            }
            state.popup = Some(menu.clone());
        }
        window.popup_menu(&menu)
    }

    pub(super) fn video_context_chosen(self: &Arc<Self>, window: &WebviewWindow, which: &str) {
        let Ok(look) = which.parse() else {
            return;
        };
        let video = self
            .videos
            .lock()
            .expect("site poisoned")
            .take_context(look);
        if self.video_menu_enabled()
            && let Some(video) = video
        {
            self.look_at_video(window, video);
        }
    }

    /// A video picked from the Videos menu (`<frame>:<id>`).
    pub(super) fn video_chosen(self: &Arc<Self>, window: &WebviewWindow, which: &str) {
        let video = {
            let state = self.videos.lock().expect("site poisoned");
            state
                .frames
                .iter()
                .chain(&state.pictures)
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
            if state.player.is_some() {
                return;
            }
            state.reset_menu(None)
        };
        if video.image {
            let (site, window) = (self.clone(), window.clone());
            std::thread::spawn(move || site.offer_image(&window, look, &video));
            return;
        }
        let _ = window.set_title("Looking at the video…");
        let (site, window) = (self.clone(), window.clone());
        std::thread::spawn(move || {
            let sent = if video.protected || video.blob.is_some() {
                BTreeMap::new()
            } else {
                cookies(&window, video.addresses())
            };
            let address = |url: &str, label: &str, mime: &str| Address {
                url: url.to_owned(),
                label: label.to_owned(),
                mime: mime.to_owned(),
                bytes: None,
                cookies: host_of(url).and_then(|host| sent.get(&host).cloned()),
            };
            let ask = VideoAsk {
                ticket: String::new(),
                page: video.page.clone(),
                page_url: Some(site.url.lock().expect("site poisoned").to_string()),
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
                tracks: video
                    .tracks
                    .iter()
                    .map(|track| Address {
                        bytes: track.bytes,
                        ..address(&track.url, "", &track.mime)
                    })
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
            let answer = if let Some(url) = &video.blob {
                let quality = crate::website_downloads::video::player_file(
                    url,
                    video.blob_type.as_deref().unwrap_or_default(),
                    video.blob_size.unwrap_or_default(),
                    video.width,
                    video.height,
                );
                let mut answer = VideoAnswer {
                    qualities: vec![quality],
                    seconds: video.seconds,
                    ..VideoAnswer::default()
                };
                answer.customize(
                    ask.page_url
                        .as_deref()
                        .and_then(|page| service.last_choice(page)),
                    0,
                );
                answer
            } else {
                tauri::async_runtime::block_on(service.inspect(&ask))
            };
            site.show_title(&window);
            // Another video was asked about since.
            if site.videos.lock().expect("site poisoned").looks != look {
                return;
            }
            site.show_answer(&window, look, video, answer);
        });
    }

    fn show_answer(
        self: &Arc<Self>,
        window: &WebviewWindow,
        look: u64,
        mut video: PageVideo,
        answer: VideoAnswer,
    ) {
        if answer.record_blocked {
            video.protected = true;
            video.record.clear();
        }
        if let Some(error) = &answer.error
            && video.page_link().is_none()
        {
            if !video.record.is_empty() {
                self.record_dialog(window, look, video, true);
                return;
            }
            rfd::MessageDialog::new()
                .set_level(rfd::MessageLevel::Info)
                .set_title("Download video")
                .set_description(error)
                .set_buttons(rfd::MessageButtons::Ok)
                .set_parent(window)
                .show();
            return;
        }
        let menu = match self.answer_menu(window.app_handle(), look, &video, &answer) {
            Ok(menu) => menu,
            Err(error) => {
                tracing::warn!(%error, "the video's menu wasn't made");
                return;
            }
        };
        {
            let mut state = self.videos.lock().expect("site poisoned");
            if state.looks != look {
                return;
            }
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
        answer: &VideoAnswer,
    ) -> tauri::Result<Menu<Wry>> {
        let qualities = &answer.qualities;
        let menu = Menu::new(app)?;
        menu.append(&MenuItem::new(
            app,
            menu_safe(&format!("Download {}", shorten(video.name(), 60))),
            false,
            None::<&str>,
        )?)?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        if let Some(last) = answer.last_format
            && let Some(quality) = qualities.get(answer.chosen)
            && let Some((place, format)) = quality
                .formats
                .iter()
                .enumerate()
                .find(|(_, f)| f.id == last)
        {
            let label = format!(
                "Last used · {} · {}{}",
                quality.label,
                format.label,
                if format.sound { " (audio only)" } else { "" }
            );
            menu.append(&MenuItem::with_id(
                app,
                format!("{}:video-pick:{look}:{}:{place}", self.label, answer.chosen),
                menu_safe(&label),
                true,
                None::<&str>,
            )?)?;
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        }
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
                    let text = if qualities.len() == 1 && !format.sound {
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
        let page = video.page_link();
        let youtube = page
            .as_deref()
            .is_some_and(|url| crate::ytdlp::parse_link(url).is_some());
        let record = !video.protected && !video.record.is_empty();
        if !qualities.is_empty() && (page.is_some() || record) {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        }
        if youtube {
            menu.append(&MenuItem::with_id(
                app,
                format!("{}:video-page:{look}", self.label),
                "Download from YouTube…",
                true,
                None::<&str>,
            )?)?;
        }
        if record {
            menu.append(&MenuItem::with_id(
                app,
                format!("{}:video-record:{look}", self.label),
                "Record playback…",
                true,
                None::<&str>,
            )?)?;
        }
        if !youtube && page.is_some() {
            menu.append(&MenuItem::with_id(
                app,
                format!("{}:video-page:{look}", self.label),
                "Find video by page link…",
                true,
                None::<&str>,
            )?)?;
        }
        Ok(menu)
    }

    /// The folder prompt shows the actual link before the user starts the job.
    /// Keep this in the normal website queue for progress, redownload and history.
    pub(super) fn page_picked(self: &Arc<Self>, window: &WebviewWindow, which: &str) {
        let Ok(look) = which.parse::<u64>() else {
            return;
        };
        let Some(video) = self.offered_video(look) else {
            return;
        };
        let Some(url) = video.page_link() else {
            return;
        };
        let mut request =
            self.download_request(url.clone(), Some(video.name().to_owned()), None, None, None);
        request.page_url = window
            .url()
            .ok()
            .map(String::from)
            .or_else(|| request.referer.clone());
        request.referer = Some(video.page);
        request.user_agent = None;
        request.video = Some(VideoPick {
            pick: crate::website_downloads::video::Pick::Page { url },
            format: crate::website_downloads::video::Format::Mp4,
            quality: "From page link".into(),
            cookies: BTreeMap::new(),
        });
        offer(window.app_handle().clone(), self.label.clone(), request);
    }

    fn offered_video(&self, look: u64) -> Option<PageVideo> {
        let state = self.videos.lock().expect("site poisoned");
        let (_, video, _) = state.offered.as_ref().filter(|(id, _, _)| *id == look)?;
        let current = state
            .frames
            .iter()
            .find(|(frame, _)| frame == &video.frame)
            .and_then(|(_, videos)| videos.iter().find(|v| v.id == video.id));
        if current.is_some_and(|latest| latest.version != video.version || latest.protected) {
            return None;
        }
        Some(video.clone())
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
            if video.blob.as_ref() == Some(&url) {
                let pick = VideoPick {
                    pick: quality.pick,
                    quality: quality.label,
                    format,
                    cookies: BTreeMap::new(),
                };
                site.begin_player(&window, look as u64, &video, "file", pick);
                return;
            }
            let audio = match &quality.pick {
                crate::website_downloads::video::Pick::Hls { audio, .. } => audio.clone(),
                crate::website_downloads::video::Pick::Tracks { audio, .. } => Some(audio.clone()),
                _ => None,
            };
            let wanted = std::iter::once(url.as_str())
                .chain(audio.as_deref())
                .chain(video.addresses());
            let pick = VideoPick {
                pick: quality.pick.clone(),
                quality: quality.label.clone(),
                format,
                cookies: cookies(&window, wanted),
            };
            let size = quality.bytes.filter(|_| pick.plain());
            let mut request =
                site.download_request(url, Some(video.name().to_owned()), None, size, None);
            request.page_url = window
                .url()
                .ok()
                .map(String::from)
                .or_else(|| request.referer.clone());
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

    #[test]
    fn right_click_requires_a_fresh_single_use_menu_choice() {
        let mut state = Videos::default();
        let target = |id| PageVideo {
            id,
            ..PageVideo::default()
        };
        let first = state.reset_menu(Some(target(1)));
        let second = state.reset_menu(Some(target(2)));
        assert!(state.offered.is_none());
        assert!(state.take_context(first).is_none());
        assert_eq!(state.take_context(second).unwrap().id, 2);
        assert!(state.take_context(second).is_none());
        let third = state.reset_menu(Some(target(3)));
        state.reset_menu(None);
        assert!(state.take_context(third).is_none());
    }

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
        assert!(videos.listed()[0].line().starts_with("Playing · "));
        videos.report("a1", (4..=20).map(|id| read(id, 200.0, false)).collect());
        assert_eq!(videos.listed()[0].id, 3);
        // A frame's next word replaces its last, and nothing takes it out.
        videos.report("a1", vec![read(4, 1.0, false)]);
        videos.report("b2", Vec::new());
        let ids: Vec<u32> = videos.listed().iter().map(|video| video.id).collect();
        assert_eq!(ids, [4]);
    }

    #[test]
    fn a_short_uses_the_canonical_video_link_only_for_a_youtube_document() {
        let mut item = PageVideo::read(
            video(1, 2.0, true),
            "a1",
            "https://www.youtube.com/shorts/TestClip_01?feature=share",
        )
        .unwrap();
        assert_eq!(
            item.page_link().as_deref(),
            Some("https://www.youtube.com/watch?v=TestClip_01")
        );
        item.protected = true;
        assert!(item.page_link().is_none());
        item.protected = false;
        item.page = "https://media.example/watch?clip=3".into();
        assert_eq!(
            item.page_link().as_deref(),
            Some("https://media.example/watch?clip=3")
        );
        for url in [
            "https://www.youtube.com/playlist?list=PL1abcdefghijkl",
            "https://www.youtube.com/shorts/too-short",
            "https://name@youtube.com/watch?v=TestClip_01",
        ] {
            item.page = url.to_owned();
            assert!(item.page_link().is_none(), "{url}");
        }
    }

    #[test]
    fn lengths_read_as_on_players() {
        assert_eq!(length_text(245.0), "4:05");
        assert_eq!(length_text(3723.0), "1:02:03");
    }
}
