//! Domain types shared between the Rust core and the TypeScript UI.
//!
//! Every type here derives `specta::Type`, so it is exported to
//! `packages/bindings` and stays identical on both sides of the boundary.

use serde::{Deserialize, Serialize};
use specta::Type;

mod answers;
mod dictionary;
mod video_effects;
mod years;

pub use answers::*;
pub use dictionary::*;
pub use video_effects::*;
pub use years::year_range_label;

/// Build and runtime facts about the running app.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    /// Operating system, as reported by `std::env::consts::OS` (e.g. `android`, `windows`).
    pub platform: String,
    pub arch: String,
    pub debug: bool,
}

/// How this copy of Raygun was installed (M46.47), which decides how it updates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum InstallKind {
    /// The portable exe: updates are a download from the release page.
    Portable,
    /// Installed with the setup exe (NSIS): the new setup runs over it.
    Setup,
    /// Installed with the MSI: the new MSI runs over it.
    Msi,
    /// Android: the new APK, through Android's installer.
    Android,
    /// A Linux AppImage: the new AppImage takes the place of this one's file, then starts.
    AppImage,
    /// Anything else (Linux packages, macOS, a development build): the release page.
    Other,
}

/// Where an update stands (M46.47).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum UpdateState {
    Idle,
    Checking,
    Downloading,
    /// The installer is open (or about to take over).
    Installing,
    /// Android needs "Install unknown apps" for Raygun first; its settings page was opened.
    NeedsPermission,
    Failed,
}

/// Raygun's newest release next to this copy's version (M46.47), from GitHub.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdate {
    pub current: String,
    /// The newest release's version, once checked.
    pub latest: Option<String>,
    /// The newest release is newer than this copy.
    pub available: bool,
    /// The release's notes (Markdown).
    pub notes: Option<String>,
    /// The release's page.
    pub page_url: String,
    pub repo_url: String,
    pub install_kind: InstallKind,
    /// The release file this copy updates itself from; `None` means the page is the way.
    pub asset_name: Option<String>,
    pub asset_size: Option<f64>,
    /// Unix ms of the last check.
    pub checked_at: Option<f64>,
    pub state: UpdateState,
    /// 0 to 1 while downloading.
    pub progress: Option<f64>,
    pub message: Option<String>,
    /// An automatic check found this release and Raygun offers it: neither skipped nor put off
    /// ("Later") within the last day.
    pub prompt: bool,
    /// The newest release was skipped on this device: it isn't offered again (a newer one is).
    pub skipped: bool,
}

/// One version's release notes (Markdown), bundled from `docs/releases` or read from GitHub.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseNotes {
    pub version: String,
    pub notes: String,
}

/// How the data folder was chosen (ARCHITECTURE §3).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum StorageMode {
    /// Next to the executable (desktop default).
    Portable,
    /// OS app-data folder, chosen because the app's own folder wasn't writable.
    Installed,
    /// App sandbox on Android/iOS.
    Mobile,
    /// Set explicitly through `RAYGUN_HOME`.
    Override,
}

/// Where Raygun keeps its data on this device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    pub mode: StorageMode,
    pub root: String,
    pub logs: String,
    pub webview: String,
}

/// Color theme. `System` follows the OS light/dark preference.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Theme {
    #[default]
    System,
    Light,
    Dark,
    /// Pure black background for OLED screens.
    Amoled,
}

/// User settings. Stored one row per field so devices can sync them field by field.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub theme: Theme,
    /// UI language as a BCP 47 tag, e.g. `en` or `pt-BR`.
    pub language: String,
    /// Hours between automatic manga library updates; 0 turns them off (M28).
    pub manga_update_hours: u32,
    /// How novels are set (M31).
    pub novel_reader: NovelReaderPrefs,
    /// Shows NSFW (18+) extensions and content; off by default (M35). Music isn't covered since
    /// M46.36: that's `explicit_music`.
    pub show_nsfw: bool,
    /// Shows songs marked explicit and music sources rated 18+ (M46.36); on by default.
    pub explicit_music: bool,
    /// Sources, extensions and repositories marked 18+ or not 18+ over their own rating.
    pub content_overrides: ContentOverrides,
    /// The colour of buttons, tabs and highlights (M42.1).
    pub accent: Accent,
    /// The screen the app opens on.
    pub start_screen: StartScreen,
    /// Navigation bar labels: on every tab, or on the selected one only.
    pub nav_labels: NavLabels,
    /// Titles over covers (compact, as in Mihon) or under them (comfortable).
    pub cover_style: CoverStyle,
    /// The unread count on library covers.
    pub unread_badges: bool,
    /// The downloaded count on library covers.
    pub download_badges: bool,
    /// Videos pick up where they were left.
    pub resume_videos: bool,
    /// Share of a video, in percent, after which it counts as watched.
    pub watched_percent: u32,
    /// Seconds a double tap or the skip buttons jump in the video player.
    pub seek_seconds: u32,
    /// Subtitles turn on by themselves when a video has them in the subtitle language. Read only
    /// while `VideoPlayerPrefs::subtitle_mode` is unset (on: always, off: for other languages).
    pub auto_subtitles: bool,
    /// Subtitles' language as a BCP 47 tag; empty follows the device's languages, then the
    /// app's (the player knows the device's).
    pub subtitle_language: String,
    /// The next episode plays by itself at the end of one (M44).
    pub autoplay_next: bool,
    /// Seconds before the end the next-episode prompt shows; 0 shows it at the end only (M44).
    pub next_prompt_seconds: u32,
    /// The video player's controls, gestures, tracks and tools (M45).
    pub video_player: VideoPlayerPrefs,
    /// How the manga, novel and video libraries look (M46).
    pub library_display: LibraryDisplayPrefs,
    /// Where downloads and pages are saved outside the app (M46.1).
    pub save: SavePrefs,
    /// Image cache limits and refreshing (M46.2).
    pub cache: CachePrefs,
    /// The built-in browser and its blocker (M46.3).
    pub websites: WebsitePrefs,
    /// How tabs, library tabs and the Home, Browse and More screens are arranged (M46.5).
    pub layout: LayoutPrefs,
    /// The accent when `accent` is `Custom`: `#rrggbb` (M46.7).
    pub accent_color: String,
    /// Covers in library and browse grids, in percent more (or less) than the screen's own size
    /// (M46.48): as many as fit across at that size.
    pub cover_size: i32,
    /// How manga pages fit the reader (M46.7).
    pub manga_reader: MangaReaderPrefs,
    /// How the full music player is laid out (M46.7).
    pub player_view: PlayerViewPrefs,
    /// How scrollbars look everywhere (M46.7).
    pub scrollbars: ScrollbarStyle,
    /// How much buttons, panels and sheets move (M46.7).
    pub motion: MotionLevel,
    /// Each kind of song table's sort, view and columns (M46.8).
    pub track_tables: TrackTablePrefs,
    /// Sizes of the panels the user resizes (M46.8).
    pub panels: PanelPrefs,
    /// The user's own colours over the theme's (M46.8).
    pub colors: CustomColors,
    /// Sources and providers (`<extension>/<provider>`) the user turned off (M46.8).
    pub disabled_sources: Vec<String>,
    /// Loading a source's next page while scrolling (M46.8).
    pub auto_load: AutoLoadPrefs,
    /// Who draws the desktop window's top edge (M46.9).
    pub window_frame: WindowFrame,
    /// Interface size in percent of the size the screen gives (M46.48): 50 to 200. The desktop
    /// app zooms its window; phones scale their text, spacing and icons.
    pub zoom: u32,
    /// Text size in percent more or less than the screen's own ([`TEXT_SIZES`]), over the
    /// interface size: text alone grows or shrinks, boxes and icons stay.
    #[serde(default)]
    pub text_size: i32,
    /// The device's own fonts for the interface and the book reader (device-only).
    #[serde(default)]
    pub fonts: FontPrefs,
    /// Charts and song tags (M46.9).
    pub discovery: DiscoveryPrefs,
    /// Captions for podcasts and audiobooks heard by AI (M46.32).
    pub transcription: TranscriptionPrefs,
    /// How books are read aloud: the device's voices or downloaded ones, and their pitch.
    pub read_aloud: ReadAloudPrefs,
    /// What's remembered of listening (M46.41).
    pub privacy: PrivacyPrefs,
    /// Which news posts a notification (releases, library updates, Raygun's own update).
    pub notifications: NotificationPrefs,
    /// Artists and things not to show on Home and in recommendations.
    pub hidden: HiddenPrefs,
    /// How long lyrics stay kept (M46.46).
    pub lyrics_cache: LyricsCachePrefs,
    /// Translations under lyrics (M46.48).
    pub lyrics_translation: LyricsTranslationPrefs,
    /// The readers' AI layers: pages upscaled, lines restored, text translated (v1.3.0).
    #[serde(default)]
    pub reader_ai: ReaderAiPrefs,
    /// How video titles show in Search, sources, the Videos library and Continue watching, and
    /// their muted previews.
    #[serde(default)]
    pub video_cards: VideoCardPrefs,
    /// Word lookups in the book reader.
    #[serde(default)]
    pub dictionary: DictionaryPrefs,
    /// Answers to questions and calculations in Search.
    #[serde(default)]
    pub answers: AnswersPrefs,
    /// Importing songs: the reader for screenshots, the Spotify app for long playlists.
    #[serde(default)]
    pub import: ImportPrefs,
    /// Sources that didn't answer lately go to the end of Browse and Search (M46.9).
    pub failing_sources_last: bool,
    /// The Browse tab opened without one in the address: a `LAYOUT_BROWSE_TABS` id, Browse all
    /// (`discover`) by default; a hidden choice falls back to the first shown tab.
    #[serde(default = "browse_start_tab")]
    pub browse_start_tab: String,
    /// Search's own switches: the "No 18+" pill and each kind's Filters; all off by default.
    pub search_filter: SearchFilterPrefs,
    /// Sources whose search fails or finds nothing are looked through instead: their listings
    /// are matched against the query (on, 20 matches, 5 pages by default).
    pub search_listings: SearchListingsPrefs,
    /// Sources that meet a browser check offer to open their site so it can be passed by hand
    /// (experimental, off by default; `raygun_ext_host::browser_check`).
    pub manual_browser_checks: bool,
    /// Mihon extensions that can't be converted may be fetched as their APKs, checked against
    /// their store, to run as their own code (off by default, explained first; this device only).
    #[serde(default)]
    pub run_source_code: bool,
    /// The User-Agent sources send when they don't name one (M46.11); empty for Raygun's default.
    pub user_agent: String,
    /// The equalizer, effects, normalization and crossfade for every song (M46.12).
    pub sound: SoundPrefs,
    /// Music keeps playing when a video, a trailer or read-aloud starts (M46.16); off pauses it.
    pub keep_music_playing: bool,
    /// Opening Raygun shows what played last, paused where it was (M46.16).
    pub resume_on_start: bool,
    /// Raygun looks for a newer version of itself at start and once a day, and offers it (this
    /// device only); off, only About's Check for updates looks.
    #[serde(default = "check_updates")]
    pub check_updates: bool,
    /// Downloads keep going while battery saver is on; off, they wait for it to end.
    pub downloads_in_battery_saver: bool,
    /// How many downloads the desktop bar's Downloads popover lists, latest first (5 to 100).
    pub downloads_popover: u32,
    /// How good songs sound against the data they use, streaming and downloading.
    pub audio_quality: AudioQualityPrefs,
    /// Offline Mode and Data Saver (this device only).
    #[serde(default)]
    pub network: NetworkPrefs,
    /// What the desktop sidebar shows and in what order (M46.29).
    pub rail: RailPrefs,
    /// Torrent links playing in the video player (this device only).
    #[serde(default)]
    pub torrents: TorrentPrefs,
    /// YouTube's videos and songs: parts skipped with SponsorBlock, the audio track that plays.
    #[serde(default)]
    pub youtube: YouTubePrefs,
    /// Smart Chips turned off (`ChipPrefs`); what's installed is this device's own.
    #[serde(default)]
    pub chips: ChipPrefs,
}

/// A Smart Chip: an optional feature installed like an extension, from the catalogue
/// (`raygun_app_base::chips`), then turned on.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, Type,
)]
#[serde(rename_all = "camelCase")]
pub enum ChipId {
    /// Recommended songs mixed into a shuffled list (the shuffle button's third state).
    SmartShuffle,
    /// The video player's frames between frames (`PictureEffects::smooth_motion`).
    SmoothMotion,
    /// Subtitle and audio tracks compared across sources (`VideoPlayerPrefs::smart_subtitles`).
    SmartSubtitles,
}

impl ChipId {
    pub const ALL: [ChipId; 3] = [Self::SmartShuffle, Self::SmoothMotion, Self::SmartSubtitles];

    /// Its id in the catalogue and its folder's name.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SmartShuffle => "smart-shuffle",
            Self::SmoothMotion => "smooth-motion",
            Self::SmartSubtitles => "smart-subtitles",
        }
    }

    pub fn parse(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|chip| chip.as_str() == id)
    }
}

/// Smart Chips' switches (synced): an installed chip is on unless it's listed here.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct ChipPrefs {
    pub off: Vec<ChipId>,
}

impl ChipPrefs {
    /// Each chip once, in a fixed order.
    pub fn normalized(mut self) -> Self {
        self.off.sort();
        self.off.dedup();
        self
    }

    pub fn is_on(&self, chip: ChipId) -> bool {
        !self.off.contains(&chip)
    }

    pub fn with(mut self, chip: ChipId, on: bool) -> Self {
        self.off.retain(|off| *off != chip);
        if !on {
            self.off.push(chip);
        }
        self.normalized()
    }
}

/// Where a chip's download is.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ChipProgress {
    Idle,
    Downloading { received: f64, total: f64 },
    Failed { message: String },
}

/// A Smart Chip as Settings and the Smart Chips sheet list it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChipInfo {
    pub id: ChipId,
    pub name: String,
    pub description: String,
    /// `feature` for now; later chips may carry models or mascots.
    pub kind: String,
    pub version: String,
    /// The package's size in bytes.
    pub size: f64,
    pub installed: bool,
    /// Installed with a different package than the catalogue's: an update is offered.
    pub outdated: bool,
    /// Its switch (only matters while installed).
    pub on: bool,
    pub progress: ChipProgress,
}
/// Torrent streaming (`raygun_torrent`): videos that sources give as torrents (Stremio addons'
/// `infoHash` streams, magnet links, `.torrent` files) play in the video player as their pieces
/// arrive. This device only (`raygun_db::sync::DEVICE_ONLY_SETTINGS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct TorrentPrefs {
    /// Torrent links play. Off until turned on after the explanation: torrents share the
    /// video's pieces with other people while it plays.
    pub enabled: bool,
    /// Only on Wi-Fi or a wired network, never over mobile data.
    pub wifi_only: bool,
    /// What the torrent cache holds at most, in GB ([`TORRENT_CACHE_GB`]): the pieces of the
    /// video playing (a bigger video doesn't play) and of torrents shared on.
    pub cache_gb: u32,
    /// Pieces are shared on after a video closes, while Raygun runs; off, they're deleted.
    pub seed: bool,
    /// The port other peers connect to; 0 takes any free one.
    pub port: u16,
    /// Peers are also found through the DHT, not only through trackers.
    pub dht: bool,
}

impl Default for TorrentPrefs {
    fn default() -> Self {
        Self {
            enabled: false,
            wifi_only: true,
            cache_gb: 4,
            seed: false,
            port: 0,
            dht: true,
        }
    }
}

/// The torrent cache sizes offered, in GB.
pub const TORRENT_CACHE_GB: [u32; 7] = [1, 2, 4, 8, 16, 32, 64];

impl TorrentPrefs {
    pub fn validate(&self) -> Result<(), String> {
        if !TORRENT_CACHE_GB.contains(&self.cache_gb) {
            return Err(format!("{} GB isn't an offered cache size", self.cache_gb));
        }
        if self.port != 0 && self.port < 1024 {
            return Err("The port is 0 (any) or 1024 to 65535".into());
        }
        Ok(())
    }

    /// The cache's size in bytes.
    pub fn cache_bytes(&self) -> u64 {
        u64::from(self.cache_gb) * 1_000_000_000
    }
}

/// Quick access: the desktop sidebar's list (M46.29) and the phone's drawer. The audio library
/// lists itself (the fixed blocks, playlists, albums, artists, shows and books), the most recently
/// played from first, at most `shown` of them; pins stay on top in the user's order and always
/// show. Comics, books, videos and sites show while pinned: by hand, or when added to the library
/// (M46.41, `auto_add`, up to `limit`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RailPrefs {
    /// Pinned pages, in the user's order.
    pub pins: Vec<RailPin>,
    /// How the rest is sorted, and the pins too when they don't stay on top.
    pub order: RailOrder,
    /// Older versions: the first run's pins were added. Unused since `version` 2.
    pub seeded: bool,
    /// Comics, books, videos and sites added to the library are pinned too (M46.41).
    #[serde(default = "pin_added")]
    pub auto_add: bool,
    /// Those automatic pins kept at most, 1–1000; the oldest go first. Pins made by hand stay.
    #[serde(default = "auto_pin_limit")]
    pub limit: u32,
    /// The phone's quick access drawer shows names beside the pins; off, icons only.
    #[serde(default = "drawer_expanded")]
    pub drawer_expanded: bool,
    /// Audio items listed at most, 10–1000, the most recent ones; pins don't count.
    #[serde(default = "rail_shown")]
    pub shown: u32,
    /// Which parts of the audio library are listed.
    #[serde(default)]
    pub kinds: RailKinds,
    /// Pins stay on top in their own order; off, they're sorted with the rest (and still show).
    #[serde(default = "pinned_first")]
    pub pinned_first: bool,
    /// When pages were last played from, newest first. Kept by Rust (`quick_access::played`):
    /// what the UI sends back is replaced by what's stored.
    #[serde(default)]
    pub played: Vec<RailPlayed>,
    /// The shape it was saved in: 0 for rows of versions that pinned the audio library by hand.
    #[serde(default)]
    pub version: u32,
}

fn pin_added() -> bool {
    true
}

fn auto_pin_limit() -> u32 {
    20
}

fn drawer_expanded() -> bool {
    true
}

fn rail_shown() -> u32 {
    RAIL_SHOWN_DEFAULT
}

fn pinned_first() -> bool {
    true
}

/// Automatic quick access pins allowed at most (M46.41).
pub const RAIL_AUTO_LIMIT_MAX: u32 = 1000;
/// Audio items quick access lists at most, and by default.
pub const RAIL_SHOWN: std::ops::RangeInclusive<u32> = 10..=1000;
pub const RAIL_SHOWN_DEFAULT: u32 = 100;
/// Pages whose last play is remembered, at most (as many as can be listed).
pub const RAIL_PLAYED_KEPT: usize = 1000;
/// `RailPrefs::version` today: the audio library lists itself and pins stay on top.
pub const RAIL_VERSION: u32 = 2;

impl Default for RailPrefs {
    fn default() -> Self {
        Self {
            pins: Vec::new(),
            order: RailOrder::default(),
            seeded: false,
            auto_add: true,
            limit: auto_pin_limit(),
            drawer_expanded: drawer_expanded(),
            shown: RAIL_SHOWN_DEFAULT,
            kinds: RailKinds::default(),
            pinned_first: true,
            played: Vec::new(),
            version: RAIL_VERSION,
        }
    }
}

/// The parts of the audio library quick access lists; pinned ones show whatever these say.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct RailKinds {
    pub favorites: bool,
    pub downloaded: bool,
    pub local_files: bool,
    pub playlists: bool,
    /// The albums of the device's own songs (Library → Audio → Albums).
    pub albums: bool,
    /// Followed artists and the artists of the device's own songs.
    pub artists: bool,
    pub podcasts: bool,
    pub audiobooks: bool,
}

impl Default for RailKinds {
    fn default() -> Self {
        Self {
            favorites: true,
            downloaded: true,
            local_files: true,
            playlists: true,
            albums: true,
            artists: true,
            podcasts: true,
            audiobooks: true,
        }
    }
}

/// When a page was last played from (unix seconds).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RailPlayed {
    pub to: String,
    pub search: std::collections::BTreeMap<String, String>,
    pub at: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RailPin {
    /// `favorites`, `downloaded`, `localFiles`, `playlist`, `album`, `artist`, `podcast`,
    /// `audiobook`, `manga`, `novel`, `video`, `mix`, `website` (opens the site).
    pub kind: String,
    /// The page it opens: a route and its search parameters.
    pub to: String,
    pub search: std::collections::BTreeMap<String, String>,
    /// Its name and cover as last seen.
    pub name: String,
    pub artwork_url: Option<String>,
    /// Unix seconds; 0 when never.
    pub pinned_at: u32,
    /// Older versions' stamps (now `RailPrefs::played`), kept for them.
    pub played_at: u32,
    pub opened_at: u32,
    /// Pinned because it was added to the library (M46.41), not by hand: it goes when it leaves
    /// the library, or when newer automatic pins pass the limit.
    #[serde(default)]
    pub auto: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RailOrder {
    /// The last time something was played from it; what never was after, newest added first.
    /// Older versions' custom order and Recently opened are read as this
    /// (`quick_access::migrate_row`).
    #[default]
    Played,
    /// When it was added to the library (or pinned), newest first.
    Added,
    /// By name.
    Name,
}

/// Pins the sidebar keeps, at most.
pub const RAIL_MAX_PINS: usize = 1100;

impl RailPrefs {
    pub fn validate(&self) -> Result<(), String> {
        if self.pins.len() > RAIL_MAX_PINS {
            return Err(format!("the sidebar holds at most {RAIL_MAX_PINS} pins"));
        }
        if let Some(pin) = self.pins.iter().find(|pin| !pin.to.starts_with('/')) {
            return Err(format!("{:?} isn't a page of Raygun", pin.to));
        }
        if !(1..=RAIL_AUTO_LIMIT_MAX).contains(&self.limit) {
            return Err(format!(
                "quick access keeps 1 to {RAIL_AUTO_LIMIT_MAX} automatic pins"
            ));
        }
        if !RAIL_SHOWN.contains(&self.shown) {
            return Err(format!(
                "quick access lists {} to {} items",
                RAIL_SHOWN.start(),
                RAIL_SHOWN.end()
            ));
        }
        if self.played.len() > RAIL_PLAYED_KEPT {
            return Err(format!(
                "quick access remembers at most {RAIL_PLAYED_KEPT} plays"
            ));
        }
        Ok(())
    }
}

/// One row of quick access: a page of the audio library, or a pinned page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct QuickAccessItem {
    /// As `RailPin::kind`.
    pub kind: String,
    pub to: String,
    pub search: std::collections::BTreeMap<String, String>,
    /// Its name now: Favorites', Downloaded's and Local files' as the UI gave them.
    pub name: String,
    /// A show's or book's author, an album's artist.
    pub subtitle: Option<String>,
    pub artwork_url: Option<String>,
    /// A playlist's cover made of its first songs' artwork (`artwork_url` is a picked one).
    pub artwork_urls: Vec<String>,
    pub pinned: bool,
    /// The audio library lists it: unpinned, it stays.
    pub library: bool,
    /// In the library and taken out with Remove from library: a playlist, a followed artist, a
    /// followed show, a book. The fixed blocks and the device's own albums and artists aren't.
    pub removable: bool,
    /// Unix seconds; 0 when unknown.
    pub added_at: u32,
    /// When it was last played from (unix seconds); 0 when never.
    pub played_at: u32,
}

/// Quick access as shown: the pins first (when they stay on top), then the rest in order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct QuickAccessList {
    pub items: Vec<QuickAccessItem>,
    /// Audio items left out past `RailPrefs::shown`.
    pub more: u32,
}

/// The fixed blocks' names in the UI's language, for sorting by name.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct QuickAccessNames {
    pub favorites: String,
    pub downloaded: String,
    pub local_files: String,
}

/// How long lyrics stay kept on the device (M46.46).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct LyricsCachePrefs {
    /// Lyrics of songs not played for this many days are forgotten; 0 keeps them.
    pub forget_after_days: u32,
    /// Favorites' lyrics stay whatever the days.
    pub keep_favorites: bool,
    /// Downloaded songs' lyrics stay.
    pub keep_downloaded: bool,
    /// Local files' lyrics stay.
    pub keep_local: bool,
}

impl Default for LyricsCachePrefs {
    fn default() -> Self {
        Self {
            forget_after_days: 30,
            keep_favorites: true,
            keep_downloaded: true,
            keep_local: true,
        }
    }
}

/// How many songs have lyrics kept, and transcriptions (M46.46).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LyricsCacheUsage {
    pub songs: u32,
    pub transcriptions: u32,
    /// Songs with translations made on this device or by AI (M46.48).
    #[serde(default)]
    pub translations: u32,
}

/// What an AI layer in a reader does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ReaderAiKind {
    /// A comic's pages made bigger and sharper by an upscaling model.
    Upscale,
    /// A comic's lines cleaned up at the same size (blur and artefacts taken out).
    Restore,
    /// The text translated: a novel's paragraphs, or the words a comic's pages show.
    Translate,
}

/// One AI layer of a reader. Layers run from the bottom up: the first in the list works on the
/// page as it came, each next one on what the one before made (a translation of a translation).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReaderAiLayer {
    /// Tells layers apart while they're moved about.
    pub id: String,
    pub kind: ReaderAiKind,
    /// Off, the layer stays in its place and does nothing.
    pub enabled: bool,
    /// The model it runs: an AI catalogue model's id, or `ai:<provider id>` for a translator from
    /// Settings → AI; empty picks one (a translation on this device by language).
    #[serde(default)]
    pub model: String,
    /// A translation's language from, a BCP 47 tag; empty works it out.
    #[serde(default)]
    pub from: String,
    /// A translation's language into, a BCP 47 tag.
    #[serde(default)]
    pub to: String,
}

/// The readers' AI layers, bottom first: comics and novels have their own.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct ReaderAiPrefs {
    pub comic: Vec<ReaderAiLayer>,
    pub novel: Vec<ReaderAiLayer>,
}

/// How many layers a reader can have.
pub const READER_AI_LAYERS: usize = 8;

impl ReaderAiPrefs {
    fn validate(&self) -> Result<(), String> {
        for (layers, novel) in [(&self.comic, false), (&self.novel, true)] {
            if layers.len() > READER_AI_LAYERS {
                return Err(format!("a reader has at most {READER_AI_LAYERS} AI layers"));
            }
            let mut ids = std::collections::HashSet::new();
            for layer in layers {
                if layer.id.is_empty() || layer.id.len() > 64 || !ids.insert(layer.id.as_str()) {
                    return Err("each AI layer needs an id of its own".to_owned());
                }
                if novel && layer.kind != ReaderAiKind::Translate {
                    return Err("a novel's AI layers translate".to_owned());
                }
                if layer.model.len() > 200 {
                    return Err("a model id is at most 200 characters".to_owned());
                }
                for language in [&layer.from, &layer.to] {
                    if !language.is_empty() {
                        language_tag(language)?;
                    }
                }
                if layer.kind == ReaderAiKind::Translate && layer.to.is_empty() {
                    return Err("a translation needs a language to translate into".to_owned());
                }
            }
        }
        Ok(())
    }
}

/// Words on a comic's page, read for a translation layer: a block of lines (a speech bubble, a
/// caption) and where it is, in fractions of the page's width and height.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PageTextBlock {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub text: String,
}

/// What the readers' AI layers can do on this device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReaderAiSupport {
    /// The system reads text on pictures itself (Windows); elsewhere `text_reader_model` does,
    /// once downloaded.
    pub text_reader_built_in: bool,
    /// The AI catalogue model that reads the words on comic pages.
    pub text_reader_model: String,
}

/// Texts for a reader's translation layer to translate.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReaderAiTranslateRequest {
    pub texts: Vec<String>,
    /// The texts' language, a BCP 47 tag; empty works it out.
    pub from: String,
    pub to: String,
    /// The layer's model: an AI catalogue translation model (on this device), `ai:<provider id>`,
    /// or empty for this device's choice.
    pub model: String,
}

/// Translations under lyrics (M46.48).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct LyricsTranslationPrefs {
    /// The language translations show in, a BCP 47 tag; empty follows the app's language.
    pub language: String,
    /// Translations in that language show under the lines by themselves: a lyrics source's, or
    /// one made before. The lyrics view's Translate menu switches it too.
    pub automatic: bool,
    /// Romanized lines show when a source has them.
    pub romanized: bool,
    /// The AI catalogue model "On this device" translates with; empty picks one by language.
    pub local_model: String,
}

impl Default for LyricsTranslationPrefs {
    fn default() -> Self {
        Self {
            language: String::new(),
            automatic: true,
            romanized: false,
            local_model: String::new(),
        }
    }
}

/// Whose kept lyrics a clear takes (M46.46).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LyricsClearScope {
    All,
    /// Songs not in Favorites, a playlist, downloads or local files.
    NotSaved,
    Favorites,
    /// Favorites and playlists.
    Saved,
    Downloaded,
}

/// Search's "No 18+" pill, shown only while 18+ content is on (`Settings::show_nsfw`); turning
/// that on switches the pill on again (`raygun-app::settings::update_many`). Explicit songs follow
/// `Settings::explicit_music` alone. Older rows' `noExplicit` is ignored. The other fields are
/// what each kind's Filters sheet switches on (`raygun-app::search_filter` applies them).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchFilterPrefs {
    /// "No 18+": sources rated for adults aren't asked, and titles marked adult are left out.
    pub no_adult: bool,
    /// "18+ only" (videos, comics, books): only titles marked adult and those of sources rated
    /// for adults. Counts only while 18+ content is on; it and `no_adult` turn each other off.
    pub adult_only: bool,
    /// Audio's "Explicit only": only songs their source marks explicit. Counts only while
    /// Explicit music is on (`Settings::explicit_music`).
    pub explicit_only: bool,
    /// Audio's "Playable only": only songs that come with a stream of their own (an address, a
    /// file or a YouTube video), not those a source only describes.
    pub playable_songs: bool,
    /// Videos' "Playable only": movies and series from Stremio addons only when an addon that's
    /// on gives streams for them (`StremioItem::playable`); video sources play their own titles.
    pub playable_videos: bool,
    /// Comics' "Not in library": titles already in the library are left out.
    pub hide_saved_comics: bool,
    /// Books' "Not in library".
    pub hide_saved_books: bool,
}

/// A library title left out of the library while 18+ content is off (`Settings::show_nsfw`):
/// its genres mark it adult (`raygun-app::catalog::is_adult`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HiddenLibraryEntry {
    pub title_id: String,
    pub source_id: String,
    pub remote_id: String,
    pub title: String,
    pub source_name: String,
    /// Through the local image proxy.
    pub cover_url: Option<String>,
}

/// A source whose own search fails or finds nothing for what was typed is looked through instead
/// (`raygun_ext_host::listing_search`): its listings (popular, latest, its sort filters; a music
/// source's charts) are read page by page and matched against the query. On by default.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchListingsPrefs {
    pub enabled: bool,
    /// Matches collected at most from one source's listings.
    pub entries: u32,
    /// Listing pages read at most from one source, all its listings together.
    pub pages: u32,
}

impl Default for SearchListingsPrefs {
    fn default() -> Self {
        Self {
            enabled: true,
            entries: 20,
            pages: 5,
        }
    }
}

/// Matches a search may collect from one source's listings.
pub const SEARCH_LISTING_ENTRIES: std::ops::RangeInclusive<u32> = 1..=100;
/// Listing pages a search may read from one source.
pub const SEARCH_LISTING_PAGES: std::ops::RangeInclusive<u32> = 1..=20;

impl SearchListingsPrefs {
    pub fn validate(&self) -> Result<(), String> {
        if !SEARCH_LISTING_ENTRIES.contains(&self.entries) {
            return Err(format!(
                "a search collects {} to {} titles from a source's listings",
                SEARCH_LISTING_ENTRIES.start(),
                SEARCH_LISTING_ENTRIES.end()
            ));
        }
        if !SEARCH_LISTING_PAGES.contains(&self.pages) {
            return Err(format!(
                "a search reads {} to {} pages of a source's listings",
                SEARCH_LISTING_PAGES.start(),
                SEARCH_LISTING_PAGES.end()
            ));
        }
        Ok(())
    }
}

/// A rating the user gives a source, an extension or a repository over its own.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ContentOverride {
    /// The source's own rating.
    #[default]
    Default,
    Adult,
    NotAdult,
}

impl ContentOverride {
    /// Whether it decides, and which way: `None` leaves it to what comes after.
    pub fn decides(self) -> Option<bool> {
        match self {
            Self::Default => None,
            Self::Adult => Some(true),
            Self::NotAdult => Some(false),
        }
    }
}

/// 18+ marks set by the user: per extension id, per repository id, per Stremio addon id.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct ContentOverrides {
    pub extensions: std::collections::BTreeMap<String, ContentOverride>,
    pub repositories: std::collections::BTreeMap<String, ContentOverride>,
    pub addons: std::collections::BTreeMap<String, ContentOverride>,
}

/// Marks kept at most, of each kind.
pub const CONTENT_OVERRIDES_MAX: usize = 2_000;

impl ContentOverrides {
    /// Whether an extension counts as 18+: its own mark wins, then its repository's
    /// (`repository`, when it came from one), then its own rating (`own`).
    pub fn extension_adult(&self, extension: &str, repository: Option<&str>, own: bool) -> bool {
        self.extensions
            .get(extension)
            .and_then(|mark| mark.decides())
            .or_else(|| {
                repository
                    .and_then(|id| self.repositories.get(id))
                    .and_then(|mark| mark.decides())
            })
            .unwrap_or(own)
    }

    /// Whether a Stremio addon (by its stored id) counts as 18+.
    pub fn addon_adult(&self, addon: &str, own: bool) -> bool {
        self.addons
            .get(addon)
            .and_then(|mark| mark.decides())
            .unwrap_or(own)
    }

    /// Without the entries that leave the rating to the source.
    pub fn normalized(mut self) -> Self {
        for marks in [
            &mut self.extensions,
            &mut self.repositories,
            &mut self.addons,
        ] {
            marks.retain(|id, mark| *mark != ContentOverride::Default && !id.trim().is_empty());
        }
        self
    }

    pub fn validate(&self) -> Result<(), String> {
        for marks in [&self.extensions, &self.repositories, &self.addons] {
            if marks.len() > CONTENT_OVERRIDES_MAX {
                return Err(format!(
                    "at most {CONTENT_OVERRIDES_MAX} sources of each kind can be marked"
                ));
            }
            if marks.keys().any(|id| id.len() > 500) {
                return Err("a marked source's id is at most 500 characters".to_owned());
            }
        }
        Ok(())
    }
}

/// What's remembered of listening (M46.41); both on by default.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct PrivacyPrefs {
    /// Plays go into the listening history (play counts, Made for You's taste).
    pub history: bool,
    /// Where plays started from is kept for Home (Recently played, Your music).
    pub recently_played: bool,
    /// Searches are kept for Search's recent searches.
    pub search_history: bool,
    /// Incognito stays on when Raygun starts again; otherwise it ends with the app (M47).
    pub keep_incognito: bool,
}

impl Default for PrivacyPrefs {
    fn default() -> Self {
        Self {
            history: true,
            recently_played: true,
            search_history: true,
            keep_incognito: false,
        }
    }
}

/// How video titles show in Search, source pages, the Videos library and Continue watching.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoCardPrefs {
    pub style: VideoCardStyle,
    pub previews: VideoPreviews,
}

/// A video title's card.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum VideoCardStyle {
    /// 16:9, the title's backdrop when known; a portrait poster sits on a blurred fill of itself.
    #[default]
    Landscape,
    /// 2:3 posters.
    Poster,
    /// Compact rows: a small picture, the name and its facts.
    List,
}

/// Muted previews (a title's trailer) in video cards.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum VideoPreviews {
    /// While a mouse rests on a card; none on touch screens.
    #[default]
    Auto,
    /// While a mouse rests on a card, and on touch screens while a card is in the screen's middle.
    Always,
    Off,
}

/// News that posts a notification, each kind on its own; all on by default. Downloads and other
/// progress never alert and aren't listed here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct NotificationPrefs {
    /// New releases from followed artists.
    pub artist_releases: bool,
    /// New chapters of comics in the library, found by library updates.
    pub comics: bool,
    /// New chapters of books from sources in the library.
    pub books: bool,
    /// New episodes of followed series.
    pub videos: bool,
    /// New episodes of followed podcasts.
    pub podcasts: bool,
    /// New chapters of followed audiobooks.
    pub audiobooks: bool,
    /// A newer version of Raygun, found by a background check.
    pub app_updates: bool,
}

impl Default for NotificationPrefs {
    fn default() -> Self {
        Self {
            artist_releases: true,
            comics: true,
            books: true,
            videos: true,
            podcasts: true,
            audiobooks: true,
            app_updates: true,
        }
    }
}

/// Incognito (M47): while it's on, nothing records what's played, watched, read or searched.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct IncognitoStatus {
    pub on: bool,
    /// When it was turned on (Unix ms), or when Raygun started with it kept on.
    pub since_ms: Option<f64>,
}

/// What the listener asked not to be shown, as Spotify's "Don't play this artist" and "Not
/// interested": artists left out of Home, Made for You, charts, genre rows and recommendations,
/// and things Home doesn't show again. Searches and an artist's own page still find them.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HiddenPrefs {
    pub artists: Vec<HiddenArtist>,
    pub items: Vec<HiddenItem>,
}

/// An artist not shown (Don't show this artist).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HiddenArtist {
    /// As it was shown; compared without case.
    pub name: String,
    /// Unix seconds.
    pub hidden_at: u32,
}

/// Something Home doesn't show again (Not interested).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HiddenItem {
    /// One of [`HIDDEN_KINDS`].
    pub kind: String,
    /// What it's known by: a song's track key, the address of its page
    /// (`/music/album?id=…&provider=…`), or its feed (`feed:<url>`).
    pub key: String,
    /// Its name, artist or show and cover as last seen, for the list in Settings.
    pub name: String,
    pub subtitle: Option<String>,
    pub artwork_url: Option<String>,
    /// Unix seconds.
    pub hidden_at: u32,
}

/// What can be hidden from Home.
pub const HIDDEN_KINDS: [&str; 14] = [
    "song",
    "album",
    "playlist",
    "mix",
    "artist",
    "podcast",
    "episode",
    "audiobook",
    "chart",
    "tag",
    "manga",
    "novel",
    "video",
    "page",
];
/// Hidden artists and items kept at most; past them the oldest go first.
pub const HIDDEN_ARTISTS_MAX: usize = 1_000;
pub const HIDDEN_ITEMS_MAX: usize = 2_000;

impl HiddenPrefs {
    pub fn validate(&self) -> Result<(), String> {
        if self.artists.len() > HIDDEN_ARTISTS_MAX || self.items.len() > HIDDEN_ITEMS_MAX {
            return Err(format!(
                "at most {HIDDEN_ARTISTS_MAX} artists and {HIDDEN_ITEMS_MAX} other things can be hidden"
            ));
        }
        if self
            .artists
            .iter()
            .any(|artist| artist.name.trim().is_empty() || artist.name.len() > 300)
        {
            return Err("a hidden artist needs a name of up to 300 characters".to_owned());
        }
        if let Some(item) = self.items.iter().find(|item| {
            !HIDDEN_KINDS.contains(&item.kind.as_str())
                || item.key.trim().is_empty()
                || item.key.len() > 2_000
                || item.name.len() > 500
        }) {
            return Err(format!("{:?} can't be hidden", item.name));
        }
        Ok(())
    }
}

/// How good a song should sound against how much data it takes, as Spotify offers it. Sources
/// that give several streams of a song (bitrates, formats) pick the one nearest to it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AudioQuality {
    /// About 64 kbps.
    Low,
    /// About 128 kbps.
    Normal,
    /// About 192 kbps.
    High,
    /// About 320 kbps.
    VeryHigh,
    /// The best a source has, lossless included.
    Best,
}

impl AudioQuality {
    /// The bitrate aimed for, kbps; `None` takes the best there is.
    pub fn target_kbps(self) -> Option<u32> {
        match self {
            Self::Low => Some(64),
            Self::Normal => Some(128),
            Self::High => Some(192),
            Self::VeryHigh => Some(320),
            Self::Best => None,
        }
    }
}

/// The quality for streaming, for streaming on mobile data, and for downloads.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioQualityPrefs {
    pub streaming: AudioQuality,
    /// Used instead of `streaming` while the phone is on mobile data.
    pub cellular: AudioQuality,
    pub download: AudioQuality,
}

impl Default for AudioQualityPrefs {
    fn default() -> Self {
        Self {
            streaming: AudioQuality::High,
            cellular: AudioQuality::Normal,
            download: AudioQuality::VeryHigh,
        }
    }
}

/// Offline Mode and Data Saver, for this device only (`raygun_db::sync::DEVICE_ONLY_SETTINGS`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct NetworkPrefs {
    /// Offline Mode: Raygun sends nothing over the network (`raygun_net::network_mode`). What's
    /// on the device keeps working (downloads, local files, the library, what's cached), and
    /// downloads wait for it to end.
    pub offline: bool,
    pub data_saver: DataSaverPrefs,
}

/// Data Saver: the same things for less data. Each part can be turned off on its own; with Data
/// Saver on, the defaults save the most. It changes how other settings apply
/// ([`Settings::with_data_saver`]) rather than the settings themselves.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct DataSaverPrefs {
    pub enabled: bool,
    /// Only while the device is on mobile data.
    pub mobile_data_only: bool,
    /// Videos play at most at `video_resolution`.
    pub limit_video: bool,
    pub video_resolution: VideoResolution,
    /// Songs stream at `music_quality` at most.
    pub limit_music: bool,
    pub music_quality: AudioQuality,
    /// Fewer sources asked at once, and fewer listing pages read for a search.
    pub fewer_sources: bool,
    /// The songs before and after the one playing aren't found ahead.
    pub no_prefetch: bool,
    /// Nothing is looked up in the background: covers, song tags, song lengths.
    pub no_background_lookups: bool,
    /// Smaller covers from sources that offer several sizes.
    pub smaller_covers: bool,
    /// Trailers on title pages don't play by themselves.
    pub no_trailers: bool,
    /// Pictures load only once they're on screen.
    pub images_when_visible: bool,
}

impl Default for DataSaverPrefs {
    fn default() -> Self {
        Self {
            enabled: false,
            mobile_data_only: false,
            limit_video: true,
            video_resolution: VideoResolution::P480,
            limit_music: true,
            music_quality: AudioQuality::Low,
            fewer_sources: true,
            no_prefetch: true,
            no_background_lookups: true,
            smaller_covers: true,
            no_trailers: true,
            images_when_visible: true,
        }
    }
}

/// What the network may be used for now, for the UI (`NetworkStatusEvent` on each change).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NetworkStatus {
    /// Offline Mode is on.
    pub offline: bool,
    /// Data Saver applies now (its switch, and mobile data when it's only for that).
    pub data_saver: bool,
    /// The device is on mobile data, as far as it's known.
    pub mobile_data: bool,
}

/// Listing pages a search reads from one source while Data Saver asks for fewer.
pub const DATA_SAVER_LISTING_PAGES: u32 = 1;

impl DataSaverPrefs {
    /// Whether Data Saver applies now, with the device on mobile data or not.
    pub fn applies(&self, on_mobile_data: bool) -> bool {
        self.enabled && (!self.mobile_data_only || on_mobile_data)
    }
}

/// `quality`, no better than `cap`.
fn at_most(quality: AudioQuality, cap: AudioQuality) -> AudioQuality {
    let rank = |quality: AudioQuality| quality.target_kbps().unwrap_or(u32::MAX);
    if rank(quality) > rank(cap) {
        cap
    } else {
        quality
    }
}

impl Settings {
    /// The settings as they apply while Data Saver `saving` is on: songs stream and videos play
    /// no better than its caps, searches read fewer listing pages, trailers wait to be played.
    /// What's stored stays as it was; services read their settings through this.
    pub fn with_data_saver(mut self, saving: bool) -> Self {
        if !saving {
            return self;
        }
        let saver = self.network.data_saver;
        if saver.limit_music {
            let quality = &mut self.audio_quality;
            quality.streaming = at_most(quality.streaming, saver.music_quality);
            quality.cellular = at_most(quality.cellular, saver.music_quality);
        }
        if saver.limit_video {
            let preferred = &mut self.video_player.preferred_resolution;
            let lower = match (preferred.max_height(), saver.video_resolution.max_height()) {
                (_, None) => *preferred,
                (None, Some(_)) => saver.video_resolution,
                (Some(mine), Some(cap)) if mine > cap => saver.video_resolution,
                _ => *preferred,
            };
            *preferred = lower;
        }
        if saver.fewer_sources {
            self.search_listings.pages = self.search_listings.pages.min(DATA_SAVER_LISTING_PAGES);
        }
        if saver.no_trailers {
            self.video_player.title_trailers = false;
        }
        self
    }
}

/// YouTube's videos and songs, played in YouTube's embedded player or as their own files: parts
/// skipped with SponsorBlock, and which audio track plays.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct YouTubePrefs {
    pub sponsor_block: SponsorBlockPrefs,
    /// A video's original audio plays rather than a dubbed or auto-translated track.
    pub original_audio: bool,
}

impl Default for YouTubePrefs {
    fn default() -> Self {
        Self {
            sponsor_block: SponsorBlockPrefs::default(),
            original_audio: true,
        }
    }
}

/// SponsorBlock (sponsor.ajay.app, its data under CC BY-NC-SA 4.0): parts of YouTube videos its
/// users marked, such as sponsor reads and a music video's non-music parts. Each kind of part is
/// skipped, only marked on the seek bar, or left alone. Lookups send a short prefix of the video
/// id's SHA-256, so SponsorBlock never learns which video plays.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct SponsorBlockPrefs {
    pub enabled: bool,
    pub sponsor: SegmentAction,
    pub selfpromo: SegmentAction,
    pub interaction: SegmentAction,
    pub intro: SegmentAction,
    pub outro: SegmentAction,
    pub preview: SegmentAction,
    pub music_offtopic: SegmentAction,
    pub filler: SegmentAction,
    /// Song downloads of YouTube videos are saved without their non-music parts.
    pub trim_downloads: bool,
}

impl Default for SponsorBlockPrefs {
    fn default() -> Self {
        Self {
            enabled: true,
            sponsor: SegmentAction::Skip,
            selfpromo: SegmentAction::Skip,
            interaction: SegmentAction::Skip,
            intro: SegmentAction::Show,
            outro: SegmentAction::Show,
            preview: SegmentAction::Show,
            music_offtopic: SegmentAction::Skip,
            filler: SegmentAction::Off,
            trim_downloads: false,
        }
    }
}

impl SponsorBlockPrefs {
    /// What's done with parts of `category` (nothing while SponsorBlock is off).
    pub fn action(&self, category: SegmentCategory) -> SegmentAction {
        if !self.enabled {
            return SegmentAction::Off;
        }
        match category {
            SegmentCategory::Sponsor => self.sponsor,
            SegmentCategory::Selfpromo => self.selfpromo,
            SegmentCategory::Interaction => self.interaction,
            SegmentCategory::Intro => self.intro,
            SegmentCategory::Outro => self.outro,
            SegmentCategory::Preview => self.preview,
            SegmentCategory::MusicOfftopic => self.music_offtopic,
            SegmentCategory::Filler => self.filler,
        }
    }
}

/// What's done with a kind of SponsorBlock part.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SegmentAction {
    /// Not looked at.
    Off,
    /// Skipped as it's reached, with a note that takes it back.
    Skip,
    /// Marked on the seek bar only.
    #[default]
    Show,
}

/// The kinds of parts SponsorBlock lists that Raygun handles (`SponsorBlockPrefs`).
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, Type,
)]
#[serde(rename_all = "camelCase")]
pub enum SegmentCategory {
    /// A paid promotion.
    Sponsor,
    /// Unpaid self-promotion: merchandise, other channels, donations.
    Selfpromo,
    /// Reminders to like, subscribe or follow.
    Interaction,
    /// An intro animation or an intermission with no content.
    Intro,
    /// Credits or end cards.
    Outro,
    /// A recap or a preview of what's coming.
    Preview,
    /// A music video's parts without its music.
    MusicOfftopic,
    /// Tangents and jokes the video doesn't need.
    Filler,
}

impl SegmentCategory {
    pub const ALL: [Self; 8] = [
        Self::Sponsor,
        Self::Selfpromo,
        Self::Interaction,
        Self::Intro,
        Self::Outro,
        Self::Preview,
        Self::MusicOfftopic,
        Self::Filler,
    ];

    /// SponsorBlock's own name for it.
    pub fn api_name(self) -> &'static str {
        match self {
            Self::Sponsor => "sponsor",
            Self::Selfpromo => "selfpromo",
            Self::Interaction => "interaction",
            Self::Intro => "intro",
            Self::Outro => "outro",
            Self::Preview => "preview",
            Self::MusicOfftopic => "music_offtopic",
            Self::Filler => "filler",
        }
    }

    pub fn from_api(name: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|category| category.api_name() == name)
    }
}

/// A part of a YouTube video SponsorBlock knows, and what's done with it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SkipSegment {
    /// SponsorBlock's id of it.
    pub id: String,
    pub category: SegmentCategory,
    pub start_ms: f64,
    pub end_ms: f64,
    /// `Skip` or `Show` (parts left alone aren't listed).
    pub action: SegmentAction,
}

/// The parts of the song playing now (of its YouTube video), for its seek bar.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SkipSegments {
    /// The queue item they're of.
    pub item_id: String,
    pub video_id: String,
    pub segments: Vec<SkipSegment>,
}

/// A part of the song playing that was just skipped, for the note that takes it back.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SkippedSegment {
    pub item_id: String,
    pub segment: SkipSegment,
}

/// Centre frequencies of the equalizer's bands in Hz (M46.12): ten octaves, as most players have.
pub const EQ_FREQUENCIES: [u32; 10] = [31, 62, 125, 250, 500, 1_000, 2_000, 4_000, 8_000, 16_000];
/// The equalizer's and the preamp's range, in tenths of a dB (±12 dB).
pub const EQ_LIMIT: i32 = 120;
/// The longest crossfade, ms.
pub const CROSSFADE_MAX_MS: u32 = 12_000;
/// The crossfade a new install starts with (and a stored row without one), ms. Rows saved with
/// another value, off included, keep theirs: an explicit off can't be told from the old default.
pub const CROSSFADE_DEFAULT_MS: u32 = 2_000;

/// A reverb, as Android's `PresetReverb` names them (M46.12).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Reverb {
    #[default]
    Off,
    SmallRoom,
    MediumRoom,
    LargeRoom,
    MediumHall,
    LargeHall,
    Plate,
}

/// Sound for every song (M46.12): what the engines apply, plus normalization and crossfade. One
/// stored row; missing fields keep their defaults.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct SoundPrefs {
    pub eq_enabled: bool,
    /// The preset the bands came from ("flat", "rock", ...), or "custom".
    pub eq_preset: String,
    /// Gains for [`EQ_FREQUENCIES`], in tenths of a dB (−120 to 120).
    pub eq_bands: Vec<i32>,
    /// Gain before the equalizer, in tenths of a dB (−120 to 120).
    pub preamp: i32,
    /// A low shelf below 100 Hz, 0 to 100 (100 = +12 dB).
    pub bass_boost: u32,
    pub reverb: Reverb,
    /// −100 (left only) to 100 (right only).
    pub balance: i32,
    /// Both channels mixed into one.
    pub mono: bool,
    /// Songs are brought to `normalize_target` by their measured loudness.
    pub normalize: bool,
    /// Loudness songs are brought to, LUFS (−23 to −8).
    pub normalize_target: i32,
    /// How long one song fades into the next, ms (0 = off, up to [`CROSSFADE_MAX_MS`]; at first
    /// [`CROSSFADE_DEFAULT_MS`]).
    pub crossfade_ms: u32,
    /// Pitch shift in tenths of a semitone (−120 to 120), the tempo kept: songs, podcasts and
    /// audiobooks. The tempo is the player's speed (`PlaybackControl::SetRate`), which keeps the
    /// pitch.
    pub pitch: i32,
}

/// The farthest the pitch moves either way, in tenths of a semitone (an octave).
/// The players turn it into a frequency ratio, 2^(tenths / 120).
pub const PITCH_LIMIT: i32 = 120;

impl Default for SoundPrefs {
    fn default() -> Self {
        Self {
            eq_enabled: false,
            eq_preset: "flat".to_owned(),
            eq_bands: vec![0; EQ_FREQUENCIES.len()],
            preamp: 0,
            bass_boost: 0,
            reverb: Reverb::Off,
            balance: 0,
            mono: false,
            normalize: false,
            normalize_target: -14,
            crossfade_ms: CROSSFADE_DEFAULT_MS,
            pitch: 0,
        }
    }
}

impl SoundPrefs {
    pub fn validate(&self) -> Result<(), String> {
        if self.eq_bands.len() != EQ_FREQUENCIES.len() {
            return Err(format!(
                "the equalizer has {} bands, not {}",
                EQ_FREQUENCIES.len(),
                self.eq_bands.len()
            ));
        }
        if let Some(gain) = self
            .eq_bands
            .iter()
            .chain([&self.preamp])
            .find(|gain| gain.abs() > EQ_LIMIT)
        {
            return Err(format!("{} dB is outside ±12 dB", f64::from(*gain) / 10.0));
        }
        if self.eq_preset.is_empty() || self.eq_preset.len() > 40 {
            return Err("a preset needs a short name".to_owned());
        }
        if self.bass_boost > 100 {
            return Err("bass boost goes up to 100".to_owned());
        }
        if self.balance.abs() > 100 {
            return Err("balance goes from −100 to 100".to_owned());
        }
        if !(-23..=-8).contains(&self.normalize_target) {
            return Err(format!(
                "{} LUFS isn't an offered loudness",
                self.normalize_target
            ));
        }
        if self.crossfade_ms > CROSSFADE_MAX_MS {
            return Err("a crossfade is at most 12 seconds".to_owned());
        }
        if self.pitch.abs() > PITCH_LIMIT {
            return Err("the pitch moves at most 12 semitones either way".to_owned());
        }
        Ok(())
    }
}

/// Lyrics a person wrote or corrected for a song (M46.12), replacing what sources have.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct EditedLyrics {
    /// Sorted by time; empty when the lyrics are plain.
    pub synced: Vec<LyricLine>,
    pub plain: Option<String>,
}

/// A song's own sound and lyrics (M46.12), kept by its track key.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct SongEdit {
    /// Where the song starts playing, ms (0 = its start).
    pub start_ms: u32,
    /// Where it stops, ms; `None` = its end.
    pub end_ms: Option<u32>,
    /// Its volume, tenths of a dB (−120 to 120).
    pub gain: i32,
    /// Shifts synced lyrics, ms: positive shows each line later.
    pub lyrics_offset_ms: i32,
    /// Lyrics that replace the sources'.
    pub lyrics: Option<EditedLyrics>,
}

impl SongEdit {
    /// Nothing changed from how the song plays by default.
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    pub fn validate(&self) -> Result<(), String> {
        if let Some(end) = self.end_ms
            && end <= self.start_ms
        {
            return Err("the song must end after it starts".to_owned());
        }
        if self.gain.abs() > EQ_LIMIT {
            return Err("a song's volume goes from −12 to 12 dB".to_owned());
        }
        if self.lyrics_offset_ms.abs() > 60_000 {
            return Err("lyrics move by at most a minute".to_owned());
        }
        if let Some(lyrics) = &self.lyrics {
            if lyrics
                .synced
                .windows(2)
                .any(|pair| pair[1].time_ms < pair[0].time_ms)
            {
                return Err("lyrics lines must be in time order".to_owned());
            }
            if lyrics.synced.len() > 2_000
                || lyrics
                    .plain
                    .as_ref()
                    .is_some_and(|plain| plain.len() > 100_000)
            {
                return Err("those lyrics are too long".to_owned());
            }
        }
        Ok(())
    }
}

/// Charts and song tags (M46.9).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct DiscoveryPrefs {
    /// The charts' country, an ISO 3166 code in lowercase ("gb"); empty follows the app language.
    pub region: String,
    /// Find genres and moods for saved songs in the background.
    pub tag_songs: bool,
}

impl Default for DiscoveryPrefs {
    fn default() -> Self {
        Self {
            region: String::new(),
            tag_songs: true,
        }
    }
}

/// Who hears podcasts and audiobooks for captions (M46.32).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TranscriptionEngine {
    Off,
    /// Whisper on this device, from the AI models.
    Local,
    /// An OpenAI-compatible translator's `audio/transcriptions`.
    Online,
}

/// Captions heard by AI (M46.32).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct TranscriptionPrefs {
    pub engine: TranscriptionEngine,
    /// The AI model used on this device (`whisper-tiny`).
    pub local_model: String,
    /// The OpenAI-compatible provider (from Settings → AI) used online.
    pub provider_id: Option<String>,
    /// The online model (`whisper-1`, `whisper-large-v3`…).
    pub online_model: String,
    /// Online: confirmed once that batches cost money.
    pub online_confirmed: bool,
}

impl Default for TranscriptionPrefs {
    fn default() -> Self {
        Self {
            engine: TranscriptionEngine::Off,
            local_model: "whisper-tiny".into(),
            provider_id: None,
            online_model: "whisper-1".into(),
            online_confirmed: false,
        }
    }
}

/// One caption line, timed in milliseconds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Caption {
    pub start_ms: u32,
    pub end_ms: u32,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CaptionSource {
    /// The feed's own transcript.
    Feed,
    Local,
    Online,
}

/// An episode's captions and where transcribing stands (M46.32).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Captions {
    pub episode_id: String,
    pub cues: Vec<Caption>,
    pub source: Option<CaptionSource>,
    /// Stretches with captions, `[start, end]` in ms.
    pub covered: Vec<(u32, u32)>,
    pub complete: bool,
    /// Transcribing now.
    pub running: bool,
    /// Getting the audio before the first batch.
    pub preparing: bool,
    pub error: Option<String>,
    /// Transcription is set up (a model downloaded, or a provider picked).
    pub can_transcribe: bool,
    pub engine: TranscriptionEngine,
    /// The episode's feed has a transcript of its own (M46.36: the listener can go back to it).
    #[serde(default)]
    pub has_feed: bool,
    /// A song waiting to be heard: its place in line, 1 being next.
    #[serde(default)]
    pub queued: Option<u32>,
    /// How long the recording being heard is, when known: with `covered`, how far it got.
    #[serde(default)]
    pub duration_ms: Option<u32>,
    /// A live stream being transcribed: how far behind its live edge the picture must play for
    /// the subtitles to be ready in time (the window, the measured time to hear one, a segment).
    #[serde(default)]
    #[specta(optional)]
    pub live_delay_ms: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SpokenKind {
    Podcast,
    Audiobook,
}

/// What a queue item is when it's spoken word: a podcast episode or a book's chapter (M46.32).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SpokenItem {
    pub kind: SpokenKind,
    pub podcast_id: String,
    pub episode_id: String,
    /// The show's or the book's title.
    pub show: String,
    pub author: Option<String>,
}

/// Spoken audio preferences for this show on this device. The fallback rate is shared by
/// podcasts and books and never changes the music player's remembered rate.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SpokenOptions {
    pub rewind_seconds: u32,
    pub intro_seconds: u32,
    pub outro_seconds: u32,
    pub auto_download: bool,
    pub keep_downloads: u32,
    pub default_speed: Option<f64>,
}

impl Default for SpokenOptions {
    fn default() -> Self {
        Self {
            rewind_seconds: 0,
            intro_seconds: 0,
            outro_seconds: 0,
            auto_download: false,
            keep_downloads: 5,
            default_speed: None,
        }
    }
}

/// A linked browser resolves native IDs without ever changing the app's player.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SpokenRequest {
    Episode {
        episode_id: String,
    },
    /// A bookmark in a book continues through the remaining chapters.
    Bookmark {
        episode_id: String,
    },
    Audiobook {
        id: String,
        chapter_id: Option<String>,
    },
    Picks {
        picks: PodcastPicks,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SpokenEntry {
    pub item: QueueItemInput,
    pub spoken: SpokenItem,
    pub resume_ms: f64,
    pub speed: Option<f64>,
    pub options: SpokenOptions,
}

/// Session-only source timing. Contains no request text, addresses or response bodies.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SourceCallStats {
    pub provider_id: String,
    pub calls: u32,
    pub failures: u32,
    pub response_ms: u32,
    pub last_success_at: Option<f64>,
    pub last_failure_at: Option<f64>,
    pub failure_kind: Option<String>,
    pub via_relay: bool,
}

/// What a video's subtitles are translated from: the lines of a subtitle track as the player
/// shows them, or the video's AI subtitles, followed while they're being made.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SubtitleSource {
    #[serde(rename_all = "camelCase")]
    Cues {
        /// The track's name and language, as the player lists it.
        label: Option<String>,
        language: Option<String>,
        cues: Vec<Caption>,
    },
    Ai,
}

/// A request to translate a video's subtitles as it plays.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleTranslateRequest {
    /// The video's progress key.
    pub key: String,
    pub source: SubtitleSource,
    /// The language to translate into, a BCP 47 tag.
    pub language: String,
    /// `device` (models from the AI catalogue) or `ai:<provider id>`.
    pub translator: String,
    /// Where the viewer is: translating starts there and keeps ahead of them.
    pub from_ms: u32,
    /// This device's models may be downloaded first (asked with `download_bytes` before).
    pub download: bool,
}

/// A video's translated subtitles, and where translating them stands.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleTranslation {
    /// The video's progress key.
    pub key: String,
    /// The track's id: its source (`ai`, or a hash of the source's lines) and its language.
    pub id: String,
    pub language: String,
    pub translator: String,
    /// The AI provider's name; empty for this device.
    pub by: String,
    /// The translated track's name and language, when it had them.
    pub source_label: Option<String>,
    pub source_language: Option<String>,
    /// The lines translated so far, timed as the source's.
    pub cues: Vec<Caption>,
    /// Lines with words translated, out of all of them.
    pub done: u32,
    pub total: u32,
    /// How far past the viewer the lines are translated; `None` once they are to the end.
    pub ahead_ms: Option<u32>,
    /// Until when, from the viewer's place, the lines are translated (`ahead_ms` from where
    /// the viewer was last reported), so a player can say it as the video moves on.
    pub ready_until_ms: Option<u32>,
    /// Every line is translated (AI subtitles: once they're complete too).
    pub complete: bool,
    pub running: bool,
    /// Downloading this device's models first: how much is in, in percent.
    pub downloading: Option<u32>,
    pub error: Option<String>,
    /// What this device would download first, in bytes, before `download` is set; else 0.
    pub download_bytes: f64,
}

/// Interface sizes offered, in percent of the screen's (M46.9, M46.48).
pub const ZOOM_LEVELS: std::ops::RangeInclusive<u32> = 50..=200;

/// Text sizes offered, in percent more or less than the screen's own text (M46.48).
pub const TEXT_SIZES: std::ops::RangeInclusive<i32> = -30..=100;

/// The longest font family name kept.
const FONT_FAMILY_MAX: usize = 200;

/// Fonts installed on the device instead of Raygun's own: each a family name, or empty for the
/// default. Kept to the device it was picked on, since what's installed differs between devices;
/// a family that isn't there falls back to the default.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct FontPrefs {
    /// The whole interface's text.
    pub interface: String,
    /// The book reader's text, over its Serif or Sans.
    pub reading: String,
    /// The desktop video player's subtitles, over Settings → Video player's font
    /// (`SubtitleFont`); Android's player draws them in the system's own families.
    pub subtitles: String,
}

impl FontPrefs {
    /// Names go into CSS: nothing that could end a quoted family or a declaration.
    pub fn validate(&self) -> Result<(), String> {
        let unsafe_char =
            |char: char| char.is_control() || matches!(char, '"' | '\\' | ';' | '{' | '}');
        for family in [&self.interface, &self.reading, &self.subtitles] {
            if family.len() > FONT_FAMILY_MAX || family.chars().any(unsafe_char) {
                return Err(format!(
                    "A font family name is up to {FONT_FAMILY_MAX} characters, without quotes, \
                     backslashes, semicolons or braces"
                ));
            }
        }
        Ok(())
    }

    fn normalized(self) -> Self {
        Self {
            interface: self.interface.trim().to_owned(),
            reading: self.reading.trim().to_owned(),
            subtitles: self.subtitles.trim().to_owned(),
        }
    }
}

/// A font family installed on the device, for the font pickers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SystemFont {
    /// The family's name, as `font-family` names it.
    pub family: String,
    /// The files the webview loads with `@font-face`, where it can't find installed families by
    /// name (Android); empty where it can (desktop).
    pub faces: Vec<SystemFontFace>,
}

/// One file of a [`SystemFont`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SystemFontFace {
    /// The file through the stream proxy's `/font/` route.
    pub url: String,
    /// The weights it draws: one for a fixed face, a range for a variable one.
    pub weight_min: u16,
    pub weight_max: u16,
    pub italic: bool,
}

/// Next pages load as a list's end comes near (M46.8), at most one per `cooldown_ms`, so sources
/// don't rate-limit the user; off, a Load more button stays.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct AutoLoadPrefs {
    pub enabled: bool,
    /// 0 to 10 000 ms.
    pub cooldown_ms: u32,
}

impl Default for AutoLoadPrefs {
    fn default() -> Self {
        Self {
            enabled: true,
            cooldown_ms: 1_500,
        }
    }
}

/// Colours the user picked instead of the theme's (M46.8): each `#rrggbb`, or empty for the
/// theme's own. The accent has its own setting.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct CustomColors {
    /// The page behind everything.
    pub background: String,
    /// Cards, bars, panels and sheets.
    pub surface: String,
    /// Text and icons.
    pub foreground: String,
    /// Secondary text and icons.
    pub muted: String,
}

impl CustomColors {
    pub fn validate(&self) -> Result<(), String> {
        for color in [
            &self.background,
            &self.surface,
            &self.foreground,
            &self.muted,
        ] {
            if !color.is_empty() && !is_hex_color(color) {
                return Err(format!("{color} isn't a #rrggbb colour"));
            }
        }
        Ok(())
    }
}

/// What a song table is sorted by (M46.8). `Custom` is the collection's own order.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TrackSortKey {
    #[default]
    Custom,
    Title,
    Artist,
    Album,
    Added,
    Duration,
    Plays,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TrackListView {
    /// Artwork and two lines.
    #[default]
    List,
    /// One line each, no artwork.
    Compact,
}

/// A song table's optional columns; the title (with artists) always shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TrackColumnId {
    Album,
    Added,
    Plays,
    Duration,
    /// The song's genres and moods (M46.9).
    Tags,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackColumn {
    pub id: TrackColumnId,
    pub visible: bool,
    /// In px; 0 lets the table choose.
    pub width: u32,
}

/// One kind of song table's look (M46.8).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct TrackTableView {
    pub sort: TrackSortKey,
    pub descending: bool,
    pub view: TrackListView,
    /// In display order.
    pub columns: Vec<TrackColumn>,
}

impl Default for TrackTableView {
    fn default() -> Self {
        let column = |id, visible| TrackColumn {
            id,
            visible,
            width: 0,
        };
        Self {
            sort: TrackSortKey::Custom,
            descending: false,
            view: TrackListView::List,
            columns: vec![
                column(TrackColumnId::Album, true),
                column(TrackColumnId::Added, true),
                column(TrackColumnId::Plays, false),
                column(TrackColumnId::Tags, false),
                column(TrackColumnId::Duration, true),
            ],
        }
    }
}

/// The song tables' looks by kind: `favorites`, `playlist`, `library`, `album`, `artist`,
/// `history`, `search` (M46.8), `downloaded` (M46.18). Kinds not set use
/// `TrackTableView::default()`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct TrackTablePrefs {
    pub tables: std::collections::BTreeMap<String, TrackTableView>,
}

/// The kinds of song table.
pub const TRACK_TABLE_KINDS: [&str; 8] = [
    "favorites",
    "downloaded",
    "playlist",
    "library",
    "album",
    "artist",
    "history",
    "search",
];

impl TrackTablePrefs {
    pub fn validate(&self) -> Result<(), String> {
        for (kind, view) in &self.tables {
            if !TRACK_TABLE_KINDS.contains(&kind.as_str()) {
                return Err(format!("{kind} isn't a song table"));
            }
            let mut seen = Vec::new();
            for column in &view.columns {
                if seen.contains(&column.id) {
                    return Err("A column shows up twice".into());
                }
                seen.push(column.id);
                if column.width != 0 && !(40..=800).contains(&column.width) {
                    return Err(format!("{} px isn't a column width", column.width));
                }
            }
        }
        Ok(())
    }
}

/// Panel sizes the user dragged (M46.8); 0 is the default for the screen.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct PanelPrefs {
    /// The side rail, 72 (covers only) to 360 px.
    pub rail_width: u32,
    /// The Now playing panel, 280 to 560 px.
    pub side_panel_width: u32,
    /// The full player's left column, 30 to 70 % (side by side).
    pub player_split: u32,
    /// Songs the side panel's "Next in queue" card shows, 1 to 10 (M46.24).
    pub next_up_rows: u32,
    /// The desktop rail's tabs above quick access, 44 to 2000 px; shorter than its tabs, they
    /// scroll. 0: as tall as they are.
    pub rail_nav_height: u32,
}

impl PanelPrefs {
    pub fn validate(&self) -> Result<(), String> {
        let within = |value: u32, low: u32, high: u32| value == 0 || (low..=high).contains(&value);
        if !within(self.rail_nav_height, 44, 2000) {
            return Err(format!(
                "{} px isn't a height for the rail's tabs",
                self.rail_nav_height
            ));
        }
        if !within(self.rail_width, 72, 360) {
            return Err(format!("{} px isn't a rail width", self.rail_width));
        }
        if !within(self.side_panel_width, 280, 560) {
            return Err(format!("{} px isn't a panel width", self.side_panel_width));
        }
        if !within(self.player_split, 30, 70) {
            return Err(format!("{}% isn't a player split", self.player_split));
        }
        if !within(self.next_up_rows, 1, 10) {
            return Err(format!(
                "{} isn't a number of next-up rows",
                self.next_up_rows
            ));
        }
        Ok(())
    }
}

/// Animations (M46.7): buttons that answer hover and press, panels and popovers that slide and
/// fade in. The system's reduced-motion setting still turns the movement off.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MotionLevel {
    Off,
    Calm,
    #[default]
    Lively,
}

/// The desktop window's top edge (M46.9): Raygun's own bar (menu, back and forward, home, search
/// and the window's buttons, as Spotify's), or the system's title bar with Raygun's bar under it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum WindowFrame {
    #[default]
    App,
    System,
}

/// Scrollbars (M46.7): thin over a clear track by default, the system's width, none at all
/// (scrolling still works), or thin ones shown only while scrolling.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ScrollbarStyle {
    #[default]
    Thin,
    Wide,
    Hidden,
    /// Thin, shown while scrolled by hand (wheel, touch, keys, the bar dragged) and fading out a
    /// second after, or while the pointer is on the bar; the app's own scrolls don't show it.
    WhileScrolling,
}

/// How the full player arranges itself (M46.7).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PlayerLayout {
    /// Side by side on wide windows, one above the other on phones.
    #[default]
    Auto,
    /// The artwork, lyrics or queue above the controls.
    Stacked,
    /// The artwork and controls beside the lyrics or queue.
    SideBySide,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TextAlign {
    #[default]
    Left,
    Center,
}

/// The full music player's layout (M46.7). One stored row; missing fields keep their defaults.
///
/// Sizes start from the screen: the cover is as large as fits beside the controls, the column as
/// wide as the window suits, lyrics as large as their column. Each offset moves away from that
/// size, so the player stays right on any window, zoom or orientation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct PlayerViewPrefs {
    pub layout: PlayerLayout,
    /// The cover, in percent larger or smaller than what fits ([`PLAYER_PERCENT_OFFSETS`]).
    pub cover_offset: i32,
    /// The player's width, in percent wider or narrower than the screen's ([`PLAYER_PERCENT_OFFSETS`]).
    pub width_offset: i32,
    /// Lyrics text, in px (at 100 % zoom) larger or smaller than by screen ([`LYRICS_OFFSETS`]).
    pub lyrics_offset: i32,
    pub lyrics_align: TextAlign,
    /// The artwork, blurred, behind the player.
    pub background: bool,
}

/// How far the cover and the player's width move from their size by screen, in percent.
pub const PLAYER_PERCENT_OFFSETS: std::ops::RangeInclusive<i32> = -40..=40;
/// How far lyrics text moves from its size by screen, in px.
pub const LYRICS_OFFSETS: std::ops::RangeInclusive<i32> = -5..=10;

impl Default for PlayerViewPrefs {
    fn default() -> Self {
        Self {
            layout: PlayerLayout::Auto,
            cover_offset: 0,
            width_offset: 0,
            lyrics_offset: 0,
            lyrics_align: TextAlign::Left,
            background: true,
        }
    }
}

impl PlayerViewPrefs {
    pub fn validate(&self) -> Result<(), String> {
        for (name, offset) in [("cover", self.cover_offset), ("width", self.width_offset)] {
            if !PLAYER_PERCENT_OFFSETS.contains(&offset) {
                return Err(format!("{offset}% is out of range for the player's {name}"));
            }
        }
        if !LYRICS_OFFSETS.contains(&self.lyrics_offset) {
            return Err(format!(
                "{} px is out of range for lyrics",
                self.lyrics_offset
            ));
        }
        Ok(())
    }
}

/// Reads a stored row, also one from before the offsets: a width in percent of the window and
/// a lyrics size in px (0 meant "by screen") become the nearest offsets.
impl<'de> Deserialize<'de> for PlayerViewPrefs {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(default, rename_all = "camelCase")]
        struct Stored {
            layout: PlayerLayout,
            cover_offset: Option<i32>,
            width_offset: Option<i32>,
            lyrics_offset: Option<i32>,
            lyrics_align: TextAlign,
            background: Option<bool>,
            /// Before the offsets: 40–100 % of the window.
            width: Option<u32>,
            /// Before the offsets: 14–48 px.
            lyrics_size: Option<u32>,
        }
        impl Default for Stored {
            fn default() -> Self {
                Self {
                    layout: PlayerLayout::Auto,
                    cover_offset: None,
                    width_offset: None,
                    lyrics_offset: None,
                    lyrics_align: TextAlign::Left,
                    background: None,
                    width: None,
                    lyrics_size: None,
                }
            }
        }
        let stored = Stored::deserialize(deserializer)?;
        // The by-screen column was about three quarters of a desktop window, and lyrics about
        // 20 px on a phone: an old choice keeps its direction and roughly its size.
        let width_offset = stored.width_offset.unwrap_or(match stored.width {
            Some(width) if width > 0 => (((i64::from(width) - 75) * 4) / 3) as i32,
            _ => 0,
        });
        let lyrics_offset = stored.lyrics_offset.unwrap_or(match stored.lyrics_size {
            Some(size) if size > 0 => (i64::from(size) - 20) as i32,
            _ => 0,
        });
        let clamp = |offset: i32, range: &std::ops::RangeInclusive<i32>| {
            offset.clamp(*range.start(), *range.end())
        };
        Ok(Self {
            layout: stored.layout,
            cover_offset: clamp(stored.cover_offset.unwrap_or(0), &PLAYER_PERCENT_OFFSETS),
            width_offset: clamp(width_offset, &PLAYER_PERCENT_OFFSETS),
            lyrics_offset: clamp(lyrics_offset, &LYRICS_OFFSETS),
            lyrics_align: stored.lyrics_align,
            background: stored.background.unwrap_or(true),
        })
    }
}

/// Cover sizes offered, in percent more or less than the screen's own (M46.48).
pub const COVER_SIZES: std::ops::RangeInclusive<i32> = -50..=100;

/// How a page fits the screen in the paged reader modes (M46.7).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PagedScale {
    /// All of the page on screen.
    #[default]
    FitScreen,
    /// The screen's width; tall pages scroll.
    FitWidth,
    /// The screen's height; wide pages scroll.
    FitHeight,
    /// The image's own size.
    Original,
}

/// Where taps turn pages in the manga reader (Mihon's navigation layouts).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TapZones {
    /// The sides in the paged modes, the L shape in the vertical strip.
    #[default]
    Auto,
    /// The top and the left of the middle go back; the right of the middle and the bottom on.
    LShaped,
    /// The top shows the controls; the left third goes back, the rest on.
    Kindle,
    /// Both sides go on; the bottom of the middle goes back.
    Edge,
    /// The left third and the right third, as the reading direction has them.
    Sides,
    /// Taps only show and hide the controls.
    Off,
    /// Each mode's own 3×3 grid (`MangaReaderPrefs::tap_grid_paged`, `tap_grid_webtoon`).
    Custom,
}

/// What a tap on one cell of the reader's 3×3 tap grid does.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TapCell {
    /// Shows or hides the reader's bars.
    #[default]
    Menu,
    /// The page before (paged) or a screen up (webtoon).
    Previous,
    /// The next page (paged) or a screen down (webtoon).
    Next,
    /// Toward the left: previous left to right, next right to left.
    Left,
    /// Toward the right: next left to right, previous right to left.
    Right,
    FirstPage,
    LastPage,
    PreviousChapter,
    NextChapter,
    /// The tap does nothing.
    Nothing,
}

/// A 3×3 tap grid, row by row from the top left.
pub type TapGrid = [TapCell; 9];

/// The left and right thirds, as the reading direction has them (Mihon's paged default).
pub const TAP_GRID_SIDES: TapGrid = {
    use TapCell::{Left as L, Menu as M, Right as R};
    [L, M, R, L, M, R, L, M, R]
};

/// The L shape: the top and the left of the middle go back, the rest on (Mihon's webtoon default).
pub const TAP_GRID_L_SHAPED: TapGrid = {
    use TapCell::{Menu as M, Next as N, Previous as P};
    [P, P, P, P, M, N, N, N, N]
};

/// How the tap zones are mirrored.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TapInvert {
    #[default]
    None,
    Horizontal,
    Vertical,
    Both,
}

/// The manga reader's display (M46.7). One stored row; missing fields keep their defaults.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct MangaReaderPrefs {
    pub paged_scale: PagedScale,
    /// The webtoon column, in percent more or less than the screen's own (M46.48): the screen's
    /// width on phones, at most 768 px on wide windows; never wider than the window.
    pub webtoon_size: i32,
    /// The page bar, in percent more or less than the screen's own: the full width on phones,
    /// 70 % on wide windows; never wider than the window.
    pub bar_size: i32,
    /// The page bar's page slider and page count.
    pub bar_progress: bool,
    /// The page bar's buttons beside the page slider.
    pub bar_chapters: bool,
    pub bar_zoom: bool,
    pub bar_mode: bool,
    pub bar_fullscreen: bool,
    /// Pages loaded ahead of the one being read, 1–10.
    pub preload_pages: u32,
    /// How titles without a reading mode of their own are read.
    pub default_mode: ReaderMode,
    pub tap_zones: TapZones,
    /// The paged modes' grid when `tap_zones` is `Custom`.
    pub tap_grid_paged: TapGrid,
    /// The vertical strip's grid when `tap_zones` is `Custom`.
    pub tap_grid_webtoon: TapGrid,
    pub invert_taps: TapInvert,
    /// A double tap zooms; single taps then wait a moment to tell the two apart.
    pub double_tap_zoom: bool,
    /// The page number stays on screen while the controls are hidden.
    pub page_number: bool,
    /// The screen doesn't turn off while a chapter is open.
    pub keep_screen_on: bool,
    /// Android's status and navigation bars are hidden while reading, and shown with the
    /// reader's own bars.
    pub full_screen: bool,
    /// Next and previous chapter skip other uploads of the same chapter number.
    pub skip_duplicates: bool,
}

impl Default for MangaReaderPrefs {
    fn default() -> Self {
        Self {
            paged_scale: PagedScale::FitScreen,
            webtoon_size: 0,
            bar_size: 0,
            bar_progress: true,
            bar_chapters: true,
            bar_zoom: true,
            bar_mode: true,
            bar_fullscreen: true,
            preload_pages: 3,
            default_mode: ReaderMode::Webtoon,
            tap_zones: TapZones::Auto,
            tap_grid_paged: TAP_GRID_SIDES,
            tap_grid_webtoon: TAP_GRID_L_SHAPED,
            invert_taps: TapInvert::None,
            double_tap_zoom: true,
            page_number: true,
            keep_screen_on: true,
            full_screen: true,
            skip_duplicates: true,
        }
    }
}

impl MangaReaderPrefs {
    pub fn validate(&self) -> Result<(), String> {
        if !READER_SIZES.contains(&self.webtoon_size) {
            return Err(format!(
                "{}% isn't an offered webtoon size",
                self.webtoon_size
            ));
        }
        if !READER_SIZES.contains(&self.bar_size) {
            return Err(format!("{}% isn't an offered page bar size", self.bar_size));
        }
        if !(1..=10).contains(&self.preload_pages) {
            return Err("Load between 1 and 10 pages ahead".into());
        }
        Ok(())
    }
}

/// The manga reader's column and page bar sizes, in percent more or less than the screen's.
pub const READER_SIZES: std::ops::RangeInclusive<i32> = -70..=100;

/// Whether `color` is a `#rrggbb` colour.
fn is_hex_color(color: &str) -> bool {
    color.len() == 7
        && color.starts_with('#')
        && color[1..].chars().all(|char| char.is_ascii_hexdigit())
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Accent {
    #[default]
    Red,
    Orange,
    Green,
    Teal,
    Blue,
    Purple,
    Pink,
    /// `Settings::accent_color` (M46.7).
    Custom,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum StartScreen {
    #[default]
    Home,
    Library,
    Browse,
    /// Tabs that can be added (M46.5).
    Watch,
    Music,
    Comics,
    Books,
    Podcasts,
    Search,
    Updates,
    Downloads,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum NavLabels {
    #[default]
    Always,
    Selected,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CoverStyle {
    #[default]
    Compact,
    Comfortable,
}

/// The double-tap seek steps offered, in seconds.
pub const SEEK_SECONDS: [u32; 5] = [5, 10, 15, 30, 60];

/// When the next-episode prompt can show, in seconds before the end (0: at the end).
pub const NEXT_PROMPT_SECONDS: [u32; 5] = [0, 5, 10, 15, 30];

/// The `language` setting that follows the device's language.
pub const SYSTEM_LANGUAGE: &str = "system";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum NovelFont {
    Serif,
    Sans,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum NovelWidth {
    Narrow,
    Wide,
}

/// The novel reader's page colours: the app's, or a page of its own.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum NovelTheme {
    #[default]
    App,
    Light,
    Sepia,
    Dark,
    Black,
}

/// The novel reader's typography and layout.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NovelReaderPrefs {
    /// Text size in CSS pixels more or less than the screen's own (M46.48), −6 to 12.
    #[serde(default)]
    pub text_size: i32,
    /// Line height in tenths, 12–22 (1.2–2.2).
    pub line_spacing: u32,
    pub font: NovelFont,
    pub width: NovelWidth,
    /// Pages turned sideways instead of one scrolling column.
    pub paged: bool,
    /// Reading-aloud speed in hundredths, within [`TTS_SPEEDS`] (0.5×–3×). Older versions stored
    /// `ttsRate` in tenths, which loading settings reads as this.
    #[serde(default = "normal_speed")]
    pub tts_speed: u32,
    /// How far the first line of each paragraph starts in, as in printed books (M46.10), in
    /// tenths of an em (the text's size), within [`NOVEL_INDENTS`]; 0 = none. Older versions
    /// stored a switch, which loading settings reads as [`NOVEL_INDENT_SWITCHED_ON`] when on.
    #[serde(default)]
    pub indent: u32,
    #[serde(default)]
    pub theme: NovelTheme,
    /// Lines run to both edges, words hyphenated.
    #[serde(default)]
    pub justify: bool,
    /// The screen doesn't turn off while a chapter is open.
    #[serde(default = "screen_kept_on")]
    pub keep_screen_on: bool,
}

/// Novel text sizes offered, in CSS pixels more or less than the screen's own (M46.48).
pub const NOVEL_TEXT_SIZES: std::ops::RangeInclusive<i32> = -6..=12;

/// Paragraph indents offered, in tenths of an em: none to 4 em.
pub const NOVEL_INDENTS: std::ops::RangeInclusive<u32> = 0..=40;

/// The indent of the old on/off switch (2 em), which a stored `true` becomes.
pub const NOVEL_INDENT_SWITCHED_ON: u32 = 20;

/// Reading-aloud speeds offered, in hundredths (0.5×–3×).
pub const TTS_SPEEDS: std::ops::RangeInclusive<u32> = 50..=300;

fn normal_speed() -> u32 {
    100
}

fn screen_kept_on() -> bool {
    true
}

impl Default for NovelReaderPrefs {
    fn default() -> Self {
        Self {
            text_size: 0,
            line_spacing: 16,
            font: NovelFont::Serif,
            width: NovelWidth::Narrow,
            paged: false,
            tts_speed: 100,
            indent: 0,
            theme: NovelTheme::App,
            justify: false,
            keep_screen_on: true,
        }
    }
}

/// How the video player turns (M45, Aniyomi's choices).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PlayerOrientation {
    /// Follows the device as the system turns it: every side while auto-rotate is on, the way
    /// it's held while it's off.
    #[default]
    Free,
    /// Landscape for wide videos, portrait for tall ones.
    Video,
    Portrait,
    ReversePortrait,
    SensorPortrait,
    Landscape,
    ReverseLandscape,
    SensorLandscape,
}

/// How the picture fills the screen.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum VideoAspect {
    /// All of the picture, with bars.
    #[default]
    Fit,
    /// The screen filled, the edges cut.
    Crop,
    /// The screen filled, the picture stretched.
    Stretch,
}

/// What a double tap on one part of the player does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TapAction {
    Seek,
    PlayPause,
    /// The previous episode on the left, the next on the right.
    SwitchEpisode,
    Off,
}

/// What the media keys' previous and next do (headsets, keyboards, remotes).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MediaKeyAction {
    #[default]
    SwitchEpisode,
    Seek,
}

/// The picture size videos play at when a source has several: the highest available, or the
/// highest at or below a height (the lowest above it when none is that small).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
pub enum VideoResolution {
    #[serde(rename = "highest")]
    Highest,
    #[serde(rename = "2160p")]
    P2160,
    #[serde(rename = "1440p")]
    P1440,
    #[default]
    #[serde(rename = "1080p")]
    P1080,
    #[serde(rename = "720p")]
    P720,
    #[serde(rename = "480p")]
    P480,
    #[serde(rename = "360p")]
    P360,
}

impl VideoResolution {
    /// Every choice, as offered.
    pub const ALL: [Self; 7] = [
        Self::Highest,
        Self::P2160,
        Self::P1440,
        Self::P1080,
        Self::P720,
        Self::P480,
        Self::P360,
    ];

    /// The largest height wanted; `None` for the highest.
    pub fn max_height(self) -> Option<u32> {
        match self {
            Self::Highest => None,
            Self::P2160 => Some(2160),
            Self::P1440 => Some(1440),
            Self::P1080 => Some(1080),
            Self::P720 => Some(720),
            Self::P480 => Some(480),
            Self::P360 => Some(360),
        }
    }

    /// The choice for a height that older versions stored (`preferredVideoQuality`, M42):
    /// none was the highest.
    pub fn from_height(height: Option<u32>) -> Self {
        Self::ALL
            .into_iter()
            .find(|choice| choice.max_height() == height)
            .unwrap_or_default()
    }
}

/// Which decoders play video.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DecoderMode {
    /// Hardware, falling back to software when it fails.
    #[default]
    Auto,
    /// Software first: slower, but plays what the hardware can't.
    Software,
}

/// The codec looked for among a video's formats.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum VideoCodec {
    /// The player's own choice; YouTube's player keeps to H.264 where VP9 and AV1 have no
    /// hardware decoder.
    #[default]
    Auto,
    /// H.264 (AVC) wherever a video offers it: the codec every device decodes in hardware, for
    /// devices where VP9 or AV1 play slowly or fail.
    H264,
}

/// The edge drawn around subtitle text.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SubtitleEdge {
    None,
    #[default]
    Outline,
    Shadow,
    Raised,
    Depressed,
}

/// The typeface subtitles are drawn in: the families Android's own caption settings offer, each
/// drawn on desktop by the nearest font there (`settings/playerOptions.ts`). A font installed on
/// the device goes in front of it on desktop (`FontPrefs::subtitles`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SubtitleFont {
    #[default]
    Default,
    Sans,
    Serif,
    Mono,
    /// Narrower letters (Android's `sans-serif-condensed`).
    Condensed,
    /// A typewriter's (`serif-monospace`).
    SerifMono,
    /// Handwritten-looking (`casual`).
    Casual,
    /// Joined script (`cursive`).
    Cursive,
    /// Capitals only, small ones for small letters (`sans-serif-smallcaps`).
    SmallCaps,
}

/// When the video player turns subtitles on by itself, in the first subtitle language a video
/// has (mpv's `subs-with-matching-audio`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SubtitleMode {
    /// When the audio isn't in one of the subtitle languages; forced subtitles otherwise.
    #[default]
    Foreign,
    /// Whenever the video has subtitles in one of them.
    Always,
    /// Only when turned on in the player.
    Never,
}

/// `VideoPlayerPrefs::audio_language` for the video's own track (the one marked default).
pub const ORIGINAL_AUDIO: &str = "original";

/// How subtitles look in the video player (M45).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct SubtitleStyle {
    /// Percent of the normal size, 50–200.
    pub size: u32,
    pub font: SubtitleFont,
    pub bold: bool,
    pub italic: bool,
    /// Colours are 0xAARRGGBB.
    pub text_color: u32,
    /// The text colour was picked (white included): it wins over the colours a subtitle file
    /// gives its lines. Unpicked, only a colour other than white does.
    pub text_color_chosen: bool,
    pub edge: SubtitleEdge,
    pub edge_color: u32,
    /// Behind each line, in boxes with rounded corners; fully transparent by default.
    pub background_color: u32,
    /// The background was picked ("None" included): it replaces the backgrounds a file sets.
    pub background_color_chosen: bool,
    /// Distance from the bottom, in percent of the picture's height, 0–40.
    pub position: u32,
    /// The widest a line gets, in percent of the picture's width, 40–100; longer ones wrap.
    pub max_width: u32,
    /// Ignores the colours, fonts and positions a subtitle file sets itself.
    pub ignore_embedded: bool,
}

/// The line width subtitles keep to unless changed, in percent of the picture's width.
pub const SUBTITLE_MAX_WIDTH: u32 = 80;

impl Default for SubtitleStyle {
    fn default() -> Self {
        Self {
            size: 100,
            font: SubtitleFont::Default,
            bold: false,
            italic: false,
            text_color: 0xFFFF_FFFF,
            text_color_chosen: false,
            edge: SubtitleEdge::Outline,
            edge_color: 0xFF00_0000,
            background_color: 0,
            background_color_chosen: false,
            position: 8,
            max_width: SUBTITLE_MAX_WIDTH,
            ignore_embedded: false,
        }
    }
}

/// The video player's controls, gestures, tracks and tools (M45). One stored row; fields missing
/// from it keep their defaults, so later fields need no migration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct VideoPlayerPrefs {
    /// The shape the row was saved in (`VIDEO_PLAYER_VERSION`); older rows are moved to it when
    /// read (`settings::migrate_row`).
    pub version: u32,
    /// The picture size among a source's links and a stream's variants (1080p unless changed).
    pub preferred_resolution: VideoResolution,
    pub orientation: PlayerOrientation,
    /// For titles with no aspect of their own yet.
    pub aspect: VideoAspect,
    /// Seconds the controls stay up.
    pub controls_seconds: u32,
    /// The time left instead of the length.
    pub show_remaining: bool,
    /// Speeds are in hundredths (100 = 1×), 25–400.
    pub default_speed: u32,
    /// The speeds the speed chip goes through.
    pub speed_presets: Vec<u32>,
    /// Faster speech keeps its pitch.
    pub pitch_correction: bool,
    /// The speed while the picture is held down; 0 turns that off.
    pub hold_speed: u32,
    pub remember_brightness: bool,

    pub brightness_gesture: bool,
    pub volume_gesture: bool,
    /// Volume on the left, brightness on the right.
    pub swap_sides: bool,
    /// A sideways swipe seeks.
    pub seek_gesture: bool,
    /// The seek bar moves only when held and dragged (a tap doesn't jump), showing the frame
    /// under the finger while everything but the bar and times fades; swiping the picture
    /// doesn't seek then. Unset: on for phones, off on desktop.
    pub seek_by_dragging: Option<bool>,
    pub double_tap_left: TapAction,
    pub double_tap_center: TapAction,
    pub double_tap_right: TapAction,
    pub media_keys: MediaKeyAction,
    /// Percent the volume may go past 100 %, 0–100.
    pub volume_boost: u32,
    /// The picture's effects for titles without their own (all off unless changed).
    pub picture_effects: PictureEffects,
    /// Smart audio for titles without their own (all off unless changed).
    pub smart_audio: SmartAudio,

    /// The skip button: "Skip opening" in a chapter, else the intro length.
    pub skip_button: bool,
    /// The skip button's jump outside chapters, for titles without their own.
    pub intro_seconds: u32,
    /// Openings, endings and recaps are skipped at once.
    pub auto_skip: bool,
    /// A countdown on the skip button skips unless cancelled (Netflix style).
    pub skip_countdown: bool,
    pub skip_wait_seconds: u32,
    /// Openings and endings of anime from AniSkip.
    pub aniskip: bool,
    /// No AniSkip lookup when the source gives chapters.
    pub aniskip_unless_chapters: bool,

    /// Subtitles' second language (the first is `Settings::subtitle_language`).
    pub subtitle_fallback: String,
    /// Comma-separated words that make a subtitle track preferred ("Full, Dialogue").
    pub subtitle_prefer_words: String,
    /// Comma-separated words that keep a subtitle track from being picked ("Signs, Songs").
    pub subtitle_skip_words: String,
    /// When subtitles turn on by themselves. Unset follows `Settings::auto_subtitles`, the
    /// older switch: on is `Always`, off is `Foreign`.
    pub subtitle_mode: Option<SubtitleMode>,
    pub subtitle_style: SubtitleStyle,
    /// The audio track's language: empty follows the device's languages, then the app's;
    /// `ORIGINAL_AUDIO` plays the video's own default track; else a BCP 47 tag. Without a
    /// match, the track marked default (or original) plays, else the first.
    pub audio_language: String,
    pub audio_fallback: String,

    /// Leaving the app while a video plays keeps it in a small window.
    pub pip_on_leave: bool,
    /// Back shrinks the player into a small window instead of closing it.
    pub pip_on_back: bool,
    /// The screen stays on while a video is paused too; otherwise only while it plays, and the
    /// system's timeout applies once paused.
    pub keep_screen_on_paused: bool,

    pub decoder: DecoderMode,
    /// The codec looked for among a video's formats: here and in YouTube's player.
    pub video_codec: VideoCodec,
    /// Videos open in another app instead.
    pub external_player: bool,
    /// That app's package; empty asks each time.
    pub external_package: String,
    /// Movie and series pages play their trailer in a small window (M46.34).
    pub title_trailers: bool,
    /// The player's Sources list shows servers that failed or had nothing.
    pub show_failed_sources: bool,
    pub show_empty_sources: bool,
    /// Links named as trailers, teasers or samples aren't played by themselves (they can still be
    /// picked in Sources).
    pub leave_out_trailers: bool,
    /// Links far shorter than the others (under [`SHORT_VIDEO_SHARE`] of their median length, or
    /// of the title's runtime) are passed over: placeholder clips, trailers, samples.
    pub leave_out_short: bool,
    /// Smart Subtitles: subtitle and audio tracks are compared with the others of their language
    /// from other sources, the most alike first ("Matching"), ones unlike all others marked.
    pub smart_subtitles: bool,
    /// While Smart Subtitles is on: cues that overlap or follow each other within a moment, short
    /// ones changing quickly, show together as one (lines stacked, repeats once) instead of
    /// flickering.
    pub join_close_lines: bool,
}

/// A link counts as short when it lasts under this share of the median of the others' lengths
/// (`VideoPlayerPrefs::leave_out_short`).
pub const SHORT_VIDEO_SHARE: f64 = 0.4;

impl Default for VideoPlayerPrefs {
    fn default() -> Self {
        Self {
            version: VIDEO_PLAYER_VERSION,
            preferred_resolution: VideoResolution::default(),
            orientation: PlayerOrientation::Free,
            aspect: VideoAspect::Fit,
            controls_seconds: 4,
            show_remaining: false,
            default_speed: 100,
            speed_presets: SPEED_PRESETS.to_vec(),
            pitch_correction: true,
            hold_speed: 200,
            remember_brightness: false,
            brightness_gesture: true,
            volume_gesture: true,
            swap_sides: false,
            seek_gesture: true,
            seek_by_dragging: None,
            double_tap_left: TapAction::Seek,
            double_tap_center: TapAction::PlayPause,
            double_tap_right: TapAction::Seek,
            media_keys: MediaKeyAction::SwitchEpisode,
            volume_boost: 100,
            picture_effects: PictureEffects::default(),
            smart_audio: SmartAudio::default(),
            skip_button: true,
            intro_seconds: 85,
            auto_skip: false,
            skip_countdown: false,
            skip_wait_seconds: 5,
            aniskip: false,
            aniskip_unless_chapters: true,
            subtitle_fallback: String::new(),
            subtitle_prefer_words: String::new(),
            subtitle_skip_words: String::new(),
            subtitle_mode: None,
            subtitle_style: SubtitleStyle::default(),
            audio_language: String::new(),
            audio_fallback: String::new(),
            pip_on_leave: true,
            pip_on_back: false,
            keep_screen_on_paused: false,
            decoder: DecoderMode::Auto,
            video_codec: VideoCodec::Auto,
            external_player: false,
            external_package: String::new(),
            title_trailers: true,
            show_failed_sources: true,
            show_empty_sources: true,
            leave_out_trailers: true,
            leave_out_short: true,
            smart_subtitles: false,
            join_close_lines: true,
        }
    }
}

/// `VideoPlayerPrefs::version` today. 1: the orientation follows the device unless changed (it
/// was landscape on either side before, so rows still holding that move to following it).
pub const VIDEO_PLAYER_VERSION: u32 = 1;

/// The speed chip's speeds unless changed, in hundredths.
pub const SPEED_PRESETS: [u32; 12] = [25, 50, 75, 100, 125, 150, 175, 200, 250, 300, 350, 400];

/// How long the player's controls can stay up, in seconds.
pub const CONTROLS_SECONDS: [u32; 5] = [2, 3, 4, 5, 8];

/// The speeds holding the picture can play at (0: off), in hundredths.
pub const HOLD_SPEEDS: [u32; 4] = [0, 150, 200, 300];

/// How long the skip button counts down, in seconds.
pub const SKIP_WAIT_SECONDS: [u32; 4] = [3, 5, 7, 10];

impl VideoPlayerPrefs {
    /// Checks values the type system can't express.
    pub fn validate(&self) -> Result<(), String> {
        let speed = |value: u32| (25..=400).contains(&value);
        if !CONTROLS_SECONDS.contains(&self.controls_seconds) {
            return Err(format!(
                "{} s isn't an offered controls timeout",
                self.controls_seconds
            ));
        }
        if !speed(self.default_speed) {
            return Err("Speeds go from 0.25× to 4×".into());
        }
        if self.speed_presets.is_empty()
            || self.speed_presets.len() > 12
            || !self.speed_presets.iter().copied().all(speed)
        {
            return Err("Speed presets are 1 to 12 speeds from 0.25× to 4×".into());
        }
        if !HOLD_SPEEDS.contains(&self.hold_speed) {
            return Err("That hold speed isn't offered".into());
        }
        if self.volume_boost > 100 || !self.volume_boost.is_multiple_of(10) {
            return Err(format!(
                "{} % isn't an offered volume boost",
                self.volume_boost
            ));
        }
        self.picture_effects.validate()?;
        if !(5..=600).contains(&self.intro_seconds) {
            return Err("Intros are 5 seconds to 10 minutes long".into());
        }
        if !SKIP_WAIT_SECONDS.contains(&self.skip_wait_seconds) {
            return Err("That countdown isn't offered".into());
        }
        let style = &self.subtitle_style;
        if !(50..=200).contains(&style.size) || style.position > 40 {
            return Err("That subtitle size or position isn't offered".into());
        }
        if !(40..=100).contains(&style.max_width) {
            return Err("Subtitle lines are 40 % to 100 % of the picture's width".into());
        }
        for tag in [
            &self.subtitle_fallback,
            &self.audio_language,
            &self.audio_fallback,
        ] {
            if !tag.is_empty() {
                language_tag(tag)?;
            }
        }
        let words = [&self.subtitle_prefer_words, &self.subtitle_skip_words];
        if words.iter().any(|list| list.len() > 200) || self.external_package.len() > 200 {
            return Err("That text is too long".into());
        }
        Ok(())
    }
}

/// The update intervals offered, in hours (0 = off).
pub const MANGA_UPDATE_HOURS: [u32; 6] = [0, 6, 12, 24, 48, 168];

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: Theme::System,
            language: SYSTEM_LANGUAGE.into(),
            manga_update_hours: 12,
            novel_reader: NovelReaderPrefs::default(),
            show_nsfw: false,
            explicit_music: true,
            content_overrides: ContentOverrides::default(),
            accent: Accent::Red,
            start_screen: StartScreen::Home,
            nav_labels: NavLabels::Always,
            cover_style: CoverStyle::Compact,
            unread_badges: true,
            download_badges: true,
            resume_videos: true,
            watched_percent: 90,
            seek_seconds: 10,
            auto_subtitles: false,
            subtitle_language: String::new(),
            autoplay_next: true,
            next_prompt_seconds: 10,
            video_player: VideoPlayerPrefs::default(),
            library_display: LibraryDisplayPrefs::default(),
            save: SavePrefs::default(),
            cache: CachePrefs::default(),
            websites: WebsitePrefs::default(),
            layout: LayoutPrefs::default(),
            accent_color: "#e5484d".into(),
            cover_size: 0,
            manga_reader: MangaReaderPrefs::default(),
            player_view: PlayerViewPrefs::default(),
            scrollbars: ScrollbarStyle::Thin,
            motion: MotionLevel::Lively,
            track_tables: TrackTablePrefs::default(),
            panels: PanelPrefs::default(),
            colors: CustomColors::default(),
            disabled_sources: Vec::new(),
            auto_load: AutoLoadPrefs::default(),
            window_frame: WindowFrame::App,
            zoom: 100,
            text_size: 0,
            fonts: FontPrefs::default(),
            discovery: DiscoveryPrefs::default(),
            transcription: TranscriptionPrefs::default(),
            read_aloud: ReadAloudPrefs::default(),
            privacy: PrivacyPrefs::default(),
            notifications: NotificationPrefs::default(),
            hidden: HiddenPrefs::default(),
            lyrics_cache: LyricsCachePrefs::default(),
            lyrics_translation: LyricsTranslationPrefs::default(),
            reader_ai: ReaderAiPrefs::default(),
            video_cards: VideoCardPrefs::default(),
            dictionary: DictionaryPrefs::default(),
            answers: AnswersPrefs::default(),
            import: ImportPrefs::default(),
            failing_sources_last: true,
            browse_start_tab: browse_start_tab(),
            search_filter: SearchFilterPrefs::default(),
            search_listings: SearchListingsPrefs::default(),
            manual_browser_checks: false,
            run_source_code: false,
            user_agent: String::new(),
            sound: SoundPrefs::default(),
            keep_music_playing: false,
            resume_on_start: true,
            check_updates: true,
            downloads_in_battery_saver: false,
            downloads_popover: 20,
            audio_quality: AudioQualityPrefs::default(),
            network: NetworkPrefs::default(),
            rail: RailPrefs::default(),
            torrents: TorrentPrefs::default(),
            youtube: YouTubePrefs::default(),
            chips: ChipPrefs::default(),
        }
    }
}

impl Settings {
    pub fn apply(&mut self, change: SettingChange) {
        match change {
            SettingChange::Theme(theme) => self.theme = theme,
            SettingChange::Language(language) => self.language = language,
            SettingChange::MangaUpdateHours(hours) => self.manga_update_hours = hours,
            SettingChange::NovelReader(prefs) => self.novel_reader = prefs,
            SettingChange::ShowNsfw(show) => self.show_nsfw = show,
            SettingChange::ExplicitMusic(show) => self.explicit_music = show,
            SettingChange::ContentOverrides(overrides) => {
                self.content_overrides = overrides.normalized()
            }
            SettingChange::Accent(accent) => self.accent = accent,
            SettingChange::StartScreen(screen) => self.start_screen = screen,
            SettingChange::NavLabels(labels) => self.nav_labels = labels,
            SettingChange::CoverStyle(style) => self.cover_style = style,
            SettingChange::UnreadBadges(show) => self.unread_badges = show,
            SettingChange::DownloadBadges(show) => self.download_badges = show,
            SettingChange::ResumeVideos(resume) => self.resume_videos = resume,
            SettingChange::WatchedPercent(percent) => self.watched_percent = percent,
            SettingChange::SeekSeconds(seconds) => self.seek_seconds = seconds,
            SettingChange::AutoSubtitles(on) => self.auto_subtitles = on,
            SettingChange::SubtitleLanguage(tag) => self.subtitle_language = tag,
            SettingChange::AutoplayNext(on) => self.autoplay_next = on,
            SettingChange::NextPromptSeconds(seconds) => self.next_prompt_seconds = seconds,
            SettingChange::VideoPlayer(prefs) => self.video_player = *prefs,
            SettingChange::LibraryDisplay(prefs) => self.library_display = prefs,
            SettingChange::Save(prefs) => self.save = prefs,
            SettingChange::Cache(prefs) => self.cache = prefs,
            SettingChange::Websites(prefs) => self.websites = prefs,
            SettingChange::Layout(prefs) => self.layout = prefs.normalized(),
            SettingChange::AccentColor(color) => self.accent_color = color.to_ascii_lowercase(),
            SettingChange::CoverSize(percent) => self.cover_size = percent,
            SettingChange::MangaReader(prefs) => self.manga_reader = prefs,
            SettingChange::PlayerView(prefs) => self.player_view = prefs,
            SettingChange::Scrollbars(style) => self.scrollbars = style,
            SettingChange::Motion(level) => self.motion = level,
            SettingChange::TrackTables(prefs) => self.track_tables = prefs,
            SettingChange::Panels(prefs) => self.panels = prefs,
            SettingChange::DisabledSources(ids) => self.disabled_sources = ids,
            SettingChange::AutoLoad(prefs) => self.auto_load = prefs,
            SettingChange::WindowFrame(frame) => self.window_frame = frame,
            SettingChange::Zoom(percent) => self.zoom = percent,
            SettingChange::TextSize(percent) => self.text_size = percent,
            SettingChange::Fonts(prefs) => self.fonts = prefs.normalized(),
            SettingChange::FailingSourcesLast(on) => self.failing_sources_last = on,
            SettingChange::BrowseStartTab(tab) => self.browse_start_tab = tab,
            SettingChange::SearchFilter(prefs) => self.search_filter = prefs,
            SettingChange::SearchListings(prefs) => self.search_listings = prefs,
            SettingChange::ManualBrowserChecks(on) => self.manual_browser_checks = on,
            SettingChange::RunSourceCode(on) => self.run_source_code = on,
            SettingChange::UserAgent(agent) => self.user_agent = agent.trim().to_owned(),
            SettingChange::Sound(prefs) => self.sound = prefs,
            SettingChange::KeepMusicPlaying(on) => self.keep_music_playing = on,
            SettingChange::ResumeOnStart(on) => self.resume_on_start = on,
            SettingChange::CheckUpdates(on) => self.check_updates = on,
            SettingChange::DownloadsInBatterySaver(on) => self.downloads_in_battery_saver = on,
            SettingChange::DownloadsPopover(count) => self.downloads_popover = count,
            SettingChange::AudioQuality(prefs) => self.audio_quality = prefs,
            SettingChange::Network(prefs) => self.network = prefs,
            SettingChange::Rail(prefs) => self.rail = prefs,
            SettingChange::YouTube(prefs) => self.youtube = prefs,
            SettingChange::Chips(prefs) => self.chips = prefs.normalized(),
            SettingChange::Privacy(prefs) => self.privacy = prefs,
            SettingChange::Notifications(prefs) => self.notifications = prefs,
            SettingChange::Hidden(prefs) => self.hidden = prefs,
            SettingChange::LyricsCache(prefs) => self.lyrics_cache = prefs,
            SettingChange::ReaderAi(prefs) => self.reader_ai = prefs,
            SettingChange::VideoCards(prefs) => self.video_cards = prefs,
            SettingChange::Torrents(prefs) => self.torrents = prefs,
            SettingChange::Answers(prefs) => self.answers = prefs,
            SettingChange::Import(prefs) => {
                self.import = ImportPrefs {
                    spotify_client_id: prefs.spotify_client_id.trim().to_owned(),
                    ..prefs
                }
            }
            SettingChange::Dictionary(prefs) => {
                self.dictionary = DictionaryPrefs {
                    language: prefs.language.trim().to_owned(),
                    ..prefs
                }
            }
            SettingChange::LyricsTranslation(prefs) => {
                self.lyrics_translation = LyricsTranslationPrefs {
                    language: prefs.language.trim().to_owned(),
                    ..prefs
                }
            }
            SettingChange::ReadAloud(prefs) => self.read_aloud = prefs,
            SettingChange::Transcription(prefs) => {
                self.transcription = TranscriptionPrefs {
                    online_model: prefs.online_model.trim().to_owned(),
                    ..prefs
                }
            }
            SettingChange::Discovery(prefs) => {
                self.discovery = DiscoveryPrefs {
                    region: prefs.region.to_ascii_lowercase(),
                    ..prefs
                }
            }
            SettingChange::Colors(colors) => {
                self.colors = CustomColors {
                    background: colors.background.to_ascii_lowercase(),
                    surface: colors.surface.to_ascii_lowercase(),
                    foreground: colors.foreground.to_ascii_lowercase(),
                    muted: colors.muted.to_ascii_lowercase(),
                }
            }
        }
    }
}

/// A change to a single setting. The tagged shape (`{ key, value }`) lets the UI send only valid
/// key/value pairs, and doubles as the format of a stored row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "key", content = "value", rename_all = "camelCase")]
pub enum SettingChange {
    Theme(Theme),
    Language(String),
    MangaUpdateHours(u32),
    NovelReader(NovelReaderPrefs),
    ShowNsfw(bool),
    ExplicitMusic(bool),
    ContentOverrides(ContentOverrides),
    Accent(Accent),
    StartScreen(StartScreen),
    NavLabels(NavLabels),
    CoverStyle(CoverStyle),
    UnreadBadges(bool),
    DownloadBadges(bool),
    ResumeVideos(bool),
    WatchedPercent(u32),
    SeekSeconds(u32),
    AutoSubtitles(bool),
    SubtitleLanguage(String),
    AutoplayNext(bool),
    NextPromptSeconds(u32),
    /// Boxed: much larger than the other settings.
    VideoPlayer(Box<VideoPlayerPrefs>),
    LibraryDisplay(LibraryDisplayPrefs),
    Save(SavePrefs),
    Cache(CachePrefs),
    Websites(WebsitePrefs),
    Layout(LayoutPrefs),
    AccentColor(String),
    CoverSize(i32),
    MangaReader(MangaReaderPrefs),
    PlayerView(PlayerViewPrefs),
    Scrollbars(ScrollbarStyle),
    Motion(MotionLevel),
    TrackTables(TrackTablePrefs),
    Panels(PanelPrefs),
    Colors(CustomColors),
    DisabledSources(Vec<String>),
    AutoLoad(AutoLoadPrefs),
    WindowFrame(WindowFrame),
    Zoom(u32),
    TextSize(i32),
    Fonts(FontPrefs),
    Discovery(DiscoveryPrefs),
    FailingSourcesLast(bool),
    BrowseStartTab(String),
    SearchFilter(SearchFilterPrefs),
    SearchListings(SearchListingsPrefs),
    ManualBrowserChecks(bool),
    RunSourceCode(bool),
    UserAgent(String),
    Sound(SoundPrefs),
    KeepMusicPlaying(bool),
    ResumeOnStart(bool),
    CheckUpdates(bool),
    DownloadsInBatterySaver(bool),
    DownloadsPopover(u32),
    AudioQuality(AudioQualityPrefs),
    Network(NetworkPrefs),
    Rail(RailPrefs),
    Transcription(TranscriptionPrefs),
    ReadAloud(ReadAloudPrefs),
    Privacy(PrivacyPrefs),
    Notifications(NotificationPrefs),
    Hidden(HiddenPrefs),
    LyricsCache(LyricsCachePrefs),
    LyricsTranslation(LyricsTranslationPrefs),
    ReaderAi(ReaderAiPrefs),
    VideoCards(VideoCardPrefs),
    Torrents(TorrentPrefs),
    Dictionary(DictionaryPrefs),
    Answers(AnswersPrefs),
    Import(ImportPrefs),
    #[serde(rename = "youtube")]
    YouTube(YouTubePrefs),
    Chips(ChipPrefs),
}

impl SettingChange {
    /// Column key of the stored row.
    pub fn key(&self) -> &'static str {
        match self {
            Self::Theme(_) => "theme",
            Self::Language(_) => "language",
            Self::MangaUpdateHours(_) => "mangaUpdateHours",
            Self::NovelReader(_) => "novelReader",
            Self::ShowNsfw(_) => "showNsfw",
            Self::ExplicitMusic(_) => "explicitMusic",
            Self::ContentOverrides(_) => "contentOverrides",
            Self::Accent(_) => "accent",
            Self::StartScreen(_) => "startScreen",
            Self::NavLabels(_) => "navLabels",
            Self::CoverStyle(_) => "coverStyle",
            Self::UnreadBadges(_) => "unreadBadges",
            Self::DownloadBadges(_) => "downloadBadges",
            Self::ResumeVideos(_) => "resumeVideos",
            Self::WatchedPercent(_) => "watchedPercent",
            Self::SeekSeconds(_) => "seekSeconds",
            Self::AutoSubtitles(_) => "autoSubtitles",
            Self::SubtitleLanguage(_) => "subtitleLanguage",
            Self::AutoplayNext(_) => "autoplayNext",
            Self::NextPromptSeconds(_) => "nextPromptSeconds",
            Self::VideoPlayer(_) => "videoPlayer",
            Self::LibraryDisplay(_) => "libraryDisplay",
            Self::Save(_) => "save",
            Self::Cache(_) => "cache",
            Self::Websites(_) => "websites",
            Self::Layout(_) => "layout",
            Self::AccentColor(_) => "accentColor",
            Self::CoverSize(_) => "coverSize",
            Self::MangaReader(_) => "mangaReader",
            Self::PlayerView(_) => "playerView",
            Self::Scrollbars(_) => "scrollbars",
            Self::Motion(_) => "motion",
            Self::TrackTables(_) => "trackTables",
            Self::Panels(_) => "panels",
            Self::Colors(_) => "colors",
            Self::DisabledSources(_) => "disabledSources",
            Self::AutoLoad(_) => "autoLoad",
            Self::WindowFrame(_) => "windowFrame",
            Self::Zoom(_) => "zoom",
            Self::TextSize(_) => "textSize",
            Self::Fonts(_) => "fonts",
            Self::Discovery(_) => "discovery",
            Self::FailingSourcesLast(_) => "failingSourcesLast",
            Self::BrowseStartTab(_) => "browseStartTab",
            Self::SearchFilter(_) => "searchFilter",
            Self::SearchListings(_) => "searchListings",
            Self::ManualBrowserChecks(_) => "manualBrowserChecks",
            Self::RunSourceCode(_) => "runSourceCode",
            Self::UserAgent(_) => "userAgent",
            Self::Sound(_) => "sound",
            Self::KeepMusicPlaying(_) => "keepMusicPlaying",
            Self::ResumeOnStart(_) => "resumeOnStart",
            Self::CheckUpdates(_) => "checkUpdates",
            Self::DownloadsInBatterySaver(_) => "downloadsInBatterySaver",
            Self::DownloadsPopover(_) => "downloadsPopover",
            Self::AudioQuality(_) => "audioQuality",
            Self::Network(_) => "network",
            Self::Rail(_) => "rail",
            Self::Transcription(_) => "transcription",
            Self::ReadAloud(_) => "readAloud",
            Self::Privacy(_) => "privacy",
            Self::Notifications(_) => "notifications",
            Self::Hidden(_) => "hidden",
            Self::LyricsCache(_) => "lyricsCache",
            Self::LyricsTranslation(_) => "lyricsTranslation",
            Self::ReaderAi(_) => "readerAi",
            Self::VideoCards(_) => "videoCards",
            Self::Torrents(_) => "torrents",
            Self::Dictionary(_) => "dictionary",
            Self::Answers(_) => "answers",
            Self::Import(_) => "import",
            Self::YouTube(_) => "youtube",
            Self::Chips(_) => "chips",
        }
    }

    /// Checks values the type system can't express.
    pub fn validate(&self) -> Result<(), String> {
        match self {
            Self::Theme(_)
            | Self::ShowNsfw(_)
            | Self::ExplicitMusic(_)
            | Self::Accent(_)
            | Self::StartScreen(_)
            | Self::NavLabels(_)
            | Self::CoverStyle(_)
            | Self::UnreadBadges(_)
            | Self::DownloadBadges(_)
            | Self::ResumeVideos(_)
            | Self::AutoSubtitles(_)
            | Self::AutoplayNext(_)
            | Self::Scrollbars(_)
            | Self::Motion(_)
            | Self::WindowFrame(_)
            | Self::FailingSourcesLast(_)
            | Self::SearchFilter(_)
            | Self::ManualBrowserChecks(_)
            | Self::RunSourceCode(_)
            | Self::KeepMusicPlaying(_)
            | Self::ResumeOnStart(_)
            | Self::CheckUpdates(_)
            | Self::DownloadsInBatterySaver(_)
            | Self::AudioQuality(_)
            | Self::Network(_)
            | Self::LibraryDisplay(_)
            | Self::Privacy(_)
            | Self::Notifications(_)
            | Self::Answers(_)
            | Self::VideoCards(_)
            | Self::YouTube(_)
            | Self::Chips(_) => Ok(()),
            Self::Import(prefs) => prefs.validate(),
            Self::LyricsCache(prefs) if prefs.forget_after_days > 3650 => {
                Err("Lyrics can be kept for at most ten years".into())
            }
            Self::LyricsCache(_) => Ok(()),
            Self::DownloadsPopover(count) if !(5..=100).contains(count) => {
                Err("The Downloads list shows 5 to 100 items".into())
            }
            Self::DownloadsPopover(_) => Ok(()),
            Self::BrowseStartTab(tab) => browse_tab_known(tab),
            Self::LyricsTranslation(prefs) => {
                let language = prefs.language.trim();
                if !language.is_empty() {
                    language_tag(language)?;
                }
                if prefs.local_model.len() > 100 {
                    return Err("a model id is at most 100 characters".to_owned());
                }
                Ok(())
            }
            Self::Hidden(prefs) => prefs.validate(),
            Self::ReaderAi(prefs) => prefs.validate(),
            Self::Torrents(prefs) => prefs.validate(),
            Self::Dictionary(prefs) => prefs.validate(),
            Self::SearchListings(prefs) => prefs.validate(),
            Self::ContentOverrides(overrides) => overrides.validate(),
            Self::Rail(prefs) => prefs.validate(),
            Self::ReadAloud(prefs) => prefs.validate(),
            Self::Transcription(prefs) => {
                if prefs.online_model.trim().len() > 200 {
                    Err("a model name is at most 200 characters".to_owned())
                } else {
                    Ok(())
                }
            }
            Self::Sound(prefs) => prefs.validate(),
            // What an HTTP header can carry: printable ASCII.
            Self::UserAgent(agent) => {
                if agent.len() <= 512 && agent.bytes().all(|byte| (32..127).contains(&byte)) {
                    Ok(())
                } else {
                    Err("a user agent is printable ASCII, up to 512 characters".to_owned())
                }
            }
            Self::Discovery(prefs) => {
                if prefs.region.is_empty()
                    || (prefs.region.len() == 2
                        && prefs.region.bytes().all(|byte| byte.is_ascii_alphabetic()))
                {
                    Ok(())
                } else {
                    Err(format!("{} isn't a country code", prefs.region))
                }
            }
            Self::Zoom(percent) => {
                if ZOOM_LEVELS.contains(percent) {
                    Ok(())
                } else {
                    Err(format!("{percent}% isn't an offered zoom"))
                }
            }
            Self::TextSize(percent) => {
                if TEXT_SIZES.contains(percent) {
                    Ok(())
                } else {
                    Err(format!("{percent}% isn't an offered text size"))
                }
            }
            Self::Fonts(prefs) => prefs.validate(),
            Self::NextPromptSeconds(seconds) => {
                if NEXT_PROMPT_SECONDS.contains(seconds) {
                    Ok(())
                } else {
                    Err(format!("{seconds} s isn't an offered prompt time"))
                }
            }
            Self::WatchedPercent(percent) => {
                if (50..=100).contains(percent) && percent % 5 == 0 {
                    Ok(())
                } else {
                    Err(format!("{percent}% isn't an offered watched point"))
                }
            }
            Self::SeekSeconds(seconds) => {
                if SEEK_SECONDS.contains(seconds) {
                    Ok(())
                } else {
                    Err(format!("{seconds} s isn't an offered seek step"))
                }
            }
            Self::VideoPlayer(prefs) => prefs.validate(),
            Self::Cache(prefs) => prefs.validate(),
            Self::Websites(prefs) => prefs.validate(),
            Self::Layout(prefs) => prefs.validate(),
            Self::MangaReader(prefs) => prefs.validate(),
            Self::PlayerView(prefs) => prefs.validate(),
            Self::TrackTables(prefs) => prefs.validate(),
            Self::Panels(prefs) => prefs.validate(),
            Self::Colors(colors) => colors.validate(),
            Self::AutoLoad(prefs) => {
                if prefs.cooldown_ms <= 10_000 {
                    Ok(())
                } else {
                    Err("Wait at most 10 seconds between pages".into())
                }
            }
            Self::DisabledSources(ids) => {
                if ids.len() > 2_000 || ids.iter().any(|id| id.is_empty() || id.len() > 300) {
                    Err("That isn't a list of sources".into())
                } else {
                    Ok(())
                }
            }
            Self::AccentColor(color) => {
                if is_hex_color(color) {
                    Ok(())
                } else {
                    Err(format!("{color} isn't a colour like #e5484d"))
                }
            }
            Self::CoverSize(percent) => {
                if COVER_SIZES.contains(percent) {
                    Ok(())
                } else {
                    Err(format!("{percent}% isn't an offered cover size"))
                }
            }
            Self::Save(prefs) => {
                if prefs.location == SaveLocation::Folder && prefs.folder_uri.is_none() {
                    Err("Pick a folder first".into())
                } else {
                    Ok(())
                }
            }
            Self::SubtitleLanguage(tag) if tag.is_empty() => Ok(()),
            Self::SubtitleLanguage(tag) => language_tag(tag),
            Self::NovelReader(prefs) => {
                if !NOVEL_TEXT_SIZES.contains(&prefs.text_size) {
                    Err(format!(
                        "{} px is outside the text sizes offered",
                        prefs.text_size
                    ))
                } else if !(12..=22).contains(&prefs.line_spacing) {
                    Err("That line spacing isn't offered".into())
                } else if !TTS_SPEEDS.contains(&prefs.tts_speed) {
                    Err("That reading speed isn't offered".into())
                } else if !NOVEL_INDENTS.contains(&prefs.indent) {
                    Err("That paragraph indent isn't offered".into())
                } else {
                    Ok(())
                }
            }
            Self::MangaUpdateHours(hours) => {
                if MANGA_UPDATE_HOURS.contains(hours) {
                    Ok(())
                } else {
                    Err(format!("{hours} hours is not an offered update interval"))
                }
            }
            Self::Language(tag) => language_tag(tag),
        }
    }
}

/// Checks a BCP 47-shaped language tag (`en`, `pt-BR`, `system`).
fn language_tag(tag: &str) -> Result<(), String> {
    let well_formed = (2..=35).contains(&tag.len())
        && tag
            .split('-')
            .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric()));
    if well_formed {
        Ok(())
    } else {
        Err(format!("\"{tag}\" is not a valid language tag"))
    }
}

// ---- Playback (ARCHITECTURE §6) ----

/// Where the bytes of a playable item come from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MediaSource {
    /// A remote stream. `headers` (Referer, User-Agent, Cookie, ...) are sent by the stream proxy,
    /// because the webview's media element can't set them itself.
    #[serde(rename_all = "camelCase")]
    Url {
        url: String,
        headers: std::collections::BTreeMap<String, String>,
    },
    /// A file on this device.
    #[serde(rename_all = "camelCase")]
    LocalFile { path: String },
    /// A YouTube video, played through YouTube's embedded player (M08).
    #[serde(rename_all = "camelCase")]
    YouTube { video_id: String },
    /// No stream yet: the resolver finds one from `music.stream` providers when it plays (M14).
    #[serde(rename_all = "camelCase")]
    Lookup {
        title: String,
        artist: Option<String>,
        album: Option<String>,
        duration_ms: Option<u32>,
    },
    /// A live stream: an internet radio station a `radio.directory` lists. It has no length and
    /// no end; it never seeks, crossfades, trims, downloads or records, and it's connected
    /// again when it drops.
    #[serde(rename_all = "camelCase")]
    Station {
        url: String,
        /// The directory's id for the station, and the provider that listed it: it hears when
        /// the station plays (`played`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        station_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        provider_id: Option<String>,
        /// The station's own website.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        homepage: Option<String>,
        /// Some directories know the stream is HLS even without a .m3u8 suffix.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        hls: bool,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        alternates: Vec<RadioStream>,
    },
}

impl MediaSource {
    /// A live stream (a radio station): no length, no seeking, no download.
    pub fn is_live(&self) -> bool {
        matches!(self, Self::Station { .. })
    }
}

impl QueueItem {
    /// See [`MediaSource::is_live`].
    pub fn is_live(&self) -> bool {
        self.source.is_live()
    }
}

/// What the resolver searches for: a track's metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackQuery {
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_ms: Option<u32>,
}

/// A song's length as Raygun learned it (M46.26), by the resolver's track key; `None` while
/// unknown.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackDuration {
    pub track_key: String,
    pub duration_ms: Option<u32>,
}

impl TrackQuery {
    /// The query for a queue item: its `Lookup` source, or its own metadata.
    pub fn for_item(item: &QueueItem) -> Self {
        match &item.source {
            MediaSource::Lookup {
                title,
                artist,
                album,
                duration_ms,
            } => Self {
                title: title.clone(),
                artist: artist.clone(),
                album: album.clone(),
                duration_ms: *duration_ms,
            },
            _ => Self {
                title: item.title.clone(),
                artist: item.artist.clone(),
                album: item.album.clone(),
                duration_ms: item.duration_ms,
            },
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MediaKind {
    #[default]
    Audio,
    Video,
}

/// What a caller provides to add something to the queue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct QueueItemInput {
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_ms: Option<u32>,
    pub artwork_url: Option<String>,
    pub media_kind: MediaKind,
    pub source: MediaSource,
    /// The source marks it explicit: lists and the player show "E".
    #[serde(default)]
    pub explicit: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct QueueItem {
    pub id: String,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_ms: Option<u32>,
    pub artwork_url: Option<String>,
    pub media_kind: MediaKind,
    pub source: MediaSource,
    /// The source marks it explicit: lists and the player show "E".
    #[serde(default)]
    pub explicit: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PlaybackStatus {
    Idle,
    Loading,
    Buffering,
    Playing,
    Paused,
    Ended,
    Error,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RepeatMode {
    #[default]
    Off,
    All,
    One,
}

/// Canonical player state, owned by Rust and mirrored by every client (UI, MCP, remote).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackState {
    pub status: PlaybackStatus,
    pub current_item_id: Option<String>,
    pub position_ms: f64,
    pub duration_ms: Option<f64>,
    /// 0.0 to 1.0.
    pub volume: f64,
    pub repeat: RepeatMode,
    pub shuffle: bool,
    pub error: Option<String>,
    /// Where the current item's stream came from when the resolver picked it (provider name).
    pub source_label: Option<String>,
    /// Playback speed, 0.5 to 2 (M46.8).
    pub rate: f64,
    /// When the sleep timer pauses playback (unix ms), if it's set to a time (M46.8).
    pub sleep_at: Option<f64>,
    /// The sleep timer pauses when the current song ends (M46.8).
    pub stop_after_current: bool,
    /// What the current song had to play didn't (its stream stopped working, or none was found
    /// at first): another source is being looked for, and the player says so meanwhile.
    #[serde(default)]
    pub looking_for_source: bool,
    /// The queue item skipped last because nothing played it, kept with `error` until a song
    /// plays: the skip notice offers to find a source for it.
    #[serde(default)]
    pub skipped_item_id: Option<String>,
    /// The player really waits for its song: a stream being found or loaded, or the engine
    /// buffering one. A file on this device (a download, a local song) never waits, nor does a
    /// song the engine already holds that only resumes (M46.53).
    #[serde(default)]
    pub waiting: bool,
    /// Smart Shuffle (a Smart Chip): the shuffled list has recommended songs mixed in
    /// (`QueueSnapshot::suggested`). Only with `shuffle`.
    #[serde(default)]
    pub smart_shuffle: bool,
    /// The current item is live (a radio station): no length, no seek bar, a LIVE mark.
    #[serde(default)]
    pub live: bool,
    /// What the live station says plays now (its ICY "now playing" title), shown under its name.
    #[serde(default)]
    pub stream_title: Option<String>,
    /// The live station dropped and is being connected again.
    #[serde(default)]
    pub reconnecting: bool,
    /// Scheduled wait before the next live connection attempt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reconnect_after_ms: Option<f64>,
}

/// The sleep timer (M46.8).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SleepTimer {
    Off,
    Minutes { minutes: u32 },
    EndOfTrack,
}

/// Speeds offered for music (M46.8).
pub const PLAYBACK_RATES: [f64; 9] = [0.5, 0.75, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct QueueSnapshot {
    pub items: Vec<QueueItem>,
    /// Indices into `items` in the order they will play (differs from `items` when shuffled).
    /// The current item is `PlaybackState::current_item_id`; the queue is only re-sent when its
    /// contents or order change, not on every track change.
    pub order: Vec<u32>,
    /// Where this queue was played from (the player's "Playing from"); `None` when it wasn't
    /// started from a page that says, or the queue is empty.
    #[serde(default)]
    pub context: Option<PlayContext>,
    /// Ids of the items Smart Shuffle added: recommended, not the list's own.
    #[serde(default)]
    pub suggested: Vec<String>,
}

/// A user or client request to the player.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum PlaybackControl {
    Play,
    Pause,
    Toggle,
    Next,
    Previous,
    #[serde(rename_all = "camelCase")]
    Seek {
        position_ms: f64,
    },
    SetVolume {
        volume: f64,
    },
    SetRepeat {
        mode: RepeatMode,
    },
    SetShuffle {
        enabled: bool,
    },
    /// Smart Shuffle on (shuffle too, with new suggestions each time) or off (its songs leave).
    SetSmartShuffle {
        enabled: bool,
    },
    #[serde(rename_all = "camelCase")]
    PlayItem {
        item_id: String,
    },
    #[serde(rename_all = "camelCase")]
    Remove {
        item_id: String,
    },
    Clear,
    /// Removes everything after the current item in play order, keeping it playing.
    ClearUpcoming,
    /// Moves a queued item before another in the play order, or to the end (M46.8).
    #[serde(rename_all = "camelCase")]
    Move {
        item_id: String,
        before_item_id: Option<String>,
    },
    /// Playback speed, one of `PLAYBACK_RATES` (M46.8).
    SetRate {
        rate: f64,
    },
    SetSleepTimer {
        timer: SleepTimer,
    },
}

/// An instruction for the active playback engine.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum EngineCommand {
    #[serde(rename_all = "camelCase")]
    Load {
        load_id: u32,
        url: String,
        /// `url` is an HLS playlist (through the proxy's `/media/` route, which brings its
        /// pieces through the proxy too): the engine plays it with its HLS reader.
        #[serde(default)]
        hls: bool,
        /// For native engines' media session (notification, lock screen).
        title: String,
        artist: Option<String>,
        artwork_url: Option<String>,
        start_ms: f64,
        autoplay: bool,
        volume: f64,
        /// This song's gain in dB: its own volume plus normalization (M46.12).
        gain_db: f64,
        /// Where the song ends (its end trim), ms; the engine reports `Ended` there.
        end_ms: Option<f64>,
        /// Fade from what plays now into this song over this long (a crossfade), ms; 0 cuts.
        fade_ms: f64,
        /// Measure this song's loudness and report it (it isn't known yet).
        measure: bool,
        /// A live stream (a radio station): no length, no seeking, never an end of its own.
        #[serde(default)]
        live: bool,
    },
    /// Plays a YouTube video in the embedded player hosted at `embed_url` (webview only). Only its
    /// volume can change: `gain_db` scales it down, never up.
    #[serde(rename_all = "camelCase")]
    LoadYouTube {
        load_id: u32,
        embed_url: String,
        video_id: String,
        start_ms: f64,
        autoplay: bool,
        volume: f64,
        gain_db: f64,
        end_ms: Option<f64>,
        fade_ms: f64,
    },
    Play,
    Pause,
    #[serde(rename_all = "camelCase")]
    Seek {
        position_ms: f64,
    },
    SetVolume {
        volume: f64,
    },
    /// Playback speed (M46.8); engines keep it across loads.
    SetRate {
        rate: f64,
    },
    /// The equalizer and effects for every song (M46.12); engines keep them across loads.
    SetEffects {
        sound: SoundPrefs,
    },
    /// The playing song's gain changed (its volume was edited), dB.
    #[serde(rename_all = "camelCase")]
    SetTrackGain {
        gain_db: f64,
    },
    /// The playing song's end trim changed, ms.
    #[serde(rename_all = "camelCase")]
    SetEnd {
        end_ms: Option<f64>,
    },
    /// Fades the playing song out over `fade_ms`, then stops (another engine takes over).
    #[serde(rename_all = "camelCase")]
    FadeOut {
        fade_ms: f64,
    },
    /// What the media session (notification, lock screen) shows for the item playing: a live
    /// station's name, with what it says plays now under it.
    NowPlaying {
        title: String,
        artist: Option<String>,
    },
    Stop,
}

/// What the engine observed. `load_id` ties it to a specific `Load`, so reports about a track
/// that has already been replaced are ignored.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EngineReport {
    pub load_id: u32,
    pub event: EngineEvent,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum EngineEvent {
    #[serde(rename_all = "camelCase")]
    Progress {
        position_ms: f64,
        duration_ms: Option<f64>,
    },
    Playing,
    Paused,
    Buffering,
    Ended,
    Error {
        message: String,
    },
    /// The song's integrated loudness, measured while it played (M46.12).
    Loudness {
        lufs: f64,
    },
}

// ---- Local music library (M07) ----

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LibraryStatus {
    /// Folders the library scans.
    pub roots: Vec<String>,
    pub track_count: u32,
    pub scanning: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ScanPhase {
    Discovering,
    Reading,
    Done,
    Failed,
}

/// Progress of a library scan, pushed as `LibraryScanEvent`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LibraryScanProgress {
    pub phase: ScanPhase,
    /// Audio files found under the roots.
    pub found: u32,
    /// New or changed files to read, and how many are done.
    pub to_read: u32,
    pub read: u32,
    pub removed: u32,
    /// Files that couldn't be read.
    pub failed: u32,
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LibraryAlbum {
    pub artist: String,
    pub title: String,
    pub year: Option<u32>,
    pub track_count: u32,
    pub artwork_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LibraryArtist {
    pub name: String,
    pub album_count: u32,
    pub track_count: u32,
    pub artwork_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LibraryTrack {
    pub id: String,
    pub title: String,
    /// The track's own artist (may differ from the album artist on compilations).
    pub artist: String,
    pub album_artist: String,
    pub album: String,
    pub track_no: Option<u32>,
    pub disc_no: Option<u32>,
    pub year: Option<u32>,
    pub duration_ms: Option<u32>,
    pub artwork_url: Option<String>,
}

/// Which part of the library to play.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PlaySelection {
    Album { artist: String, album: String },
    Artist { artist: String },
    AllTracks,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlayRequest {
    pub selection: PlaySelection,
    /// Track to start with; otherwise the first (or a random one when shuffling).
    pub start_track_id: Option<String>,
    pub shuffle: bool,
}

// ---- Extensions (ARCHITECTURE §7) ----

/// Where an extension was loaded from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionOrigin {
    /// Compiled into the app.
    BuiltIn,
    /// Loaded from the `extensions/` folder; overrides a built-in extension with the same id.
    Installed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionStatus {
    Loaded,
    Failed,
}

/// A provider an extension registered, e.g. a `music.metadata` search.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    /// Unique across extensions: `<extension id>/<provider id>`.
    pub id: String,
    pub extension_id: String,
    pub kind: String,
    pub name: String,
    /// A video source's own Search pill (M46.35: "YouTube", "PeerTube").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub search_pill: Option<String>,
    /// Its extension is rated `nsfw` or marked 18+ (`Settings::content_overrides`): the UI
    /// marks it 18+.
    #[serde(default)]
    pub adult: bool,
}

/// A source that met a browser check, whose site can be opened to pass it by hand
/// (`Settings::manual_browser_checks`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCheckTarget {
    pub extension_id: String,
    /// The source's name for people.
    pub source: String,
    /// The page that opens: the address of the request that met the check.
    pub url: String,
}

/// How a browser check opened by hand ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum BrowserCheckOutcome {
    /// The check was passed, and the source answered when asked again.
    Passed,
    /// The check was passed, but the source's request met a check again: the site doesn't let
    /// Raygun's requests through with the browser's pass.
    StillBlocked,
    /// The check was passed, but the source still failed, for another reason.
    StillFailing,
    /// The page loaded without asking for a check: the problem is something else.
    NoCheck,
    /// The browser closed before a check was passed, or before the page loaded.
    NotPassed,
}

/// What opening a browser check by hand did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCheckResult {
    pub outcome: BrowserCheckOutcome,
    /// How many of the browser's cookies the extension took.
    pub cookies: u32,
    /// The source's error when it was asked again and failed.
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionInfo {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: Option<String>,
    /// `safe`, `suggestive` or `nsfw`, as the extension says.
    pub content_rating: String,
    /// Rated `nsfw`, or marked 18+ by the user (`Settings::content_overrides`): its providers
    /// are hidden while NSFW is off.
    #[serde(default)]
    pub adult: bool,
    pub origin: ExtensionOrigin,
    pub status: ExtensionStatus,
    /// Why the extension failed to load, when it did.
    pub error: Option<String>,
    pub provides: Vec<String>,
    /// Host patterns the extension may reach (`archive.org`, `*.archive.org`).
    pub net: Vec<String>,
    pub providers: Vec<ProviderInfo>,
    pub settings: Vec<ExtensionSetting>,
    /// For a converted Nuclear plugin (M17): what works and what doesn't.
    pub compatibility: Option<CompatReport>,
    /// The icon its repository lists, through the cover cache (M46.2).
    pub icon: Option<String>,
    /// The site its sources read (the manifest's `website` or a Shosetsu script's `baseURL`),
    /// opened in Raygun's browser from a source's menu (M46.11).
    pub website: Option<String>,
    /// The name of the repository it was installed from (`Paraline`); none for one added on its
    /// own or copied into the extensions folder.
    pub repository: Option<String>,
    /// What it needs before it's asked anything (a key, an account, a sign-in); none when ready.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub needs_setup: Option<SetupNeed>,
    /// Where a site-scripts extension's scripts run in the websites browser: its match patterns
    /// (`https://*.youtube.com/*`).
    #[serde(default)]
    #[specta(optional)]
    pub sites: Vec<String>,
    /// Why it does nothing in Raygun, when it loaded and gives Raygun nothing to call (no
    /// providers, no site scripts): the Installed list says so and offers Remove.
    #[serde(default)]
    #[specta(optional)]
    pub not_for_raygun: Option<String>,
}

/// How much of a Nuclear plugin runs in Raygun (M17).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CompatReport {
    /// The original npm package name.
    pub package: String,
    /// The version of the converter that made it (1 when it wasn't recorded).
    pub converter: u32,
    /// Raygun provider kinds the plugin provides.
    pub supported: Vec<String>,
    /// Nuclear categories Raygun can't run (dashboard, playlists, ...).
    pub unsupported_categories: Vec<String>,
    /// Nuclear API domains the plugin calls that are stubs in Raygun.
    pub stubbed_apis: Vec<String>,
    /// UI modules it imports; they're inert in Raygun.
    pub ui_imports: Vec<String>,
}

/// A value of an extension setting: text and select choices are strings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(untagged)]
pub enum SettingValue {
    Boolean(bool),
    Number(f64),
    Text(String),
}

impl SettingValue {
    pub fn from_json(value: &serde_json::Value) -> Option<Self> {
        match value {
            serde_json::Value::Bool(flag) => Some(Self::Boolean(*flag)),
            serde_json::Value::Number(number) => number.as_f64().map(Self::Number),
            serde_json::Value::String(text) => Some(Self::Text(text.clone())),
            _ => None,
        }
    }

    pub fn to_json(&self) -> serde_json::Value {
        match self {
            Self::Boolean(flag) => serde_json::Value::Bool(*flag),
            Self::Number(number) => serde_json::Number::from_f64(*number)
                .map_or(serde_json::Value::Null, serde_json::Value::Number),
            Self::Text(text) => serde_json::Value::String(text.clone()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SettingKind {
    Text,
    Number,
    Boolean,
    Select,
}

/// A setting an extension declares, with its current value.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionSetting {
    pub key: String,
    pub label: String,
    pub kind: SettingKind,
    /// The choices of a `select`.
    pub options: Vec<String>,
    pub default: Option<SettingValue>,
    /// The user's value, or the default when they haven't set one.
    pub value: Option<SettingValue>,
    /// The extension can't work without it (a key, a secret, a server's address, a user name):
    /// while it's empty the extension is asked nothing.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub required: bool,
}

/// Why a source isn't asked anything until someone sets it up.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SetupReason {
    /// Settings it can't work without are empty (its settings page has them).
    Settings,
    /// Its own answers said its key or sign-in was refused; it's asked again once its settings
    /// change.
    Refused,
    /// A connected server without its sign-in: sign in again from Sources.
    SignIn,
}

/// What a source needs before Raygun asks it anything: a key, an account, a sign-in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetupNeed {
    pub reason: SetupReason,
    /// The labels of the required settings that are empty.
    pub missing: Vec<String>,
    /// What the source said, when its answers said it.
    pub detail: Option<String>,
}

/// A source waiting to be set up, for the places that list sources' answers: one line says how
/// many there are, and each links to where it's set up.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SourceSetup {
    pub extension_id: String,
    pub name: String,
    /// The kinds of its providers that would be asked (`music.metadata`, `lyrics`...): turned
    /// off ones and hidden 18+ ones left out.
    pub kinds: Vec<String>,
    pub need: SetupNeed,
    /// A connected server (Sources → Servers signs it in again); else an extension, set up on
    /// its page.
    pub server: bool,
}

/// A well-known repository the Repositories tab offers to add with one tap (M36).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SuggestedRepo {
    pub url: String,
    pub name: String,
    pub description: String,
    /// Already one of this device's repositories.
    pub added: bool,
}

/// A repository of installable extensions (an `index.json` URL).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionRepo {
    pub id: String,
    pub url: String,
    /// The index's own name, once it has been fetched.
    pub name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CatalogState {
    Available,
    Installed,
    UpdateAvailable,
    /// This device has a newer version than the repository (a built-in or development copy).
    NewerInstalled,
}

/// A Mihon extension's APK, downloaded and checked against its store: its package, version and
/// signing key (`Settings::run_source_code`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MihonApk {
    pub package: String,
    pub version_code: u32,
    /// The SHA-256 of its signing certificate, which matched the store's key.
    pub signer: Option<String>,
    pub size: u32,
    /// Whether this device runs it now; `note` says what happens instead.
    pub runnable: bool,
    pub note: String,
}

/// Whether this device can run a Mihon extension's own code (tier 2), for a source's details and
/// Settings (`Settings::run_source_code`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MihonRuntimeState {
    /// The platform and build can run it at all (desktop with a JRE, or Android).
    pub supported: bool,
    /// Everything it needs is in place (desktop: the tools are fetched).
    pub ready: bool,
    /// Whether the tools are being fetched right now.
    pub setting_up: bool,
    /// A one-line reason it isn't ready, for the UI.
    pub note: String,
}

/// An extension a repository offers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CatalogEntry {
    pub repo_id: String,
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: Option<String>,
    pub author: Option<String>,
    pub provides: Vec<String>,
    pub net: Vec<String>,
    pub content_rating: String,
    /// Rated `nsfw`, or marked 18+ by the user (`Settings::content_overrides`).
    #[serde(default)]
    pub adult: bool,
    /// The content's language (`en`, `multi`), when the repository says.
    pub lang: Option<String>,
    /// Package size in bytes (packages are capped at 10 MiB).
    pub size: u32,
    pub state: CatalogState,
    /// A Nuclear plugin, converted when installed (M17).
    pub nuclear: bool,
    /// The version on this device (built-in or installed), if any.
    pub installed_version: Option<String>,
    /// The icon the repository lists, through the cover cache (M46.2).
    pub icon: Option<String>,
    /// Why Raygun can't install it, for another app's plugins listed but not runnable (Kodi's
    /// Python add-ons) or ones that would do nothing here; `None` when it can.
    #[serde(default)]
    #[specta(optional)]
    pub unsupported: Option<String>,
    /// Which of those `unsupported` is: Raygun can't run it, or it isn't for Raygun at all.
    #[serde(default)]
    #[specta(optional)]
    pub unsupported_kind: Option<UnsupportedKind>,
    /// Where a site-scripts extension's scripts would run in the websites browser: its match
    /// patterns, as its repository lists them (checked against the package at install).
    #[serde(default)]
    #[specta(optional)]
    pub sites: Vec<String>,
}

/// Why a listed extension can't be installed (`CatalogEntry::unsupported`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum UnsupportedKind {
    /// Raygun can't run or convert it (yet): Kodi's Python add-ons, a Mihon extension whose code
    /// didn't convert.
    CantRun,
    /// It would do nothing in Raygun: it adds nothing Raygun calls (a mini player for another
    /// app, a theme, a scrobbler, a Kodi skin). The catalogue says "Not for Raygun".
    NotForRaygun,
}

/// What kind of server a connection is: servers people own, added by address and sign-in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ServerKind {
    Jellyfin,
    Emby,
    Subsonic,
    Navidrome,
    Audiobookshelf,
    Opds,
}

/// What adding a server asks for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ServerInput {
    pub kind: ServerKind,
    /// The server's address, or an OPDS catalogue's.
    pub address: String,
    #[serde(default)]
    pub username: String,
    /// The password, or the API key when `api_key` is set; empty for none.
    #[serde(default)]
    pub secret: String,
    #[serde(default)]
    pub api_key: bool,
}

/// A connected server, as Browse → Sources → Servers lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    /// The connection's extension id.
    pub id: String,
    pub kind: ServerKind,
    pub name: String,
    pub address: String,
    /// Who signed in; empty for API keys and open catalogues.
    pub username: String,
    /// What it brings, as provider kinds (`video.source`, `music.metadata`...).
    pub provides: Vec<String>,
    /// Why it isn't working (signed out, a load that failed), when it isn't.
    pub error: Option<String>,
}

/// What a Subsonic or Navidrome server keeps in step with Raygun, as its sync settings say
/// (device-local, per connection).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ServerSyncPrefs {
    /// Stars on the server and Raygun's Favorites, both ways.
    pub favorites: bool,
    /// The user's playlists on the server and Raygun's, both ways.
    pub playlists: bool,
    /// Songs played are counted on the server (its play counts, Last.fm or ListenBrainz there).
    pub scrobble: bool,
    /// Raygun's queue is kept on the server, for other apps (or Raygun elsewhere) to go on from.
    pub play_queue: bool,
}

impl Default for ServerSyncPrefs {
    fn default() -> Self {
        Self {
            favorites: false,
            playlists: false,
            scrobble: true,
            play_queue: false,
        }
    }
}

/// What the last sync with a server did.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ServerSyncReport {
    /// Songs starred on the server, and stars taken off.
    pub starred: u32,
    pub unstarred: u32,
    /// Songs added to Raygun's Favorites, and taken out.
    pub favorited: u32,
    pub unfavorited: u32,
    /// Playlists made or changed, on either side.
    pub playlists_made: u32,
    pub playlists_changed: u32,
    /// Songs the server doesn't have, left out there.
    pub not_on_server: u32,
}

/// A server's sync: its settings and how the last run went.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ServerSyncStatus {
    pub server_id: String,
    pub prefs: ServerSyncPrefs,
    /// When the last sync finished (Unix ms).
    pub synced_at: Option<f64>,
    pub report: Option<ServerSyncReport>,
    /// Why the last sync stopped, when it did.
    pub error: Option<String>,
    /// Whether a sync is running now.
    pub running: bool,
}

/// One repository's listing; a repository that couldn't be read reports why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RepoCatalog {
    pub repo: ExtensionRepo,
    pub entries: Vec<CatalogEntry>,
    pub error: Option<String>,
}

/// What an address added in Sources is (M46.52).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DetectedKind {
    /// A Stremio addon (its `manifest.json`).
    Addon,
    /// A repository of extensions, in one app's format.
    Repository,
    /// One extension on its own: a Raygun package, a Miru or Shosetsu script.
    Extension,
    /// A server people sign in to: Jellyfin, Emby, Subsonic, Audiobookshelf, an OPDS catalogue.
    Server,
}

/// Which app's format a repository or an extension is in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SourceFormat {
    Raygun,
    Nuclear,
    Shosetsu,
    Miru,
    #[serde(rename = "lnreader")]
    LnReader,
    Kodi,
    Mihon,
    /// A Stremio addon listed in a repository, or an addon that lists other addons (its
    /// `addon_catalog`), read as a repository of them.
    Stremio,
    /// A Nuvio repository (`manifest.json` with `scrapers`) or one of its providers.
    Nuvio,
}

/// An address read before it's added (Sources → Add), and what adding it brought.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DetectedSource {
    pub kind: DetectedKind,
    /// A repository's or an extension's format.
    pub format: Option<SourceFormat>,
    /// A server's kind.
    pub server: Option<ServerKind>,
    /// What it's added by: the addon's manifest, the repository's index, the extension's file,
    /// the server's address.
    pub url: String,
    pub name: String,
    pub description: Option<String>,
    /// Already on this device: the addon, the repository, the extension at this version, the
    /// server.
    pub added: bool,
    /// The addon, as the list shows it.
    pub addon: Option<StremioAddon>,
    /// What the repository lists, or the one extension.
    pub entries: Vec<CatalogEntry>,
    /// Why its extensions can't run here (a Kodi or Mihon repository), when they can't.
    pub note: Option<String>,
}

/// What a field's picker picks (M46.52).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PickTarget {
    File,
    Folder,
}

/// A file or folder picked for a field that takes a link or a path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PickedPath {
    /// Where it is: the path on this computer, or on Android the copy in Raygun's data folder.
    pub path: String,
    /// Its name, as the picker showed it.
    pub name: String,
}

/// An extension to install from a repository, as the catalogue lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionInstallRequest {
    pub repo_id: String,
    pub extension_id: String,
    pub name: String,
}

/// Where an install in the queue is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionInstallState {
    Queued,
    Installing,
    Done,
    Failed,
}

/// What the install running now does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionInstallPhase {
    Downloading,
    /// A Nuclear plugin converts, a Shosetsu script gathers its libraries, a package is checked.
    Converting,
    /// The files are written.
    Installing,
    /// The extensions load again with the new ones (once, at the end of a batch).
    Loading,
}

/// One install in the queue.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionInstall {
    pub repo_id: String,
    pub extension_id: String,
    pub name: String,
    pub state: ExtensionInstallState,
    /// While it installs.
    pub phase: Option<ExtensionInstallPhase>,
    /// Why it failed.
    pub error: Option<String>,
    /// When it ended (Unix ms).
    pub finished_at: Option<f64>,
    /// The batch it belongs to; failures of earlier batches stay listed until retried.
    pub batch: u32,
}

/// The extension install queue (one at a time, in the order asked).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionInstallStatus {
    /// Counts from 1; 0 before the first batch.
    pub batch: u32,
    /// Installs of this batch still queued or running, then ones that ended.
    pub items: Vec<ExtensionInstall>,
    /// This batch's installs, cancelled ones left out.
    pub total: u32,
    pub done: u32,
    pub failed: u32,
    pub cancelled: u32,
    /// Something installs, waits to, or the extensions load again.
    pub running: bool,
    /// The extension installing now, by name.
    pub current: Option<String>,
    pub phase: Option<ExtensionInstallPhase>,
}

/// Where an address of a list added in Sources → Add is (several at once, one after another in
/// the order pasted).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SourceQueueState {
    /// Waiting its turn.
    Waiting,
    /// Being looked at: what it is, and whether this device has it.
    Checking,
    /// Being added: the repository or the addon added, the extension installed.
    Adding,
    Added,
    /// This device has it: the addon, the repository, the extension at this version, the server.
    AlreadyAdded,
    /// A server, connected with a sign-in that waits for the person; the rest went on.
    NeedsSignIn,
    /// A Stremio addon to set up on its website first; the address it then gives is added.
    NeedsSetup,
    Failed,
    Cancelled,
}

/// One address of the list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SourceQueueItem {
    /// Tells it from the others while Raygun runs.
    pub id: u32,
    /// As pasted, trimmed.
    pub address: String,
    pub state: SourceQueueState,
    /// What it turned out to be, once looked at.
    pub kind: Option<DetectedKind>,
    pub format: Option<SourceFormat>,
    pub server: Option<ServerKind>,
    pub name: Option<String>,
    /// What it's added by; a server's address, for its sign-in.
    pub url: Option<String>,
    /// Where a Stremio addon that needs setting up is set up.
    pub configure_url: Option<String>,
    /// Why it wasn't added: a sentence, then the details.
    pub error: Option<String>,
    /// The list it came with; ones waiting for the person stay listed with later lists.
    pub batch: u32,
}

/// Sources → Add several: the addresses queued, looked at and added one at a time.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SourceQueueStatus {
    /// Counts from 1; 0 before the first list.
    pub batch: u32,
    /// In the order pasted.
    pub items: Vec<SourceQueueItem>,
    /// This list's addresses, cancelled ones included, then how many of them ended each way.
    pub total: u32,
    pub added: u32,
    pub already_added: u32,
    pub needs_sign_in: u32,
    pub needs_setup: u32,
    pub failed: u32,
    pub cancelled: u32,
    /// Something waits, is looked at or added, or the extensions installed load.
    pub running: bool,
    /// Offline Mode holds what waits until it ends.
    pub paused: bool,
    /// The extensions installed load (once, when nothing is left).
    pub loading: bool,
    /// What's looked at or added now: its name once known, else its address.
    pub current: Option<String>,
}

/// A list queued: how many of its addresses joined the queue, how many were left out as already
/// in it (or twice in the list), and how many didn't fit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SourceQueueAdded {
    pub queued: u32,
    pub duplicates: u32,
    pub over_limit: u32,
    pub status: SourceQueueStatus,
}

/// A track found by an online provider.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OnlineTrack {
    /// The provider's own id for the track, when it has one.
    pub external_id: Option<String>,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_ms: Option<u32>,
    pub artwork_url: Option<String>,
    /// Directly playable source, when the provider knows one (M14 resolves the others).
    pub source: Option<MediaSource>,
    /// The source marks it explicit (M46.36); hidden while Explicit music is off.
    #[serde(default)]
    pub explicit: bool,
}

/// One timed line of synced lyrics.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    pub time_ms: u32,
    pub text: String,
}

/// Lyrics for a track (M15): synced lines when a provider has them, else plain text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Lyrics {
    pub provider_name: String,
    /// Sorted by time; empty when only plain lyrics are known.
    pub synced: Vec<LyricLine>,
    pub plain: Option<String>,
    /// The song's lyrics offset (M46.12): show each line this much later, ms.
    #[serde(default)]
    pub offset_ms: i32,
    /// These are the person's own lyrics, not a source's (M46.12).
    #[serde(default)]
    pub edited: bool,
    /// The lines in other languages or romanized (M46.48), each aligned to these lines.
    #[serde(default)]
    pub translations: Vec<LyricsTranslation>,
}

impl Lyrics {
    /// The lines translations line up with: the synced lines' words, else the plain text's lines.
    pub fn line_texts(&self) -> Vec<&str> {
        if self.synced.is_empty() {
            self.plain
                .as_deref()
                .map(|plain| plain.lines().collect())
                .unwrap_or_default()
        } else {
            self.synced.iter().map(|line| line.text.as_str()).collect()
        }
    }
}

/// What lines under the lyrics are (M46.48).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LyricsTranslationKind {
    /// The words in another language.
    Translation,
    /// The original's sounds in Latin letters (romaji, pinyin, romanized Korean).
    Romanization,
}

/// Who made a translation of lyrics (M46.48).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LyricsTranslationOrigin {
    /// The lyrics' own source.
    Source,
    /// Another lyrics source's version of the song, matched to these lines.
    OtherSource,
    /// A translation model on this device.
    Device,
    /// A translator set up in Settings → AI.
    Ai,
}

/// Lyrics in another language, or romanized, line for line (M46.48).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LyricsTranslation {
    /// BCP 47 tag of what it's written in: a translation's language (`en`, `zh-Hans`); a
    /// romanization's is the original's with `-Latn` (`ja-Latn`), or `und-Latn`.
    pub language: String,
    pub kind: LyricsTranslationKind,
    pub origin: LyricsTranslationOrigin,
    /// Who made it: the source's or the translator's name; empty for this device.
    pub by: String,
    /// What made it: `device`, `ai:<provider id>`, or `source:<name>` for a lyrics source.
    #[serde(default)]
    pub translator: String,
    /// One per line of the lyrics (`Lyrics::line_texts`); empty where a line has none.
    pub lines: Vec<String>,
}

/// A translator that can translate a song's lyrics (M46.48), as the Translate menu lists it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LyricsTranslatorOption {
    /// `device`, or `ai:<provider id>`.
    pub id: String,
    /// The translator's kind; `None` for this device.
    pub kind: Option<AiProviderKind>,
    /// The provider's name; empty for this device.
    pub name: String,
    /// The models this device uses for it, from the AI catalogue.
    pub models: Vec<String>,
    /// What's still to download first, in bytes; 0 when it's ready.
    pub download_bytes: f64,
    /// It can translate into the language: this device has a model for it, a translator its key.
    pub supported: bool,
}

/// A lyrics translation being made (M46.48): lines done out of all of them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LyricsTranslationProgress {
    /// The song's track key.
    pub key: String,
    pub language: String,
    pub translator: String,
    pub done: u32,
    pub total: u32,
    /// Lines translated and kept so far: the song's lyrics show them now, the rest follow.
    pub saved: u32,
}

/// A chart a `music.charts` provider keeps (M46.9): its most played, trending, or a genre's top.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MusicChart {
    pub provider: ProviderInfo,
    /// The provider's own id, passed back for the songs.
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub artwork_url: Option<String>,
    /// The genre the chart belongs to, in the app's spelling ("Hip-Hop").
    pub tag: Option<String>,
    /// What kind of chart it is (M46.19).
    pub group: ChartGroup,
}

/// Kinds of chart (M46.19), in the order Browse → Music lists them.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, Type,
)]
#[serde(rename_all = "camelCase")]
pub enum ChartGroup {
    /// The most played overall.
    Top,
    /// Rising now.
    Trending,
    /// New releases.
    New,
    /// Spreading fast.
    Viral,
    Genre,
    Mood,
    Decade,
    /// Rising artists with smaller followings.
    Underground,
}

impl ChartGroup {
    /// A provider's name for the group; unknown ones are `None`.
    pub fn parse(text: &str) -> Option<Self> {
        Some(match text.trim().to_ascii_lowercase().as_str() {
            "top" => Self::Top,
            "trending" => Self::Trending,
            "new" => Self::New,
            "viral" => Self::Viral,
            "genre" => Self::Genre,
            "mood" => Self::Mood,
            "decade" => Self::Decade,
            "underground" => Self::Underground,
            _ => return None,
        })
    }
}

// ---- Importing songs (M46.21) ----

/// A song read from a link, a file, pasted text or a screenshot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportedSong {
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_ms: Option<u32>,
    pub artwork_url: Option<String>,
}

/// Songs read for importing, and what to call them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportedList {
    pub name: String,
    pub artwork_url: Option<String>,
    pub songs: Vec<ImportedSong>,
    /// The source shared only part of the list (Spotify's embed stops at 100 songs; the whole list
    /// comes through Spotify's Web API with the person's own app keys, Settings → Import).
    pub capped: bool,
    /// Songs made by joining a screenshot row with the artist line read as a row of its own.
    pub joined: Vec<JoinedSong>,
    /// For screenshots: which songs each picture gave, in the pictures' order.
    #[serde(default)]
    pub screenshots: Vec<ScreenshotSongs>,
    /// The reader that read the screenshots (an `ImportReader` id).
    #[serde(default)]
    pub reader: Option<String>,
}

/// The songs one screenshot gave: indexes into `ImportedList::songs` (a song read on two
/// screenshots is listed under both).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotSongs {
    pub picture: u32,
    pub songs: Vec<u32>,
}

/// Importing songs: which reader reads screenshots (an `ImportReader` id; `auto` = the best one
/// ready here: an AI provider that reads pictures, then PaddleOCR, Windows' own, ocrs), and the
/// Client ID of the person's own Spotify app for lists longer than the embed's 100 songs (its
/// secret is kept in the secrets store).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct ImportPrefs {
    pub reader: String,
    pub spotify_client_id: String,
}

impl Default for ImportPrefs {
    fn default() -> Self {
        Self {
            reader: IMPORT_READER_AUTO.to_owned(),
            spotify_client_id: String::new(),
        }
    }
}

/// What a scanned barcode (EAN-13, UPC-A, ISBN) is (v2.0.0): a CD's or record's release from
/// MusicBrainz with the music sources' albums that match it, a book from Open Library, or nothing
/// known (the number itself can still be searched).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BarcodeFind {
    #[serde(rename_all = "camelCase")]
    Album {
        code: String,
        title: String,
        artist: Option<String>,
        year: Option<u32>,
        /// The sources' albums that match it, best first.
        matches: Vec<MusicAlbum>,
    },
    #[serde(rename_all = "camelCase")]
    Book {
        code: String,
        title: String,
        authors: Vec<String>,
        cover_url: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Unknown { code: String },
}

/// The reader choice that picks the best one ready.
pub const IMPORT_READER_AUTO: &str = "auto";

impl ImportPrefs {
    pub fn validate(&self) -> Result<(), String> {
        let id = self.spotify_client_id.trim();
        if !id.is_empty() && (id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric())) {
            return Err("A Spotify Client ID is letters and digits".into());
        }
        if self.reader.is_empty() || self.reader.len() > 200 {
            return Err("Pick a text reader".into());
        }
        Ok(())
    }
}

/// A way of reading screenshots of song lists.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportReader {
    /// `windows`, `ocrs`, `paddle`, or `ai:<provider id>`.
    pub id: String,
    pub kind: ImportReaderKind,
    /// The provider's name for an AI reader.
    pub name: Option<String>,
    /// It reads now (built in, downloaded, or a provider set up).
    pub ready: bool,
    /// The catalogue model to download first, when it isn't ready.
    pub model: Option<String>,
    pub size_bytes: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ImportReaderKind {
    Windows,
    Ocrs,
    Paddle,
    Ai,
}

/// Where reading screenshots stands: picture `picture` (from 1) of `pictures` is at `stage`;
/// `rows` songs found in it so far.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgress {
    pub picture: u32,
    pub pictures: u32,
    pub stage: ImportStage,
    pub rows: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ImportStage {
    Preparing,
    Reading,
    Rows,
    Done,
}

/// A song of an `ImportedList` joined from two screenshot rows, and the rows as they were read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct JoinedSong {
    pub index: u32,
    pub parts: Vec<ImportedSong>,
}

/// A song after matching it against the music sources: what the best match added to it, which
/// source that was, and its stream when the source plays it directly.
/// Where imported songs go (M46.45): a new playlist, one the user has, or Favorites.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ImportTarget {
    New { name: String },
    Playlist { id: String },
    Favorites,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MatchedSong {
    pub song: ImportedSong,
    pub matched_by: Option<String>,
    pub source: Option<MediaSource>,
    /// Every source that has the song, best first (M46.31: the user can pick another).
    pub candidates: Vec<SongCandidate>,
    /// Not matched yet: importing keeps matching it in the background (M46.31).
    pub pending: bool,
}

/// One source's answer for an imported song (M46.31).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SongCandidate {
    pub provider_id: String,
    pub provider_name: String,
    pub track: OnlineTrack,
    /// The resolver's score; higher is a closer match.
    pub points: i32,
}

// ---- Made for You (M46.20) ----

/// Kinds of mix made for the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MixKind {
    /// The user's songs of a genre (or artist) with similar artists' songs.
    Daily,
    /// Songs the user hasn't heard, by artists like theirs; new each week.
    DiscoverWeekly,
    /// New releases by the user's artists.
    ReleaseRadar,
    /// The most played of the last 30 days.
    OnRepeat,
    /// Songs played a lot before but not lately.
    RepeatRewind,
    /// What the user plays at this time of day.
    TimeOfDay,
    /// Songs like an artist the user listens to (`seed`).
    BecauseYouListened,
    /// A source's radio for an artist (`seed`).
    ArtistRadio,
    /// The user's songs of a genre (`seed`) with the genre sources' songs.
    Genre,
    /// The same for a mood.
    Mood,
}

/// A mix with its songs. Its name is made by the UI from the kind, `seed` and `number`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Mix {
    /// Steady across days ("daily-1", "discover-weekly", "because-nina simone").
    pub id: String,
    pub kind: MixKind,
    /// The artist, genre, mood or time of day it's about.
    pub seed: Option<String>,
    /// A Daily Mix's number.
    pub number: Option<u32>,
    /// The first three main artists, for the description.
    pub artists: Vec<String>,
    /// Up to four covers, for the mosaic.
    pub artwork_urls: Vec<String>,
    pub tracks: Vec<OnlineTrack>,
}

/// A mix without its songs, for the shelves.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MixSummary {
    pub id: String,
    pub kind: MixKind,
    pub seed: Option<String>,
    pub number: Option<u32>,
    pub artists: Vec<String>,
    pub artwork_urls: Vec<String>,
    pub track_count: u32,
}

/// The "Your listening" numbers (QuietPlay's stat cards).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ListeningStats {
    pub plays_this_week: u32,
    pub minutes_this_week: u32,
    pub top_artist: Option<String>,
    pub top_song: Option<OnlineTrack>,
    /// The hour (0-23, the user's clock) they play most at.
    pub peak_hour: Option<u8>,
    /// Songs the user has played or saved.
    pub songs_known: u32,
    /// The artists played most now, the most first (Home's Your top artists), without hidden
    /// ones.
    #[serde(default)]
    pub top_artists: Vec<String>,
}

/// Made for You: today's mixes, and whether new ones are being made.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MadeForYou {
    pub mixes: Vec<MixSummary>,
    pub stats: ListeningStats,
    /// When the mixes were made (unix ms).
    pub made_at: Option<f64>,
    pub making: bool,
}

/// One source's songs for a genre or a mood (M46.19).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TagSongsRow {
    pub provider: ProviderInfo,
    /// What the source calls them ("Breakcore on ListenBrainz").
    pub name: String,
    pub tracks: Vec<OnlineTrack>,
}

/// A source that didn't answer, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SourceFailure {
    pub source: String,
    pub error: String,
}

/// Every source's songs for a genre or a mood (M46.19).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MusicTagSources {
    pub rows: Vec<TagSongsRow>,
    pub failures: Vec<SourceFailure>,
}

/// What open databases say about an artist (M46.14): the player's "About the artist" card.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArtistInfo {
    pub name: String,
    /// "Person", "Group", "Orchestra"...
    pub kind: Option<String>,
    /// A few sentences, plain text.
    pub bio: Option<String>,
    pub image_url: Option<String>,
    /// Where to read more (Wikipedia).
    pub url: Option<String>,
    /// Where they're from.
    pub origin: Option<String>,
    /// The years they were active: "1975" while still active, "1962–1970".
    pub active: Option<String>,
    /// A group's members.
    pub members: Vec<String>,
    pub provider_name: String,
}

/// People with one role on a song (M46.14): "Written by", "Produced by", "Guitar"...
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreditGroup {
    pub role: String,
    pub names: Vec<String>,
}

/// Who made a song (M46.14): the player's Credits card.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SongCredits {
    pub credits: Vec<CreditGroup>,
    /// The song's page at the source.
    pub url: Option<String>,
    pub provider_name: String,
}

/// An artist a music source knows (M46.9): Search → Music → Artists.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MusicArtist {
    pub provider: ProviderInfo,
    pub id: String,
    pub name: String,
    pub image_url: Option<String>,
}

/// An album a music source knows (M46.9): Search → Music → Albums.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MusicAlbum {
    pub provider: ProviderInfo,
    pub id: String,
    pub title: String,
    pub artist: Option<String>,
    pub year: Option<u32>,
    pub artwork_url: Option<String>,
    pub track_count: Option<u32>,
    /// What kind of release it is, when the source says (M46.36: an artist's discography).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub kind: Option<ReleaseKind>,
}

/// A release's kind (M46.36), as MusicBrainz and Deezer name them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ReleaseKind {
    Album,
    Single,
    Ep,
    Compilation,
    Live,
    Other,
}

impl ReleaseKind {
    /// Reads a source's word for it leniently; unknown words are `Other`.
    pub fn parse(word: &str) -> Self {
        match word.trim().to_ascii_lowercase().as_str() {
            "album" => Self::Album,
            "single" => Self::Single,
            "ep" => Self::Ep,
            "compilation" | "compile" => Self::Compilation,
            "live" => Self::Live,
            _ => Self::Other,
        }
    }
}

/// A place sound can come out of on this device (M46.43): the speaker, wired, Bluetooth or USB
/// headphones, HDMI. Desktop lists its own in the webview.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioOutput {
    pub id: String,
    pub name: String,
    /// `speaker`, `wired`, `bluetooth`, `usb` or `hdmi`.
    pub kind: String,
}

/// This device's outputs and the one picked (`None`: the system's choice).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioOutputs {
    pub outputs: Vec<AudioOutput>,
    pub chosen: Option<String>,
    /// The output the playing song's sound goes to, as the system routes it; `None` while
    /// nothing plays here or the system doesn't say.
    pub routed: Option<String>,
    /// Where the system sends music without a pick, when it says (Android 13 and later).
    pub system: Option<String>,
    /// The playing song is in YouTube's player, which plays where the system sends sound: a pick
    /// doesn't move it.
    #[serde(default)]
    pub web: bool,
    /// An output was picked and the system kept the playing song elsewhere.
    #[serde(default)]
    pub refused: bool,
}

/// An artist the user follows (M46.42): in the library and quick access, with alerts for new
/// releases when `alerts` is on.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FollowedArtist {
    pub name: String,
    pub image_url: Option<String>,
    /// Unix ms.
    pub followed_at: f64,
    pub alerts: bool,
}

/// A release found for a followed artist since the last check (M46.42).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArtistReleaseNews {
    pub artist: String,
    pub album: MusicAlbum,
    /// Unix ms.
    pub found_at: f64,
}

/// A concert or other event of an artist (M46.42), from a source's open data (MusicBrainz).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArtistEvent {
    pub name: String,
    /// `YYYY-MM-DD` (or less, as the source knows it).
    pub date: String,
    /// The venue and its city, when known.
    pub place: Option<String>,
    /// The event's page at the source.
    pub url: Option<String>,
    pub source: String,
}

/// A playlist a music source has (M46.39): Search → Music → Playlists.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MusicPlaylist {
    pub provider: ProviderInfo,
    pub id: String,
    pub title: String,
    /// Who made it (a user, or the service for its own).
    pub author: Option<String>,
    pub artwork_url: Option<String>,
    pub track_count: Option<u32>,
    /// One of the service's own (editorial) playlists.
    pub featured: bool,
}

/// A playlist with its songs, in order (M46.39).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MusicPlaylistDetail {
    pub playlist: MusicPlaylist,
    pub tracks: Vec<OnlineTrack>,
}

/// An album with its songs, in order (M46.9).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MusicAlbumDetail {
    pub album: MusicAlbum,
    pub tracks: Vec<OnlineTrack>,
}

/// Every source's charts (M46.9), and the sources that failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MusicCharts {
    pub charts: Vec<MusicChart>,
    /// `<provider name>: <error>` for each source that didn't answer.
    pub errors: Vec<String>,
}

/// What a song's tag says (M46.9): a genre a source gave, or a mood derived from genres.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, Type,
)]
#[serde(rename_all = "camelCase")]
pub enum TagKind {
    Genre,
    Mood,
}

/// One tag on a song (M46.9).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MusicTag {
    pub name: String,
    pub kind: TagKind,
}

/// A song's stored tags (M46.9), by the resolver's track key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackTags {
    pub track_key: String,
    pub tags: Vec<MusicTag>,
}

/// A tag across the user's saved songs, with how many have it (M46.9).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TagCount {
    pub name: String,
    pub kind: TagKind,
    pub count: u32,
}

/// One provider's answer to an online search.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSearchResult {
    pub provider: ProviderInfo,
    pub tracks: Vec<OnlineTrack>,
    pub error: Option<String>,
    /// Its search failed or found nothing: these songs were found in its charts instead
    /// (`Settings::search_listings`).
    #[serde(default)]
    pub from_listings: bool,
}

/// Everything a search found (M18).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SearchResults {
    /// Local library tracks matching every word of the query.
    pub library: Vec<LibraryTrack>,
    /// Tracks merged across providers, best first; empty unless two or more providers found some.
    pub top: Vec<OnlineTrack>,
    pub providers: Vec<ProviderSearchResult>,
}

/// One source's answer while a search still waits for the others, so Search shows the first
/// answers without waiting for the slowest source.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SearchProgress {
    /// What was searched for, trimmed as the search command trims it.
    pub query: String,
    /// How many sources the search asks.
    pub total: u32,
    pub part: SearchPart,
}

/// What one source answered, by kind of search.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SearchPart {
    Songs {
        result: ProviderSearchResult,
        /// A search asked without Search's song filters (Find a source), kept apart from
        /// Search's own answers for the same words.
        #[serde(default)]
        unfiltered: bool,
    },
    Artists {
        provider: ProviderInfo,
        artists: Vec<MusicArtist>,
    },
    Albums {
        provider: ProviderInfo,
        albums: Vec<MusicAlbum>,
    },
    Playlists {
        provider: ProviderInfo,
        featured: bool,
        playlists: Vec<MusicPlaylist>,
    },
}

/// A search someone made, kept on this device for Search's recent searches.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RecentSearch {
    pub query: String,
    /// What it looked through: Search's kind (`all`, `music`, `video`, `manga`, `novel`,
    /// `library`).
    pub kind: String,
    /// Unix ms.
    pub searched_at: f64,
}

// ---- Favorites, playlists, history (M18) ----

/// A track to save, from the player, the library or a search result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackInput {
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_ms: Option<u32>,
    pub artwork_url: Option<String>,
    /// Local files and lookups aren't stored; the track is found again by its key.
    pub source: Option<MediaSource>,
    /// The source marks it explicit: lists and the player show "E".
    #[serde(default)]
    pub explicit: bool,
}

/// Where something was played from (M46.37: Home's Your music shows the latest): an album, a
/// playlist, a mix, an artist, a chart, a podcast or a book, with the page that opens it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlayContext {
    /// `album`, `playlist`, `mix`, `artist`, `chart`, `tag`, `podcast`, `audiobook`,
    /// `favorites`, `downloaded` or `search` (the last three are only ever a queue's context).
    pub kind: String,
    pub name: String,
    pub subtitle: Option<String>,
    pub artwork_url: Option<String>,
    /// The page's path (`/music/album`) and its search parameters.
    pub to: String,
    pub search: std::collections::BTreeMap<String, String>,
    /// Unix ms; set when it's remembered.
    #[serde(default)]
    pub played_at: f64,
}

/// A track as saved in favorites, a playlist or history. Artwork comes from the local library when
/// the same song is there.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedTrack {
    /// The resolver's `artist|title` key: one favorite per key.
    pub track_key: String,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_ms: Option<u32>,
    pub artwork_url: Option<String>,
    /// A portable stream (http(s) or YouTube), when the track came with one.
    pub source: Option<MediaSource>,
    /// The same song is in this device's library.
    pub local: bool,
    /// When it was saved here (unix ms): a favorite's or a playlist item's date (M46.8).
    pub added_at: Option<f64>,
    /// Times it was played, from the history (M46.8).
    pub play_count: u32,
    /// The source marks it explicit: lists and the player show "E".
    #[serde(default)]
    pub explicit: bool,
}

/// Where a song is saved (M46.8): Favorites and the playlists that hold it. The Add to playlist
/// popover reads it and sends back what should be true.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackSaves {
    pub favorite: bool,
    pub playlist_ids: Vec<String>,
}

/// A saved song as lists mark it (M46.48): the key it's stored under, every key its copies answer
/// to (their names', and the names they show with the user's details), and where it's saved.
/// `music/trackKey.ts` finds a shown song among them with `sameSong`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedSong {
    pub track_key: String,
    pub song_keys: Vec<String>,
    pub favorite: bool,
    pub playlist_ids: Vec<String>,
}

/// What picking a source for a song does (M46.48): with `assign`, every saved copy, the queue
/// and the resolver's remembered pick take its stream (the download mode only downloads from
/// it); the details ticked become the song's own (Edit details reverts them). `source_name` is
/// the source's name, which the player shows the stream came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SourceChoice {
    pub assign: bool,
    pub source_name: Option<String>,
    pub title: bool,
    pub artist: bool,
    pub album: bool,
    pub cover: bool,
}

/// Where a saved song came from (M46.48): Import songs, and whether no source had it then.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackImportStatus {
    pub imported: bool,
    pub unavailable: bool,
}

/// What adding songs to a playlist did (M46.48): songs it already held stay out unless they're
/// added anyway.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistAdded {
    pub added: u32,
    pub already: u32,
}

/// An artist's page (M46.8): popular songs from the sources, and what the library has by them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArtistOverview {
    pub name: String,
    /// Songs the sources found for the name whose artists include it, without repeats.
    pub popular: Vec<OnlineTrack>,
    pub albums: Vec<LibraryAlbum>,
    pub tracks: Vec<LibraryTrack>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistSummary {
    pub id: String,
    pub name: String,
    pub item_count: u32,
    /// Up to four distinct artworks of the first items, for the cover.
    pub artwork_urls: Vec<String>,
    /// The songs `artwork_urls` are the covers of, in the same order: one that fails to load is
    /// looked for at other sources (`cover_fallback`), as in song lists.
    #[serde(default)]
    #[specta(optional)]
    pub artwork_songs: Option<Vec<TrackQuery>>,
    /// The cover the user picked (M46.45), shown instead of the artworks.
    pub cover_url: Option<String>,
    /// How long the items with a known length play together.
    #[serde(default)]
    #[specta(optional)]
    pub length: Option<CollectionLength>,
}

/// The summed length of a collection's items whose length is known.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CollectionLength {
    pub known_secs: u32,
    /// How many items have a known length (the rest add an unknown amount).
    pub known_count: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistItem {
    pub id: String,
    pub track: SavedTrack,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistDetail {
    pub playlist: PlaylistSummary,
    pub items: Vec<PlaylistItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub track: SavedTrack,
    /// Unix ms.
    pub played_at: f64,
}

/// Which saved tracks to play.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Collection {
    Favorites,
    #[serde(rename_all = "camelCase")]
    Playlist {
        id: String,
    },
    History,
    /// Songs downloaded into the app (M46.18).
    Downloaded,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CollectionPlayRequest {
    pub collection: Collection,
    /// Track to start with; otherwise the first (or a random one when shuffling). With `order`, an
    /// index into that order.
    pub start_index: Option<u32>,
    pub shuffle: bool,
    /// The tracks' keys in the order a sorted or filtered table shows them (M46.8); the
    /// collection's own order when missing. Keys not in the collection are skipped.
    #[serde(default)]
    pub order: Option<Vec<String>>,
}

// ---- MCP server (M19) ----

/// The MCP server's switch and how to reach it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub enabled: bool,
    /// `http://127.0.0.1:<port>/mcp` while it runs.
    pub url: Option<String>,
    /// The bearer token clients send. Device-local, never synced.
    pub token: String,
    /// Why it isn't running although enabled (e.g. no free port).
    pub error: Option<String>,
}

// ---- The server other devices link with and play through (M20, M46.15) ----

/// The server's switch, its address, and the open link code (M46.47).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStatus {
    pub enabled: bool,
    /// `http://<LAN IP>:<port>` while it runs.
    pub url: Option<String>,
    /// What this device's link QR code says (`raygun:link?at=…&code=…&name=…`), while a
    /// one-time code is open.
    pub link_text: Option<String>,
    /// `link_text` as a QR code (SVG markup).
    pub link_qr_svg: Option<String>,
    /// Unix ms when the open code stops working.
    pub link_expires_at: Option<f64>,
    pub error: Option<String>,
}

// ---- Connect (M46.15) ----

/// What one device sends another it plays on (M46.15): the same changes as its own player's.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ConnectCommand {
    /// Replaces the queue and starts `start_index` at `start_ms`; paused unless `play`.
    #[serde(rename_all = "camelCase")]
    Replace {
        items: Vec<QueueItemInput>,
        start_index: Option<u32>,
        shuffle: bool,
        start_ms: f64,
        play: bool,
        /// Where the queue was played from (`QueueSnapshot::context`).
        #[serde(default)]
        context: Option<PlayContext>,
        /// The play order (indexes into `items`) when a whole player moves (Connect's transfer):
        /// kept as it was, shuffled or not, instead of shuffled again.
        #[serde(default)]
        order: Option<Vec<u32>>,
        /// The repeat mode that goes with a moved player.
        #[serde(default)]
        repeat: Option<RepeatMode>,
        /// Smart Shuffle's songs among `items` (indexes) and whether it's on, with a moved player.
        #[serde(default)]
        suggested: Option<Vec<u32>>,
        #[serde(default)]
        smart_shuffle: Option<bool>,
    },
    #[serde(rename_all = "camelCase")]
    Enqueue {
        items: Vec<QueueItemInput>,
        play_now: bool,
    },
    #[serde(rename_all = "camelCase")]
    EnqueueNext { items: Vec<QueueItemInput> },
    #[serde(rename_all = "camelCase")]
    Control { control: PlaybackControl },
}

/// Another Raygun device this one can play on (M46.15).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConnectDevice {
    pub id: String,
    pub name: String,
    /// `host:port`.
    pub address: String,
    /// `phone` or `computer`.
    pub kind: String,
    /// It allowed this device before, so playing there asks nothing.
    pub paired: bool,
    /// Heard on the network, or reached at its address, this run.
    pub found: bool,
    /// Linked (M46.47): its sync id; the two keep each other in sync.
    pub sync_id: Option<String>,
    /// When the two last synced (Unix ms).
    pub last_sync_at: Option<f64>,
}

/// Playing on another device (M46.15): which one, and its player as it last reported.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConnectSession {
    pub device_id: String,
    pub device_name: String,
    /// `phone` or `computer`.
    pub device_kind: String,
    pub state: Option<PlaybackState>,
    pub queue: Option<QueueSnapshot>,
}

/// Where this device's player plays (M46.15).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConnectStatus {
    /// This device's name, as others see it.
    pub this_device: String,
    /// Set while playing on another device.
    pub session: Option<ConnectSession>,
    /// The device being asked, until it answers.
    pub asking: Option<String>,
    /// What went wrong last: a refusal, a device that went away.
    pub error: Option<String>,
}

/// Another device asks to play on this one (M46.15); `open` is false once it's answered or gone.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConnectRequest {
    pub id: String,
    pub name: String,
    pub open: bool,
}

// ---- Device sync (M21) ----

/// What a user can choose to sync between devices.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SyncKind {
    Settings,
    Library,
    History,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SyncPeerInfo {
    pub device_id: String,
    pub name: String,
    /// Groups of hex from the device's key, to compare by eye.
    pub fingerprint: String,
    pub address: Option<String>,
    /// Unix ms.
    pub paired_at: f64,
    pub last_sync_at: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SyncSessionInfo {
    pub id: u32,
    pub peer_name: String,
    /// Unix ms.
    pub started_at: f64,
    pub finished: bool,
    pub sent: u32,
    pub received: u32,
    /// Received rows that changed something on this device.
    pub changed: u32,
    pub error: Option<String>,
    pub undone: bool,
}

/// Device sync's switch, this device's identity, an open pairing, peers and the log.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub enabled: bool,
    pub device_name: String,
    pub fingerprint: String,
    /// The text another device pastes to pair, while a pairing code is open.
    pub pairing_text: Option<String>,
    /// `pairing_text` as a QR code (SVG markup).
    pub pairing_qr_svg: Option<String>,
    pub kinds: Vec<SyncKind>,
    pub peers: Vec<SyncPeerInfo>,
    pub log: Vec<SyncSessionInfo>,
    pub error: Option<String>,
}

// ---- Files to linked devices (M46.57) ----

/// What a device may send another as files (or, for song edits, as synced rows).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DeviceFileKind {
    /// Downloaded songs.
    Songs,
    /// Downloaded comic and book chapters.
    Chapters,
    /// Downloaded podcast episodes and audiobook chapters.
    Episodes,
    /// Covers picked in Edit details (with the details they belong to).
    Covers,
    /// Trims, volume, lyrics and their timing: synced rows, not files.
    SongEdits,
}

/// What this device sends one linked device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceFilesPrefs {
    pub kinds: Vec<DeviceFileKind>,
    /// Files go only while this device is on Wi-Fi (or Ethernet), never on mobile data.
    pub wifi_only: bool,
}

impl Default for DeviceFilesPrefs {
    fn default() -> Self {
        Self {
            kinds: Vec::new(),
            wifi_only: true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DeviceFilesDirection {
    Sending,
    Receiving,
}

/// A transfer going on now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceFilesTransfer {
    pub device_id: String,
    pub device_name: String,
    pub direction: DeviceFilesDirection,
    /// What goes now, and its kind (`song`, `chapter`, `episode`, `cover`).
    pub item_name: String,
    pub item_kind: String,
    /// Its place among those going this time (from 1), and how many go.
    pub index: u32,
    pub count: u32,
    pub done_bytes: f64,
    pub total_bytes: f64,
}

/// One linked device's file sending: the choices and how the last round went.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceFilesPeer {
    pub device_id: String,
    pub name: String,
    pub prefs: DeviceFilesPrefs,
    /// Unix ms the last round ended.
    pub last_at: Option<f64>,
    /// Items it has from this device, and items waiting to go.
    pub delivered: u32,
    pub waiting: u32,
    /// Why the last round stopped, or what's holding files back now (Offline Mode, battery
    /// saver, mobile data).
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceFilesStatus {
    pub peers: Vec<DeviceFilesPeer>,
    pub transfer: Option<DeviceFilesTransfer>,
}

// ---- Manga (M24) ----

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MangaSource {
    /// `<extension>/<provider>`.
    pub id: String,
    pub name: String,
    pub extension_id: String,
    /// False when the user disabled it: it stays listed, but searches skip it (M46.8).
    pub enabled: bool,
    /// Its own Search pill, when the source declares one (M46.35).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub search_pill: Option<String>,
    /// Its extension is rated `nsfw`: the UI marks it 18+.
    #[serde(default)]
    pub adult: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MangaBrowseMode {
    Popular,
    Latest,
    Search,
}

/// A title in a source's catalogue.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MangaCard {
    pub source_id: String,
    /// The source's id for the title.
    pub id: String,
    pub title: String,
    /// Through the local image proxy.
    pub cover_url: Option<String>,
    pub in_library: bool,
    /// The source marks it adult: the UI marks it 18+.
    #[serde(default)]
    pub adult: bool,
    /// Found by matching the source's listings, not by its search (which failed or found
    /// nothing).
    #[serde(default)]
    pub from_listing: bool,
    /// Who wrote it: the listing's, else what this device stored when the title was opened or
    /// saved (none for videos). A book without a cover gets one drawn with them.
    #[serde(default)]
    pub authors: Vec<String>,
    /// On the air now: a video source's live stream (its card is marked live, with its viewers).
    #[serde(default)]
    #[specta(optional)]
    pub live: Option<LiveNow>,
    /// A short line under the title, as the listing gives it (a live stream's channel and game).
    #[serde(default)]
    #[specta(optional)]
    pub subtitle: Option<String>,
    /// A folder of the source (a Kodi add-on's), opened as a list of its own rather than a title.
    #[serde(default)]
    #[specta(optional)]
    pub folder: bool,
}

/// A live stream as a source's listing describes it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LiveNow {
    /// People watching now, as the source counts them.
    #[serde(default)]
    pub viewers: Option<u32>,
    /// When it went live, Unix ms.
    #[serde(default)]
    pub started_at: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MangaListingPage {
    pub items: Vec<MangaCard>,
    pub has_next_page: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MangaChapterInfo {
    pub id: String,
    pub name: String,
    pub number: Option<f64>,
    pub volume: Option<String>,
    pub scanlator: Option<String>,
    /// Unix ms.
    pub date_upload: Option<f64>,
    pub read: bool,
    /// The page reached, while partly read.
    pub last_page: Option<u32>,
    pub total_pages: Option<u32>,
    /// Set once the chapter was queued for download (M28).
    pub download: Option<ChapterDownload>,
}

/// Where a song saved into the app stands (M46.10).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SongDownloadState {
    Queued,
    /// Downloading a source's file, or capturing a stream that plays (`kind` says which).
    Downloading,
    Done,
    Failed,
}

impl SongDownloadState {
    pub fn parse(text: &str) -> Self {
        match text {
            "downloading" => Self::Downloading,
            "done" => Self::Done,
            "failed" => Self::Failed,
            _ => Self::Queued,
        }
    }
}

/// How a song download is made: a source's file (yt-dlp's copy of a YouTube video included), or a
/// capture of a stream that plays but gives no file: its pieces joined, or its sound decoded in
/// the background and encoded (M46.49). A recording is a song only YouTube's player plays,
/// captured from a hidden player of its own (M46.52); recordings wait in a queue of their own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SongDownloadKind {
    File,
    Capture,
    Recording,
}

impl SongDownloadKind {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "file" => Some(Self::File),
            "capture" => Some(Self::Capture),
            "recording" => Some(Self::Recording),
            _ => None,
        }
    }
}

/// What a check found wrong with a downloaded song (M46.49).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SongDownloadProblemKind {
    /// Its file is gone.
    Missing,
    /// Its file changed size or doesn't decode.
    Damaged,
    /// The song was given another source after it downloaded (Find a source, a source switch).
    SourceChanged,
    /// The song's title or artist changed (Edit details) and the download was made for others.
    DetailsChanged,
    /// Its file holds too little of the song (M46.52): it streams instead until it's downloaded
    /// again.
    Partial,
}

/// A downloaded song that should download again: what's wrong, what it was and what it is now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SongDownloadProblem {
    pub kind: SongDownloadProblemKind,
    /// The source or names the download was made from (`partial`: how long the file is, `m:ss`).
    pub was: Option<String>,
    /// The song's source or names now (`partial`: how long the song is, `m:ss`).
    pub now: Option<String>,
    /// The file's own error, for More info.
    pub detail: Option<String>,
}

/// What Check downloads found (M46.49).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SongDownloadsChecked {
    pub checked: u32,
    /// Downloads with a problem now (each says which in its `problem`).
    pub problems: u32,
}

/// A song saved (or being saved) into the app to play offline (M46.10). It is also the payload of
/// `SongDownloadProgressEvent`, sent on every change of state or source and while it downloads.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SongDownload {
    pub id: String,
    pub track_key: String,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_ms: Option<u32>,
    /// A cover link through the image cache.
    pub artwork_url: Option<String>,
    pub state: SongDownloadState,
    /// How it's made: `file` or `capture` while downloading, and how it was made once done.
    pub kind: Option<SongDownloadKind>,
    /// Where the audio came from once done; while downloading, the source being tried now; while
    /// queued, the source picked for it, if any.
    pub provider: Option<String>,
    /// The saved file's extension ("mp3", "flac"...), once done.
    pub format: Option<String>,
    /// While downloading, what came so far; once done, the file's size.
    pub done_bytes: f64,
    pub total_bytes: Option<f64>,
    /// How far it is, 0–1, when known: the file's bytes, or how much of the song was captured.
    pub fraction: Option<f64>,
    /// How fast it downloads now, while it does.
    pub bytes_per_second: Option<f64>,
    /// Time left in ms, when known.
    pub eta_ms: Option<f64>,
    /// What went wrong, in a line for the listener.
    pub error: Option<String>,
    /// Each source's own error behind `error` ("More info").
    pub error_detail: Option<String>,
    /// Downloading again while the copy it had still plays (M46.49); that one is replaced once the
    /// new one is done.
    pub replacing: bool,
    /// What Check downloads found wrong with a downloaded song (M46.49).
    pub problem: Option<SongDownloadProblem>,
    /// A saved song taken off the Downloads list: it stays saved (Library → Downloaded) and plays
    /// offline, but the list leaves it out.
    pub unlisted: bool,
    /// Its place in the queue (unix ms): queued songs download earliest first.
    pub queued_at: f64,
    /// When it finished, or stopped with an error (unix ms).
    pub finished_at: Option<f64>,
}

/// Something for the webview to capture in the background, its sound reported with
/// `song_capture_report`: a stream the desktop app plays muted in a hidden media element at `speed`
/// (M46.49), or a YouTube video (`video_id`, both platforms, M46.52) played in a hidden YouTube
/// player of its own, whose sound Raygun's tap script reads inside the player's frame. A request
/// with neither `url` nor `video_id` stops the session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SongCaptureRequest {
    pub session: String,
    /// The stream through the proxy's `/media/` route.
    pub url: Option<String>,
    /// `hls`, `dash`, or `None` for a file.
    pub format: Option<String>,
    pub from_ms: f64,
    pub speed: f64,
    /// A YouTube video to capture instead of a stream.
    pub video_id: Option<String>,
    /// The YouTube embed host page its player loads in.
    pub embed_url: Option<String>,
    /// How the tap hears YouTube's player: `graph` (its sound through Web Audio, at `speed`) or
    /// `muted` (the player muted, so Android's audio focus stays with Raygun's own player, and its
    /// sound read from its capture).
    pub tap_mode: Option<String>,
}

/// What a background capture reports (M46.49).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SongCaptureReportKind {
    /// Sound: `pcm` holds what played from `start_ms` on.
    Sound,
    /// The stream waits for data at `start_ms`.
    Stalled,
    /// The stream ended.
    Ended,
    /// The stream can't play (`error` says why).
    Failed,
}

/// A piece of a background capture (M46.49).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SongCaptureReport {
    pub session: String,
    pub kind: SongCaptureReportKind,
    /// Where in the stream the piece starts, in ms.
    pub start_ms: f64,
    /// The audio context's sample rate: the stream's sound at `speed` times its own pace.
    pub rate: u32,
    pub channels: u32,
    /// The speed it played at.
    pub speed: f64,
    /// Base64 of little-endian 16-bit interleaved samples.
    pub pcm: Option<String>,
    /// The stream's length, when known.
    pub duration_ms: Option<f64>,
    pub error: Option<String>,
}

/// yt-dlp on this device (M46.47): YouTube downloads on desktop, and songs YouTube's own audio
/// files didn't give.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct YtDlpStatus {
    /// Desktop only: phones have no yt-dlp.
    pub supported: bool,
    /// Its version, when found (Raygun's `tools` folder or the PATH).
    pub version: Option<String>,
    /// FFmpeg found: videos above 360p need it to join picture and sound.
    pub ffmpeg: bool,
    /// yt-dlp or FFmpeg is being fetched now.
    pub installing: bool,
    /// How far the fetch is, 0 to 1, when its size is known.
    pub progress: Option<f64>,
    /// Why the last fetch failed.
    pub message: Option<String>,
}

/// What a YouTube address points at (M46.47).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum YouTubeLinkKind {
    Video,
    Playlist,
    Channel,
}

/// A YouTube address typed or pasted in Search (M46.47).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeLink {
    pub kind: YouTubeLinkKind,
    /// The video's, playlist's or channel's id.
    pub id: String,
    /// The address, tidied (`https://www.youtube.com/watch?v=<id>`).
    pub url: String,
    pub title: Option<String>,
    pub author: Option<String>,
    pub thumbnail_url: Option<String>,
}

/// What a yt-dlp download keeps (M46.47).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum YtDlpKind {
    Audio,
    Video,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum YtDlpState {
    Queued,
    Downloading,
    Done,
    Failed,
    Cancelled,
}

/// A YouTube video or its sound being saved with yt-dlp (M46.47), as Downloads lists it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct YtDlpJob {
    pub id: String,
    pub url: String,
    pub title: String,
    pub kind: YtDlpKind,
    pub state: YtDlpState,
    /// 0 to 1, once yt-dlp knows the size.
    pub progress: Option<f64>,
    /// Where the file went, as the user sees it.
    pub file: Option<String>,
    pub message: Option<String>,
}

/// Where a file saved from a website stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum WebsiteDownloadState {
    Queued,
    Downloading,
    Done,
    Failed,
    Cancelled,
}

/// A file saved from a site in Raygun's browser, as Downloads → Files lists it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WebsiteDownload {
    pub id: String,
    pub url: String,
    /// The file's name (the one it was saved under once done).
    pub name: String,
    pub mime: Option<String>,
    /// The site it came from (its host).
    pub site: Option<String>,
    /// Original web page. A temporary blob can be downloaded again there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_url: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub page_only: bool,
    pub state: WebsiteDownloadState,
    pub done_bytes: f64,
    pub total_bytes: Option<f64>,
    pub bytes_per_second: Option<f64>,
    /// The server takes ranges: a stopped download carries on where it was.
    pub resumable: bool,
    /// It's all here and is being made into the file that was asked for (a video's MP4, its
    /// sound alone): how far, 0 to 1.
    #[serde(default)]
    pub converting: Option<f64>,
    /// Where it goes, as the user sees it ("Download/Raygun", a picked folder's name).
    pub folder: String,
    /// Where it is once saved, as the user sees it.
    pub shown: Option<String>,
    pub error: Option<String>,
    /// Unix ms.
    pub created_at: f64,
}

/// What a saved song is written out as (M46.10).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AudioFileFormat {
    /// The bytes as downloaded (or the recording's FLAC).
    #[default]
    Original,
    Wav,
    Flac,
    /// Encoded with LAME at the Downloads audio quality (M46.18); an MP3 download is copied.
    Mp3,
}

/// A cover a source has for a song, an album or an artist (M46.36), offered in Edit details.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CoverOption {
    /// The image's address at the source (stored as is when picked).
    pub url: String,
    /// The source's name.
    pub source: String,
    /// What it's the cover of, when that isn't the thing edited (a song's album).
    pub of: Option<String>,
}

/// What the user edits the details of (M46.30): a song, an album or an artist; a playlist's
/// cover (M46.45).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DetailTarget {
    Song {
        query: TrackQuery,
    },
    Album {
        artist: Option<String>,
        album: String,
    },
    Artist {
        name: String,
    },
    /// Only its cover is the user's (its name is renamed with the playlist).
    Playlist {
        id: String,
    },
}

/// The user's own details (M46.30); `None` keeps what the source said. For an album `title` is
/// its title, for an artist their name; `artist` and `album` are songs' only.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DetailEdit {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub artwork_url: Option<String>,
}

/// A folder in Local Files (M46.27) and what its last scan found.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalFolder {
    pub id: String,
    pub name: String,
    /// Its path (or, without one, the address the picker gave).
    pub location: String,
    /// How Raygun reads it (M46.51).
    pub access: LocalFolderAccess,
    pub counts: LocalCounts,
    /// Unix ms.
    pub scanned_at: Option<f64>,
    pub scanning: bool,
    /// How far a running scan got with the comics and books it adds; `None` while it lists.
    pub progress: Option<LocalScanProgress>,
    /// Its songs and videos can't be read until media access is allowed (Android).
    pub needs_access: bool,
    /// The folder couldn't be opened at the last scan (moved, unplugged, or its access lost);
    /// what it added stays until it's back.
    pub missing: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalCounts {
    pub songs: u32,
    pub comics: u32,
    pub books: u32,
    pub videos: u32,
    /// Comics and books that couldn't be read or added.
    pub failed: u32,
    /// Songs and videos that can't play from where the folder is (a cloud or Downloads folder
    /// the picker gave without a path).
    pub unplayable: u32,
}

/// A Local Files scan adding comics and books: how many it has done of how many.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalScanProgress {
    pub done: u32,
    pub total: u32,
}

/// How Raygun reads a Local Files folder (M46.51).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LocalFolderAccess {
    /// By its path: a desktop folder, or one chosen in Raygun's own folder browser (Android).
    Path,
    /// Through the grant of Android's system folder picker (SD cards, USB drives, cloud folders).
    Tree,
    /// Raygun's own folder of songs and videos added one by one (the copies it keeps).
    Added,
}

/// What Local Files' folder browser shows of the phone's storage (M46.51).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LocalStorageView {
    /// Every file: access to all files is allowed (or a desktop, where nothing is asked).
    AllFiles,
    /// Songs, videos and pictures only: the media permissions. Other apps' books and comic
    /// archives (EPUB, CBZ, ZIP) stay hidden.
    Media,
    /// Nothing until media access is allowed.
    None,
}

/// One step of the folder browser's trail, the top first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalBrowseCrumb {
    pub name: String,
    pub path: String,
}

/// A folder inside the one shown.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalBrowseFolder {
    pub name: String,
    pub path: String,
    /// Files Raygun plays or reads in it and its folders; `None` when there were too many to
    /// count in time.
    pub items: Option<u32>,
}

/// A folder of the phone's storage in Local Files' folder browser (M46.51).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalBrowse {
    pub path: String,
    pub name: String,
    /// From the top of the storage down to this folder.
    pub trail: Vec<LocalBrowseCrumb>,
    /// Its folders holding anything Raygun plays or reads, by name.
    pub folders: Vec<LocalBrowseFolder>,
    /// Files Raygun plays or reads right in this folder.
    pub items: u32,
    pub view: LocalStorageView,
    /// Android can be asked for access to all files (11 and later).
    pub can_allow_all_files: bool,
    /// The folder is in Local Files already.
    pub added: bool,
}

/// A file Add files couldn't add, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalAddFailure {
    pub name: String,
    pub error: String,
}

/// What Add files added (M46.51): comics and books are imported, songs and videos copied into
/// Raygun's own Added files folder.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalFilesAdded {
    pub songs: u32,
    pub videos: u32,
    pub comics: u32,
    pub books: u32,
    pub failed: Vec<LocalAddFailure>,
    pub folders: Vec<LocalFolder>,
}

/// The file type a saved cover image gets (M46.26).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ImageFileFormat {
    Png,
    Jpeg,
    Webp,
    /// JPEG XL, lossless (M46.38).
    Jxl,
}

/// Where a saved cover image goes (M46.26).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ImageDestination {
    /// `Pictures/Raygun/`.
    Pictures,
    /// The folder picked for saving (Settings → Downloads).
    Folder,
}

/// Where saved songs are written (M46.10).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SongDestination {
    /// `Music/Raygun/<artist>/`.
    Music,
    /// The request's `folder`, else the folder picked in Settings → Downloads.
    Folder,
}

/// What saving songs as files did (M46.10).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SongsSaved {
    /// Where each file went, as the user sees it.
    pub saved: Vec<String>,
    /// `<title>: <why>` for each song that couldn't be written.
    pub failed: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DownloadState {
    Queued,
    Downloading,
    Done,
    Failed,
}

impl DownloadState {
    pub fn parse(text: &str) -> Self {
        match text {
            "downloading" => Self::Downloading,
            "done" => Self::Done,
            "failed" => Self::Failed,
            _ => Self::Queued,
        }
    }
}

/// Where a chapter's download stands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChapterDownload {
    pub state: DownloadState,
    pub pages_done: u32,
    pub pages_total: Option<u32>,
    pub error: Option<String>,
}

/// One row of the download queue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MangaDownloadItem {
    pub chapter_id: String,
    pub title_id: String,
    pub title: String,
    pub chapter: String,
    /// The title's medium: `manga` or `novel` (novel chapters share the queue).
    pub medium: String,
    pub download: ChapterDownload,
}

/// The download queue: chapters waiting, running or failed, plus how many are on the device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MangaDownloads {
    pub paused: bool,
    pub items: Vec<MangaDownloadItem>,
    pub downloaded: u32,
}

/// Progress of a library update (M28).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MangaUpdateStatus {
    pub running: bool,
    pub checked: u32,
    pub total: u32,
    pub new_chapters: u32,
    pub failed: u32,
    /// Unix ms of the last finished run.
    pub last_run_at: Option<f64>,
    /// The titles this session's last update couldn't check, and why.
    #[serde(default)]
    pub failures: Vec<UpdateFailure>,
}

/// A library title an update couldn't check.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateFailure {
    /// `manga`, `novel` or `video`: which page opens it.
    pub medium: String,
    pub source_id: String,
    pub remote_id: String,
    pub title: String,
    pub source_name: String,
    /// The source's error, for "More info".
    pub message: String,
}

/// A chapter a library update found.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MangaUpdateItem {
    /// `manga` or `novel`: which reader opens it.
    pub medium: String,
    pub title_id: String,
    pub source_id: String,
    pub remote_id: String,
    pub title: String,
    pub cover_url: Option<String>,
    pub chapter: MangaChapterInfo,
    /// Unix ms.
    pub found_at: f64,
    /// The title's authors: a book without a cover gets one drawn with them.
    #[serde(default)]
    pub authors: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MangaTitleView {
    pub id: String,
    pub source_id: String,
    pub source_name: String,
    pub remote_id: String,
    pub title: String,
    pub cover_url: Option<String>,
    pub authors: Vec<String>,
    pub artists: Vec<String>,
    pub description: Option<String>,
    pub genres: Vec<String>,
    pub status: String,
    pub url: Option<String>,
    pub in_library: bool,
    /// An adult title while NSFW content is hidden: the UI shows a notice instead (M35).
    pub hidden_nsfw: bool,
    /// Adult genres, or a source rated `nsfw`: the page marks it 18+.
    #[serde(default)]
    pub adult: bool,
    /// In the source's order (usually newest first).
    pub chapters: Vec<MangaChapterInfo>,
    /// Where "Continue" opens: the partly read chapter, else the first unread after the last read.
    pub continue_chapter_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MangaLibraryEntry {
    pub title_id: String,
    pub source_id: String,
    pub remote_id: String,
    pub title: String,
    pub cover_url: Option<String>,
    pub chapters: u32,
    pub unread: u32,
    /// For filters and tags (M39).
    pub genres: Vec<String>,
    pub status: String,
    /// Unix ms the title joined the library.
    pub added_at: f64,
    /// Unix ms of the last reading progress.
    pub last_read_at: Option<f64>,
    /// Unix ms of the newest chapter.
    pub latest_chapter_at: Option<f64>,
    /// Some chapter has progress.
    pub started: bool,
    pub downloaded: u32,
    pub category_ids: Vec<String>,
    /// The user's list (M46).
    pub list: Option<LibraryList>,
    pub favorite: bool,
    /// Kept at the top of the library (M46).
    pub pinned: bool,
    pub authors: Vec<String>,
    pub artists: Vec<String>,
    /// The source's name, for search (`source:`) and the list display.
    pub source_name: String,
    /// Unix ms the title was last checked for new chapters.
    pub refreshed_at: Option<f64>,
    /// Unix ms the newest chapter was found (Mihon's "chapter fetch date").
    pub latest_fetched_at: Option<f64>,
    /// Imported from the device (EPUB, comics).
    pub local: bool,
}

/// The user's lists for titles (M46, CloudStream's watch status). Each title is in at most one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LibraryList {
    Reading,
    Planned,
    Completed,
    OnHold,
    Dropped,
}

impl LibraryList {
    pub fn key(self) -> &'static str {
        match self {
            Self::Reading => "reading",
            Self::Planned => "planned",
            Self::Completed => "completed",
            Self::OnHold => "onHold",
            Self::Dropped => "dropped",
        }
    }

    pub fn from_key(key: &str) -> Option<Self> {
        Some(match key {
            "reading" => Self::Reading,
            "planned" => Self::Planned,
            "completed" => Self::Completed,
            "onHold" => Self::OnHold,
            "dropped" => Self::Dropped,
            _ => return None,
        })
    }
}

/// A title's list, favorite and pin, for its page (M46).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TitleMarks {
    pub in_library: bool,
    pub list: Option<LibraryList>,
    pub favorite: bool,
    pub pinned: bool,
}

/// A title picked from a source's search or listing for a bulk action (a search selection):
/// it may never have been opened. Stremio titles have source `stremio` and remote id
/// `<type>:<id>`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteTitleRef {
    pub source_id: String,
    pub remote_id: String,
    /// Its name as listed, for saying which one failed.
    pub title: String,
}

/// What a bulk action did: the titles' library ids, how many chapters or episodes it queued,
/// and the titles it couldn't do.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BulkResult {
    pub title_ids: Vec<String>,
    pub queued: u32,
    pub failed: Vec<BulkFailure>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BulkFailure {
    pub title: String,
    pub message: String,
}

/// A library title another one may duplicate (same name, another source; M46).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LibraryDuplicate {
    pub title_id: String,
    pub source_id: String,
    pub remote_id: String,
    pub title: String,
    pub source_name: String,
    pub cover_url: Option<String>,
    /// The title's authors: a book without a cover gets one drawn with them.
    #[serde(default)]
    pub authors: Vec<String>,
}

/// A user-named shelf in the manga or novel library (M39).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LibraryCategory {
    pub id: String,
    pub name: String,
    /// Its own display and sort, when the library keeps them per category (M46).
    pub display: Option<CategoryDisplay>,
}

/// A category's own display and sort (M46, Mihon's per-category settings).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CategoryDisplay {
    pub mode: LibraryDisplayMode,
    /// One of the library's sorts, as the UI names them (`title`, `lastRead`...).
    pub sort: String,
    pub descending: bool,
}

/// How library titles are laid out (M46, Mihon's display modes).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LibraryDisplayMode {
    /// The title over the cover's bottom edge.
    #[default]
    CompactGrid,
    /// The title under the cover.
    ComfortableGrid,
    CoverOnlyGrid,
    List,
}

/// What the library's tabs group by (M46).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LibraryTabs {
    /// The user's categories (Mihon).
    #[default]
    Categories,
    /// Favorites and the lists (CloudStream).
    Lists,
    None,
}

// ---- Websites and the built-in browser (M46.3) ----

/// The list of ad and tracker domains the built-in browser blocks.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Blocklist {
    /// HaGeZi's Multi NORMAL: ads, trackers, malware, few false positives.
    #[default]
    HageziMulti,
    /// HaGeZi's Light: the smallest.
    HageziLight,
    /// HaGeZi's PRO: the strictest.
    HageziPro,
    /// StevenBlack's unified hosts.
    StevenBlack,
    /// An address the user gave (domains, hosts or `||domain^` rules).
    Custom,
}

impl Blocklist {
    /// Where the list is downloaded from.
    pub fn url(self) -> Option<&'static str> {
        match self {
            Self::HageziMulti => Some(
                "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/multi-onlydomains.txt",
            ),
            Self::HageziLight => Some(
                "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/light-onlydomains.txt",
            ),
            Self::HageziPro => Some(
                "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/pro-onlydomains.txt",
            ),
            Self::StevenBlack => {
                Some("https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts")
            }
            Self::Custom => None,
        }
    }
}

/// One entry of a list the user arranges (M46.5): a tab, a section, a chip, a menu entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LayoutItem {
    pub id: String,
    pub visible: bool,
}

/// How the app's screens are arranged (M46.5): each list in the user's order, each entry shown
/// or hidden. One stored row; [`LayoutPrefs::normalized`] drops entries Raygun no longer has and
/// puts new ones at their default place, so an update never loses the user's order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct LayoutPrefs {
    /// The navigation tabs; hidden ones are listed in More.
    pub tabs: Vec<LayoutItem>,
    /// Library's media tabs (Audio, Comics, Books, Videos); the first shown is the default.
    pub library_media: Vec<LayoutItem>,
    /// Library → Audio's chips; the first shown is the default.
    pub audio_views: Vec<LayoutItem>,
    /// Home's sections.
    pub home_sections: Vec<LayoutItem>,
    /// Browse's tabs (Search, Sources, Extensions).
    pub browse_tabs: Vec<LayoutItem>,
    /// Browse → Sources' sections.
    pub browse_sections: Vec<LayoutItem>,
    /// More's entries.
    pub more_entries: Vec<LayoutItem>,
}

/// Every tab there is, in the default order: the four shown, then the ones that can be added.
pub const LAYOUT_TABS: [(&str, bool); 13] = [
    ("home", true),
    ("library", true),
    ("browse", true),
    ("more", true),
    ("watch", false),
    ("music", false),
    ("comics", false),
    ("books", false),
    ("podcasts", false),
    ("search", false),
    ("updates", false),
    ("downloads", false),
    ("settings", false),
];
pub const LAYOUT_LIBRARY_MEDIA: [(&str, bool); 6] = [
    // Every kind at once (M46.37), first so the Library opens on it.
    ("all", true),
    ("music", true),
    ("manga", true),
    ("novel", true),
    ("video", true),
    // Sites added by address (M46.3).
    ("websites", true),
];
pub const LAYOUT_AUDIO_VIEWS: [(&str, bool); 9] = [
    ("all", true),
    ("podcasts", true),
    ("audiobooks", true),
    ("playlists", true),
    ("favorites", true),
    ("downloaded", true),
    ("albums", true),
    ("artists", true),
    ("tracks", true),
];
pub const LAYOUT_HOME_SECTIONS: [(&str, bool); 24] = [
    // "Get started" (M46.37): shown while nothing is under way; closing it hides it.
    ("getStarted", true),
    ("continueAll", true),
    ("continueWatching", true),
    ("continueReading", true),
    ("continueListening", true),
    ("madeForYou", true),
    // Quick access's list as cards (was "Your music": `LAYOUT_RENAMED`).
    ("quickAccess", true),
    // The artists played most now, from Made for You's numbers.
    ("topArtists", true),
    ("recentlyPlayed", true),
    // New episodes of followed shows.
    ("newEpisodes", true),
    ("popularMusic", true),
    ("trendingMusic", true),
    // More rows from Browse all's kinds (M46.47).
    ("newReleases", true),
    // Releases found for followed artists (M46.42).
    ("followedReleases", true),
    ("popularVideos", true),
    ("popularComics", true),
    ("popularBooks", true),
    ("popularAudiobooks", true),
    ("popularPodcasts", true),
    ("charts", true),
    ("viralMusic", true),
    ("genres", true),
    ("decades", true),
    ("undergroundMusic", true),
];
pub const LAYOUT_BROWSE_TABS: [(&str, bool); 4] = [
    ("search", true),
    ("discover", true),
    ("sources", true),
    ("extensions", true),
];
/// Browse all, the tab Browse opens on unless `Settings::browse_start_tab` names another.
fn browse_start_tab() -> String {
    "discover".into()
}

fn check_updates() -> bool {
    true
}

/// A Browse start tab must be one of `LAYOUT_BROWSE_TABS`.
fn browse_tab_known(tab: &str) -> Result<(), String> {
    if LAYOUT_BROWSE_TABS.iter().any(|(id, _)| *id == tab) {
        Ok(())
    } else {
        Err(format!("{tab:?} isn't a Browse tab"))
    }
}

/// Servers people connect are listed in Sources with the addons and repositories (M46.52); their
/// music and books show here with every other source's.
pub const LAYOUT_BROWSE_SECTIONS: [(&str, bool); 5] = [
    ("video", true),
    // Music, podcast and audiobook sources (M46.52).
    ("audio", true),
    ("manga", true),
    ("novel", true),
    ("websites", true),
];
pub const LAYOUT_MORE_ENTRIES: [(&str, bool); 8] = [
    ("updates", true),
    ("downloads", true),
    ("categories", true),
    // Repositories, addons, servers and extensions in one place (M46.52).
    ("sources", true),
    ("ai", true),
    ("devices", true),
    ("settings", true),
    ("about", true),
];

/// Entries saved under an id they've since lost, with the id they have now: a stored layout keeps
/// their place and whether they show.
pub const LAYOUT_RENAMED: [(&str, &str); 1] = [("yourMusic", "quickAccess")];

/// An entry's id now, for one a stored layout may have saved under its old id.
fn current_id(id: &str) -> &str {
    LAYOUT_RENAMED
        .iter()
        .find(|(old, _)| *old == id)
        .map_or(id, |(_, new)| new)
}

/// `saved` in its order with only known ids (once each, renamed ones under their new id), then
/// every default it lacks, placed after the entry that comes before it by default.
fn arrange(saved: &[LayoutItem], defaults: &[(&str, bool)]) -> Vec<LayoutItem> {
    let mut items: Vec<LayoutItem> = Vec::with_capacity(defaults.len());
    for item in saved {
        let id = current_id(&item.id);
        let known = defaults.iter().any(|(default, _)| *default == id);
        if known && !items.iter().any(|other| other.id == id) {
            items.push(LayoutItem {
                id: id.to_owned(),
                visible: item.visible,
            });
        }
    }
    for (index, (id, visible)) in defaults.iter().enumerate() {
        if items.iter().any(|item| item.id == *id) {
            continue;
        }
        let at = defaults[..index]
            .iter()
            .rev()
            .find_map(|(before, _)| items.iter().position(|item| item.id == *before))
            .map_or(0, |position| position + 1);
        items.insert(
            at,
            LayoutItem {
                id: (*id).to_owned(),
                visible: *visible,
            },
        );
    }
    items
}

fn shows(items: &[LayoutItem], id: &str) -> bool {
    items.iter().any(|item| item.id == id && item.visible)
}

impl LayoutPrefs {
    /// Every list with Raygun's current entries, in the user's order where they set one.
    pub fn normalized(&self) -> Self {
        Self {
            tabs: arrange(&self.tabs, &LAYOUT_TABS),
            library_media: arrange(&self.library_media, &LAYOUT_LIBRARY_MEDIA),
            audio_views: arrange(&self.audio_views, &LAYOUT_AUDIO_VIEWS),
            home_sections: arrange(&self.home_sections, &LAYOUT_HOME_SECTIONS),
            browse_tabs: arrange(&self.browse_tabs, &LAYOUT_BROWSE_TABS),
            browse_sections: arrange(&self.browse_sections, &LAYOUT_BROWSE_SECTIONS),
            more_entries: arrange(&self.more_entries, &LAYOUT_MORE_ENTRIES),
        }
    }

    /// More and Settings can't be hidden (they lead everywhere else), Browse keeps Search, and
    /// every list that picks a default keeps something to show.
    pub fn validate(&self) -> Result<(), String> {
        let layout = self.normalized();
        if !shows(&layout.tabs, "more") {
            return Err("More can't be hidden: it leads to everything else".into());
        }
        if layout.tabs.iter().filter(|item| item.visible).count() < 2 {
            return Err("Keep at least one tab besides More".into());
        }
        if !shows(&layout.more_entries, "settings") {
            return Err("Settings can't be hidden from More".into());
        }
        if !shows(&layout.browse_tabs, "search") {
            return Err("Browse's Search can't be hidden".into());
        }
        if !layout.library_media.iter().any(|item| item.visible) {
            return Err("Keep at least one library tab".into());
        }
        if !layout.audio_views.iter().any(|item| item.visible) {
            return Err("Keep at least one Audio view".into());
        }
        Ok(())
    }
}

impl Default for LayoutPrefs {
    fn default() -> Self {
        Self {
            tabs: Vec::new(),
            library_media: Vec::new(),
            audio_views: Vec::new(),
            home_sections: Vec::new(),
            browse_tabs: Vec::new(),
            browse_sections: Vec::new(),
            more_entries: Vec::new(),
        }
        .normalized()
    }
}

/// The built-in browser and its blocker. One stored row; missing fields keep their defaults.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct WebsitePrefs {
    /// Listed ad and tracker domains are blocked.
    pub block_ads: bool,
    /// Popups and redirects to other sites no tap asked for are blocked.
    pub block_popups: bool,
    pub blocklist: Blocklist,
    /// For [`Blocklist::Custom`].
    pub custom_list_url: Option<String>,
    /// Sites open in desktop mode.
    pub desktop: bool,
    /// A page that plays keeps playing while the browser is off screen (Android: a media
    /// notification with its controls; desktop: a minimized window).
    pub background_play: bool,
    /// Enables the page media finder and download menus.
    pub video_downloads: bool,
    /// Slide to download on Android or use the video context menu on Windows.
    pub video_download_gesture: bool,
    /// Closing the visible tab in the tab list selects the row below, otherwise the first.
    pub next_tab_on_close: bool,
    /// Newly saved sites are also added to Quick access.
    pub auto_add_websites: bool,
    /// A site opens with the tabs it was left with, at the one shown last (Android).
    pub keep_tabs: bool,
    /// Site scripts turned off on a site: extension ids by the site's id.
    pub scripts_off: std::collections::BTreeMap<String, Vec<String>>,
}

impl Default for WebsitePrefs {
    fn default() -> Self {
        Self {
            block_ads: true,
            block_popups: true,
            blocklist: Blocklist::HageziMulti,
            custom_list_url: None,
            desktop: false,
            background_play: true,
            video_downloads: true,
            video_download_gesture: true,
            next_tab_on_close: true,
            auto_add_websites: false,
            keep_tabs: true,
            scripts_off: std::collections::BTreeMap::new(),
        }
    }
}

impl WebsitePrefs {
    pub fn validate(&self) -> Result<(), String> {
        if self.blocklist == Blocklist::Custom {
            let url = self.custom_list_url.as_deref().unwrap_or_default();
            if !url.starts_with("https://") && !url.starts_with("http://") {
                return Err("Enter the list's web address".into());
            }
        }
        Ok(())
    }

    /// Where the chosen list is downloaded from.
    pub fn list_url(&self) -> Option<String> {
        match self.blocklist {
            Blocklist::Custom => self.custom_list_url.clone(),
            list => list.url().map(str::to_owned),
        }
    }
}

/// Data to clear for one website. Clearing any combination keeps the site and its downloads.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WebsiteDataOptions {
    pub browser: bool,
    pub history: bool,
    pub bookmarks: bool,
    pub preferences: bool,
}

/// A website the user added.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Website {
    pub id: String,
    pub name: String,
    pub url: String,
    pub host: String,
    /// Its icon through the cover cache.
    pub icon: Option<String>,
    /// Where it was left, when it opens there rather than at `url`.
    pub last_url: Option<String>,
    pub block_ads: bool,
    /// The site-scripts extensions that run on its address, by name (turned off ones left out).
    #[serde(default)]
    pub scripts: Vec<String>,
}

/// A bookmark of the built-in browser (M46.59), one of a site's.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WebsiteBookmark {
    pub url: String,
    pub title: String,
    /// When it was added, ms since the epoch.
    pub added_at: f64,
}

/// An installed site-scripts extension, as Settings → Browse → Websites lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SiteScriptsInfo {
    pub extension_id: String,
    pub name: String,
    /// The sites its scripts name, for people (`youtube.com`; `*` for every site).
    pub sites: Vec<String>,
    /// The user's websites its scripts run on, each with its switch.
    pub websites: Vec<SiteScriptsWebsite>,
}

/// One of the user's websites a site-scripts extension runs on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SiteScriptsWebsite {
    pub id: String,
    pub name: String,
    pub on: bool,
}

/// The downloaded blocklist.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BlocklistStatus {
    /// Domains listed; 0 before the first download (a short built-in list is used then).
    pub domains: u32,
    /// Unix ms.
    pub updated_at: Option<f64>,
    pub source: Option<String>,
    pub error: Option<String>,
}

// ---- Image caches (M46.2) ----

/// The cache sizes offered, in megabytes.
pub const CACHE_SIZES_MB: [u32; 6] = [128, 256, 512, 1024, 2048, 4096];
/// How old a cached cover may get before it's checked again, in days; 0 never checks.
pub const COVER_REFRESH_DAYS: [u32; 5] = [0, 1, 3, 7, 30];
/// For how many songs where their covers came from is remembered (the most recently played or
/// seen first).
pub const COVER_SOURCE_SONGS: [u32; 5] = [5_000, 10_000, 25_000, 50_000, 100_000];
/// After how many days without being played or seen a song's other kept facts go; 0 keeps them.
pub const SONG_FACTS_DAYS: [u32; 5] = [0, 90, 180, 365, 730];

/// Image cache limits and refreshing, and how long what Raygun learned about songs is kept. One
/// stored row; missing fields keep their defaults.
///
/// What's kept of a song goes in tiers, by one recency (when it was last played or seen): its
/// cover picture first (the cover cache's least recently used, past `cover_cache_mb`), then the
/// record of which source gave its cover (past `cover_source_songs`), then everything else
/// (the stream that played it, its length, its lyrics: after `song_facts_days`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct CachePrefs {
    /// Covers, posters, thumbnails and icons. Library covers count but are never removed.
    pub cover_cache_mb: u32,
    /// Reader pages.
    pub page_cache_mb: u32,
    pub cover_refresh_days: u32,
    /// The page cache is emptied each time the app starts (Mihon's option).
    pub clear_pages_on_start: bool,
    /// Where covers came from is kept for this many songs, the most recently played or seen
    /// first; songs in the library keep theirs.
    pub cover_source_songs: u32,
    /// A song's other kept facts go this many days after it was last played or seen; 0 keeps
    /// them.
    pub song_facts_days: u32,
}

impl Default for CachePrefs {
    fn default() -> Self {
        Self {
            cover_cache_mb: 512,
            page_cache_mb: 512,
            cover_refresh_days: 7,
            clear_pages_on_start: false,
            cover_source_songs: 25_000,
            song_facts_days: 365,
        }
    }
}

impl CachePrefs {
    pub fn validate(&self) -> Result<(), String> {
        for size in [self.cover_cache_mb, self.page_cache_mb] {
            if !CACHE_SIZES_MB.contains(&size) {
                return Err(format!("{size} MB isn't an offered cache size"));
            }
        }
        if !COVER_REFRESH_DAYS.contains(&self.cover_refresh_days) {
            return Err(format!(
                "{} days isn't an offered refresh age",
                self.cover_refresh_days
            ));
        }
        if !COVER_SOURCE_SONGS.contains(&self.cover_source_songs) {
            return Err(format!(
                "{} songs isn't an offered number",
                self.cover_source_songs
            ));
        }
        if !SONG_FACTS_DAYS.contains(&self.song_facts_days) {
            return Err(format!(
                "{} days isn't an offered age",
                self.song_facts_days
            ));
        }
        Ok(())
    }
}

/// What Raygun keeps about songs (Settings → Data → Storage): how many songs it keeps facts for
/// and how many covers found at other sources it remembers.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SongMemoryUsage {
    /// Songs with anything kept about them (a stream that played, a length, lyrics, a cover).
    pub songs: u32,
    /// Covers found at other sources, with the source that gave each.
    pub cover_sources: u32,
}

/// A part of what Raygun stores, as Settings → Data → Storage lists it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum StorageArea {
    /// Covers, posters, thumbnails and icons (a cache).
    Covers,
    /// Reader pages (a cache).
    Pages,
    /// Files made for sharing (a cache).
    Shared,
    /// Artwork read from the music library's files; it comes back only with a rescan.
    MusicArt,
    /// Downloaded chapters, books, comics and videos: not a cache.
    Downloads,
    /// Pieces of torrents playing or shared on (a cache, `TorrentPrefs::cache_gb`).
    Torrents,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StorageUsage {
    pub area: StorageArea,
    pub bytes: f64,
    pub files: u32,
    /// The size limit, for caches that have one.
    pub limit_bytes: Option<f64>,
    /// Whether Clear is offered.
    pub clearable: bool,
    /// What storing pictures as JPEG XL saves, for the cache that does (covers).
    pub converted: Option<StorageSaving>,
}

/// Files a cache stores as JPEG XL: how many, what they took as they came, what they take now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StorageSaving {
    pub files: u32,
    pub original_bytes: f64,
    pub bytes: f64,
}

// ---- Saving outside the app and exports (M46.1) ----

/// Where finished downloads are also saved. The app always keeps its own copy.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SaveLocation {
    /// Only in the app.
    #[default]
    App,
    /// `Download/Raygun/` on the phone.
    Downloads,
    /// A folder the user picked.
    Folder,
}

/// How a manga chapter is written out.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ChapterFormat {
    #[default]
    Cbz,
    /// A folder of page images.
    Images,
}

/// Saving downloads and pages outside the app. One stored row; missing fields keep defaults.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct SavePrefs {
    pub location: SaveLocation,
    /// The picked folder (a Storage Access Framework tree URI) and its name.
    pub folder_uri: Option<String>,
    pub folder_name: Option<String>,
    pub chapter_format: ChapterFormat,
    /// Saved pages go to `Pictures/Raygun/<Title>/` rather than `Pictures/Raygun/`.
    pub pages_per_title: bool,
    /// How finished song downloads are also written out, when they are (M46.10).
    pub song_format: AudioFileFormat,
}

impl Default for SavePrefs {
    fn default() -> Self {
        Self {
            location: SaveLocation::App,
            folder_uri: None,
            folder_name: None,
            chapter_format: ChapterFormat::Cbz,
            pages_per_title: true,
            song_format: AudioFileFormat::Original,
        }
    }
}

/// The picked folder as Android sees it now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SaveFolderState {
    /// Raygun may still write there.
    pub granted: bool,
    pub name: Option<String>,
}

/// What an export writes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ExportFormat {
    /// Manga: one CBZ (with ComicInfo.xml) per chapter.
    Cbz,
    /// Manga: one PDF for everything chosen, a bookmark per chapter.
    Pdf,
    /// Manga: one PDF per chapter.
    PdfPerChapter,
    /// Manga: a folder of page images per chapter.
    Images,
    /// Novels: one EPUB book.
    Epub,
    /// Novels: one text file.
    Text,
    /// Videos: each downloaded episode as one file in the format it downloaded in (an HLS
    /// stream's segments joined: MPEG-TS or fragmented MP4).
    Video,
    /// Videos: MP4 with H.264 and AAC, copied when they're that already, else re-encoded.
    Mp4,
    /// Videos: Matroska, streams copied (re-encoded only where a phone can't carry them).
    Mkv,
    /// Videos: the sound alone, AAC in an M4A file (re-encoded unless it is AAC).
    M4a,
    /// Videos: the sound alone as MP3 (encoded unless it is MP3 already).
    Mp3,
}

/// Which chapters or episodes of each title an export takes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ExportScope {
    All,
    /// Only those already downloaded: nothing is fetched.
    Downloaded,
    Unread,
    /// From one chapter to another, inclusive, in reading order (one title).
    Range {
        from: String,
        to: String,
    },
    /// Exactly these.
    Chosen {
        ids: Vec<String>,
    },
}

/// Where an export's files go.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ExportDestination {
    /// `Download/Raygun/`.
    Downloads,
    /// The request's `folder`, else the folder picked in Settings → Downloads.
    Folder,
    /// The share sheet (one file).
    Share,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub medium: String,
    pub title_ids: Vec<String>,
    pub scope: ExportScope,
    pub format: ExportFormat,
    pub destination: ExportDestination,
    /// A folder chosen in the export sheet: with `destination` `folder`, files go there instead
    /// of the one set in Settings → Downloads.
    pub folder: Option<ExportFolder>,
    /// Videos: the source (a server's or an addon's name, as `export_video_sources` lists them)
    /// the episodes still to download take their links from.
    #[serde(default)]
    pub source: Option<String>,
}

/// The sources a video title's episodes can download from, for the export sheet's one choice.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportVideoSources {
    /// Best first: the one played last, then by how well each worked lately.
    pub sources: Vec<ExportVideoSource>,
    /// The one to preselect: the one played last for the title, else the best ranked.
    pub chosen: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportVideoSource {
    pub name: String,
    /// It played the title last.
    pub last_played: bool,
    /// It failed lately ("didn't work lately").
    pub failing: bool,
}

/// A folder exports can be written to: its tree URI on Android or its path on desktop.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportFolder {
    pub uri: String,
    pub name: String,
}

/// What an export would do, shown before it starts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportPlan {
    pub chapters: u32,
    /// Chapters that must download first.
    pub missing: u32,
    /// Files the export will write.
    pub files: u32,
    /// Why it can't run as asked, if so (e.g. a video stream with separate audio).
    pub problem: Option<String>,
    /// Videos: what each format does with the episodes downloaded so far.
    pub conversions: Vec<ExportConversion>,
}

/// What a video format does with the episodes already downloaded: streams copied as they are, or
/// re-encoded (the picture to H.264, the sound to AAC or MP3) where the format can't hold them as a
/// file every player plays.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportConversion {
    pub format: ExportFormat,
    /// The picture is re-encoded, for at least one episode.
    pub video: bool,
    /// The sound is re-encoded, for at least one episode.
    pub audio: bool,
    /// What's re-encoded from, as people know the codecs ("VP9", "Opus").
    pub from: Vec<String>,
    /// About how long writing the files takes, in seconds (when the lengths are known).
    pub seconds: Option<u32>,
    /// Re-encoding needs FFmpeg, which isn't on this computer yet.
    pub needs_ffmpeg: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ExportState {
    /// Waiting for chapters to download.
    Downloading,
    Writing,
    Done,
    Failed,
    Cancelled,
}

/// One export job, as Downloads → Exports lists it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportJob {
    pub id: String,
    /// The title, or "3 titles".
    pub label: String,
    pub medium: String,
    pub format: ExportFormat,
    pub destination: ExportDestination,
    pub state: ExportState,
    /// Chapters downloaded so far / needed, while downloading.
    pub downloaded: u32,
    pub to_download: u32,
    /// Chapters written so far / to write.
    pub written: u32,
    pub to_write: u32,
    /// Names of the files written.
    pub files: Vec<String>,
    /// Chapters left out (their download failed).
    pub failed_chapters: u32,
    /// Pages left out of a PDF (formats it can't hold).
    pub skipped_pages: u32,
    pub message: Option<String>,
    pub started_at: f64,
    /// How far the file being converted is, 0 to 1 (videos re-encoded or copied into a format).
    pub progress: Option<f64>,
}

/// A page of the manga reader, by its proxy URL.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PageRef {
    pub title_id: String,
    pub chapter_id: String,
    /// 0-based.
    pub index: u32,
    pub url: String,
}

/// The manga, novel and video libraries' display (M46). One stored row; fields missing from it
/// keep their defaults.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct LibraryDisplayPrefs {
    pub mode: LibraryDisplayMode,
    pub tabs: LibraryTabs,
    /// The number of titles on each tab.
    pub show_counts: bool,
    /// Each category keeps its own display and sort.
    pub per_category: bool,
    /// A play button on covers that continues reading or watching.
    pub continue_button: bool,
    /// A badge on titles imported from the device.
    pub local_badge: bool,
    /// Pinned titles come first whatever the sort.
    pub pins_on_top: bool,
}

impl Default for LibraryDisplayPrefs {
    fn default() -> Self {
        Self {
            mode: LibraryDisplayMode::CompactGrid,
            tabs: LibraryTabs::Categories,
            show_counts: true,
            per_category: false,
            continue_button: true,
            local_badge: true,
            pins_on_top: true,
        }
    }
}

/// How a title is read (M27).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ReaderMode {
    /// One continuous vertical strip.
    Webtoon,
    /// One page at a time, left to right.
    PagedLtr,
    /// One page at a time, right to left (most manga).
    PagedRtl,
}

impl ReaderMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Webtoon => "webtoon",
            Self::PagedLtr => "pagedLtr",
            Self::PagedRtl => "pagedRtl",
        }
    }

    pub fn parse(text: &str) -> Self {
        Self::chosen(text).unwrap_or(Self::Webtoon)
    }

    /// A title's own mode as stored; `None` (an empty value) follows the reader's default.
    pub fn chosen(text: &str) -> Option<Self> {
        match text {
            "webtoon" => Some(Self::Webtoon),
            "pagedLtr" => Some(Self::PagedLtr),
            "pagedRtl" => Some(Self::PagedRtl),
            _ => None,
        }
    }
}

/// What the reader needs for one chapter.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MangaChapterPages {
    pub title_id: String,
    pub title: String,
    /// How the chapter is read: the title's own mode, else the reader's default.
    pub reader_mode: ReaderMode,
    /// The title's own mode; `None` follows the default.
    pub own_reader_mode: Option<ReaderMode>,
    pub chapter: MangaChapterInfo,
    /// Through the local image proxy, in reading order.
    pub pages: Vec<String>,
    /// The chapter before and after this one in reading order.
    pub previous_chapter_id: Option<String>,
    pub next_chapter_id: Option<String>,
}

// ---- Backups (M30) and Settings → Data (M46.51) ----

/// One kind of data Settings → Data backs up, restores and clears.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, Type,
)]
#[serde(rename_all = "camelCase")]
pub enum DataCategory {
    /// Library → Comics, with chapters, what was read and categories.
    Comics,
    /// Library → Books.
    Books,
    /// Library → Videos.
    Videos,
    /// Followed podcasts and where each episode was left.
    Podcasts,
    Audiobooks,
    /// Sites added to the built-in browser.
    Websites,
    /// Playlists and favorite songs.
    Playlists,
    /// Quick access: its pins and when its pages were last played from.
    Pins,
    /// Songs played, videos watched and what was played from.
    History,
    /// Every setting but quick access's.
    Settings,
    /// Extensions, repositories, Stremio addons and connected servers.
    Sources,
    /// What was downloaded: backups keep the list, never the files.
    Downloads,
    /// Local Files' folders: where Raygun looks for songs, comics, books and videos on this
    /// device. Backups keep the list, and a restore adds back the folders this device has.
    LocalFiles,
    /// Recent searches.
    Searches,
    /// AI models and translators.
    AiModels,
    /// Covers, reader pages, lyrics, videos' AI subtitles and songs opened from other apps, kept
    /// to show or play them quickly; never backed up.
    Caches,
}

impl DataCategory {
    pub const ALL: [DataCategory; 16] = [
        DataCategory::Comics,
        DataCategory::Books,
        DataCategory::Videos,
        DataCategory::Podcasts,
        DataCategory::Audiobooks,
        DataCategory::Websites,
        DataCategory::Playlists,
        DataCategory::Pins,
        DataCategory::History,
        DataCategory::Settings,
        DataCategory::Sources,
        DataCategory::Downloads,
        DataCategory::LocalFiles,
        DataCategory::Searches,
        DataCategory::AiModels,
        DataCategory::Caches,
    ];

    /// Whether backups can hold it (caches are only cleared).
    pub fn backs_up(self) -> bool {
        self != DataCategory::Caches
    }
}

/// What a count in Settings → Data or a backup's index counts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DataItem {
    Titles,
    Chapters,
    Read,
    Episodes,
    Watched,
    Categories,
    Shows,
    Books,
    Sites,
    Playlists,
    PlaylistSongs,
    Favorites,
    Pins,
    /// Pages quick access sorts by when they were last played from.
    Played,
    Settings,
    Repositories,
    Extensions,
    Addons,
    Servers,
    /// Passwords, sign-ins and API keys.
    Secrets,
    Plays,
    /// Places music was played from (an album, a playlist…).
    Contexts,
    /// Downloaded songs.
    Songs,
    /// Downloaded videos.
    Videos,
    /// Downloads waiting or failed: entries without a file.
    Waiting,
    /// Files saved from websites.
    Files,
    /// Local Files' folders.
    Folders,
    Searches,
    Models,
    Translators,
    Covers,
    Pages,
    Lyrics,
    /// Videos with AI subtitles or translated subtitles kept.
    Subtitles,
    /// Songs other apps opened with Raygun, copied to play them.
    Opened,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DataCount {
    pub item: DataItem,
    pub count: u32,
    /// What its files take on this device, where it's files.
    pub bytes: Option<f64>,
}

/// Where clearing a category reaches.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DataScope {
    /// Linked devices remove it too: device sync carries the clear like any change.
    Synced,
    /// This device only.
    Device,
}

/// One category in Settings → Data: what's in it on this device.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DataUsage {
    pub category: DataCategory,
    pub counts: Vec<DataCount>,
    /// Bytes its files take (downloads, models, caches); 0 for rows in the database.
    pub bytes: f64,
    pub scope: DataScope,
}

/// What clearing downloads removes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DownloadsClear {
    /// Downloaded files and their entries. Copies saved outside Raygun stay.
    Files,
    /// Entries waiting or failed, which have no file yet.
    Records,
}

/// One category's counts in a backup.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupSection {
    pub category: DataCategory,
    pub counts: Vec<DataCount>,
}

/// What a backup file says about itself, read without unpacking the rest.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    /// The file's format version (1: before M46.51, read in full to describe it).
    pub version: u32,
    /// Unix ms.
    pub created_at: f64,
    pub device_id: String,
    /// The device's name as linked devices see it; empty for version 1.
    pub device_name: String,
    /// The Raygun that made it; empty for version 1.
    pub app_version: String,
    /// `android`, `windows`…; empty for version 1.
    pub platform: String,
    /// Whether passwords, sign-ins and API keys are inside, readable.
    pub secrets: bool,
    /// What it holds, category by category.
    pub sections: Vec<BackupSection>,
}

/// Where a backup was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum BackupPlace {
    /// Raygun's own data folder.
    App,
    /// `Download/Raygun` on the phone, `Downloads/Raygun` on a computer.
    Downloads,
    /// A folder picked for backups.
    Folder,
}

/// A backup found on this device.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    /// Names the file to read, restore or delete it; good until the next scan.
    pub id: String,
    pub name: String,
    pub place: BackupPlace,
    /// Its folder as shown ("Download/Raygun", a picked folder's name).
    pub folder: String,
    pub size_bytes: f64,
    /// Unix ms; the file's time.
    pub modified_at: f64,
    /// What it says about itself; `None` when it couldn't be read (`problem` says why).
    pub manifest: Option<BackupManifest>,
    pub problem: Option<String>,
}

/// A folder picked for backups, remembered so its backups are found again.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupFolder {
    /// Its path on a computer, its tree address on Android.
    pub uri: String,
    pub name: String,
    /// Unix ms of the last backup saved there.
    pub used_at: f64,
}

/// Where a backup can be saved.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupDestinations {
    /// The usual place, as shown.
    pub usual: String,
    pub usual_place: BackupPlace,
    pub folders: Vec<BackupFolder>,
    /// The last place used: a folder's `uri`, or `None` for the usual place.
    pub last: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupRequest {
    pub categories: Vec<DataCategory>,
    /// Passwords, sign-ins and API keys too, readable by anyone with the file.
    #[serde(default)]
    pub secrets: bool,
    /// A remembered folder's `uri`; `None` saves to the usual place.
    #[serde(default)]
    pub folder: Option<String>,
}

/// Titles of one Mihon source that Raygun has no source for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SkippedSource {
    pub name: String,
    pub titles: u32,
}

/// What a Mihon backup import brought in.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MihonImport {
    pub titles: u32,
    pub library_titles: u32,
    pub chapters: u32,
    pub read_chapters: u32,
    pub skipped: Vec<SkippedSource>,
}

/// The outcome of restoring or importing a backup.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BackupOutcome {
    /// A Raygun backup: rows read, rows that changed here, downloads and installs started again,
    /// and what couldn't come back (each a sentence).
    Raygun {
        received: u32,
        changed: u32,
        queued: u32,
        problems: Vec<String>,
    },
    Mihon {
        summary: MihonImport,
    },
}

// ---- Novels (M31) ----

/// One block of a novel chapter: text structure only, never source HTML.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TextBlock {
    Paragraph {
        text: String,
        /// The paragraph in parts when it holds formulas, raised or lowered text or text set in
        /// italics, bold or code; `text` is then its plain form (formulas as their text), which
        /// progress, search, translation and exports read.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[specta(optional)]
        parts: Option<Vec<TextPart>>,
        /// Set on a list item's paragraph, or an indented one: its mark and how deep it is.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[specta(optional)]
        list: Option<ListMark>,
    },
    Heading {
        text: String,
    },
    Separator,
    /// Through the local image proxy.
    Image {
        url: String,
    },
    /// A formula on a line of its own.
    Math {
        /// `<math>…</math>`: MathML elements and attributes only.
        mathml: String,
        /// The formula as text (its TeX, or a linear form such as `x² + 1`).
        text: String,
        /// The formula in words, for reading aloud.
        speech: String,
    },
    /// Code, or other text set out line by line, as written: its lines (`\n` between them) and
    /// spacing kept, shown in a monospaced font. Reading aloud passes over code.
    Code {
        text: String,
        /// The language a highlighter named (`latex`, `python`), in lower case.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[specta(optional)]
        language: Option<String>,
    },
    /// A table of data: rows of cells, header cells marked. `text` is its plain form (its
    /// caption, then a line a row, cells a tab apart), which progress, search and exports read.
    Table {
        text: String,
        rows: Vec<Vec<TableCell>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[specta(optional)]
        caption: Option<Vec<TextPart>>,
    },
}

impl TextBlock {
    /// A paragraph of plain text.
    pub fn paragraph(text: impl Into<String>) -> Self {
        Self::Paragraph {
            text: text.into(),
            parts: None,
            list: None,
        }
    }
}

/// A list item's mark, or an indented paragraph's depth ([`TextBlock::Paragraph`]'s `list`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ListMark {
    /// `•` (`◦`, `▪` deeper down), or the item's number or letter with its point (`3.`); empty
    /// for a further paragraph of an item, or an indented paragraph.
    pub marker: String,
    /// 1 for a list in the text, 2 for a list inside an item, and so on.
    pub depth: u8,
}

/// One cell of a [`TextBlock::Table`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TableCell {
    /// The cell's text in parts; `\n` in a text part breaks a line.
    pub parts: Vec<TextPart>,
    /// A header cell: of the table's head, or naming its row.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub header: bool,
    /// The columns the cell takes, when more than one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub colspan: Option<u16>,
    /// The rows the cell takes, when more than one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub rowspan: Option<u16>,
}

/// One part of a paragraph that holds more than plain text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TextPart {
    Text {
        text: String,
    },
    /// Raised text: an exponent, a footnote mark.
    Sup {
        text: String,
    },
    /// Lowered text: an index, a chemical formula's count.
    Sub {
        text: String,
    },
    /// A formula in the line.
    Math {
        mathml: String,
        text: String,
        speech: String,
    },
    /// Text set apart: in italics, bold or as code (a monospaced font), or several at once.
    Styled {
        text: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        #[specta(optional)]
        italic: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        #[specta(optional)]
        bold: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        #[specta(optional)]
        code: bool,
    },
    /// A picture in a table's cell (a symbol, what an example typesets), through the local
    /// image proxy.
    Image {
        url: String,
    },
}

/// What the novel reader needs for one chapter.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NovelChapter {
    pub title_id: String,
    pub title: String,
    /// `lastPage` and `totalPages` hold the character offset and length while partly read (the
    /// page and the page count for a PDF chapter).
    pub chapter: MangaChapterInfo,
    /// Empty for a PDF chapter, whose text `novel_pdf_text` reads.
    pub blocks: Vec<TextBlock>,
    pub previous_chapter_id: Option<String>,
    pub next_chapter_id: Option<String>,
    /// Set when the chapter is pages of a PDF document.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub pdf: Option<PdfChapter>,
}

/// A chapter read as the pages of a PDF document (a book from the device, or a source's chapter).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfChapter {
    /// Each page's picture through the local proxy (`/pdf/…`), in reading order; the reader adds
    /// `w=<pixels>` for the width it shows them at.
    pub pages: Vec<String>,
    /// The document's own number (from 1) of the chapter's first page.
    pub first_page: u32,
    /// How the pages are read: the title's own mode, else the comics reader's default.
    pub reader_mode: ReaderMode,
    pub own_reader_mode: Option<ReaderMode>,
    /// The document's bookmarks, in its order: an imported book's whole outline (the same in
    /// every chapter), a source's chapter only those among its pages.
    pub contents: Vec<PdfContentsEntry>,
}

/// One of a PDF's bookmarks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfContentsEntry {
    pub title: String,
    /// The chapter holding the page it leads to.
    pub chapter_id: String,
    /// The page it leads to, from 0, in that chapter's pages.
    pub page: u32,
    /// The document's own number of that page, from 1.
    pub page_number: u32,
    /// 0 for the top level.
    pub level: u32,
}

/// A PDF chapter's text, read from its pages.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfChapterText {
    pub blocks: Vec<TextBlock>,
    /// The block each page's text starts at, one per page (`blocks.len()` for a page without
    /// text at the end).
    pub page_starts: Vec<u32>,
}

/// A place in a PDF's text that matched a search.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfSearchHit {
    /// The chapter holding the page.
    pub chapter_id: String,
    /// The page within the chapter, from 0.
    pub page: u32,
    /// The document's own page number, from 1.
    pub page_number: u32,
    pub before: String,
    pub matched: String,
    pub after: String,
}

/// Where an imported book can be opened (M33).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportedBook {
    pub source_id: String,
    pub novel_id: String,
}

/// A title imported from the device (comics, M46): its source and the source's id for it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportedTitle {
    pub source_id: String,
    pub remote_id: String,
}

// ---- Reading aloud (M33) ----

/// One paragraph to read aloud; `id` is the block's index in the chapter.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct TtsParagraph {
    pub id: u32,
    pub text: String,
    /// A title (a heading block): Roman numerals heading it are read as numbers.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub heading: bool,
}

/// What reading aloud is asked to read (`tts_speak`). Speed, pitch, volume and voice are the
/// settings' (`NovelReaderPrefs::tts_speed`, `ReadAloudPrefs`), applied as they change.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TtsRequest {
    /// The chapter read: reports name it, and where reading stopped is kept for it.
    pub chapter_id: String,
    /// The book: the language chosen for it (`tts_set_language`), else the one it says it's in.
    #[serde(default)]
    pub title_id: String,
    /// The book's and the chapter's names, for the notification.
    pub title: String,
    pub chapter: String,
    /// The chapter's paragraphs, as speech gets them.
    pub paragraphs: Vec<TtsParagraph>,
    /// The paragraph reading starts from.
    pub from: u32,
    /// Where in paragraph `from` reading starts (UTF-16, a tap or a selection): from the
    /// sentence holding it.
    #[serde(default)]
    pub offset: Option<u32>,
    /// Started by the Read aloud button: where this chapter was left aloud, when it's around
    /// `from`, goes on from its sentence (and word) instead.
    pub resume: bool,
}

/// The language a book is read aloud in (the reader's options).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TtsLanguage {
    /// Chosen for the book (BCP 47); none: Auto.
    pub chosen: Option<String>,
    /// The language the book says it's in (its EPUB's, or its source's), which Auto reads in.
    pub book: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TtsState {
    /// Reading the sentence.
    Speaking,
    /// Paused on the sentence; Resume goes on from it.
    Paused,
    /// Finished the chapter.
    Ended,
    /// Stopped (from the reader, the notification or a headset).
    Stopped,
    Error,
}

/// Why reading aloud uses another voice than the one set, or stopped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TtsNotice {
    /// No downloaded voice speaks the book's language: the device's own voice reads it.
    NoVoice { language: Option<String> },
    /// No voice here speaks `language` (the book's, or a passage's): another voice reads it.
    OtherVoice { language: Option<String> },
    /// The downloaded voice couldn't be used: the device's own voice reads it.
    VoiceFailed,
    /// The voice engine stopped (no voice for the language, or it was taken away).
    EngineFailed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TtsUpdate {
    pub state: TtsState,
    pub chapter_id: String,
    pub paragraph: u32,
    /// The sentence being read, as UTF-16 offsets into the paragraph's text.
    pub start: u32,
    pub end: u32,
    pub notice: Option<TtsNotice>,
    /// The language the book is read in (BCP 47), when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub language: Option<String>,
}

/// One piece for a speech engine: `id` names it in reports (`:end` on the very last one).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SpeechLine {
    pub id: String,
    pub text: String,
    /// A passage in another language than the rest (BCP 47).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub language: Option<String>,
}

/// What the webview's speech engine does on desktop (M46.6).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SpeechCommand {
    /// Speaks `items` in order with the system's voices at `rate` and `pitch` (1 is normal) and
    /// `volume` (0–1), in `language` when it has a voice for it, after stopping anything playing.
    Speak {
        items: Vec<SpeechLine>,
        rate: f64,
        pitch: f64,
        volume: f64,
        language: Option<String>,
    },
    /// The clips' volume (0–1), at once.
    Volume {
        volume: f64,
    },
    /// Plays speech a downloaded voice made after the clips before it: 16-bit mono PCM as
    /// base64. `id` comes back in reports as it starts.
    Clip {
        id: String,
        #[serde(rename = "sampleRate")]
        sample_rate: u32,
        pcm: String,
        last: bool,
    },
    /// Holds the clips where they are, and goes on.
    Pause,
    Resume,
    Stop,
}

/// What reads books aloud (Settings → AI → Reading aloud).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ReadAloudEngine {
    /// The device's own text-to-speech voices.
    #[default]
    System,
    /// Piper's voices, downloaded to this device.
    Piper,
    /// Kokoro's voices, downloaded to this device.
    Kokoro,
}

impl ReadAloudEngine {
    /// The catalogue's engine name of its voice models.
    pub fn model_engine(self) -> Option<&'static str> {
        match self {
            Self::System => None,
            Self::Piper => Some("piper"),
            Self::Kokoro => Some("kokoro"),
        }
    }
}

/// How books are read aloud; the speed is the reader's (`NovelReaderPrefs::tts_speed`). Set in
/// Settings → AI → Reading aloud and in the reader's options.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct ReadAloudPrefs {
    pub engine: ReadAloudEngine,
    /// The voice each language is read with (`<model id>/<voice id>`), by primary language
    /// tag (`en`, `de`).
    pub voices: std::collections::BTreeMap<String, String>,
    /// Pitch in tenths, 5–20 (0.5–2).
    pub pitch: u32,
    /// Volume in percent, within [`READ_ALOUD_VOLUMES`].
    pub volume: u32,
    /// Long passages clearly in another language than the book's are read in that language.
    pub detect_languages: bool,
    /// Roman numerals in titles ("Chapter IV", a heading "II.") are read as numbers.
    pub roman_titles: bool,
    /// Also wherever one is clearly a numeral ("Henry VIII", "World War II").
    pub roman_everywhere: bool,
    /// Numbered titles as ordinals ("Chapter the fourth").
    pub roman_ordinals: bool,
    /// Downloaded voices make long sentences in pieces cut at commas too: they start sooner on
    /// slow devices, but each cut sounds like a sentence's end. Off, pieces end at semicolons,
    /// colons and dashes, and at a comma only while nothing waits to be heard (reading starts).
    pub split_at_commas: bool,
}

/// Read-aloud volumes offered, in percent.
pub const READ_ALOUD_VOLUMES: std::ops::RangeInclusive<u32> = 10..=100;

impl Default for ReadAloudPrefs {
    fn default() -> Self {
        Self {
            engine: ReadAloudEngine::System,
            voices: std::collections::BTreeMap::new(),
            pitch: 10,
            volume: 100,
            detect_languages: false,
            roman_titles: true,
            roman_everywhere: false,
            roman_ordinals: false,
            split_at_commas: false,
        }
    }
}

impl ReadAloudPrefs {
    pub fn validate(&self) -> Result<(), String> {
        if !(5..=20).contains(&self.pitch) {
            return Err("pitch is between 5 and 20 tenths".to_owned());
        }
        if !READ_ALOUD_VOLUMES.contains(&self.volume) {
            return Err("volume is between 10 and 100 percent".to_owned());
        }
        if self.voices.len() > 200
            || self
                .voices
                .iter()
                .any(|(language, voice)| language.len() > 16 || voice.len() > 200)
        {
            return Err("too many or too long voice choices".to_owned());
        }
        Ok(())
    }
}

/// A downloaded-voice model's voice, as Settings lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TtsVoice {
    /// `<model id>/<voice id>`.
    pub key: String,
    pub model_id: String,
    pub engine: ReadAloudEngine,
    pub name: String,
    /// BCP 47 (`en-US`, `de`).
    pub language: String,
    pub gender: Option<String>,
}

/// The voices this device can download and use.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TtsVoices {
    /// The voice engine's model for this device (downloaded with the first voice); none where
    /// downloaded voices don't run.
    pub runtime_id: Option<String>,
    pub voices: Vec<TtsVoice>,
}

// ---- AI: translators and models (M34) ----

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AiProviderKind {
    Claude,
    OpenAiCompatible,
    Deepl,
    /// A LibreTranslate server (self-hosted or public; key optional).
    LibreTranslate,
    /// MyMemory's free translations (anonymous; the key slot holds an optional email).
    MyMemory,
    /// An OpenAI-compatible transcription server (faster-whisper-server, whisper.cpp): only
    /// transcribes.
    WhisperServer,
    /// Google's Cloud Translation API (Basic, v2) with the user's API key. Its translations are
    /// shown with Google's attribution.
    Google,
}

impl AiProviderKind {
    /// Whether it translates text.
    pub fn translates(self) -> bool {
        self != Self::WhisperServer
    }

    /// Whether it hears speech (Settings → AI → Transcription).
    pub fn transcribes(self) -> bool {
        matches!(self, Self::OpenAiCompatible | Self::WhisperServer)
    }

    /// Whether it works without a key.
    pub fn key_optional(self) -> bool {
        !matches!(self, Self::Claude | Self::Deepl | Self::Google)
    }

    /// Whether a provider of this kind, with or without a key, can translate.
    pub fn can_translate(self, has_key: bool) -> bool {
        self.translates() && (has_key || self.key_optional())
    }
}

/// A configured translator. Its key stays in the secrets store; only a hint is shown.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AiProvider {
    pub id: String,
    pub kind: AiProviderKind,
    pub name: String,
    pub base_url: Option<String>,
    pub model: Option<String>,
    pub has_key: bool,
    /// The key's last four characters.
    pub key_hint: Option<String>,
}

/// Words to translate on their own (a selection in a book, a title to search for elsewhere):
/// from a language or detected, into one, with a translator.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TextTranslateRequest {
    pub text: String,
    /// The language it's written in, a BCP 47 tag; empty to detect it.
    #[serde(default)]
    pub from: String,
    pub to: String,
    /// Who translates: empty for this device (its models picked by language), an AI catalogue
    /// translation model (this device, that model first), or `ai:<provider id>`.
    #[serde(default)]
    pub translator: String,
    /// What the text is likely in when `from` is empty (the dictionary's answer, the book's
    /// language): said back when the translator doesn't tell.
    #[serde(default)]
    pub hint: String,
}

/// Words translated, and how.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TextTranslation {
    pub text: String,
    /// The language it was translated from: the one asked, else the one detected (by the
    /// translator, else from the hint or the words); empty when unknown.
    pub from: String,
    /// `from` was detected rather than asked.
    pub detected: bool,
    pub to: String,
    /// The translator, as asked (empty for this device's choice).
    pub translator: String,
    /// A provider's name; empty for this device.
    pub translator_name: String,
    /// A provider's kind; `None` for this device.
    pub kind: Option<AiProviderKind>,
    /// This device's models it went through, in turn.
    pub models: Vec<String>,
}

/// The languages and translator picked last for translating a selection: a book's own, else the
/// last anywhere.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TranslateChoice {
    /// Empty: detect.
    pub from: String,
    pub to: String,
    /// As [`TextTranslateRequest::translator`].
    pub translator: String,
}

/// A provider to add (no `id`) or change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderInput {
    pub id: Option<String>,
    pub kind: AiProviderKind,
    pub name: String,
    pub base_url: Option<String>,
    pub model: Option<String>,
    /// `null` keeps the stored key; an empty string removes it.
    pub key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AiModel {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub description: String,
    pub license: String,
    pub license_url: String,
    pub source_url: String,
    pub size_bytes: f64,
    pub installed: bool,
    /// Bytes received while a download is running.
    pub downloading: Option<f64>,
    /// What runs it, for models Raygun runs in more than one way: `anime4k` (the readers' upscale
    /// and restore layers run these on the graphics card), `ncnn` (no runner in this build yet).
    #[serde(default)]
    #[specta(optional)]
    pub engine: Option<String>,
}

/// Where a model's download is. `ai_model_download` answers with how it ended: `Installed`, or
/// `Cancelled` (nothing of it was kept, an installed copy stays as it was).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AiModelState {
    Downloading,
    Installed,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AiModelProgress {
    pub id: String,
    pub state: AiModelState,
    pub received_bytes: f64,
    pub total_bytes: f64,
    pub error: Option<String>,
}

// ---- Podcasts (M37) ----

/// A podcast in lists: subscriptions and directory results opened in the app.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PodcastSummary {
    pub id: String,
    pub feed_url: String,
    pub title: String,
    pub author: Option<String>,
    pub artwork_url: Option<String>,
    pub episodes: u32,
    pub unplayed: u32,
    /// Unix ms of the newest episode.
    pub latest_published_at: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EpisodeDownloadState {
    /// Waiting for another download to finish (M46.48: two at a time).
    Queued,
    Downloading,
    Done,
    Failed,
}

/// What a show's or book's episodes are sorted by (M46.48).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EpisodeSort {
    /// Release date.
    Date,
    /// Episode number, or a book's chapter order.
    Number,
    Title,
    Duration,
    /// Started ones, then the rest not played, then the played.
    Unplayed,
}

/// Which episodes show (M46.48); several at once must all hold.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EpisodeFilter {
    Unplayed,
    Started,
    Downloaded,
}

/// How a show's or book's episodes list, kept per show (M46.48).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeOrder {
    pub sort: EpisodeSort,
    /// Newest, highest, longest or last first.
    pub descending: bool,
    pub filters: Vec<EpisodeFilter>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeDownload {
    pub state: EpisodeDownloadState,
    pub received_bytes: f64,
    pub total_bytes: Option<f64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PodcastEpisode {
    /// Kept for its progress after disappearing from the feed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unlisted: bool,
    pub id: String,
    pub podcast_id: String,
    pub podcast_title: String,
    pub title: String,
    pub description: Option<String>,
    /// Unix ms.
    pub published_at: Option<f64>,
    pub duration_ms: Option<f64>,
    /// Where listening stopped (0 when played or not started).
    pub position_ms: f64,
    pub played: bool,
    pub artwork_url: Option<String>,
    pub video: bool,
    pub download: Option<EpisodeDownload>,
    /// The episode's number (`itunes:episode`), or a chapter's place in its book (M46.48).
    pub number: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PodcastView {
    pub id: String,
    pub feed_url: String,
    pub title: String,
    pub author: Option<String>,
    pub description: Option<String>,
    pub artwork_url: Option<String>,
    pub link: Option<String>,
    pub subscribed: bool,
    /// As `order` lists them (M46.48; newest first unless changed).
    pub episodes: Vec<PodcastEpisode>,
    pub order: EpisodeOrder,
    /// `order` isn't the kind's own (M46.48).
    pub custom_order: bool,
    /// Every episode, shown or filtered out.
    pub episode_count: u32,
    /// Episodes with a download (finished, under way or failed), shown or filtered out.
    pub downloaded: u32,
    /// The speed its episodes play at, when it has its own (M46.48).
    pub speed: Option<f64>,
}

/// Shows, books, episodes and chapters picked together in a list, for what the selection does to
/// all of them at once.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PodcastPicks {
    /// Shows and books, by id: each stands for its episodes or chapters.
    pub shows: Vec<String>,
    /// Episodes and chapters, by id, in the order they're listed.
    pub episodes: Vec<String>,
}

// ---- Audiobooks (M46.22) ----

/// A book in the library, with how far it was listened.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudiobookSummary {
    pub id: String,
    pub title: String,
    pub author: Option<String>,
    /// Which recording, when a source has several ("Version 2"), M46.48.
    pub edition: Option<String>,
    pub artwork_url: Option<String>,
    pub chapters: u32,
    /// Chapters listened to the end.
    pub finished: u32,
    /// Its length and how much of it was listened, when the feed gives lengths (M46.48).
    pub total_ms: f64,
    pub listened_ms: f64,
}

/// Where a book goes on from (M46.48): the chapter being listened, or the next one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BookResume {
    pub chapter_id: String,
    /// Its place in the book, from 1.
    pub number: u32,
    pub title: String,
    pub position_ms: f64,
}

/// A book with its chapters.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudiobookView {
    pub id: String,
    pub feed_url: String,
    pub title: String,
    pub author: Option<String>,
    /// Which recording, when a source has several ("Version 2"), M46.48.
    pub edition: Option<String>,
    pub description: Option<String>,
    pub artwork_url: Option<String>,
    pub link: Option<String>,
    pub in_library: bool,
    /// As `order` lists them (M46.48; in chapter order unless changed).
    pub chapters: Vec<PodcastEpisode>,
    pub order: EpisodeOrder,
    pub custom_order: bool,
    /// Every chapter, shown or filtered out, how many were finished, and how many are downloaded
    /// or on their way.
    pub chapter_count: u32,
    pub finished: u32,
    pub downloaded: u32,
    pub downloading: u32,
    pub total_ms: f64,
    pub listened_ms: f64,
    /// `None` once every chapter is finished (or there are none).
    pub resume: Option<BookResume>,
    pub speed: Option<f64>,
}

/// A comic or book read lately, for Home's Continue reading: its library entry and medium
/// (`manga` or `novel`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ContinueReadingItem {
    pub medium: String,
    pub entry: MangaLibraryEntry,
}

/// An episode or a book to go on with, for Home's Continue listening (M46.48).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ListeningItem {
    pub kind: SpokenKind,
    pub podcast_id: String,
    pub episode_id: String,
    /// The episode's or the chapter's title.
    pub title: String,
    /// The show's or the book's.
    pub show: String,
    pub author: Option<String>,
    pub artwork_url: Option<String>,
    pub position_ms: f64,
    pub duration_ms: Option<f64>,
    /// A book's: the chapter's place and how many there are.
    pub chapter: Option<u32>,
    pub chapters: Option<u32>,
    /// Unix ms.
    pub listened_at: Option<f64>,
}

/// A book an audiobook directory found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudiobookResult {
    pub title: String,
    pub author: Option<String>,
    /// Which recording, when a source has several ("Version 2"), M46.48.
    pub edition: Option<String>,
    pub feed_url: String,
    pub artwork_url: Option<String>,
    pub runtime: Option<String>,
    pub language: Option<String>,
    pub description: Option<String>,
    pub source: String,
}

/// A page of books from the directories.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudiobookPage {
    pub books: Vec<AudiobookResult>,
    pub has_more: bool,
}

/// A podcast a directory found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PodcastSearchResult {
    pub title: String,
    pub author: Option<String>,
    pub feed_url: String,
    pub artwork_url: Option<String>,
    pub description: Option<String>,
    pub subscribed: bool,
}

// ---- Internet radio (`radio.directory`) ----

/// Another endpoint for the same live programme.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RadioStream {
    pub url: String,
    pub hls: bool,
}

/// A radio station a directory lists. It plays as a live queue item (`MediaSource::Station`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RadioStation {
    /// The directory's id for it.
    pub id: String,
    /// The provider that listed it, and its name.
    pub provider_id: String,
    pub provider_name: String,
    pub name: String,
    /// The stream (http(s)): MP3, AAC, Ogg or an HLS playlist.
    pub url: String,
    pub homepage: Option<String>,
    /// Its logo, through the cover cache.
    pub favicon_url: Option<String>,
    pub country: Option<String>,
    /// ISO 3166-1 alpha-2, upper case.
    pub country_code: Option<String>,
    pub languages: Vec<String>,
    pub tags: Vec<String>,
    /// "MP3", "AAC", "OGG"...
    pub codec: Option<String>,
    pub bitrate_kbps: Option<u32>,
    /// The stream is an HLS playlist.
    pub hls: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alternates: Vec<RadioStream>,
    pub votes: Option<u32>,
    pub clicks: Option<u32>,
}

impl RadioStation {
    /// Where it plays from: a live source naming the station and its directory.
    pub fn source(&self) -> MediaSource {
        MediaSource::Station {
            url: self.url.clone(),
            station_id: (!self.id.is_empty()).then(|| self.id.clone()),
            provider_id: (!self.provider_id.is_empty()).then(|| self.provider_id.clone()),
            homepage: self.homepage.clone(),
            hls: self.hls,
            alternates: self.alternates.clone(),
        }
    }

    /// The station as a queue item: its name, its logo, no length.
    pub fn queue_item(&self) -> QueueItemInput {
        QueueItemInput {
            title: self.name.clone(),
            artist: None,
            album: None,
            duration_ms: None,
            artwork_url: self.favicon_url.clone(),
            media_kind: MediaKind::Audio,
            source: self.source(),
            explicit: false,
        }
    }

    /// The station as Favorites and playlists keep it.
    pub fn track(&self) -> TrackInput {
        TrackInput {
            title: self.name.clone(),
            artist: None,
            album: None,
            duration_ms: None,
            artwork_url: self.favicon_url.clone(),
            source: Some(self.source()),
            explicit: false,
        }
    }
}

/// Which stations to list.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RadioList {
    /// By name (`value`).
    Search,
    /// Most voted for.
    Votes,
    /// Most listened to.
    Clicks,
    /// Listened to more than they used to be.
    Trending,
    /// A country's stations (`value`: its ISO code).
    Country,
    /// In a language (`value`: its name, as the directory gives it).
    Language,
    /// With a tag (`value`).
    Tag,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RadioRequest {
    pub list: RadioList,
    #[serde(default)]
    pub value: String,
    /// From 1.
    pub page: u32,
}

/// One page of stations, from every directory, and the directories that failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RadioPage {
    pub stations: Vec<RadioStation>,
    pub has_more: bool,
    pub failures: Vec<SourceFailure>,
}

/// What stations can be listed by: countries, languages, tags.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RadioFacetKind {
    Country,
    Language,
    Tag,
}

/// A country, language or tag, with how many stations it has.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RadioFacet {
    /// What to list it by (`RadioRequest::value`): an ISO code, a language or tag name.
    pub id: String,
    pub name: String,
    pub stations: u32,
}

// ---- Watch: video playback (M38) ----

/// A subtitle file the player can load next to a video.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoSubtitle {
    pub url: String,
    pub lang: Option<String>,
    pub label: Option<String>,
    /// `srt`, `vtt`, `ass` or `ttml`; guessed from the URL when missing.
    pub format: Option<String>,
    /// Where it comes from, shown under its name in the players' lists: the addon that found
    /// it, or the file's own name.
    #[serde(default)]
    pub source: Option<String>,
}

/// What a chapter of a video is, for the skip button.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ChapterKind {
    Opening,
    Ending,
    Recap,
    #[default]
    Other,
}

/// A chapter of a video (M45): from its source, or from AniSkip.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoChapter {
    /// Milliseconds from the start.
    pub start_ms: u32,
    /// Where it ends; the next chapter's start when missing.
    pub end_ms: Option<u32>,
    pub name: Option<String>,
    pub kind: ChapterKind,
}

/// An anime episode, for looking up its openings and endings on AniSkip (M45).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AnimeEpisode {
    /// The series' name, searched on AniList when there is no MyAnimeList id.
    pub title: String,
    pub episode: u32,
    pub mal_id: Option<u32>,
    /// The entry's Kitsu or AniList id, whose MyAnimeList id is looked up before searching by
    /// name (each season has its own).
    #[serde(default)]
    pub kitsu_id: Option<u32>,
    #[serde(default)]
    pub anilist_id: Option<u32>,
}

/// What to play in the video player.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoRequest {
    /// Stable id of the content, for resuming (`url:<address>` for links).
    pub key: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub poster: Option<String>,
    pub url: String,
    /// Sent with every request (Referer, User-Agent...).
    pub headers: std::collections::BTreeMap<String, String>,
    /// `hls` or `dash` when the URL doesn't say.
    pub format: Option<String>,
    pub subtitles: Vec<VideoSubtitle>,
    /// The title it belongs to, whose remembered speed, aspect and tracks it uses (M45):
    /// `title:<id>` or `stremio:<type>:<id>`. None: the video's own key.
    #[serde(default)]
    pub group: Option<String>,
    #[serde(default)]
    pub chapters: Vec<VideoChapter>,
    #[serde(default)]
    pub anime: Option<AnimeEpisode>,
    /// A live stream (a channel, a broadcast) as its source marks it: it plays from its live
    /// edge and keeps no place to resume. The players also tell one by its playlist.
    #[serde(default)]
    #[specta(optional)]
    pub live: bool,
}

/// Whether a message for the webview's video player (M46.4) opens it or changes what it plays.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum VideoPlayerMessageKind {
    Open,
    Update,
}

/// A message for the video player in the webview (desktop, M46.4). `json` is exactly what the
/// Android player receives: a request when opening, `{ "type": "load" | "loading" | … }` updates.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoPlayerMessage {
    pub kind: VideoPlayerMessageKind,
    pub json: String,
}

/// A YouTube video to watch in its own player (trailers, YouTube streams; M46.4).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeVideo {
    pub video_id: String,
    pub title: String,
    pub subtitle: Option<String>,
    /// The embed host page, with YouTube's own controls.
    pub embed_url: String,
}

/// Something another app opened with Raygun or shared to it that didn't play.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OpenWithProblem {
    pub kind: OpenWithProblemKind,
    /// The file's name, or the address when it has none.
    pub name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum OpenWithProblemKind {
    /// Not a video, a song or a playlist.
    Unsupported,
    /// It couldn't be read: gone, too large, or Raygun wasn't given access.
    Unreadable,
    /// A playlist with nothing in it that plays.
    EmptyPlaylist,
}

/// What the desktop player hands to mpv or VLC (M46.4).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExternalPlay {
    /// The player's address for the stream (through the proxy).
    /// (M46.33: which app is the command's `player` argument.)
    pub url: String,
    pub title: String,
    /// Subtitle files' addresses; the first is passed on.
    pub subtitles: Vec<String>,
    pub start_ms: f64,
}

/// Subtitles found for a video in the player (M46.33).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FoundSubtitles {
    pub tracks: Vec<VideoSubtitle>,
    /// The suggested subtitles addon to add, when no added addon serves subtitles.
    pub suggestion: Option<StremioSuggestion>,
    /// Why nothing could be looked for (a video from a source that names no film or series).
    pub note: Option<String>,
}

/// A video player installed on this computer (M46.33).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExternalPlayer {
    /// `mpv`, `vlc`, `mpc-hc`, `mpc-be` or `potplayer`.
    pub id: String,
    pub name: String,
}

// ---- Play on TV ----

/// How a device plays the videos sent to it (Play on TV).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CastKind {
    /// Chromecast, Android TV and Google TV, through the Cast v2 protocol.
    GoogleCast,
    /// DLNA (UPnP) media renderers: most smart TVs.
    Dlna,
    /// Apple TV and AirPlay TVs, for the iOS app, which reaches them through AVKit. Raygun on
    /// Android and desktop neither finds nor plays on them.
    #[serde(rename = "airplay")]
    AirPlay,
}

/// A TV or other device a video can play on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CastDevice {
    pub id: String,
    pub name: String,
    pub kind: CastKind,
    /// The model, when the device says (`Chromecast Ultra`, `UE55TU7000`).
    pub model: Option<String>,
    /// `ip:port`.
    pub address: String,
    /// Added by its address rather than found on the network.
    pub added: bool,
}

/// The devices found so far, and whether the network is being searched.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CastDeviceList {
    pub devices: Vec<CastDevice>,
    pub searching: bool,
}

/// What a device does with the video sent to it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CastState {
    /// Reaching the device and starting its player.
    Connecting,
    /// The device opens the video.
    Loading,
    Playing,
    Paused,
    Buffering,
    /// Stopped on the device (Stop, or its own remote): Play starts it again from where it was.
    Stopped,
    /// Played to its end.
    Finished,
    /// The device couldn't play it or can't be reached (`error` says which).
    Failed,
}

/// The video on a device, as it last reported.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CastStatus {
    pub device: CastDevice,
    /// The video's progress key (the player's `id`).
    pub key: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub state: CastState,
    pub position_ms: f64,
    pub duration_ms: Option<f64>,
    /// 0–1; `None` when the device doesn't say.
    pub volume: Option<f64>,
    pub muted: bool,
    /// When `position_ms` was read (Unix ms): while playing, the position moves on from there.
    pub at_ms: f64,
    pub error: Option<String>,
    /// A web address of the video's poster or backdrop, for the casting screen.
    #[serde(default)]
    pub poster: Option<String>,
    /// The video's subtitle files by name, in the player's order.
    #[serde(default)]
    pub subtitle_tracks: Vec<String>,
    /// The one shown on the TV, by its index in `subtitle_tracks`.
    #[serde(default)]
    pub subtitle_track: Option<u32>,
    /// Subtitles shown this much later (negative: earlier).
    #[serde(default)]
    pub subtitle_delay_ms: f64,
    /// Sound tracks the TV's player offers (Google Cast with several in the stream).
    #[serde(default)]
    pub audio_tracks: Vec<CastAudioTrack>,
    #[serde(default)]
    pub audio_track: Option<u32>,
    /// The playing speed; only Google Cast devices change it (`can_rate`).
    #[serde(default = "one")]
    pub rate: f64,
    #[serde(default)]
    pub can_rate: bool,
    /// The session's episodes: whether there's one after or before this one.
    #[serde(default)]
    pub has_next: bool,
    #[serde(default)]
    pub has_previous: bool,
}

fn one() -> f64 {
    1.0
}

/// A sound track a TV's player offers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CastAudioTrack {
    /// The receiver's own id for it.
    pub id: u32,
    pub label: String,
}

/// A button of the device's remote control (Play on TV).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum CastControl {
    Play,
    Pause,
    #[serde(rename_all = "camelCase")]
    Seek {
        position_ms: f64,
    },
    /// 0–1.
    Volume {
        level: f64,
    },
    Mute {
        muted: bool,
    },
    Stop,
    /// The subtitle file shown, by its index in the status's `subtitle_tracks`; `None` for none.
    Subtitles {
        track: Option<u32>,
    },
    #[serde(rename_all = "camelCase")]
    SubtitleDelay {
        delay_ms: f64,
    },
    /// One of the status's `audio_tracks`, by id.
    AudioTrack {
        id: u32,
    },
    Rate {
        rate: f64,
    },
    /// The session's next or previous episode, played on the TV.
    Next,
    Previous,
}

/// Something started and not finished.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ContinueWatching {
    pub key: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub poster: Option<String>,
    pub position_ms: f64,
    pub duration_ms: Option<f64>,
    /// Unix ms.
    pub updated_at: f64,
    pub watched: bool,
    /// The title it belongs to, for its page: a video source's id (or `stremio`, then
    /// `remote_id` is `<type>:<id>`). None for a link played on its own.
    #[serde(default)]
    #[specta(optional)]
    pub source_id: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub remote_id: Option<String>,
    /// The title's player group (`title:<id>` for a video source's stored title, or
    /// `stremio:<type>:<id>`), which episode downloads take. None for a link played on its own.
    #[serde(default)]
    #[specta(optional)]
    pub group: Option<String>,
    /// The movie's or episode's id at its source (Stremio: the video id), for picking its
    /// source or downloading it.
    #[serde(default)]
    #[specta(optional)]
    pub episode_id: Option<String>,
    /// The stored episode of a video source's title, which its servers are listed for.
    #[serde(default)]
    #[specta(optional)]
    pub unit_id: Option<String>,
    /// An episode of a series, which may have a next one to move on to.
    #[serde(default)]
    pub series: bool,
    /// A link played on its own (Open link, another app): its page is `/watch/link?key=`.
    #[serde(default)]
    #[specta(optional)]
    pub link: bool,
}

/// What a link played on its own is (`VideoLinkPage::kind`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum VideoLinkKind {
    /// A magnet link or a `.torrent` file's address.
    Torrent,
    /// An HLS stream (`.m3u8`).
    Hls,
    /// A DASH stream (`.mpd`).
    Dash,
    /// A video file on the web.
    File,
    /// A file on this device (one another app opened with Raygun).
    Device,
}

/// What a file in a torrent is, on a link's page.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum VideoLinkFileKind {
    Video,
    Subtitle,
    Image,
    Other,
}

/// One file of a torrent played from a link.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoLinkFile {
    /// Its index in the torrent (what plays it).
    pub index: u32,
    /// Its path inside the torrent, `/` between folders.
    pub path: String,
    pub name: String,
    pub size_bytes: f64,
    pub kind: VideoLinkFileKind,
    /// The video the link plays (the one it names, else the main one).
    pub main: bool,
    /// A subtitle file's language, as its name gives it.
    pub language: Option<String>,
}

/// The movie or series a link is (an optional match, found by its title): its poster and the
/// other sources found for it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoLinkMatch {
    /// Stremio's type (`movie`, `series`) and id (IMDb's `tt…`).
    pub kind: String,
    pub id: String,
    pub name: String,
    pub year: Option<String>,
    pub poster: Option<String>,
}

/// A link played on its own, for its page (`/watch/link`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoLinkPage {
    /// Its progress key (`url:<address>`).
    pub key: String,
    pub url: String,
    /// As shown: renamed, else the name the link gave.
    pub title: String,
    /// The title as other sources are searched for it: a release's year, size and encoding
    /// left out ("Big.Buck.Bunny.2008.1080p" → "Big Buck Bunny").
    pub search_title: String,
    pub poster: Option<String>,
    pub kind: VideoLinkKind,
    /// The web host it plays from, when it's on the web.
    pub host: Option<String>,
    /// The file's format, when its name says ("MP4", "MKV").
    pub format: Option<String>,
    /// A torrent's own name.
    pub name: Option<String>,
    /// A torrent's files, once known (it's opened, or they were asked for); none until then.
    pub files: Option<Vec<VideoLinkFile>>,
    /// The video's size, when known (a torrent's file).
    pub size_bytes: Option<f64>,
    pub position_ms: f64,
    pub duration_ms: Option<f64>,
    pub watched: bool,
    pub matched: Option<VideoLinkMatch>,
    /// It can be downloaded (a web address or a torrent, not a file on this device or DASH).
    pub can_download: bool,
}

// ---- Search across sources and source filters (M40) ----

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FilterOption {
    pub value: String,
    pub label: String,
}

/// A filter a source offers for its search (Mihon's `FilterList`, simplified).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SourceFilter {
    /// Pick one option.
    Select {
        key: String,
        label: String,
        options: Vec<FilterOption>,
        default: Option<String>,
    },
    /// Tags to include or exclude (three-state chips).
    Tags {
        key: String,
        label: String,
        options: Vec<FilterOption>,
    },
    Toggle {
        key: String,
        label: String,
        default: bool,
    },
}

/// A filter's chosen value, keyed by the filter's `key`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(untagged)]
pub enum FilterValue {
    Toggle(bool),
    Select(String),
    Tags {
        include: Vec<String>,
        exclude: Vec<String>,
    },
}

/// One source's first page of results in a search across sources.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SourceSearchResult {
    pub source: MangaSource,
    pub items: Vec<MangaCard>,
    pub has_next_page: bool,
    pub error: Option<String>,
    /// Its search failed or found nothing: these titles were found in its listings instead
    /// (`Settings::search_listings`), each marked `from_listing`.
    #[serde(default)]
    pub from_listings: bool,
}

// ---- Stremio addons (M41) ----

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StremioAddon {
    pub id: String,
    pub url: String,
    pub name: String,
    pub description: Option<String>,
    pub logo: Option<String>,
    pub version: String,
    /// `catalog`, `meta`, `stream`, `subtitles`...
    pub resources: Vec<String>,
    pub types: Vec<String>,
    pub catalogs: u32,
    pub adult: bool,
    /// Why its manifest couldn't be read, when it couldn't.
    pub error: Option<String>,
    /// Off: listed, asked for nothing.
    pub enabled: bool,
    /// What it offers, as the Addons page lists it.
    pub provides: Vec<StremioProvides>,
    /// Its streams are torrents (`behaviorHints.p2p`).
    pub p2p: bool,
    /// Its setup page, when it can be set up.
    pub configure_url: Option<String>,
    /// It must be set up on its website before it's added.
    pub needs_setup: bool,
    /// It didn't answer lately: failed since it last worked, within three days.
    pub failing: bool,
    /// Why it does nothing in Raygun (it offers nothing Raygun reads); such an addon isn't
    /// added, and one added before is marked with Remove.
    #[serde(default)]
    #[specta(optional)]
    pub not_for_raygun: Option<String>,
    /// What it asks for to be set up, as its manifest's `config` declares it (the Stremio addon
    /// SDK's settings): Raygun's own form sets it up. Empty when it declares none.
    #[serde(default)]
    #[specta(optional)]
    pub config: Vec<StremioConfigField>,
}

/// What kind of field a Stremio addon's setting is (the SDK's `config[].type`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum StremioConfigKind {
    Text,
    Number,
    Password,
    Checkbox,
    Select,
}

/// One setting a Stremio addon asks for (the SDK's `config` entry).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StremioConfigField {
    pub key: String,
    pub kind: StremioConfigKind,
    /// Its title, or its key without one.
    pub title: String,
    /// What it starts as: a text, a select's choice, `checked` for a checkbox on.
    pub default: Option<String>,
    /// A select's choices.
    pub options: Vec<String>,
    /// It can't stay empty: only a text, number or password field with `required: true` whose
    /// title doesn't say "(optional)".
    pub required: bool,
    /// Its value in the addon's current address, when that address holds a setup.
    pub value: Option<String>,
}

/// A value given for one of an addon's settings: a checkbox's is `on`, or none when it's off.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StremioConfigValue {
    pub key: String,
    pub value: String,
}

/// One thing an addon offers: catalogs of a type (with how many), details of a type, streams,
/// subtitles.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StremioProvides {
    /// `catalog`, `meta`, `stream` or `subtitles`.
    pub resource: String,
    /// The type it's for (`movie`, `series`...), for catalogs and details.
    pub kind: Option<String>,
    pub count: u32,
}

/// A catalog an addon offers, before anything is asked of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StremioCatalogInfo {
    pub addon_id: String,
    pub addon_name: String,
    pub kind: String,
    pub catalog_id: String,
    pub name: String,
    /// What it can be narrowed by (genres, years...), with the choices.
    pub extras: Vec<StremioExtra>,
    /// A row on the board: it lists without being asked anything.
    pub board: bool,
    pub searchable: bool,
    /// Discover can browse it (what it requires has choices).
    pub discoverable: bool,
    /// It pages (`skip`).
    pub pages: bool,
    /// Its addon didn't answer lately.
    pub failing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StremioExtra {
    /// `genre`, or another name an addon gives.
    pub name: String,
    /// The catalog lists nothing without one (its first choice then).
    pub required: bool,
    pub options: Vec<String>,
}

/// A choice for a catalog's extra.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StremioExtraValue {
    pub name: String,
    pub value: String,
}

/// A well-known addon offered with one tap.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StremioSuggestion {
    pub url: String,
    pub name: String,
    pub description: String,
    pub added: bool,
}

/// A movie, series or channel in a catalog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StremioItem {
    /// `movie`, `series`, `channel`, `tv`...
    pub kind: String,
    pub id: String,
    pub name: String,
    pub poster: Option<String>,
    /// `poster`, `landscape` or `square`.
    pub poster_shape: String,
    pub release_info: Option<String>,
    pub rating: Option<String>,
    /// An addon that's on gives streams for it (its type, and its id among the addon's id
    /// prefixes), so it can play: Search's "Playable only" keeps these.
    #[serde(default)]
    pub playable: bool,
    /// A wide picture of it (the listing's `background`), for 16:9 cards.
    #[serde(default)]
    #[specta(optional)]
    pub background: Option<String>,
    /// Its YouTube trailer, when the listing names one: cards may play it muted as a preview.
    #[serde(default)]
    #[specta(optional)]
    pub trailer: Option<String>,
}

/// One catalog's first page on the Watch home, in search, or a catalog page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StremioCatalogRow {
    pub addon_id: String,
    pub addon_name: String,
    pub kind: String,
    pub catalog_id: String,
    pub name: String,
    pub items: Vec<StremioItem>,
    /// Genre choices the catalog takes.
    pub genres: Vec<String>,
    pub has_more: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StremioVideo {
    /// The id streams are asked for (`tt0903747:1:2`).
    pub id: String,
    pub title: String,
    pub season: Option<u32>,
    pub episode: Option<u32>,
    pub released: Option<String>,
    pub thumbnail: Option<String>,
    pub overview: Option<String>,
    pub position_ms: f64,
    pub duration_ms: Option<f64>,
    pub watched: bool,
    /// Saved on the device (M43).
    pub downloaded: bool,
}

/// A rating and who gave it (M46.45): IMDb's, or another site an addon links.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TitleRating {
    /// "IMDb", or the site's name as the addon gives it.
    pub source: String,
    /// As given: "7.8", "85%", "8/10".
    pub value: String,
    /// The title's page on that site.
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StremioMeta {
    pub kind: String,
    pub id: String,
    pub name: String,
    pub poster: Option<String>,
    pub background: Option<String>,
    pub logo: Option<String>,
    pub description: Option<String>,
    pub genres: Vec<String>,
    pub release_info: Option<String>,
    pub runtime: Option<String>,
    pub rating: Option<String>,
    /// Ratings with their sources (M46.45), from the addon whose details these are.
    pub ratings: Vec<TitleRating>,
    pub cast: Vec<String>,
    pub director: Vec<String>,
    pub trailer_yt_ids: Vec<String>,
    /// Episodes, by season and number; empty for a movie.
    pub videos: Vec<StremioVideo>,
    /// The episode Continue plays: the one watched last, or the next one that is out once that was
    /// finished; the first unwatched one (not an extra) before any. None for a movie.
    pub continue_video_id: Option<String>,
    /// For a movie: where watching stopped.
    pub position_ms: f64,
    pub duration_ms: Option<f64>,
    pub watched: bool,
    /// For a movie: saved on the device (M43).
    pub downloaded: bool,
    pub addon_name: String,
    /// The addon whose details these are (empty when shown as stored).
    pub addon_id: String,
    /// Adult genres, or an addon marked adult: the page marks it 18+.
    #[serde(default)]
    pub adult: bool,
    /// What the title itself plays by (a movie, a channel): the details' default video, else
    /// its id.
    pub video_id: String,
    /// A live channel.
    pub live: bool,
    /// Saved in the video library (M43).
    pub in_library: bool,
    /// The stored title, once it was saved.
    pub title_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum StremioStreamKind {
    /// Plays in Raygun's player.
    Direct,
    /// Plays in the embedded YouTube player.
    YouTube,
    /// Opens outside Raygun (a web page).
    External,
    /// A torrent: Raygun's player plays it once torrents are turned on (`TorrentPrefs`), else a
    /// torrent app; `target` is its magnet link.
    Torrent,
    /// Opens another title's page; `target` is `<type>/<id>`.
    Title,
    /// Archives, Usenet and other streams only Stremio's streaming server opens.
    Server,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StremioStream {
    pub kind: StremioStreamKind,
    pub name: Option<String>,
    pub description: Option<String>,
    /// URL, YouTube id, external URL or info hash, by `kind`.
    pub target: String,
    pub headers: std::collections::BTreeMap<String, String>,
    pub subtitles: Vec<VideoSubtitle>,
    /// Streams of one release across episodes (Stremio's `bingeGroup`), for binge watching.
    pub binge_group: Option<String>,
    /// The file's name, size (bytes) and OpenSubtitles hash, which subtitle addons match by.
    #[serde(default)]
    pub filename: Option<String>,
    #[serde(default)]
    pub size: Option<f64>,
    #[serde(default)]
    pub video_hash: Option<String>,
    /// A browser can't play it as it is (`behaviorHints.notWebReady`).
    #[serde(default)]
    pub not_web_ready: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StremioStreamGroup {
    pub addon_id: String,
    pub addon_name: String,
    pub streams: Vec<StremioStream>,
    pub error: Option<String>,
    /// The addon didn't answer lately.
    pub failing: bool,
}

/// What to play: a stream of a movie or episode, with what the player shows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StremioPlayRequest {
    pub kind: String,
    /// The movie's id, or the episode's (`tt0903747:1:2`).
    pub video_id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub poster: Option<String>,
    pub stream: StremioStream,
    /// The movie's or series' id, whose remembered player settings apply (M45).
    #[serde(default)]
    pub meta_id: Option<String>,
    /// Opens it in another app instead of Raygun's player (M45).
    #[serde(default)]
    pub external: bool,
}

// ---- Local network access (Android 17) ----

/// Android 17's local network permission, for one connection: reaching an addon on the user's
/// network, or (with no address) devices on the network reaching the LAN remote.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalNetworkAccess {
    /// The system restricts the local network for Raygun and the connection goes there.
    pub needed: bool,
    pub granted: bool,
    /// Denied for good when Android was last asked: it won't ask again, so only Raygun's app
    /// settings can allow it. Settings can change that since, so this is a hint until the next ask.
    pub blocked: bool,
}

// ---- Permissions (Settings → Permissions) ----

/// A permission Raygun uses on this device.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PermissionKind {
    /// Download progress and finished downloads (playback controls show without it).
    Notifications,
    /// Running in the background without Android's battery limits.
    Battery,
    /// Reading the phone's songs, videos and pictures (Local Files, the device's music).
    Media,
    /// Folders picked in the system's folder picker.
    Folders,
    /// Optional (Android 11+): reading every file in shared storage, so Local Files' folders
    /// show other apps' books and comic archives (EPUB, CBZ, ZIP) too (M46.51).
    AllFiles,
    /// Android 17's local network access.
    LocalNetwork,
    /// Installing Raygun's own updates.
    InstallApps,
    /// The camera, to scan another device's link QR code.
    Camera,
}

/// Where a permission stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AccessState {
    /// Allowed (battery: unrestricted).
    Granted,
    /// Not allowed; asking shows the system's question.
    Denied,
    /// Not allowed, and only the system settings can change it now.
    Blocked,
    /// Battery: Android's default limits apply (asking shows its question).
    Optimized,
    /// Battery: restricted in the background, so playback and downloads stop when Raygun leaves
    /// the screen; only the system settings can lift it.
    Restricted,
}

/// One row of Settings → Permissions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppPermission {
    pub kind: PermissionKind,
    pub state: AccessState,
    /// Folders: how many picked folders Raygun may still read.
    pub count: Option<u32>,
}

/// What a permission is asked for when a feature first needs it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PermissionReason {
    /// The first playback: Raygun is restricted, so music would stop in the background.
    Playback,
    /// The first download: progress shows in notifications.
    Download,
    /// Adding a folder to Local Files: its songs and videos are read by path.
    Folders,
}

/// A question to show once: the permission and why it's needed now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PermissionPrompt {
    pub kind: PermissionKind,
    pub reason: PermissionReason,
}

// ---- Video sources (M42) ----

/// A video source's title page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoTitleView {
    /// The stored title's id.
    pub id: String,
    pub source_id: String,
    pub source_name: String,
    pub remote_id: String,
    pub title: String,
    pub cover_url: Option<String>,
    /// `movie`, `series`, `anime` or `other`.
    pub media_type: Option<String>,
    pub year: Option<i32>,
    pub description: Option<String>,
    pub genres: Vec<String>,
    pub cast: Vec<String>,
    pub directors: Vec<String>,
    pub status: String,
    /// The title's page on the source's website.
    pub url: Option<String>,
    pub in_library: bool,
    /// Adult content while NSFW is off: the page shows a notice instead.
    pub hidden_nsfw: bool,
    /// Adult genres, or a source rated `nsfw`: the page marks it 18+.
    #[serde(default)]
    pub adult: bool,
    /// In the source's order; a movie has one.
    pub episodes: Vec<VideoEpisodeView>,
    /// The episode Continue plays (its stored id): the one watched last, or the next one that is
    /// out once that was finished; the first unwatched one before any.
    pub continue_episode_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoEpisodeView {
    /// The stored episode's id.
    pub id: String,
    /// The source's id for it, passed to `video_servers`.
    pub remote_id: String,
    pub name: String,
    pub number: Option<f64>,
    pub season: Option<f64>,
    /// Unix ms.
    pub date: Option<f64>,
    pub position_ms: f64,
    pub duration_ms: Option<f64>,
    pub watched: bool,
    /// Saved on the device (M43).
    pub downloaded: bool,
}

/// One comment on a video (M46.45), as the source shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoComment {
    pub author: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
    pub text: String,
    /// "220K".
    #[serde(default)]
    pub likes: Option<String>,
    /// "6 years ago".
    #[serde(default)]
    pub published: Option<String>,
    #[serde(default)]
    pub replies: Option<u32>,
}

/// A page of a video's comments; `next` asks for the following one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoComments {
    pub comments: Vec<VideoComment>,
    #[serde(default)]
    pub next: Option<String>,
}

/// A server (hoster) for an episode; `links` when the source resolved it already.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoServerView {
    pub id: String,
    pub name: String,
    pub links: Option<Vec<VideoLinkView>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoLinkView {
    pub url: String,
    pub label: Option<String>,
    /// Height in pixels.
    pub quality: Option<u32>,
    pub headers: std::collections::BTreeMap<String, String>,
    /// `hls` or `dash`; none for a plain video file.
    pub format: Option<String>,
    pub subtitles: Vec<VideoSubtitle>,
    /// The link the preferred quality picks (the first of its server).
    pub preferred: bool,
    /// Openings, endings and other chapters the source marks (M45).
    #[serde(default)]
    pub chapters: Vec<VideoChapter>,
    /// The source marks it a live stream (`live: true`).
    #[serde(default)]
    #[specta(optional)]
    pub live: bool,
}

/// Plays a link of a stored episode.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoSourcePlay {
    pub title_id: String,
    pub episode_id: String,
    pub link: VideoLinkView,
    /// Opens it in another app instead of Raygun's player (M45).
    #[serde(default)]
    pub external: bool,
}

// ---- Video library, updates and downloads (M43) ----

/// An episode of a library title: new from a library update, or announced for later.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoUpdateItem {
    pub title_id: String,
    /// A video source, or `stremio` (then `remote_id` is `<type>:<id>`).
    pub source_id: String,
    pub remote_id: String,
    pub title: String,
    pub cover_url: Option<String>,
    /// The stored episode's id.
    pub episode_id: String,
    /// The source's id for it (Stremio: the video id).
    pub episode_remote_id: String,
    pub name: String,
    pub season: Option<f64>,
    pub number: Option<f64>,
    /// Release date, Unix ms.
    pub date: Option<f64>,
    /// When a library update found it, Unix ms.
    pub found_at: f64,
    pub watched: bool,
    pub downloaded: bool,
}

/// One video download.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoDownloadItem {
    pub id: String,
    /// The progress key it plays under.
    pub key: String,
    pub title_id: Option<String>,
    pub title: String,
    pub subtitle: Option<String>,
    pub poster: Option<String>,
    pub state: DownloadState,
    pub done_bytes: f64,
    pub total_bytes: Option<f64>,
    /// HLS segments.
    pub done_parts: u32,
    pub total_parts: Option<u32>,
    pub error: Option<String>,
    /// The title's source and id there, to open its page.
    pub source_id: Option<String>,
    pub remote_id: Option<String>,
    /// The episode's stored id (for exporting it), when the title is stored.
    pub episode_id: Option<String>,
    /// Marked watched.
    pub watched: bool,
    /// When it finished, else when it was queued (unix ms).
    pub at: f64,
}

/// The video downloads, newest first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoDownloads {
    pub paused: bool,
    pub items: Vec<VideoDownloadItem>,
}

/// What deleted videos left behind and was removed: folders no download owns (and the bytes in
/// them), and finished downloads whose files were gone.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoDownloadsSwept {
    pub folders: u32,
    pub bytes: f64,
    pub entries: u32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sponsorblock_skips_what_is_chosen_and_nothing_while_off() {
        let mut prefs = SponsorBlockPrefs::default();
        assert_eq!(
            prefs.action(SegmentCategory::MusicOfftopic),
            SegmentAction::Skip
        );
        assert_eq!(prefs.action(SegmentCategory::Intro), SegmentAction::Show);
        assert_eq!(prefs.action(SegmentCategory::Filler), SegmentAction::Off);
        prefs.enabled = false;
        assert!(
            SegmentCategory::ALL
                .iter()
                .all(|category| prefs.action(*category) == SegmentAction::Off)
        );
        for category in SegmentCategory::ALL {
            assert_eq!(
                SegmentCategory::from_api(category.api_name()),
                Some(category)
            );
        }
        assert_eq!(SegmentCategory::from_api("poi_highlight"), None);
    }

    #[test]
    fn youtube_settings_are_one_row_whose_missing_fields_keep_their_defaults() {
        let change: SettingChange = serde_json::from_value(serde_json::json!({
            "key": "youtube",
            "value": { "sponsorBlock": { "intro": "skip" } }
        }))
        .unwrap();
        assert_eq!(change.key(), "youtube");
        let mut settings = Settings::default();
        settings.apply(change);
        assert_eq!(settings.youtube.sponsor_block.intro, SegmentAction::Skip);
        assert_eq!(
            settings.youtube.sponsor_block.sponsor,
            SegmentAction::Skip,
            "the rest stays as it was"
        );
        assert!(settings.youtube.original_audio);
        let codec: VideoPlayerPrefs =
            serde_json::from_value(serde_json::json!({ "videoCodec": "h264" })).unwrap();
        assert_eq!(codec.video_codec, VideoCodec::H264);
    }

    #[test]
    fn data_saver_lowers_what_applies_and_leaves_the_rest() {
        let mut settings = Settings::default();
        settings.network.data_saver.enabled = true;
        assert_eq!(settings.clone().with_data_saver(false), settings);
        let saving = settings.clone().with_data_saver(true);
        assert_eq!(saving.audio_quality.streaming, AudioQuality::Low);
        assert_eq!(saving.audio_quality.cellular, AudioQuality::Low);
        // Downloads keep their quality: they're made once, on purpose.
        assert_eq!(saving.audio_quality.download, AudioQuality::VeryHigh);
        assert_eq!(
            saving.video_player.preferred_resolution,
            VideoResolution::P480
        );
        assert_eq!(saving.search_listings.pages, DATA_SAVER_LISTING_PAGES);
        assert!(!saving.video_player.title_trailers);

        // A lower choice of the user's own stays, and each part can be left out.
        settings.video_player.preferred_resolution = VideoResolution::P360;
        settings.network.data_saver.limit_music = false;
        settings.network.data_saver.no_trailers = false;
        let saving = settings.clone().with_data_saver(true);
        assert_eq!(
            saving.video_player.preferred_resolution,
            VideoResolution::P360
        );
        assert_eq!(saving.audio_quality, settings.audio_quality);
        assert!(saving.video_player.title_trailers);

        let saver = DataSaverPrefs {
            enabled: true,
            mobile_data_only: true,
            ..DataSaverPrefs::default()
        };
        assert!(saver.applies(true));
        assert!(!saver.applies(false));
        assert!(!DataSaverPrefs::default().applies(true), "off by default");
        // A row saved before Offline Mode existed reads as off.
        let old: NetworkPrefs = serde_json::from_str("{}").unwrap();
        assert_eq!(old, NetworkPrefs::default());
        assert!(!old.offline);
    }

    #[test]
    fn songs_crossfade_for_two_seconds_unless_a_saved_row_says_otherwise() {
        assert_eq!(SoundPrefs::default().crossfade_ms, 2_000);
        assert!(SoundPrefs::default().validate().is_ok());
        let missing: SoundPrefs = serde_json::from_str(r#"{"mono":true}"#).unwrap();
        assert_eq!(missing.crossfade_ms, CROSSFADE_DEFAULT_MS);
        let off: SoundPrefs = serde_json::from_str(r#"{"crossfadeMs":0}"#).unwrap();
        assert_eq!(off.crossfade_ms, 0);
    }

    #[test]
    fn a_renamed_home_row_keeps_its_place_and_whether_it_shows() {
        let item = |id: &str, visible: bool| LayoutItem {
            id: id.to_owned(),
            visible,
        };
        let saved = LayoutPrefs {
            home_sections: vec![
                item("recentlyPlayed", true),
                item("yourMusic", false),
                item("continueWatching", true),
            ],
            ..LayoutPrefs::default()
        }
        .normalized();
        let ids: Vec<(&str, bool)> = saved
            .home_sections
            .iter()
            .map(|entry| (entry.id.as_str(), entry.visible))
            .collect();
        // The saved ones keep their order (other rows join after their default neighbours).
        let kept: Vec<(&str, bool)> = ids
            .iter()
            .copied()
            .filter(|(id, _)| ["recentlyPlayed", "quickAccess", "continueWatching"].contains(id))
            .collect();
        assert_eq!(
            kept,
            [
                ("recentlyPlayed", true),
                ("quickAccess", false),
                ("continueWatching", true)
            ]
        );
        assert!(!ids.iter().any(|(id, _)| *id == "yourMusic"));
        assert_eq!(ids.len(), LAYOUT_HOME_SECTIONS.len());
    }

    #[test]
    fn an_indent_is_saved_as_an_amount_and_checked() {
        let prefs = NovelReaderPrefs {
            indent: 15,
            ..NovelReaderPrefs::default()
        };
        let json = serde_json::to_value(prefs).unwrap();
        assert_eq!(json["indent"], 15);
        assert_eq!(
            serde_json::from_value::<NovelReaderPrefs>(json).unwrap(),
            prefs
        );
        assert!(SettingChange::NovelReader(prefs).validate().is_ok());
        let beyond = NovelReaderPrefs {
            indent: 41,
            ..prefs
        };
        assert!(SettingChange::NovelReader(beyond).validate().is_err());
        // A row without one has none.
        let missing: NovelReaderPrefs = serde_json::from_str(
            r#"{"lineSpacing":16,"font":"serif","width":"narrow","paged":false}"#,
        )
        .unwrap();
        assert_eq!(missing.indent, 0);
    }

    #[test]
    fn reading_speeds_are_hundredths_from_half_to_three_times() {
        let speed = |tts_speed| {
            SettingChange::NovelReader(NovelReaderPrefs {
                tts_speed,
                ..NovelReaderPrefs::default()
            })
            .validate()
        };
        assert!(speed(50).is_ok());
        assert!(speed(125).is_ok());
        assert!(speed(300).is_ok());
        assert!(speed(45).is_err());
        assert!(speed(305).is_err());
        let missing: NovelReaderPrefs = serde_json::from_str(
            r#"{"lineSpacing":16,"font":"serif","width":"narrow","paged":false}"#,
        )
        .unwrap();
        assert_eq!(missing.tts_speed, 100);
        assert!(!ReadAloudPrefs::default().split_at_commas);
    }

    #[test]
    fn the_bars_downloads_list_shows_five_to_a_hundred() {
        let mut settings = Settings::default();
        assert_eq!(settings.downloads_popover, 20);
        assert!(SettingChange::DownloadsPopover(4).validate().is_err());
        assert!(SettingChange::DownloadsPopover(101).validate().is_err());
        let change = SettingChange::DownloadsPopover(35);
        assert!(change.validate().is_ok());
        assert_eq!(change.key(), "downloadsPopover");
        settings.apply(change);
        assert_eq!(settings.downloads_popover, 35);
    }
}
