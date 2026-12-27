//! User-approved, frame-specific file transfers from a site's video element.
//! The browser is untrusted. It supplies only ordered bytes for an existing
//! request. Its messages cannot pick a path, a filename, or start a recording.
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::time::{Duration, Instant};

use base64::Engine;
use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{Manager, WebviewWindow};

use super::{PageVideo, Site, VideoPick, WebsiteDownloadService};
use crate::website_downloads::{
    self, desktop,
    video::{Format, Pick},
};

const MAX_FILE: u64 = 8 * 1024 * 1024 * 1024;
const MAX_PIECE: usize = 36 * 1024;
const MAX_PULLED: usize = 192 * 1024;
const IDLE: Duration = Duration::from_secs(25);
const CHANGED: &str = "The player changed. Play the video again and choose Download.";
const FAILED: &str = "The player couldn't supply a video. Start playback and try again.";
const SLOW: &str = "The player stopped responding. Keep this page open and try again.";
const STORAGE: &str = "The file couldn't be written. Check available space and try again.";
const LIMIT: &str = "This player save reached the 8 GB limit. Try a shorter clip.";

pub(super) struct Active {
    pub(super) title: String,
    pub(super) recording: bool,
    frame: String,
    page: String,
    token: String,
    sender: SyncSender<Piece>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Piece {
    Part { offset: u64, data: String },
    End { size: u64 },
    Ready,
    Ping,
    Error { reason: String },
}

fn why(reason: &str) -> &'static str {
    match reason {
        "changed" => CHANGED,
        "seek" => "The player couldn't restart. Try recording from the current position.",
        "play" => "Press Play on the page before recording.",
        "protected" => "This video is protected and can't be saved.",
        "slow" => SLOW,
        "empty" => "There was no video to save. Start playback and try again.",
        "unavailable" => "This browser can't record that player. Try a direct file or stream.",
        _ => FAILED,
    }
}

fn command(window: &WebviewWindow, frame: &str, token: &str, action: &str, mut details: Value) {
    details["type"] = json!("playerCommand");
    details["frame"] = json!(frame);
    details["token"] = json!(token);
    details["action"] = json!(action);
    if action == "begin" {
        details["pull"] = json!(true);
    }
    #[cfg(windows)]
    super::super::ports::send(window, details);
    #[cfg(not(windows))]
    let _ = (window, details);
}

fn error_dialog(window: &WebviewWindow, reason: &str, image: bool) {
    let reason = if image {
        match reason {
            CHANGED => "The image changed. Choose it again on the page.",
            LIMIT => "This image exceeds the 8 GB file limit.",
            STORAGE => STORAGE,
            _ => "The page couldn't supply that image. Reload the page and try again.",
        }
    } else {
        reason
    };
    rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Info)
        .set_title(if image { "Save image" } else { "Save video" })
        .set_description(reason)
        .set_parent(window)
        .show();
}

/// WebView2 sends top-level web messages through the window library's IPC
/// handler too. Read the next piece directly, so the library never processes
/// movie data as commands. No page text is interpolated into the script.
fn read_piece(window: &WebviewWindow, token: &str) -> Result<Option<Piece>, &'static str> {
    const READ: &str = "window[Symbol.for('raygun.player.read')]?.()";
    let (send, receive) = mpsc::sync_channel(1);
    window
        .eval_with_callback(READ, move |text| {
            let _ = send.try_send(text);
        })
        .map_err(|_| CHANGED)?;
    let value = receive.recv_timeout(IDLE).map_err(|_| SLOW)?;
    if value == "null" {
        return Ok(None);
    }
    if value.len() > MAX_PULLED * 2 {
        return Err(FAILED);
    }
    let piece: Value = serde_json::from_str(&value).map_err(|_| FAILED)?;
    if piece["token"] != token {
        return Err(CHANGED);
    }
    serde_json::from_value(piece).map(Some).map_err(|_| FAILED)
}

/// Wait on a frame's channel or read the one outstanding piece from the main
/// document. Back off between recorder events, waking immediately for Discard.
fn read_next(
    input: &Receiver<Piece>,
    read: impl Fn() -> Result<Option<Piece>, &'static str>,
) -> Result<Piece, &'static str> {
    let since = Instant::now();
    let mut wait = Duration::ZERO;
    loop {
        match input.recv_timeout(wait) {
            Ok(piece) => return Ok(piece),
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err(CHANGED),
            Err(mpsc::RecvTimeoutError::Timeout) if since.elapsed() >= IDLE => return Err(SLOW),
            Err(_) => {}
        }
        if let Some(piece) = read()? {
            return Ok(piece);
        }
        wait = Duration::from_millis((wait.as_millis() as u64 * 2 + 1).min(80));
    }
}

/// The file is held in the app's cache until a matching End arrives. Discard,
/// navigation, an interrupted pipe or a malformed chunk all drop the partial.
struct Incoming {
    path: PathBuf,
    file: Option<File>,
    bytes: u64,
    expected: Option<u64>,
    piece_limit: usize,
    extension: String,
    committed: bool,
}

impl Drop for Incoming {
    fn drop(&mut self) {
        drop(self.file.take());
        if !self.committed {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

impl Incoming {
    fn create(dir: &Path, expected: Option<u64>, extension: &str) -> Result<Self, &'static str> {
        if expected.is_some_and(|n| n > MAX_FILE) {
            return Err(LIMIT);
        }
        if expected == Some(0) {
            return Err(FAILED);
        }
        std::fs::create_dir_all(dir).map_err(|_| STORAGE)?;
        let path = dir
            .join(uuid::Uuid::new_v4().to_string())
            .with_extension(website_downloads::fetch::INCOMING);
        let file = File::create_new(&path).map_err(|_| STORAGE)?;
        Ok(Self {
            path,
            file: Some(file),
            bytes: 0,
            expected,
            piece_limit: MAX_PIECE,
            extension: extension.to_owned(),
            committed: false,
        })
    }

    fn append(&mut self, offset: u64, data: &str) -> Result<(), &'static str> {
        if offset != self.bytes || data.is_empty() || data.len() > self.piece_limit / 3 * 4 {
            return Err(FAILED);
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|_| FAILED)?;
        let next = self.bytes + bytes.len() as u64;
        if next > MAX_FILE {
            return Err(LIMIT);
        }
        if self.expected.is_some_and(|size| next > size) {
            return Err(FAILED);
        }
        if offset == 0 && self.extension != "image" {
            let valid = match self.extension.as_str() {
                "webm" | "mkv" => bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
                "mp4" | "mov" | "m4v" => {
                    matches!(bytes.get(4..8), Some(b"ftyp" | b"moov" | b"mdat"))
                }
                "ogv" => bytes.starts_with(b"OggS"),
                "ts" => bytes.first() == Some(&0x47),
                _ => false,
            };
            if !valid {
                return Err(FAILED);
            }
        }
        self.file
            .as_mut()
            .ok_or(STORAGE)?
            .write_all(&bytes)
            .map_err(|_| STORAGE)?;
        self.bytes = next;
        Ok(())
    }

    fn receive(
        &mut self,
        input: Receiver<Piece>,
        ack: impl Fn(u64),
        read: impl Fn() -> Result<Option<Piece>, &'static str>,
    ) -> Result<(), &'static str> {
        let mut moved = Instant::now();
        let mut pull = false;
        loop {
            let piece = if pull {
                read_next(&input, &read)?
            } else {
                input.recv_timeout(IDLE).map_err(|_| SLOW)?
            };
            match piece {
                Piece::Ready if !pull && self.bytes == 0 => {
                    pull = true;
                    self.piece_limit = MAX_PULLED;
                }
                Piece::Ready => return Err(FAILED),
                Piece::Part { offset, data } => {
                    self.append(offset, &data)?;
                    moved = Instant::now();
                    ack(self.bytes);
                }
                Piece::End { size } => {
                    if size < 16 || size != self.bytes || self.expected.is_some_and(|n| n != size) {
                        return Err(FAILED);
                    }
                    self.file
                        .take()
                        .ok_or(STORAGE)?
                        .flush()
                        .map_err(|_| STORAGE)?;
                    let finished = self.path.with_extension("");
                    std::fs::rename(&self.path, &finished).map_err(|_| STORAGE)?;
                    self.path = finished;
                    return Ok(());
                }
                Piece::Error { reason } => return Err(why(&reason)),
                Piece::Ping if moved.elapsed() > Duration::from_secs(10 * 60) => return Err(SLOW),
                Piece::Ping => {}
            }
        }
    }
}

impl Site {
    pub(in crate::websites::desktop) fn record_picked(
        self: &Arc<Self>,
        window: &WebviewWindow,
        which: &str,
    ) {
        let Some(look) = which.parse::<u64>().ok() else {
            return;
        };
        if let Some(video) = self.offered_video(look) {
            let (site, window) = (self.clone(), window.clone());
            std::thread::spawn(move || site.record_dialog(&window, look, video, false));
        }
    }

    pub(super) fn record_dialog(
        self: &Arc<Self>,
        window: &WebviewWindow,
        look: u64,
        video: PageVideo,
        fallback: bool,
    ) {
        use rfd::{MessageButtons as Buttons, MessageDialogResult as Answer};
        if video.protected || video.record.is_empty() {
            return;
        }
        let lead = if fallback {
            "No direct download is available. "
        } else {
            ""
        };
        let description = format!(
            "{lead}Record “{}” in real time as {}?\n\nOnly this player's video and audio are saved. Keep the page open. Recording ends with the clip, or choose Stop and save in the Recording menu.",
            super::shorten(video.name(), 80),
            if video.record == "mp4" { "MP4" } else { "WebM" }
        );
        let start = "Record from start";
        let here = "Record from here";
        let buttons = if video.live {
            Buttons::OkCancelCustom(here.into(), "Cancel".into())
        } else {
            Buttons::YesNoCancelCustom(start.into(), here.into(), "Cancel".into())
        };
        let answer = rfd::MessageDialog::new()
            .set_title("Record playback")
            .set_description(description)
            .set_buttons(buttons)
            .set_parent(window)
            .show();
        let mode = match answer {
            Answer::Custom(name) if name == start && !video.live => "start",
            Answer::Custom(name) if name == here => "here",
            _ => return,
        };
        let pick = VideoPick {
            pick: Pick::File {
                url: "blob:raygun-player".into(),
                extension: video.record.clone(),
            },
            quality: "Recorded playback".into(),
            format: Format::Original,
            cookies: Default::default(),
        };
        self.begin_player(window, look, &video, mode, pick);
    }

    pub(super) fn offer_image(
        self: &Arc<Self>,
        window: &WebviewWindow,
        look: u64,
        image: &PageVideo,
    ) {
        let url = match image.sources.first() {
            Some(source) => source.url.clone(),
            None if image.inline => "blob:raygun-image".into(),
            None => return,
        };
        let mut request = self.download_request(
            url,
            Some(image.name().to_owned()),
            (!image.image_type.is_empty()).then(|| image.image_type.clone()),
            image.blob_size.map(|n| n as f64),
            None,
        );
        request.page_url = window
            .url()
            .ok()
            .map(String::from)
            .or_else(|| request.referer.clone());
        request.referer = Some(image.page.clone());
        request.image = true;
        if image.sources.is_empty() {
            self.transfer(window, look, image, "image", request, "image");
        } else {
            desktop::offer(window.app_handle().clone(), self.label.clone(), request);
        }
    }

    pub(super) fn begin_player(
        self: &Arc<Self>,
        window: &WebviewWindow,
        look: u64,
        video: &PageVideo,
        mode: &str,
        pick: VideoPick,
    ) {
        let Pick::File { url, extension } = &pick.pick else {
            return;
        };
        let extension = extension.clone();
        let expected = if mode == "file" {
            video.blob_size
        } else {
            None
        };
        let mut request = self.download_request(
            url.clone(),
            Some(video.name().to_owned()),
            None,
            expected.map(|n| n as f64),
            None,
        );
        request.page_url = window
            .url()
            .ok()
            .map(String::from)
            .or_else(|| request.referer.clone());
        request.referer = Some(video.page.clone());
        request.video = Some(pick);
        self.transfer(window, look, video, mode, request, &extension);
    }

    fn transfer(
        self: &Arc<Self>,
        window: &WebviewWindow,
        look: u64,
        video: &PageVideo,
        mode: &str,
        mut request: website_downloads::FileRequest,
        extension: &str,
    ) {
        let expected = request.size.map(|size| size as u64);
        let Some(destination) = desktop::destination(window.app_handle(), &self.label, &request)
        else {
            return;
        };
        request.destination = destination;
        let Some(service) = window.try_state::<Arc<WebsiteDownloadService>>() else {
            return;
        };
        let folder = service.player_folder();
        let mut file = match Incoming::create(&folder, expected, extension) {
            Ok(file) => file,
            Err(reason) => return error_dialog(window, reason, video.image),
        };
        let token = uuid::Uuid::new_v4().to_string();
        let frame = video.frame.clone();
        let (sender, input) = mpsc::sync_channel(3);
        {
            let mut state = self.videos.lock().expect("site poisoned");
            if state.looks != look || state.player.is_some() {
                return;
            }
            state.player = Some(Active {
                title: video.name().to_owned(),
                recording: matches!(mode, "start" | "here"),
                token: token.clone(),
                page: video.page.clone(),
                frame: frame.clone(),
                sender,
            });
            state.offered = None;
        }
        self.refresh_player(window);
        command(
            window,
            &frame,
            &token,
            "begin",
            json!({"id":video.id, "version":video.version, "mode":mode}),
        );
        let result = file.receive(
            input,
            |bytes| {
                command(window, &frame, &token, "ack", json!({"offset":bytes}));
            },
            || read_piece(window, &token),
        );
        {
            let mut state = self.videos.lock().expect("site poisoned");
            if !state.player.as_ref().is_some_and(|p| p.token == token) {
                return;
            }
            state.player = None;
        }
        self.refresh_player(window);
        if let Err(reason) = result {
            command(window, &frame, &token, "cancel", json!({}));
            return error_dialog(window, reason, video.image);
        }
        request.size = Some(file.bytes as f64);
        request.local_file = Some(file.path.to_string_lossy().into_owned());
        website_downloads::accept(window.app_handle(), request);
        file.committed = true;
    }

    fn refresh_player(self: &Arc<Self>, window: &WebviewWindow) {
        let (site, shown) = (self.clone(), window.clone());
        let _ = window.run_on_main_thread(move || {
            let mut state = site.videos.lock().expect("site poisoned");
            site.show_videos(&shown, &mut state);
        });
    }

    pub(in crate::websites::desktop) fn stop_player(
        self: &Arc<Self>,
        window: &WebviewWindow,
        save: bool,
    ) {
        let chosen = {
            let mut state = self.videos.lock().expect("site poisoned");
            let Some(active) = &state.player else {
                return;
            };
            let chosen = (active.frame.clone(), active.token.clone());
            if !save {
                state.player = None;
            }
            chosen
        };
        command(
            window,
            &chosen.0,
            &chosen.1,
            if save { "save" } else { "cancel" },
            json!({}),
        );
        if !save {
            self.refresh_player(window);
        }
    }

    pub(in crate::websites::desktop) fn close_player(&self, window: &WebviewWindow) {
        let active = self.videos.lock().expect("site poisoned").player.take();
        if let Some(active) = active {
            command(window, &active.frame, &active.token, "cancel", json!({}));
        }
        #[cfg(windows)]
        super::super::ports::clear(&self.label);
    }

    pub(super) fn player_message(&self, source: &str, message: &serde_json::Map<String, Value>) {
        let state = self.videos.lock().expect("site poisoned");
        let Some(active) = &state.player else {
            return;
        };
        let field = |key| message.get(key).and_then(Value::as_str);
        if field("token") != Some(&active.token)
            || field("frame") != Some(&active.frame)
            || source.split('#').next() != active.page.split('#').next()
        {
            return;
        }
        if let Ok(piece) = serde_json::from_value::<Piece>(Value::Object(message.clone())) {
            // An untrusted sender cannot queue a whole movie in browser-process memory.
            let _ = active.sender.try_send(piece);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part(bytes: &[u8], offset: u64) -> Piece {
        Piece::Part {
            offset,
            data: base64::engine::general_purpose::STANDARD.encode(bytes),
        }
    }

    #[test]
    fn player_copy_is_ordered_acknowledged_and_exact() {
        let dir = tempfile::tempdir().unwrap();
        let bytes = b"\0\0\0 ftypisom0123456789";
        let mut file = Incoming::create(dir.path(), Some(bytes.len() as u64), "mp4").unwrap();
        let (out, input) = mpsc::sync_channel(3);
        out.send(part(&bytes[..12], 0)).unwrap();
        out.send(part(&bytes[12..], 12)).unwrap();
        out.send(Piece::End {
            size: bytes.len() as u64,
        })
        .unwrap();
        let acks = std::cell::RefCell::new(Vec::new());
        file.receive(input, |n| acks.borrow_mut().push(n), || unreachable!())
            .unwrap();
        assert_eq!(*acks.borrow(), [12, bytes.len() as u64]);
        assert_eq!(std::fs::read(&file.path).unwrap(), bytes);
        file.committed = true;
        let path = file.path.clone();
        drop(file);
        assert_eq!(std::fs::read(path).unwrap(), bytes);
    }

    #[test]
    fn bad_or_interrupted_player_transfers_leave_no_file() {
        let dir = tempfile::tempdir().unwrap();
        let first = b"\0\0\0 ftypisom0123456789";
        for second in [
            part(first, 0),
            part(first, first.len() as u64),
            Piece::End { size: 123 },
            Piece::End {
                size: first.len() as u64,
            },
            Piece::Error {
                reason: "protected".into(),
            },
            Piece::Ping,
        ] {
            let mut file = Incoming::create(dir.path(), Some(30), "mp4").unwrap();
            let (out, input) = mpsc::sync_channel(2);
            out.send(part(first, 0)).unwrap();
            out.send(second).unwrap();
            drop(out);
            assert!(file.receive(input, |_| {}, || unreachable!()).is_err());
            let path = file.path.clone();
            drop(file);
            assert!(!path.exists());
        }
        assert!(Incoming::create(dir.path(), Some(MAX_FILE + 1), "mp4").is_err());
        let mut file = Incoming::create(dir.path(), None, "webm").unwrap();
        assert!(file.append(0, "SGVsbG8=").is_err());
        assert!(file.append(0, "!!").is_err());
        assert!(file.append(0, &"f".repeat(MAX_PIECE * 2)).is_err());
    }
}

#[cfg(all(test, windows))]
#[path = "webview_test.rs"]
mod webview_test;
