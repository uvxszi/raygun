//! Videos saved from a page in Raygun's browser ("Download video"): what a video the page plays
//! can be saved as ([`inspect`]), and fetching the one picked ([`fetch`]).
//!
//! The browser describes the video (`page_videos.js`): the files its element names, and the HLS
//! and DASH playlists its frame had loaded. Raygun reads those the way the page did (its
//! User-Agent, Referer and cookies, each site's cookies to that site alone) and answers with
//! the qualities there are and the formats each can be saved in. A file is saved as it is or
//! converted; a stream's parts are saved into a folder of the download's own and joined by the
//! exports' converter. Whole tracks observed at a player are checked against their original
//! lengths. When there is no direct source, the browser may offer to record playback locally.
//! Protected videos are excluded from both paths.

use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::Duration;

use futures_util::StreamExt;
use futures_util::future::join_all;
use raygun_model::VideoResolution;
use raygun_net::manifest::{self, Manifest};
use reqwest::header;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use super::dash::{self, Dash, Parts};
use super::fetch::{self, Failure, Origin, STALL, Validator};
use crate::export::remux::Target;
use crate::video_downloads::{HLS_INDEX, Job, Progress, hls};
use crate::video_quality;

/// How long one address gets to say what it is.
const LOOK_TIME: Duration = Duration::from_secs(12);
/// Addresses looked at for one video.
const MOST_ADDRESSES: usize = 12;
/// Qualities offered.
const MOST_QUALITIES: usize = 10;
/// The biggest playlist read.
const MAX_PLAYLIST: usize = 16 * 1024 * 1024;
/// How often a running stream download says how far it is.
const REPORT_EVERY: Duration = Duration::from_millis(250);

const PROTECTED: &str = "This video is protected, so it can't be downloaded";
const LIVE: &str = "Live videos can't be downloaded";
const FED: &str = "No direct video link was found. Play the video, then try again";
const NOTHING: &str = "Raygun found nothing to download here. Start the video, then try again";

// ---- The question and its answer ----

/// An address a video may play from.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Address {
    pub url: String,
    /// What the page says of its quality ("720p").
    pub label: String,
    pub mime: String,
    /// Full resource length observed by this player's SourceBuffer.
    pub bytes: Option<u64>,
    /// The browser's cookies for it.
    pub cookies: Option<String>,
}

/// A video the person pressed, as the browser describes it.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoAsk {
    /// The browser's name for the question.
    pub ticket: String,
    /// The address of the frame it's in.
    pub page: String,
    /// Top-level page for site-specific preferences. Requests still refer to the frame.
    pub page_url: Option<String>,
    pub user_agent: Option<String>,
    /// Files its element names, the one playing first.
    pub sources: Vec<Address>,
    /// Playlists its frame loaded, the newest first.
    pub streams: Vec<Address>,
    /// Whole media files delivered to this player, picture first, then optional audio.
    pub tracks: Vec<Address>,
    pub seconds: Option<f64>,
    pub width: u32,
    pub height: u32,
    pub live: bool,
    pub protected: bool,
}

/// What a video can be saved as.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoAnswer {
    pub ticket: String,
    /// Best first.
    pub qualities: Vec<Quality>,
    /// The one Settings prefers, by its place.
    pub chosen: usize,
    pub last_format: Option<Format>,
    pub destination: Option<super::Destination>,
    pub seconds: Option<f64>,
    /// Why there's nothing to pick.
    pub error: Option<String>,
    pub record_blocked: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Quality {
    /// "1080p", "Original quality".
    pub label: String,
    /// "120 MB", "about 120 MB".
    pub size: Option<String>,
    pub bytes: Option<f64>,
    pub pick: Pick,
    /// What it can be saved as, the plainest first.
    pub formats: Vec<FormatChoice>,
    #[serde(skip)]
    height: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FormatChoice {
    pub id: Format,
    /// "MP4".
    pub label: String,
    pub extension: String,
    /// Only the sound.
    pub sound: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Format {
    /// The site's own file.
    #[default]
    Original,
    Mp4,
    Mkv,
    M4a,
    Mp3,
}

impl Format {
    pub fn target(self, mp3_kbps: u32) -> Option<Target> {
        match self {
            Self::Original => None,
            Self::Mp4 => Some(Target::Mp4),
            Self::Mkv => Some(Target::Mkv),
            Self::M4a => Some(Target::M4a),
            Self::Mp3 => Some(Target::Mp3 { kbps: mp3_kbps }),
        }
    }

    fn sound(self) -> bool {
        matches!(self, Self::M4a | Self::Mp3)
    }

    fn choice(self) -> FormatChoice {
        let label = match self {
            Self::Original => "",
            Self::Mp4 => "MP4",
            Self::Mkv => "MKV",
            Self::M4a => "M4A",
            Self::Mp3 => "MP3",
        };
        FormatChoice {
            id: self,
            label: label.to_owned(),
            extension: label.to_ascii_lowercase(),
            sound: self.sound(),
        }
    }
}

impl VideoAnswer {
    pub(crate) fn customize(
        &mut self,
        previous: Option<(String, Format, super::Destination)>,
        kbps: u32,
    ) {
        if let Some((label, format, destination)) = previous {
            if let Some(index) = self.qualities.iter().position(|q| q.label == label) {
                self.chosen = index;
            }
            if self
                .qualities
                .get(self.chosen)
                .is_some_and(|q| q.formats.iter().any(|f| f.id == format))
            {
                self.last_format = Some(format);
            }
            self.destination = Some(destination);
        }
        if let Some(seconds) = self
            .seconds
            .filter(|s| kbps > 0 && s.is_finite() && *s > 0.0)
        {
            let estimate = size_words(seconds * f64::from(kbps) * 125.0, true);
            for choice in self.qualities.iter_mut().flat_map(|q| &mut q.formats) {
                if choice.id == Format::Mp3 {
                    choice.label = format!("MP3 · {estimate}");
                }
            }
        }
    }
}

/// One quality's address, as the browser gives it back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Pick {
    /// A user-confirmed public page. Only the desktop browser offers this.
    Page {
        url: String,
    },
    File {
        url: String,
        extension: String,
    },
    /// A media playlist, and the sound's own when it's apart.
    Hls {
        url: String,
        audio: Option<String>,
    },
    /// Two complete resources joined like separate video/audio in a DASH manifest.
    Tracks {
        url: String,
        audio: String,
        picture_bytes: u64,
        audio_bytes: u64,
        picture_webm: bool,
        audio_webm: bool,
    },
    /// A manifest's tracks, by [`track_key`].
    Dash {
        url: String,
        picture: Option<String>,
        sound: Option<String>,
    },
}

impl Pick {
    pub fn url(&self) -> &str {
        match self {
            Self::Page { url }
            | Self::File { url, .. }
            | Self::Hls { url, .. }
            | Self::Dash { url, .. }
            | Self::Tracks { url, .. } => url,
        }
    }
}

/// The picked video of a download.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoPick {
    pub pick: Pick,
    #[serde(default)]
    pub quality: String,
    #[serde(default)]
    pub format: Format,
    /// `Cookie` headers by host: each goes to its own host only.
    #[serde(default)]
    pub cookies: BTreeMap<String, String>,
}

impl VideoPick {
    /// Whether the site's file is saved as it is.
    pub fn plain(&self) -> bool {
        matches!(self.pick, Pick::File { .. }) && self.format == Format::Original
    }

    pub fn extension(&self) -> String {
        match (&self.pick, self.format) {
            (Pick::File { extension, .. }, Format::Original) => extension.clone(),
            (_, Format::Original) => "mp4".into(),
            (_, format) => format.choice().extension,
        }
    }

    fn cookies_for(&self, url: &str) -> Option<String> {
        host_of(url).and_then(|host| self.cookies.get(&host).cloned())
    }

    /// How its file is asked for.
    pub fn origin(&self, page: &Origin) -> Origin {
        Origin {
            url: self.pick.url().to_owned(),
            cookies: self.cookies_for(self.pick.url()),
            ..page.clone()
        }
    }
}

fn host_of(url: &str) -> Option<String> {
    url::Url::parse(url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
}

/// What a page's own request to `url` names as its Referer: the whole address on the page's
/// site, the site alone elsewhere.
fn referer(page: &str, url: &str) -> Option<String> {
    let page = url::Url::parse(page)
        .ok()
        .filter(|page| matches!(page.scheme(), "http" | "https"))?;
    let same = url::Url::parse(url).is_ok_and(|url| url.origin() == page.origin());
    if same {
        let mut page = page;
        page.set_fragment(None);
        return Some(page.to_string());
    }
    Some(format!("{}/", page.origin().ascii_serialization()))
}

/// The headers a stream's requests carry, after its first address.
fn page_headers(page: &str, user_agent: Option<&str>, url: &str) -> BTreeMap<String, String> {
    let mut headers = BTreeMap::new();
    if let Some(agent) = user_agent.filter(|agent| !agent.is_empty()) {
        headers.insert("User-Agent".to_owned(), agent.to_owned());
    }
    if let Some(referer) = referer(page, url) {
        headers.insert("Referer".to_owned(), referer);
    }
    headers
}

// ---- Looking at a video ----

/// What an address turned out to be.
#[derive(Debug, Clone)]
enum Seen {
    File {
        url: String,
        label: String,
        mime: String,
        bytes: Option<u64>,
    },
    Playlist(Playlist),
}

#[derive(Debug, Clone)]
struct Playlist {
    kind: Manifest,
    text: String,
    url: String,
}

/// Asks an address for its start: a playlist is read whole, a file only gives its size and type.
async fn look(client: &reqwest::Client, ask: &VideoAsk, address: &Address) -> Result<Seen, String> {
    let mut request = client
        .get(&address.url)
        .header(header::ACCEPT, "*/*")
        .header(header::RANGE, "bytes=0-");
    for (name, value) in page_headers(&ask.page, ask.user_agent.as_deref(), &address.url) {
        request = request.header(name, value);
    }
    if let Some(cookies) = address.cookies.as_deref().filter(|text| !text.is_empty()) {
        request = request.header(header::COOKIE, cookies);
    }
    let response = request
        .send()
        .await
        .map_err(|_| "The site couldn't be reached".to_owned())?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!(
            "The site didn't let Raygun look at this video (HTTP {})",
            status.as_u16()
        ));
    }
    let text = |name: header::HeaderName| {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_owned()
    };
    let mime = text(header::CONTENT_TYPE)
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let bytes = text(header::CONTENT_RANGE)
        .rsplit('/')
        .next()
        .and_then(|total| total.trim().parse::<u64>().ok())
        .or(response.content_length())
        .filter(|bytes| *bytes > 0);
    let url = response.url().to_string();
    let mut body = response.bytes_stream();
    let mut head: Vec<u8> = Vec::new();
    while head.len() < manifest::SNIFF_BYTES {
        match body.next().await {
            Some(Ok(chunk)) => head.extend_from_slice(&chunk),
            Some(Err(_)) => return Err("The connection broke".into()),
            None => break,
        }
    }
    let Some(kind) = manifest::sniff(&head) else {
        if address.bytes.is_some() {
            let valid = match address.mime.as_str() {
                "video/webm" => head.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
                "video/mp4" => head.get(4..8) == Some(b"ftyp".as_slice()),
                _ => false,
            };
            if !valid {
                return Err(NOTHING.into());
            }
        }
        if mime.starts_with("text/") || mime.starts_with("image/") || mime.ends_with("/json") {
            return Err(NOTHING.into());
        }
        return Ok(Seen::File {
            url: address.url.clone(),
            label: address.label.clone(),
            mime,
            bytes,
        });
    };
    while let Some(chunk) = body.next().await {
        let chunk = chunk.map_err(|_| "The connection broke".to_owned())?;
        if head.len() + chunk.len() > MAX_PLAYLIST {
            return Err("The stream's list is too large".into());
        }
        head.extend_from_slice(&chunk);
    }
    Ok(Seen::Playlist(Playlist {
        kind,
        text: String::from_utf8_lossy(&head).into_owned(),
        url,
    }))
}

/// Fragments stay in the browser. Queries may select different manifests or renditions.
fn bare(url: &str) -> &str {
    url.split('#').next().unwrap_or_default()
}

/// A stream worth offering: checked, and how long it plays.
struct Stream {
    qualities: Vec<Quality>,
    seconds: Option<f64>,
}

/// How long a media playlist plays.
fn length(text: &str) -> f64 {
    text.lines()
        .filter_map(|line| line.trim().strip_prefix("#EXTINF:"))
        .filter_map(|value| value.split(',').next()?.trim().parse::<f64>().ok())
        .sum()
}

/// Which codecs convert best: H.264 is copied into every format, HEVC into most.
fn codec_rank(codecs: &str) -> u8 {
    let codecs = codecs.to_ascii_lowercase();
    if codecs.is_empty() || codecs.contains("avc") {
        0
    } else if codecs.contains("hvc1") || codecs.contains("hev1") {
        1
    } else if codecs.contains("av01") {
        2
    } else {
        3
    }
}

/// A variant or track without a picture.
fn only_sound(codecs: &str) -> bool {
    let mut list = codecs
        .split(',')
        .map(str::trim)
        .filter(|codec| !codec.is_empty())
        .peekable();
    list.peek().is_some()
        && list.all(|codec| {
            ["mp4a", "ac-3", "ec-3", "opus", "flac", "vorbis"]
                .iter()
                .any(|sound| codec.to_ascii_lowercase().starts_with(sound))
        })
}

fn stream_formats() -> Vec<FormatChoice> {
    [Format::Mp4, Format::Mkv, Format::M4a, Format::Mp3]
        .into_iter()
        .map(Format::choice)
        .collect()
}

/// `1.4 MB`, `about 1.4 MB`.
fn size_words(bytes: f64, about: bool) -> String {
    let (value, unit) = if bytes >= 1e9 {
        (bytes / 1e9, "GB")
    } else if bytes >= 1e6 {
        (bytes / 1e6, "MB")
    } else {
        ((bytes / 1e3).max(1.0), "KB")
    };
    let value = if value >= 10.0 {
        format!("{value:.0}")
    } else {
        format!("{value:.1}")
    };
    if about {
        format!("about {value} {unit}")
    } else {
        format!("{value} {unit}")
    }
}

fn height_words(height: Option<u32>) -> String {
    height.map_or_else(
        || "Original quality".to_owned(),
        |height| format!("{height}p"),
    )
}

/// A stream's quality, its size guessed from its bit rate.
fn stream_quality(
    pick: Pick,
    height: Option<u32>,
    bits: Option<u64>,
    seconds: Option<f64>,
) -> Quality {
    let bytes = match (bits, seconds) {
        (Some(bits), Some(seconds)) if bits > 0 && seconds > 0.0 => {
            Some(bits as f64 / 8.0 * seconds)
        }
        _ => None,
    };
    Quality {
        label: height_words(height),
        size: bytes.map(|bytes| size_words(bytes, true)),
        bytes,
        pick,
        formats: stream_formats(),
        height,
    }
}

/// Keeps the best of each picture size: the one that converts best, then the richest.
fn one_each<T>(list: Vec<T>, of: impl Fn(&T) -> (Option<u32>, u8, u64)) -> Vec<T> {
    let mut list = list;
    list.sort_by_key(|item| {
        let (height, codec, bits) = of(item);
        (std::cmp::Reverse(height), codec, u64::MAX - bits)
    });
    let mut seen = HashSet::new();
    list.retain(|item| seen.insert(of(item).0));
    list
}

/// Reads a stream's qualities, and makes sure it's whole and open. An address that doesn't
/// answer now isn't held against it: the download says so.
async fn read_stream(
    client: &reqwest::Client,
    ask: &VideoAsk,
    playlist: &Playlist,
    preferred: VideoResolution,
) -> Result<Stream, String> {
    let own_height =
        video_quality::Picture::of(ask.width, ask.height).map(video_quality::Picture::tier);
    match playlist.kind {
        Manifest::Dash => {
            let dash = dash::parse(&playlist.text, &playlist.url)?;
            let seconds = dash.seconds.or(ask.seconds);
            Ok(Stream {
                qualities: dash_qualities(&dash, &playlist.url, seconds),
                seconds,
            })
        }
        Manifest::Hls if !hls::is_master(&playlist.text) => {
            hls::plan_media(&playlist.text, &playlist.url, "").map_err(said)?;
            let seconds = Some(length(&playlist.text)).filter(|seconds| *seconds > 0.0);
            let pick = Pick::Hls {
                url: playlist.url.clone(),
                audio: None,
            };
            Ok(Stream {
                qualities: vec![stream_quality(pick, own_height, None, seconds)],
                seconds,
            })
        }
        Manifest::Hls => {
            let master = hls::parse_master(&playlist.text, &playlist.url)?;
            let checked = hls::choose_variant(&master.variants, preferred).clone();
            let cookies = ask
                .sources
                .iter()
                .chain(&ask.streams)
                .find(|address| host_of(&address.url) == host_of(&checked.url))
                .and_then(|address| address.cookies.clone());
            let address = Address {
                url: checked.url.clone(),
                cookies,
                ..Address::default()
            };
            let media = tokio::time::timeout(LOOK_TIME, look(client, ask, &address)).await;
            let mut seconds = None;
            if let Ok(Ok(Seen::Playlist(media))) = media {
                hls::plan_media(&media.text, &media.url, "").map_err(said)?;
                seconds = Some(length(&media.text)).filter(|seconds| *seconds > 0.0);
            }
            let seconds = seconds.or(ask.seconds);
            let pictures: Vec<hls::Variant> = master
                .variants
                .iter()
                .filter(|variant| !only_sound(variant.codecs.as_deref().unwrap_or_default()))
                .cloned()
                .collect();
            let pictures = if pictures.is_empty() {
                master.variants.clone()
            } else {
                pictures
            };
            let alone = pictures.len() == 1;
            let height = |variant: &hls::Variant| {
                variant.height.or_else(|| {
                    if alone {
                        own_height
                    } else {
                        variant.bandwidth.map(video_quality::bandwidth_height)
                    }
                })
            };
            let qualities = one_each(pictures, |variant| {
                (
                    height(variant),
                    codec_rank(variant.codecs.as_deref().unwrap_or_default()),
                    variant.bandwidth.unwrap_or_default(),
                )
            })
            .iter()
            .map(|variant| {
                let pick = Pick::Hls {
                    url: variant.url.clone(),
                    audio: hls::audio_for(&master, variant).map(|audio| audio.url.clone()),
                };
                let bits = variant.average.or(variant.bandwidth);
                stream_quality(pick, height(variant), bits, seconds)
            })
            .collect();
            Ok(Stream { qualities, seconds })
        }
    }
}

/// The plain words for why a playlist can't be saved.
fn said(reason: String) -> String {
    let lower = reason.to_ascii_lowercase();
    if lower.contains("live") {
        LIVE.into()
    } else if lower.contains("protected") {
        PROTECTED.into()
    } else {
        reason
    }
}

/// A track's name in a [`Pick`]: its id, else its place in the manifest.
fn track_key(index: usize, track: &dash::Track) -> String {
    if track.id.is_empty() {
        format!("#{index}")
    } else {
        track.id.clone()
    }
}

fn find_track<'a>(tracks: &'a [dash::Track], key: &str) -> Option<&'a dash::Track> {
    tracks
        .iter()
        .enumerate()
        .find(|(index, track)| track_key(*index, track) == key)
        .map(|(_, track)| track)
}

fn dash_qualities(dash: &Dash, url: &str, seconds: Option<f64>) -> Vec<Quality> {
    let height = |track: &dash::Track| {
        video_quality::Picture::of(
            track.width.unwrap_or_default(),
            track.height.unwrap_or_default(),
        )
        .map(video_quality::Picture::tier)
        .or_else(|| track.bandwidth.map(video_quality::bandwidth_height))
    };
    // The first language listed is the video's own; its richest sound that converts best.
    let language = dash.sounds.first().and_then(|track| track.language.clone());
    let sound = dash
        .sounds
        .iter()
        .enumerate()
        .filter(|(_, track)| track.language == language)
        .min_by_key(|(_, track)| {
            (
                !track.codecs.starts_with("mp4a"),
                u64::MAX - track.bandwidth.unwrap_or_default(),
            )
        });
    let sound_key = sound.map(|(index, track)| track_key(index, track));
    let sound_bits = sound.and_then(|(_, track)| track.bandwidth).unwrap_or(0);
    let pictures: Vec<(usize, &dash::Track)> = dash.pictures.iter().enumerate().collect();
    if pictures.is_empty() {
        let pick = Pick::Dash {
            url: url.to_owned(),
            picture: None,
            sound: sound_key,
        };
        let mut quality = stream_quality(pick, None, Some(sound_bits), seconds);
        quality.formats.retain(|format| format.sound);
        return vec![quality];
    }
    one_each(pictures, |(_, track)| {
        (
            height(track),
            codec_rank(&track.codecs) + u8::from(!track.mime.ends_with("/mp4")) * 4,
            track.bandwidth.unwrap_or_default(),
        )
    })
    .into_iter()
    .map(|(index, track)| {
        let pick = Pick::Dash {
            url: url.to_owned(),
            picture: Some(track_key(index, track)),
            sound: sound_key.clone(),
        };
        let bits = track.bandwidth.map(|bits| bits + sound_bits);
        stream_quality(pick, height(track), bits, seconds)
    })
    .collect()
}

/// A file's extension: from its type, else its address; MP4 when neither says.
fn file_extension(url: &str, mime: &str) -> &'static str {
    match mime
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "video/mp4" | "application/mp4" => return "mp4",
        "video/webm" => return "webm",
        "video/x-matroska" => return "mkv",
        "video/quicktime" => return "mov",
        "video/ogg" => return "ogv",
        "video/mp2t" => return "ts",
        "audio/mpeg" => return "mp3",
        "audio/mp4" => return "m4a",
        _ => {}
    }
    let path = bare(url)
        .split('?')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    [
        "webm", "mkv", "mov", "m4v", "ogv", "ts", "avi", "mp3", "m4a",
    ]
    .into_iter()
    .find(|extension| path.ends_with(&format!(".{extension}")))
    .unwrap_or("mp4")
}

fn file_formats(extension: &str) -> Vec<FormatChoice> {
    let mut formats = vec![FormatChoice {
        id: Format::Original,
        label: match extension {
            "webm" => "WebM".to_owned(),
            other => other.to_ascii_uppercase(),
        },
        extension: extension.to_owned(),
        sound: matches!(extension, "mp3" | "m4a"),
    }];
    let more: &[Format] = if formats[0].sound {
        &[Format::M4a, Format::Mp3]
    } else {
        &[Format::Mp4, Format::Mkv, Format::M4a, Format::Mp3]
    };
    formats.extend(
        more.iter()
            .map(|format| format.choice())
            .filter(|choice| choice.extension != extension),
    );
    formats
}

/// Whether two lengths are the same video's (players round, and streams end on a whole part).
fn same_length(a: f64, b: f64) -> bool {
    (a - b).abs() <= (b * 0.03).max(3.0)
}

/// One complete file created by the page. Only the selected frame can supply it.
pub(crate) fn player_file(url: &str, mime: &str, bytes: u64, width: u32, height: u32) -> Quality {
    let extension = file_extension(url, mime);
    let height = video_quality::Picture::of(width, height).map(video_quality::Picture::tier);
    Quality {
        label: height_words(height),
        size: Some(size_words(bytes as f64, false)),
        bytes: Some(bytes as f64),
        pick: Pick::File {
            url: url.to_owned(),
            extension: extension.to_owned(),
        },
        formats: file_formats(extension),
        height,
    }
}

/// A player may fetch a complete movie, or the two tracks separately, by ranges.
/// A standalone fragment or a different response must never look like that movie.
async fn inspect_tracks(client: &reqwest::Client, ask: &VideoAsk) -> Option<Quality> {
    if !matches!(ask.tracks.len(), 1 | 2)
        || ask.live
        || ask.tracks.iter().any(|track| {
            !matches!(track.mime.as_str(), "video/mp4" | "video/webm")
                || !matches!(track.bytes, Some(512..))
                || !super::fetchable(&track.url)
                || !track.url.starts_with("http")
        })
    {
        return None;
    }
    let checked = join_all(ask.tracks.iter().map(|address| async move {
        let Ok(Ok(Seen::File { bytes, .. })) =
            tokio::time::timeout(LOOK_TIME, look(client, ask, address)).await
        else {
            return false;
        };
        bytes == address.bytes
    }))
    .await;
    if checked.contains(&false) {
        return None;
    }
    let video = &ask.tracks[0];
    let picture_bytes = video.bytes?;
    let mut quality = player_file(
        &video.url,
        &video.mime,
        picture_bytes,
        ask.width,
        ask.height,
    );
    if let Some(sound) = ask.tracks.get(1) {
        if video.url == sound.url {
            return None;
        }
        let audio_bytes = sound.bytes?;
        let total = picture_bytes.checked_add(audio_bytes)? as f64;
        quality.bytes = Some(total);
        quality.size = Some(size_words(total, true));
        quality.formats = stream_formats();
        quality.pick = Pick::Tracks {
            url: video.url.clone(),
            audio: sound.url.clone(),
            picture_bytes,
            audio_bytes,
            picture_webm: video.mime.ends_with("webm"),
            audio_webm: sound.mime.ends_with("webm"),
        };
    }
    Some(quality)
}

/// Finds out what a video can be saved as.
pub async fn inspect(
    client: &reqwest::Client,
    ask: &VideoAsk,
    preferred: VideoResolution,
) -> VideoAnswer {
    let answer = |qualities: Vec<Quality>, seconds: Option<f64>, error: Option<String>| {
        let chosen = qualities
            .iter()
            .enumerate()
            .min_by_key(|(index, quality)| (video_quality::rank(quality.height, preferred), *index))
            .map_or(0, |(index, _)| index);
        VideoAnswer {
            ticket: ask.ticket.clone(),
            qualities,
            chosen,
            last_format: None,
            destination: None,
            seconds,
            record_blocked: ask.protected || error.as_deref() == Some(PROTECTED),
            error,
        }
    };
    let refused = |reason: &str| answer(Vec::new(), None, Some(reason.to_owned()));
    if ask.protected {
        return refused(PROTECTED);
    }
    if raygun_net::network_mode::offline() {
        return refused(raygun_net::network_mode::OFFLINE_MESSAGE);
    }
    if !ask.tracks.is_empty()
        && let Some(quality) = inspect_tracks(client, ask).await
    {
        return answer(vec![quality], ask.seconds, None);
    }
    let mut known = HashSet::new();
    let addresses: Vec<&Address> = ask
        .sources
        .iter()
        .chain(&ask.streams)
        .filter(|address| {
            (address.url.starts_with("https://") || address.url.starts_with("http://"))
                && known.insert(address.url.as_str())
        })
        .take(MOST_ADDRESSES)
        .collect();
    if addresses.is_empty() {
        return refused(if ask.live { LIVE } else { FED });
    }
    let seen = join_all(addresses.iter().map(|address| async move {
        tokio::time::timeout(LOOK_TIME, look(client, ask, address))
            .await
            .unwrap_or_else(|_| Err("The site took too long to answer".into()))
    }))
    .await;
    let mut error = None;
    let mut files = Vec::new();
    let mut playlists: Vec<Playlist> = Vec::new();
    for (address, seen) in addresses.iter().zip(seen) {
        match seen {
            Ok(Seen::File {
                url,
                label,
                mime,
                bytes,
            }) => {
                let playing = ask.sources.first().is_some_and(|first| first.url == url);
                // A stream's address that turned out to be something else isn't the video.
                if ask.sources.iter().any(|source| source.url == address.url) {
                    files.push((url, label, mime, bytes, playing));
                }
            }
            Ok(Seen::Playlist(playlist)) => {
                if !playlists
                    .iter()
                    .any(|known| bare(&known.url) == bare(&playlist.url))
                {
                    playlists.push(playlist);
                }
            }
            Err(reason) => {
                error.get_or_insert(reason);
            }
        }
    }

    // Playlists another one lists are its qualities, not videos of their own.
    let listed: HashSet<String> = playlists
        .iter()
        .filter(|playlist| playlist.kind == Manifest::Hls && hls::is_master(&playlist.text))
        .filter_map(|playlist| hls::parse_master(&playlist.text, &playlist.url).ok())
        .flat_map(|master| {
            let variants = master.variants.into_iter().map(|variant| variant.url);
            let audio = master.audio.into_iter().map(|audio| audio.url);
            variants.chain(audio).collect::<Vec<_>>()
        })
        .map(|url| bare(&url).to_owned())
        .collect();
    playlists.retain(|playlist| !listed.contains(bare(&playlist.url)));
    let read = join_all(
        playlists
            .iter()
            .map(|playlist| read_stream(client, ask, playlist, preferred)),
    )
    .await;
    let mut streams = Vec::new();
    for (playlist, stream) in playlists.iter().zip(read) {
        match stream {
            Ok(stream) => {
                // A feed may have loaded another slide or an ad in this frame. Don't
                // substitute it for a scripted player when the lengths clearly differ.
                let from_element = ask
                    .sources
                    .iter()
                    .any(|item| bare(&item.url) == bare(&playlist.url));
                if from_element
                    || ask
                        .seconds
                        .zip(stream.seconds)
                        .is_none_or(|(playing, found)| same_length(found, playing))
                {
                    streams.push(stream);
                }
            }
            Err(reason) if reason.to_ascii_lowercase().contains("protected") => {
                error = Some(PROTECTED.to_owned());
            }
            Err(reason) if error.as_deref() != Some(PROTECTED) => error = Some(reason),
            Err(_) => {}
        }
    }
    // An ad's stream beside the video's: the one as long as what plays, else the newest.
    let stream = {
        let same = ask.seconds.and_then(|seconds| {
            streams.iter().position(|stream| {
                stream
                    .seconds
                    .is_some_and(|length| same_length(length, seconds))
            })
        });
        let place = same.unwrap_or(0);
        (place < streams.len()).then(|| streams.swap_remove(place))
    };
    let seconds = stream
        .as_ref()
        .and_then(|stream| stream.seconds)
        .or(ask.seconds);

    let alone = files.len() == 1;
    let mut qualities: Vec<Quality> = files
        .into_iter()
        .map(|(url, label, mime, bytes, playing)| {
            let height = video_quality::label_height(&label)
                .or_else(|| {
                    label
                        .trim()
                        .parse()
                        .ok()
                        .filter(|height| (100..=4400).contains(height))
                        .map(video_quality::step)
                })
                .or_else(|| {
                    (playing || alone)
                        .then(|| video_quality::Picture::of(ask.width, ask.height))
                        .flatten()
                        .map(video_quality::Picture::tier)
                });
            let extension = file_extension(&url, &mime);
            Quality {
                label: height_words(height),
                size: bytes.map(|bytes| size_words(bytes as f64, false)),
                bytes: bytes.map(|bytes| bytes as f64),
                pick: Pick::File {
                    url,
                    extension: extension.to_owned(),
                },
                formats: file_formats(extension),
                height,
            }
        })
        .collect();
    qualities.extend(stream.into_iter().flat_map(|stream| stream.qualities));
    // The best first; files before streams of the same size, being whole already. The same
    // quality twice in the same format (two servers) shows once.
    qualities.sort_by_key(|quality| std::cmp::Reverse(quality.height));
    let mut shown = HashSet::new();
    qualities.retain(|quality| {
        let format = quality
            .formats
            .first()
            .map(|format| format.extension.clone());
        shown.insert((quality.label.clone(), format))
    });
    qualities.truncate(MOST_QUALITIES);
    if qualities.is_empty() {
        let reason = error.unwrap_or_else(|| if ask.live { LIVE } else { NOTHING }.to_owned());
        return refused(&reason);
    }
    answer(qualities, seconds, None)
}

// ---- Fetching the one picked ----

/// How far a download is: bytes so far, and the whole (guessed for a stream).
pub type Report<'a> = &'a mut (dyn FnMut(u64, Option<u64>) + Send);

/// Fetches the picked video into `dir`, carrying on from what's there; the playable file's name.
pub async fn fetch(
    client: &reqwest::Client,
    video: &VideoPick,
    page: &Origin,
    dir: &Path,
    validator: &mut Validator,
    cancel: &mut watch::Receiver<bool>,
    report: Report<'_>,
) -> Result<String, Failure> {
    tokio::fs::create_dir_all(dir)
        .await
        .map_err(|error| Failure::Permanent(format!("The file couldn't be written: {error}")))?;
    if let Pick::File { extension, .. } = &video.pick {
        let name = format!("video.{extension}");
        let whole = dir.join(&name);
        if tokio::fs::metadata(&whole).await.is_ok() {
            return Ok(name);
        }
        let partial = dir.join("video.part");
        fetch::fetch(
            client,
            &video.origin(page),
            &partial,
            validator,
            cancel,
            report,
        )
        .await?;
        tokio::fs::rename(&partial, &whole).await.map_err(|error| {
            Failure::Permanent(format!("The file couldn't be written: {error}"))
        })?;
        return Ok(name);
    }
    let headers = page_headers(
        page.referer.as_deref().unwrap_or_default(),
        page.user_agent.as_deref(),
        video.pick.url(),
    );
    let cookies: Vec<(String, String)> = video.cookies.clone().into_iter().collect();
    let progress = Progress::default();
    let stopped = || false;
    let job = Job {
        client,
        dir,
        headers: &headers,
        cookies: &cookies,
        preferred: VideoResolution::Highest,
        stopped: &stopped,
        progress: &progress,
        torrents: None,
    };
    let work = save_stream(&job, video);
    tokio::pin!(work);
    let mut moved = (0, tokio::time::Instant::now());
    loop {
        tokio::select! {
            result = &mut work => {
                let bytes = progress.bytes.load(Ordering::SeqCst);
                if result.is_ok() {
                    report(bytes, Some(bytes));
                }
                return result;
            }
            () = fetch::cancelled(cancel) => return Err(Failure::Cancelled),
            () = raygun_net::network_mode::went_offline() => {
                return Err(Failure::Transient(
                    raygun_net::network_mode::OFFLINE_MESSAGE.to_owned(),
                ));
            }
            () = tokio::time::sleep(REPORT_EVERY) => {
                let bytes = progress.bytes.load(Ordering::SeqCst);
                if bytes != moved.0 {
                    moved = (bytes, tokio::time::Instant::now());
                } else if moved.1.elapsed() > STALL {
                    return Err(Failure::Transient("The download stalled".into()));
                }
                let parts = progress.parts.load(Ordering::SeqCst) as f64;
                let all = progress.total_parts.load(Ordering::SeqCst) as f64;
                // A few parts in, their average says how large the whole is.
                let whole = (parts >= 3.0)
                    .then(|| (bytes as f64 * (all / (parts + 2.0)).max(1.0)) as u64);
                report(bytes, whole);
            }
        }
    }
}

fn unread(failure: crate::video_downloads::Failure) -> Failure {
    match failure {
        crate::video_downloads::Failure::Stopped => Failure::Cancelled,
        // Links of a stream run out: starting on the page again gets new ones.
        crate::video_downloads::Failure::Error(reason)
            if ["401", "403", "404", "410"]
                .iter()
                .any(|code| reason.contains(code)) =>
        {
            Failure::Permanent(
                "This video link may have expired. Go to the page and start the download again"
                    .into(),
            )
        }
        crate::video_downloads::Failure::Error(reason) => Failure::Transient(reason),
    }
}

async fn save_stream(job: &Job<'_>, video: &VideoPick) -> Result<String, Failure> {
    let sound = video.format.sound();
    match &video.pick {
        Pick::Page { .. } => {
            return Err(Failure::Permanent(
                "Open this page on a computer to download it by link".into(),
            ));
        }
        Pick::File { .. } => unreachable!("files are fetched whole"),
        Pick::Tracks {
            url,
            audio,
            picture_bytes,
            audio_bytes,
            picture_webm,
            audio_webm,
        } => {
            let picture = if *picture_webm { "v.webm" } else { "v.mp4" };
            let heard = if *audio_webm { "a.webm" } else { "a.mp4" };
            job.progress
                .total_parts
                .store(if sound { 1 } else { 2 }, Ordering::SeqCst);
            let take = async |url: &str, name: &str, bytes: u64| {
                let file = hls::Fetch {
                    url: url.to_owned(),
                    range: None,
                    name: name.to_owned(),
                };
                job.save_checked(&file, Some(bytes)).await.map_err(unread)?;
                job.progress.parts.fetch_add(1, Ordering::SeqCst);
                Ok::<_, Failure>(())
            };
            take(audio, heard, *audio_bytes).await?;
            if sound {
                return Ok(heard.to_owned());
            }
            take(url, picture, *picture_bytes).await?;
            write_master(job, picture, heard).await?;
        }
        Pick::Hls { url, audio } => {
            let plan = async |url: &str, prefix: &str| {
                let text = job.text(url).await.map_err(unread)?;
                hls::plan_media(&text, url, prefix)
                    .map_err(said)
                    .map_err(Failure::Permanent)
            };
            match audio {
                // The sound alone, without the picture's bytes.
                Some(audio) if sound => {
                    let plan = plan(audio, "a").await?;
                    job.plans(&[(HLS_INDEX, plan)]).await.map_err(unread)?;
                }
                Some(audio) => {
                    let parts = [
                        ("video.m3u8", plan(url, "v").await?),
                        ("audio.m3u8", plan(audio, "a").await?),
                    ];
                    job.plans(&parts).await.map_err(unread)?;
                    write_master(job, "video.m3u8", "audio.m3u8").await?;
                }
                None => {
                    let plan = plan(url, "v").await?;
                    job.plans(&[(HLS_INDEX, plan)]).await.map_err(unread)?;
                }
            }
        }
        Pick::Dash {
            url,
            picture,
            sound: heard,
        } => {
            let text = job.text(url).await.map_err(unread)?;
            let dash = dash::parse(&text, url)
                .map_err(said)
                .map_err(Failure::Permanent)?;
            let changed =
                || Failure::Permanent("The site changed this video. Start it on the page".into());
            let picture = match picture {
                Some(key) => Some(find_track(&dash.pictures, key).ok_or_else(changed)?),
                None => None,
            };
            let heard = match heard {
                Some(key) => Some(find_track(&dash.sounds, key).ok_or_else(changed)?),
                None => None,
            };
            let (first, second) = match (picture, heard) {
                (Some(_), Some(heard)) if sound => (heard, None),
                (Some(picture), heard) => (picture, heard),
                (None, Some(heard)) => (heard, None),
                (None, None) => return Err(changed()),
            };
            let Some(second) = second else {
                let (name, plan) = dash_part(first, "v");
                if name.ends_with(".m3u8") {
                    job.plans(&[(HLS_INDEX, plan)]).await.map_err(unread)?;
                    return Ok(HLS_INDEX.to_owned());
                }
                job.plans(&[(NO_LIST, plan)]).await.map_err(unread)?;
                return Ok(name);
            };
            let (picture_name, picture) = dash_part(first, "v");
            let (sound_name, heard) = dash_part(second, "a");
            let list = |name: &str| {
                if name.ends_with(".m3u8") {
                    name.to_owned()
                } else {
                    format!("{NO_LIST}.{name}")
                }
            };
            let (picture_list, sound_list) = (list(&picture_name), list(&sound_name));
            job.plans(&[
                (picture_list.as_str(), picture),
                (sound_list.as_str(), heard),
            ])
            .await
            .map_err(unread)?;
            write_master(job, &picture_name, &sound_name).await?;
        }
    }
    Ok(HLS_INDEX.to_owned())
}

/// Where the (empty) playlist of a track that's one file goes.
const NO_LIST: &str = "whole";

/// A track's part of the download: the name a local playlist calls it by, and what to fetch.
fn dash_part(track: &dash::Track, prefix: &str) -> (String, hls::MediaPlan) {
    if let Some(plan) = dash::plan(track, prefix) {
        return (format!("{prefix}.m3u8"), plan);
    }
    let Parts::File(url) = &track.parts else {
        unreachable!("a track is one file or its parts");
    };
    let extension = if track.mime.ends_with("/webm") {
        "webm"
    } else {
        "mp4"
    };
    let name = format!("{prefix}.{extension}");
    let plan = hls::MediaPlan {
        files: vec![hls::Fetch {
            url: url.clone(),
            range: None,
            name: name.clone(),
        }],
        playlist: String::new(),
    };
    (name, plan)
}

async fn write_master(job: &Job<'_>, picture: &str, sound: &str) -> Result<(), Failure> {
    let variant = hls::Variant::default();
    let master = hls::local_master(&variant, picture, sound);
    job.write(HLS_INDEX, master.as_bytes())
        .await
        .map_err(unread)
}

#[cfg(test)]
#[path = "video_tests.rs"]
mod tests;
