//! Files saved from sites in Raygun's built-in browser.
//!
//! The browser never hands a download to another app. It asks where the file goes (Download/
//! Raygun or a picked folder) and passes the request here: on Android from its own process `:web`
//! in the package-only broadcast its reports use, on desktop from the site window's
//! `DownloadStarting`. Rust downloads it with the page's cookies, User-Agent and Referer, a few
//! at a time; stops, failures and restarts carry on where they were when the server takes
//! ranges. Finished files are moved into place (on Android through the plugin's `Storage`), under
//! a name kept apart from files already there. The list is kept in `local_meta`, shown in
//! Downloads → Files and in the download notifications; the browser follows the ones it started
//! ([`browser`]).

pub mod browser;
mod choices;
pub mod dash;
#[cfg(not(target_os = "android"))]
pub mod desktop;
pub mod fetch;
mod history;
pub mod names;
mod recording;
#[cfg(test)]
mod tests;
pub mod video;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use raygun_model::{WebsiteDownload, WebsiteDownloadState};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_specta::Event;
use tokio::sync::{Notify, watch};

use crate::catalog::now_ms;
use crate::events::WebsiteDownloadsEvent;
use crate::startup::AppDb;
use fetch::{Failure, Origin, Validator};
use video::VideoPick;

const STORE_KEY: &str = "web.downloads";
/// Downloads running at once; the rest wait.
pub(crate) const RUNNING: usize = 3;
/// Tries after the first for a download that broke off (2, 4, 8 s apart).
const RETRIES: u32 = 3;
/// Finished entries kept in the list.
const KEEP: usize = 200;
/// Progress events per download, at most this often.
const PROGRESS_EVERY: Duration = Duration::from_millis(250);
/// How the folder of a picked video's parts ends, after the download's id.
const PARTS: &str = ".video";

/// Where a finished file goes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Destination {
    /// `Download/Raygun` (the Downloads folder's `Raygun` on desktop).
    Downloads,
    /// A picked folder: its tree URI (Android) or path (desktop), and its name.
    Folder { uri: String, name: String },
}

impl Destination {
    fn shown(&self) -> String {
        match self {
            Self::Downloads if cfg!(target_os = "android") => "Download/Raygun".into(),
            Self::Downloads => "Downloads/Raygun".into(),
            Self::Folder { name, .. } => name.clone(),
        }
    }

    fn place(&self) -> crate::export::Place {
        match self {
            Self::Downloads => crate::export::Place::Downloads,
            Self::Folder { uri, name } => crate::export::Place::Folder {
                uri: uri.clone(),
                name: name.clone(),
            },
        }
    }
}

/// What the browser hands over when a page starts a download.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRequest {
    pub url: String,
    #[serde(default)]
    pub user_agent: Option<String>,
    /// The page that started it.
    #[serde(default)]
    pub referer: Option<String>,
    /// Top-level page, when a video was embedded in a different frame.
    #[serde(default)]
    pub page_url: Option<String>,
    #[serde(default)]
    pub cookies: Option<String>,
    #[serde(default)]
    pub content_disposition: Option<String>,
    /// The browser's guess at the name.
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub mime: Option<String>,
    #[serde(default)]
    pub size: Option<f64>,
    pub destination: Destination,
    /// The browser's name for it: its changes go back to the browser under it ([`browser`]).
    #[serde(default)]
    pub ticket: Option<String>,
    /// A file the browser already read for it (`blob:` and `data:` downloads on Android): see
    /// [`fetch::Origin::local_file`].
    #[serde(default)]
    pub local_file: Option<String>,
    /// A video picked on the page, in the quality and format picked ([`video`]); `name` is then
    /// its title.
    #[serde(default)]
    pub video: Option<VideoPick>,
    /// The person picked an image. Verify the downloaded format before placing it.
    #[serde(default)]
    pub image: bool,
}

impl FileRequest {
    /// The name it's saved under (before telling it apart from files already there).
    pub fn file_name(&self) -> String {
        if let Some(video) = &self.video {
            let title = self.name.as_deref().unwrap_or_default().trim();
            let title = if title.is_empty() { "Video" } else { title };
            return crate::export::names::file_name(title, &video.extension());
        }
        names::file_name(
            &self.url,
            self.content_disposition.as_deref(),
            self.name.as_deref(),
            self.mime.as_deref(),
        )
    }
}

/// One download as kept between runs.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stored {
    item: WebsiteDownload,
    origin: Origin,
    destination: Destination,
    #[serde(default)]
    validator: Validator,
    /// The finished file: its path (desktop) or content URI (Android).
    #[serde(default)]
    saved: Option<String>,
    /// Older versions only recorded creation time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    finished_at: Option<i64>,
    /// The browser's name for it, when the browser started it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ticket: Option<String>,
    /// The picked video, when it's more than its file as it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    video: Option<VideoPick>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    image: bool,
}

struct Entry {
    stored: Stored,
    /// Set while it runs.
    cancel: Option<watch::Sender<bool>>,
}

pub struct WebsiteDownloadService {
    app: AppHandle,
    /// Partial files, by download id.
    partials: PathBuf,
    client: reqwest::Client,
    entries: Mutex<Vec<Entry>>,
    choices: Mutex<choices::Choices>,
    /// Wakes the task that stores the list.
    save: Notify,
    /// Finished files are put in place one at a time, so two never take the same name.
    placing: Mutex<()>,
    /// Changes the browser hasn't heard yet.
    feed: browser::Feed,
}

impl WebsiteDownloadService {
    pub fn new(app: AppHandle, dir: PathBuf, client: reqwest::Client) -> Arc<Self> {
        Arc::new(Self {
            app,
            partials: dir,
            client,
            entries: Mutex::new(Vec::new()),
            choices: Mutex::default(),
            save: Notify::new(),
            placing: Mutex::new(()),
            feed: browser::Feed::default(),
        })
    }

    #[cfg(not(target_os = "android"))]
    pub(crate) fn player_folder(&self) -> PathBuf {
        self.partials.join(fetch::LOCAL_FILES)
    }

    fn db(&self) -> Arc<raygun_db::Db> {
        self.app.state::<AppDb>().inner().0.clone()
    }

    /// Reads the kept list (downloads left running carry on) and starts storing changes and
    /// telling the browser about its downloads.
    pub fn start(self: &Arc<Self>) {
        let feed = self.clone();
        tauri::async_runtime::spawn(async move { feed.feed().await });
        let service = self.clone();
        tauri::async_runtime::spawn(async move {
            service.read_choices().await;
            let kept: Vec<Stored> = raygun_db::local_value(&service.db(), STORE_KEY)
                .await
                .ok()
                .flatten()
                .and_then(|json| serde_json::from_str(&json).ok())
                .unwrap_or_default();
            {
                let mut entries = service.entries.lock().expect("downloads poisoned");
                let added: Vec<Entry> = std::mem::take(&mut *entries);
                *entries = kept
                    .into_iter()
                    .map(|mut stored| {
                        if stored.item.state == WebsiteDownloadState::Downloading {
                            stored.item.state = WebsiteDownloadState::Queued;
                        }
                        stored.refresh_page();
                        stored.item.bytes_per_second = None;
                        Entry {
                            stored,
                            cancel: None,
                        }
                    })
                    .collect();
                // Ones added before the list was read come first.
                for entry in added.into_iter().rev() {
                    entries.insert(0, entry);
                }
            }
            service.changed("");
            service.sweep();
            service.pump();
            let history = service.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    history.prune_missing().await;
                    tokio::time::sleep(Duration::from_secs(6 * 3600)).await;
                }
            });
            // A browser open before Raygun started hands over what it couldn't yet, and asks to
            // be told again.
            browser_platform::hello(&service.app).await;
            loop {
                service.save.notified().await;
                // Coalesces a burst of changes.
                tokio::time::sleep(Duration::from_millis(300)).await;
                service.write_choices().await;
                let snapshot: Vec<Stored> = service
                    .entries
                    .lock()
                    .expect("downloads poisoned")
                    .iter()
                    .map(|entry| entry.stored.clone())
                    .collect();
                match serde_json::to_string(&snapshot) {
                    Ok(json) => {
                        if let Err(error) =
                            raygun_db::set_local_value(&service.db(), STORE_KEY, &json).await
                        {
                            tracing::warn!(%error, "file downloads not stored");
                        }
                    }
                    Err(error) => tracing::warn!(%error, "file downloads not stored"),
                }
            }
        });
    }

    /// The downloads, newest first.
    pub fn list(&self) -> Vec<WebsiteDownload> {
        self.entries
            .lock()
            .expect("downloads poisoned")
            .iter()
            .map(|entry| entry.stored.item.clone())
            .collect()
    }

    /// A download the browser asked for; it starts when one of the running slots is free.
    pub fn add(self: &Arc<Self>, mut request: FileRequest) -> String {
        // The browser hands a request over again until it hears of it (Raygun may not have been
        // running then): one already taken stays as it is.
        if let Some(ticket) = request
            .ticket
            .as_deref()
            .filter(|ticket| !ticket.is_empty())
            && let Some((id, _)) = self.by_ticket(ticket)
        {
            self.feed.touch(&id);
            return id;
        }
        let id = uuid::Uuid::now_v7().to_string();
        let name = request.file_name();
        if let Some(video) = &request.video {
            request.mime = Some(crate::export::video::mime_of(&name).to_owned());
            // A guess until its parts say more, right for a file saved as it is.
            request.size = request.size.filter(|_| video.plain());
        }
        let site = request
            .page_url
            .as_deref()
            .or(request.referer.as_deref())
            .or(Some(request.url.as_str()))
            .and_then(|address| url::Url::parse(address).ok())
            .and_then(|address| address.host_str().map(str::to_owned));
        let item = WebsiteDownload {
            id: id.clone(),
            url: request.url.clone(),
            name,
            mime: request.mime.clone().filter(|mime| !mime.is_empty()),
            site,
            page_url: request.page_url,
            page_only: false,
            state: WebsiteDownloadState::Queued,
            done_bytes: 0.0,
            total_bytes: request.size.filter(|size| *size > 0.0),
            bytes_per_second: None,
            resumable: false,
            converting: None,
            folder: request.destination.shown(),
            shown: None,
            error: None,
            created_at: now_ms() as f64,
        };
        let mut origin = Origin {
            url: request.url,
            user_agent: request.user_agent,
            referer: request.referer,
            cookies: request.cookies,
            local_file: request.local_file,
        };
        if let Some(pick) = request.video.as_ref()
            && origin.url != "blob:raygun-player"
            && !matches!(pick.pick, video::Pick::Page { .. })
            && let Some(page) = item.page_url.as_deref().or(origin.referer.as_deref())
            && !crate::privacy::incognito(&self.app)
        {
            self.choices.lock().expect("choices poisoned").remember(
                page,
                &pick.quality,
                pick.format,
                &request.destination,
            );
        }
        let video = match request.video {
            Some(video) if video.plain() => {
                origin = video.origin(&origin);
                None
            }
            video => video,
        };
        let mut stored = Stored {
            item,
            finished_at: None,
            origin,
            destination: request.destination,
            validator: Validator::default(),
            saved: None,
            ticket: request.ticket.filter(|ticket| !ticket.is_empty()),
            video,
            image: request.image,
        };
        stored.refresh_page();
        {
            let mut entries = self.entries.lock().expect("downloads poisoned");
            entries.insert(
                0,
                Entry {
                    stored,
                    cancel: None,
                },
            );
            trim(&mut entries);
        }
        self.changed(&id);
        self.pump();
        id
    }

    /// Stops a download (or takes a waiting one out); what it had is dropped.
    pub fn cancel(&self, id: &str) {
        let cancel = self.update(id, |entry| {
            if matches!(
                entry.stored.item.state,
                WebsiteDownloadState::Queued | WebsiteDownloadState::Failed
            ) {
                entry.stored.item.state = WebsiteDownloadState::Cancelled;
                entry.stored.item.bytes_per_second = None;
            }
            entry.cancel.take()
        });
        match cancel.flatten() {
            Some(cancel) => {
                let _ = cancel.send(true);
            }
            None => {
                self.drop_partial(id);
                self.changed(id);
            }
        }
    }

    /// Starts a failed or cancelled download again (a failed one from where it was).
    pub fn retry(self: &Arc<Self>, id: &str) -> Result<(), String> {
        let found = self.update(id, |entry| {
            let item = &mut entry.stored.item;
            if matches!(
                item.state,
                WebsiteDownloadState::Failed | WebsiteDownloadState::Cancelled
            ) {
                item.state = WebsiteDownloadState::Queued;
                item.error = None;
                true
            } else {
                false
            }
        });
        match found {
            None => Err("That download isn't in the list any more".into()),
            Some(false) => Ok(()),
            Some(true) => {
                self.changed(id);
                self.pump();
                Ok(())
            }
        }
    }

    /// Takes a download off the list; `delete_file` deletes a finished one's file too.
    pub async fn remove(&self, id: &str, delete_file: bool) -> Result<(), String> {
        let removed = {
            let mut entries = self.entries.lock().expect("downloads poisoned");
            let index = entries
                .iter()
                .position(|entry| entry.stored.item.id == id)
                .ok_or("That download isn't in the list any more")?;
            entries.remove(index)
        };
        if let Some(cancel) = removed.cancel {
            let _ = cancel.send(true);
        }
        if let Some(ticket) = &removed.stored.ticket {
            self.feed.say(browser::BrowserDownload::gone(ticket));
        }
        // One that runs drops its own when it stops.
        self.drop_partial(id);
        let mut result = Ok(());
        if delete_file && let Some(saved) = removed.stored.saved.clone() {
            result = self.delete_saved(&saved).await;
            if result.is_err() {
                // Kept, so the person can try again.
                self.entries.lock().expect("downloads poisoned").insert(
                    0,
                    Entry {
                        cancel: None,
                        ..removed
                    },
                );
            }
        }
        self.changed(id);
        result
    }

    fn saved_of(&self, id: &str) -> Result<(String, Option<String>), String> {
        self.update(id, |entry| {
            entry
                .stored
                .saved
                .clone()
                .map(|saved| (saved, entry.stored.item.mime.clone()))
        })
        .flatten()
        .ok_or_else(|| "That file isn't saved yet".to_owned())
    }

    /// A finished file (its content URI on Android, path on desktop) and its type.
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub fn saved_file(&self, id: &str) -> Option<(String, Option<String>)> {
        self.saved_of(id).ok()
    }

    /// Opens a finished file in the app the system picks.
    pub fn open(&self, id: &str) -> Result<(), String> {
        let (saved, mime) = self.saved_of(id)?;
        #[cfg(target_os = "android")]
        {
            self.app
                .state::<tauri_plugin_raygun_audio::NativeAudio<tauri::Wry>>()
                .open_file(&saved, mime.as_deref().unwrap_or("*/*"))
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = mime;
            open_path(Path::new(&saved))
        }
    }

    /// Shows a finished file in its folder.
    pub fn reveal(&self, id: &str) -> Result<(), String> {
        let (saved, _) = self.saved_of(id)?;
        #[cfg(target_os = "android")]
        {
            self.app
                .state::<tauri_plugin_raygun_audio::NativeAudio<tauri::Wry>>()
                .show_file_folder(&saved)
        }
        #[cfg(not(target_os = "android"))]
        {
            crate::export::output::reveal(Path::new(&saved))
        }
    }

    async fn delete_saved(&self, saved: &str) -> Result<(), String> {
        #[cfg(target_os = "android")]
        {
            let app = self.app.clone();
            let saved = saved.to_owned();
            tauri::async_runtime::spawn_blocking(move || {
                app.state::<tauri_plugin_raygun_audio::NativeAudio<tauri::Wry>>()
                    .delete_file(&saved)
            })
            .await
            .map_err(|error| error.to_string())?
        }
        #[cfg(not(target_os = "android"))]
        {
            match tokio::fs::remove_file(saved).await {
                Ok(()) => Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(error) => Err(format!("The file couldn't be deleted: {error}")),
            }
        }
    }

    fn partial(&self, id: &str) -> PathBuf {
        self.partials.join(format!("{id}.part"))
    }

    /// Where a picked video's parts are kept until they're joined.
    fn parts(&self, id: &str) -> PathBuf {
        self.partials.join(format!("{id}{PARTS}"))
    }

    fn drop_partial(&self, id: &str) {
        let _ = std::fs::remove_file(self.partial(id));
        let _ = std::fs::remove_dir_all(self.parts(id));
    }

    /// Parts no download owns any more (the app ended while one was being removed) go.
    fn sweep(&self) {
        #[cfg(not(target_os = "android"))]
        fetch::sweep_recordings(&self.player_folder());
        let known: Vec<String> = self.list().into_iter().map(|item| item.id).collect();
        let Ok(folder) = std::fs::read_dir(&self.partials) else {
            return;
        };
        for entry in folder.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if let Some(id) = name.strip_suffix(PARTS)
                && !known.iter().any(|known| known == id)
            {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }

    /// Runs `change` on a download; `None` when it isn't in the list.
    fn update<T>(&self, id: &str, change: impl FnOnce(&mut Entry) -> T) -> Option<T> {
        self.entries
            .lock()
            .expect("downloads poisoned")
            .iter_mut()
            .find(|entry| entry.stored.item.id == id)
            .map(change)
    }

    /// Something changed that's kept: stored, and the UI told.
    fn changed(&self, id: &str) {
        self.save.notify_one();
        self.emit(id);
    }

    /// The finished downloads as a backup keeps them: what was downloaded, where it was saved
    /// (the files themselves stay where they are).
    pub fn backup(&self) -> Vec<serde_json::Value> {
        self.entries
            .lock()
            .expect("downloads poisoned")
            .iter()
            .filter(|entry| entry.stored.item.state == WebsiteDownloadState::Done)
            .filter_map(|entry| serde_json::to_value(&entry.stored).ok())
            .collect()
    }

    /// Finished downloads from a backup that aren't listed here, listed again as they were (their
    /// files are still where they were saved on the device the backup came from); how many.
    pub fn restore(&self, records: &[serde_json::Value]) -> u32 {
        let mut added = 0;
        {
            let mut entries = self.entries.lock().expect("downloads poisoned");
            for record in records {
                let Ok(mut stored) = serde_json::from_value::<Stored>(record.clone()) else {
                    continue;
                };
                stored.refresh_page();
                let known = entries
                    .iter()
                    .any(|entry| entry.stored.item.id == stored.item.id);
                if stored.item.state != WebsiteDownloadState::Done || known {
                    continue;
                }
                entries.push(Entry {
                    stored,
                    cancel: None,
                });
                added += 1;
            }
            // Newest first, as the list keeps them.
            entries.sort_by(|a, b| {
                b.stored
                    .item
                    .created_at
                    .total_cmp(&a.stored.item.created_at)
            });
        }
        if added > 0 {
            self.changed("");
        }
        added
    }

    fn emit(&self, id: &str) {
        if let Err(error) = WebsiteDownloadsEvent(id.to_owned()).emit(&self.app) {
            tracing::debug!(%error, "file downloads event not sent");
        }
        self.feed.touch(id);
    }

    /// The download a browser's ticket names, and where it stands.
    pub fn by_ticket(&self, ticket: &str) -> Option<(String, WebsiteDownloadState)> {
        self.entries
            .lock()
            .expect("downloads poisoned")
            .iter()
            .find(|entry| entry.stored.ticket.as_deref() == Some(ticket))
            .map(|entry| (entry.stored.item.id.clone(), entry.stored.item.state))
    }

    /// The browser's question about the downloads it started. Only those are touched.
    pub fn ask(self: &Arc<Self>, ask: browser::BrowserAsk) {
        match ask {
            browser::BrowserAsk::Watch { tickets } => {
                self.feed.watch();
                for ticket in tickets {
                    match self.by_ticket(&ticket) {
                        Some((id, _)) => self.feed.touch(&id),
                        None => self.feed.say(browser::BrowserDownload::gone(&ticket)),
                    }
                }
            }
            browser::BrowserAsk::Unwatch => self.feed.unwatch(),
            browser::BrowserAsk::Cancel { ticket } => {
                if let Some((id, _)) = self.by_ticket(&ticket) {
                    self.cancel(&id);
                }
            }
            browser::BrowserAsk::Clear { tickets } => {
                self.clear_tickets(&tickets);
            }
            browser::BrowserAsk::Redownload { ticket } => {
                if let Some((id, _)) = self.by_ticket(&ticket)
                    && let Err(error) = self.redownload(&id)
                {
                    tracing::info!(%error, "a browser download couldn't be repeated");
                    self.feed.touch(&id);
                }
            }
            browser::BrowserAsk::Retry { ticket } => {
                if let Some((id, _)) = self.by_ticket(&ticket)
                    && let Err(error) = self.retry(&id)
                {
                    tracing::info!(%error, "a browser download wasn't retried");
                }
            }
        }
    }

    /// Tells the browser how its downloads stand, as they change: one turn at a time, a few
    /// a second at most (progress coalesces in between). What changes while no browser hears it
    /// goes unsaid: a browser asks again when it's back.
    async fn feed(self: Arc<Self>) {
        const EVERY: Duration = Duration::from_millis(300);
        loop {
            self.feed.wake.notified().await;
            let (changed, said) = self.feed.take();
            if !self.feed.heard() {
                continue;
            }
            let views = {
                let entries = self.entries.lock().expect("downloads poisoned");
                let stored: Vec<&Stored> = entries.iter().map(|entry| &entry.stored).collect();
                browser::turn(&changed, said, &stored, raygun_net::network_mode::offline())
            };
            if !views.is_empty() {
                browser_platform::show(&self.app, views).await;
            }
            tokio::time::sleep(EVERY).await;
        }
    }

    /// Starts waiting downloads while slots are free, oldest first.
    fn pump(self: &Arc<Self>) {
        let mut started = Vec::new();
        {
            let mut entries = self.entries.lock().expect("downloads poisoned");
            let mut running = entries
                .iter()
                .filter(|entry| entry.cancel.is_some())
                .count();
            for entry in entries.iter_mut().rev() {
                if running >= RUNNING {
                    break;
                }
                if entry.stored.item.state != WebsiteDownloadState::Queued || entry.cancel.is_some()
                {
                    continue;
                }
                let (sender, receiver) = watch::channel(false);
                entry.cancel = Some(sender);
                entry.stored.item.state = WebsiteDownloadState::Downloading;
                running += 1;
                started.push((entry.stored.clone(), receiver));
            }
        }
        for (stored, receiver) in started {
            self.changed(&stored.item.id);
            let service = self.clone();
            tauri::async_runtime::spawn(async move { service.run(stored, receiver).await });
        }
    }

    async fn run(self: Arc<Self>, stored: Stored, mut cancel: watch::Receiver<bool>) {
        let id = stored.item.id.clone();
        let mut partial = self.partial(&id);
        let mut validator = stored.validator.clone();
        let mut attempt = 0;
        let outcome = loop {
            let mut progress = self.progress(&id);
            let result = match &stored.video {
                Some(video) => self
                    .fetch_video(&stored, video, &mut validator, &mut cancel, &mut progress)
                    .await
                    .map(|(path, bytes)| {
                        partial = path;
                        fetch::Fetched { bytes, mime: None }
                    }),
                None => {
                    fetch::fetch(
                        &self.client,
                        &stored.origin,
                        &partial,
                        &mut validator,
                        &mut cancel,
                        &mut progress,
                    )
                    .await
                }
            };
            // Kept as it goes, so a restart can carry on.
            let resumable = validator.ranges;
            let kept = validator.clone();
            self.update(&id, |entry| {
                entry.stored.validator = kept;
                entry.stored.item.resumable = resumable;
            });
            match result {
                // Offline Mode pauses it: it goes on from where it was once Offline Mode is off.
                Err(Failure::Transient(_) | Failure::Permanent(_))
                    if raygun_net::network_mode::offline() =>
                {
                    tokio::select! {
                        () = raygun_net::network_mode::wait_online() => {}
                        () = fetch::cancelled(&mut cancel) => break Err(Failure::Cancelled),
                    }
                }
                Err(Failure::Transient(reason)) if attempt < RETRIES => {
                    attempt += 1;
                    tracing::info!(%reason, attempt, "file download retried");
                    let wait = Duration::from_secs(2u64.pow(attempt));
                    tokio::select! {
                        () = tokio::time::sleep(wait) => {}
                        () = fetch::cancelled(&mut cancel) => break Err(Failure::Cancelled),
                    }
                }
                other => break other,
            }
        };
        let outcome = match outcome {
            Ok(fetched) => {
                let mime = stored
                    .item
                    .mime
                    .clone()
                    .or(fetched.mime)
                    .unwrap_or_else(|| "application/octet-stream".to_owned());
                let service = self.clone();
                let name = stored.item.name.clone();
                let destination = stored.destination.clone();
                let picture = stored.image;
                let recorded_mp4 = !picture
                    && stored.origin.url == "blob:raygun-player"
                    && stored.origin.local_file.is_some()
                    && name.ends_with(".mp4");
                let placed = tauri::async_runtime::spawn_blocking(move || {
                    if recorded_mp4 {
                        recording::finish(&partial)
                            .map_err(|e| format!("Couldn't finish the recording: {e}"))?;
                    }
                    let (name, mime) = if picture {
                        names::verified_image(&partial, &name)?
                    } else {
                        (name, mime)
                    };
                    service
                        .place(&partial, &name, &mime, &destination)
                        .map(|placed| (placed, mime))
                })
                .await
                .map_err(|error| error.to_string())
                .and_then(|placed| placed);
                placed.map(|(placed, mime)| (placed, fetched.bytes, mime))
            }
            Err(failure) => Err(match failure {
                Failure::Cancelled => String::new(),
                Failure::Transient(reason) | Failure::Permanent(reason) => reason,
            }),
        };
        let cancelled = *cancel.borrow();
        let done = outcome.is_ok();
        self.update(&id, |entry| {
            entry.cancel = None;
            let item = &mut entry.stored.item;
            item.bytes_per_second = None;
            item.converting = None;
            match outcome {
                Ok((placed, bytes, mime)) => {
                    item.state = WebsiteDownloadState::Done;
                    if stored.image {
                        item.mime = Some(mime);
                    }
                    item.name = placed.name;
                    item.shown = Some(placed.shown);
                    item.done_bytes = bytes as f64;
                    item.total_bytes = Some(bytes as f64);
                    entry.stored.saved = Some(placed.saved);
                    entry.stored.finished_at = Some(now_ms());
                }
                Err(_) if cancelled => {
                    item.state = WebsiteDownloadState::Cancelled;
                    item.done_bytes = 0.0;
                }
                Err(reason) => {
                    item.state = WebsiteDownloadState::Failed;
                    item.error = Some(reason);
                }
            }
        });
        if cancelled {
            self.drop_partial(&id);
        } else if done && stored.video.is_some() {
            let _ = std::fs::remove_dir_all(self.parts(&id));
        }
        self.changed(&id);
        self.pump();
    }

    /// Fetches a picked video and makes it the file asked for; its path and size.
    async fn fetch_video(
        self: &Arc<Self>,
        stored: &Stored,
        video: &VideoPick,
        validator: &mut Validator,
        cancel: &mut watch::Receiver<bool>,
        progress: &mut (dyn FnMut(u64, Option<u64>) + Send),
    ) -> Result<(PathBuf, u64), Failure> {
        use crate::export::{convert::pipeline, video as exports};

        let id = stored.item.id.clone();
        let dir = self.parts(&id);
        let file = match &video.pick {
            video::Pick::Page { url } => {
                let service = self
                    .app
                    .try_state::<Arc<crate::ytdlp::YtDlpService>>()
                    .ok_or_else(|| {
                        Failure::Permanent("The page downloader isn't available".into())
                    })?;
                let stop = Arc::new(Notify::new());
                let report = Mutex::new(self.progress(&id));
                let download =
                    service.fetch_page_video(url, &dir, stop.clone(), move |done, total| {
                        report.lock().expect("progress poisoned")(done, total);
                    });
                tokio::pin!(download);
                tokio::select! {
                    biased;
                    () = fetch::cancelled(cancel) => {
                        stop.notify_one();
                        let _ = download.await;
                        return Err(Failure::Cancelled);
                    }
                    result = &mut download => result.map_err(Failure::Permanent)?,
                }
            }
            _ => {
                video::fetch(
                    &self.client,
                    video,
                    &stored.origin,
                    &dir,
                    validator,
                    cancel,
                    progress,
                )
                .await?
            }
        };
        let kbps = exports::mp3_kbps(&self.app).await;
        // A stream is always made into a file.
        let target = video
            .format
            .target(kbps)
            .unwrap_or(crate::export::remux::Target::Mp4);
        self.converting(&id, Some(0.0));
        let title = Path::new(&stored.item.name)
            .file_stem()
            .map(|stem| stem.to_string_lossy().into_owned())
            .unwrap_or_default();
        let request = pipeline::Request {
            source: pipeline::Source {
                info: exports::remux_info(dir.clone(), file.clone()).await,
                dir: dir.clone(),
                file,
            },
            target,
            subtitles: Vec::new(),
            title,
            work: dir.join("made"),
        };
        let stop = Arc::new(AtomicBool::new(false));
        let shown = {
            let (service, id) = (self.clone(), id.clone());
            let last = Mutex::new(Instant::now());
            Arc::new(move |part: f64| {
                let mut last = last.lock().expect("progress poisoned");
                if last.elapsed() >= PROGRESS_EVERY {
                    *last = Instant::now();
                    service.converting(&id, Some(part));
                }
            })
        };
        let made = pipeline::convert(&self.app, &request, stop.clone(), shown);
        tokio::pin!(made);
        let made = tokio::select! {
            made = &mut made => made,
            () = fetch::cancelled(cancel) => {
                // Told to stop, it ends its converter and its files before it answers.
                stop.store(true, Ordering::SeqCst);
                let _ = made.await;
                return Err(Failure::Cancelled);
            }
        };
        self.converting(&id, None);
        let made = made.map_err(|reason| {
            tracing::warn!(%reason, "a site's video wasn't converted");
            Failure::Permanent(format!("The video couldn't be made into a file: {reason}"))
        })?;
        let bytes = tokio::fs::metadata(&made.path)
            .await
            .map(|meta| meta.len())
            .map_err(|error| Failure::Permanent(format!("The file couldn't be read: {error}")))?;
        Ok((made.path, bytes))
    }

    fn converting(&self, id: &str, part: Option<f64>) {
        self.update(id, |entry| {
            entry.stored.item.converting = part.map(|part| part.clamp(0.0, 1.0));
            entry.stored.item.bytes_per_second = None;
        });
        self.emit(id);
    }

    /// Finds out what a video on a page can be saved as.
    pub async fn inspect(&self, ask: &video::VideoAsk) -> video::VideoAnswer {
        let preferred = crate::settings::load(&self.db())
            .await
            .map(|settings| settings.video_player.preferred_resolution)
            .unwrap_or_default();
        let mut answer = video::inspect(&self.client, ask, preferred).await;
        let kbps = crate::export::video::mp3_kbps(&self.app).await;
        let previous = self.last_choice(ask.page_url.as_deref().unwrap_or(&ask.page));
        answer.customize(previous, kbps);
        answer
    }

    /// The progress callback for one run: the entry's bytes and speed, sent at most 4× a second.
    fn progress(self: &Arc<Self>, id: &str) -> impl FnMut(u64, Option<u64>) + Send + use<> {
        let service = self.clone();
        let id = id.to_owned();
        let mut last_sent = Instant::now() - PROGRESS_EVERY;
        let mut sample: Option<(Instant, u64)> = None;
        move |done, total| {
            let now = Instant::now();
            let speed = match sample {
                Some((at, bytes)) if now.duration_since(at) >= Duration::from_secs(1) => {
                    sample = Some((now, done));
                    let seconds = now.duration_since(at).as_secs_f64();
                    Some(Some(done.saturating_sub(bytes) as f64 / seconds))
                }
                Some(_) => None,
                None => {
                    sample = Some((now, done));
                    None
                }
            };
            service.update(&id, |entry| {
                let item = &mut entry.stored.item;
                item.done_bytes = done as f64;
                if let Some(total) = total {
                    item.total_bytes = Some(total as f64);
                }
                if let Some(speed) = speed {
                    item.bytes_per_second = speed;
                }
            });
            if now.duration_since(last_sent) >= PROGRESS_EVERY {
                last_sent = now;
                service.emit(&id);
            }
        }
    }

    /// Moves a finished file into its place. Blocking.
    fn place(
        &self,
        partial: &Path,
        name: &str,
        mime: &str,
        destination: &Destination,
    ) -> Result<Placed, String> {
        let _one = self.placing.lock().expect("placing poisoned");
        let place = destination.place();
        #[cfg(target_os = "android")]
        {
            let outputs = self
                .app
                .state::<Arc<crate::export::ExportService>>()
                .outputs()
                .clone();
            let mut output = outputs.create_new(&place, name, mime)?;
            let name = output.name.clone();
            let copied = std::fs::File::open(partial)
                .and_then(|mut source| std::io::copy(&mut source, &mut output.file));
            let saved = outputs.finish(output, copied.is_ok());
            copied.map_err(|error| format!("The file couldn't be saved: {error}"))?;
            let saved = saved?;
            let _ = std::fs::remove_file(partial);
            Ok(Placed {
                name,
                shown: saved.shown,
                saved: saved.uri.unwrap_or_default(),
            })
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = mime;
            let dir = self
                .app
                .state::<Arc<crate::export::ExportService>>()
                .outputs()
                .folder(&place);
            let path = move_into(partial, &dir, name)
                .map_err(|error| format!("The file couldn't be saved: {error}"))?;
            Ok(Placed {
                name: path
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_else(|| name.to_owned()),
                shown: path.to_string_lossy().into_owned(),
                saved: path.to_string_lossy().into_owned(),
            })
        }
    }
}

/// Where a finished file went.
struct Placed {
    name: String,
    shown: String,
    saved: String,
}

/// Keeps the newest finished entries; running and waiting ones always stay.
fn trim(entries: &mut Vec<Entry>) {
    let mut finished = 0;
    entries.retain(|entry| {
        let ended = matches!(
            entry.stored.item.state,
            WebsiteDownloadState::Done
                | WebsiteDownloadState::Cancelled
                | WebsiteDownloadState::Failed
        );
        if ended {
            finished += 1;
        }
        !ended || finished <= KEEP
    });
}

/// Moves `partial` into `dir` as `name`, or `name (1)`… when that's taken. Blocking.
#[cfg_attr(target_os = "android", allow(dead_code))]
pub fn move_into(partial: &Path, dir: &Path, name: &str) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    // Checking for a free name and then renaming can overwrite a file created in between.
    // A hard link publishes the finished bytes in one step on the same volume. When the
    // destination cannot link, reserve it exclusively before copying across volumes.
    for candidate in names::save_names(name) {
        let path = dir.join(candidate);
        match std::fs::hard_link(partial, &path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => {
                let mut source = std::fs::File::open(partial)?;
                let mut target = match std::fs::File::create_new(&path) {
                    Ok(file) => file,
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(error) => return Err(error),
                };
                if let Err(error) = std::io::copy(&mut source, &mut target) {
                    drop(target);
                    let _ = std::fs::remove_file(&path);
                    return Err(error);
                }
            }
        }
        let _ = std::fs::remove_file(partial);
        return Ok(path);
    }
    Err(std::io::ErrorKind::AlreadyExists.into())
}

/// Opens a file in its default app. The path is one argument, no shell.
#[cfg(not(target_os = "android"))]
fn open_path(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Err("The file isn't there any more".into());
    }
    #[cfg(windows)]
    let program = "explorer";
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(not(any(windows, target_os = "macos")))]
    let program = "xdg-open";
    std::process::Command::new(program)
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("The file didn't open: {error}"))
}

/// Takes a download from the browser: Android's from its broadcast (`{"download": …}` reports),
/// desktop's from its window.
pub fn take_request(app: &AppHandle, request: serde_json::Value) {
    let ticket = request["ticket"].as_str().map(str::to_owned);
    let name = request["name"].as_str().unwrap_or_default().to_owned();
    match serde_json::from_value(request) {
        Ok(request) => accept(app, request),
        Err(error) => {
            tracing::warn!(%error, "unreadable download request");
            if let Some(ticket) = ticket {
                refuse(app, &ticket, &name, "This download couldn't start");
            }
        }
    }
}

/// Starts a download the person chose a place for.
pub fn accept(app: &AppHandle, request: FileRequest) {
    if !fetchable(&request.url) && request.local_file.is_none() {
        tracing::info!("download of an address Raygun can't fetch skipped");
        if let Some(ticket) = &request.ticket {
            refuse(
                app,
                ticket,
                &request.file_name(),
                "This download can't be saved from here",
            );
        }
        return;
    }
    match app.try_state::<Arc<WebsiteDownloadService>>() {
        Some(service) => {
            let id = service.add(request);
            tracing::info!(%id, "a browser download was taken");
        }
        None => tracing::warn!("a browser download came before its service"),
    }
}

/// The browser's question about the downloads it started (`{"downloadAsk": …}` reports).
pub fn take_ask(app: &AppHandle, ask: serde_json::Value) {
    match serde_json::from_value::<browser::BrowserAsk>(ask) {
        Ok(ask) => {
            if let Some(service) = app.try_state::<Arc<WebsiteDownloadService>>() {
                service.ask(ask);
            }
        }
        Err(error) => tracing::warn!(%error, "unreadable download question"),
    }
}

/// The browser's question about a video that was pressed (`{"videoAsk": …}` reports); the
/// answer goes back as `{"video": …}`.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn take_video_ask(app: &AppHandle, ask: serde_json::Value) {
    let ask = match serde_json::from_value::<video::VideoAsk>(ask) {
        Ok(ask) => ask,
        Err(error) => {
            tracing::warn!(%error, "unreadable question about a video");
            return;
        }
    };
    let Some(service) = app.try_state::<Arc<WebsiteDownloadService>>() else {
        return;
    };
    let (service, app) = (service.inner().clone(), app.clone());
    tauri::async_runtime::spawn(async move {
        let answer = service.inspect(&ask).await;
        tracing::info!(
            qualities = answer.qualities.len(),
            error = answer.error.as_deref().unwrap_or_default(),
            "a site's video was looked at"
        );
        browser_platform::answer(&app, &answer).await;
    });
}

/// Addresses Raygun downloads itself.
fn fetchable(url: &str) -> bool {
    url.starts_with("https://") || url.starts_with("http://") || url.starts_with("data:")
}

/// Tells the browser a request it handed over didn't start.
fn refuse(app: &AppHandle, ticket: &str, name: &str, reason: &str) {
    if let Some(service) = app.try_state::<Arc<WebsiteDownloadService>>() {
        service
            .feed
            .say(browser::BrowserDownload::refused(ticket, name, reason));
    }
}

/// Where the browser hears about its downloads.
#[cfg(target_os = "android")]
mod browser_platform {
    use tauri::{AppHandle, Manager};

    use super::browser::BrowserDownload;

    /// In a package-only broadcast to the browser's process (through the plugin), which shows
    /// the ones it started while it's open.
    pub async fn show(app: &AppHandle, downloads: Vec<BrowserDownload>) {
        let value = serde_json::json!({ "downloads": downloads });
        let app = app.clone();
        let sent = tauri::async_runtime::spawn_blocking(move || {
            app.state::<tauri_plugin_raygun_audio::NativeAudio<tauri::Wry>>()
                .website_downloads(&value)
        })
        .await;
        if let Ok(Err(error)) = sent {
            tracing::debug!(%error, "the browser wasn't told about its downloads");
        }
    }

    /// What a video the person pressed can be saved as.
    pub async fn answer(app: &AppHandle, answer: &super::video::VideoAnswer) {
        let value = serde_json::json!({ "video": answer });
        let app = app.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            app.state::<tauri_plugin_raygun_audio::NativeAudio<tauri::Wry>>()
                .website_downloads(&value)
        })
        .await;
    }

    /// Raygun is running: a browser that handed over downloads before sends them again and asks
    /// to be told how they go.
    pub async fn hello(app: &AppHandle) {
        let value = serde_json::json!({ "hello": true });
        let app = app.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            app.state::<tauri_plugin_raygun_audio::NativeAudio<tauri::Wry>>()
                .website_downloads(&value)
        })
        .await;
    }
}

#[cfg(not(target_os = "android"))]
mod browser_platform {
    use tauri::AppHandle;

    use super::browser::BrowserDownload;

    /// In the Downloads menu of the window that started each one. Menus change on the main
    /// thread, which this waits for.
    pub async fn show(app: &AppHandle, downloads: Vec<BrowserDownload>) {
        let app = app.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            crate::websites::show_downloads(&app, &downloads);
        })
        .await;
    }

    /// Desktop windows ask in place (`websites::desktop`).
    pub async fn answer(_app: &AppHandle, _answer: &super::video::VideoAnswer) {}

    /// Desktop windows are Raygun's own: nothing to tell.
    pub async fn hello(_app: &AppHandle) {}
}

// ---- Commands ----

/// Files saved from websites, newest first.
#[tauri::command]
#[specta::specta]
pub fn website_downloads(
    service: tauri::State<'_, Arc<WebsiteDownloadService>>,
) -> Vec<WebsiteDownload> {
    service.list()
}

/// Clears the selected finished entries only. Never removes the saved files.
#[tauri::command]
#[specta::specta]
pub fn website_download_clear(
    service: tauri::State<'_, Arc<WebsiteDownloadService>>,
    ids: Vec<String>,
) -> u32 {
    service.clear_ids(&ids)
}

/// Makes a new copy without changing the previous saved file.
#[tauri::command]
#[specta::specta]
pub fn website_download_redownload(
    service: tauri::State<'_, Arc<WebsiteDownloadService>>,
    id: String,
) -> Result<String, String> {
    service.inner().redownload(&id)
}

/// Returns to the source page in the built-in browser.
#[tauri::command]
#[specta::specta]
pub async fn website_download_page(
    websites: tauri::State<'_, Arc<crate::websites::WebsiteService>>,
    service: tauri::State<'_, Arc<WebsiteDownloadService>>,
    id: String,
) -> Result<(), String> {
    let page = service
        .update(&id, |entry| entry.stored.item.page_url.clone())
        .flatten()
        .ok_or("This download has no original page")?;
    websites
        .inner()
        .open_page(&format!("{}downloads", crate::websites::PAGE_PREFIX), &page)
        .await
}

/// Stops a file download.
#[tauri::command]
#[specta::specta]
pub fn website_download_cancel(service: tauri::State<'_, Arc<WebsiteDownloadService>>, id: String) {
    service.cancel(&id);
}

/// Starts a failed or cancelled file download again.
#[tauri::command]
#[specta::specta]
pub fn website_download_retry(
    service: tauri::State<'_, Arc<WebsiteDownloadService>>,
    id: String,
) -> Result<(), String> {
    service.inner().retry(&id)
}

/// Takes a file download off the list; `delete_file` deletes its file too.
#[tauri::command]
#[specta::specta]
pub async fn website_download_remove(
    service: tauri::State<'_, Arc<WebsiteDownloadService>>,
    id: String,
    delete_file: bool,
) -> Result<(), String> {
    service.remove(&id, delete_file).await
}

/// Opens a downloaded file.
#[tauri::command]
#[specta::specta]
pub fn website_download_open(
    service: tauri::State<'_, Arc<WebsiteDownloadService>>,
    id: String,
) -> Result<(), String> {
    service.open(&id)
}

/// Shows a downloaded file in its folder.
#[tauri::command]
#[specta::specta]
pub fn website_download_reveal(
    service: tauri::State<'_, Arc<WebsiteDownloadService>>,
    id: String,
) -> Result<(), String> {
    service.reveal(&id)
}
