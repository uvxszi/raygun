//! DASH manifests for videos saved from websites: the pictures and sounds a manifest lists, and
//! one track's files as a saved HLS playlist, which Raygun's own reader joins and converts. Pure;
//! `video` does the fetching. Live, protected and many-part streams are refused, with why.

use quick_xml::Reader;
use quick_xml::events::{BytesStart, Event};
use url::Url;

use crate::video_downloads::hls::{Fetch, MediaPlan};

/// Segments one track may have (a day of two-second ones).
const MOST_SEGMENTS: usize = 45_000;

/// What a manifest holds.
#[derive(Debug, Clone, PartialEq)]
pub struct Dash {
    pub seconds: Option<f64>,
    pub pictures: Vec<Track>,
    pub sounds: Vec<Track>,
}

/// One quality of the picture or of the sound.
#[derive(Debug, Clone, PartialEq)]
pub struct Track {
    pub id: String,
    pub mime: String,
    pub codecs: String,
    pub bandwidth: Option<u64>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub language: Option<String>,
    pub parts: Parts,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Parts {
    /// The whole track is one file.
    File(String),
    Segments {
        init: Option<Part>,
        /// Each segment and how long it plays, seconds.
        media: Vec<(Part, f64)>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Part {
    pub url: String,
    /// `(start, length)`.
    pub range: Option<(u64, u64)>,
}

// ---- XML ----

/// An element with its attributes and children, names without their namespace.
#[derive(Debug, Default)]
struct Node {
    name: String,
    attributes: Vec<(String, String)>,
    children: Vec<Node>,
    text: String,
}

impl Node {
    fn of(start: &BytesStart<'_>) -> Self {
        Self {
            name: start.local_name().as_ref().to_owned(),
            attributes: start
                .attributes()
                .flatten()
                .map(|attribute| {
                    let key = attribute.key.local_name().as_ref().to_owned();
                    let raw = attribute.value.into_owned();
                    let value = quick_xml::escape::unescape(&raw)
                        .map(|value| value.into_owned())
                        .unwrap_or(raw);
                    (key, value)
                })
                .collect(),
            ..Self::default()
        }
    }

    fn attribute(&self, name: &str) -> Option<&str> {
        self.attributes
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }

    fn number<T: std::str::FromStr>(&self, name: &str) -> Option<T> {
        self.attribute(name)?.trim().parse().ok()
    }

    fn child(&self, name: &str) -> Option<&Node> {
        self.children.iter().find(|child| child.name == name)
    }

    fn all<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a Node> {
        self.children.iter().filter(move |child| child.name == name)
    }
}

fn read(text: &str) -> Option<Node> {
    let mut reader = Reader::from_str(text);
    let mut stack: Vec<Node> = Vec::new();
    loop {
        let closed = match reader.read_event().ok()? {
            Event::Start(start) => {
                stack.push(Node::of(&start));
                None
            }
            Event::Empty(start) => Some(Node::of(&start)),
            Event::End(_) => stack.pop(),
            Event::Text(text) => {
                if let Some(node) = stack.last_mut() {
                    node.text.push_str(&text);
                }
                None
            }
            Event::GeneralRef(name) => {
                // `&amp;` in an address between tags.
                if let Some(node) = stack.last_mut() {
                    let entity = format!("&{};", &*name);
                    if let Ok(value) = quick_xml::escape::unescape(&entity) {
                        node.text.push_str(&value);
                    }
                }
                None
            }
            Event::CData(data) => {
                if let Some(node) = stack.last_mut() {
                    node.text.push_str(&data);
                }
                None
            }
            Event::Eof => return None,
            _ => None,
        };
        if let Some(node) = closed {
            match stack.last_mut() {
                Some(parent) => parent.children.push(node),
                None => return Some(node),
            }
        }
    }
}

/// `PT1H2M3.5S` in seconds.
fn duration(text: &str) -> Option<f64> {
    let rest = text.trim().strip_prefix('P')?;
    let (date, time) = rest.split_once('T').unwrap_or((rest, ""));
    let mut total = 0.0;
    let mut add = |text: &str, units: &[(char, f64)]| -> Option<()> {
        let mut number = String::new();
        for char in text.chars() {
            if char.is_ascii_digit() || char == '.' {
                number.push(char);
            } else {
                let (_, scale) = units.iter().find(|(unit, _)| *unit == char)?;
                total += number.parse::<f64>().ok()? * scale;
                number.clear();
            }
        }
        number.is_empty().then_some(())
    };
    add(date, &[('D', 86_400.0), ('W', 604_800.0)])?;
    add(time, &[('H', 3_600.0), ('M', 60.0), ('S', 1.0)])?;
    Some(total)
}

/// `100-199` → `(100, 100)`.
fn byte_range(text: &str) -> Option<(u64, u64)> {
    let (first, last) = text.trim().split_once('-')?;
    let (first, last): (u64, u64) = (first.parse().ok()?, last.parse().ok()?);
    (last >= first).then(|| (first, last - first + 1))
}

/// The base address below `node`, its own `<BaseURL>` applied.
fn base_of(node: &Node, base: &Url) -> Url {
    node.child("BaseURL")
        .and_then(|address| base.join(address.text.trim()).ok())
        .unwrap_or_else(|| base.clone())
}

// ---- The manifest ----

/// Reads a manifest served from `address`.
pub fn parse(text: &str, address: &str) -> Result<Dash, String> {
    let base = Url::parse(address).map_err(|_| "The stream's address is invalid".to_owned())?;
    let mpd = read(text)
        .filter(|node| node.name == "MPD")
        .ok_or("The stream's list is unreadable")?;
    if mpd.attribute("type") == Some("dynamic") {
        return Err("Live streams can't be downloaded".into());
    }
    let total = mpd
        .attribute("mediaPresentationDuration")
        .and_then(duration);
    let base = base_of(&mpd, &base);
    let periods: Vec<&Node> = mpd.all("Period").collect();
    let length = |period: &Node| -> Option<f64> { period.attribute("duration").and_then(duration) };
    // Ads and parts come as periods of their own: a video that is nearly all in one is that one.
    let period = match periods.as_slice() {
        [] => return Err("The stream lists no video".into()),
        [only] => only,
        several => {
            let whole: f64 = several.iter().filter_map(|period| length(period)).sum();
            let longest = several
                .iter()
                .max_by(|a, b| {
                    length(a)
                        .unwrap_or_default()
                        .total_cmp(&length(b).unwrap_or_default())
                })
                .expect("there are several");
            if whole <= 0.0 || length(longest).unwrap_or_default() < whole * 0.9 {
                return Err("This stream comes in several parts Raygun can't join yet".into());
            }
            longest
        }
    };
    let seconds = length(period).or(total);
    let base = base_of(period, &base);
    let mut dash = Dash {
        seconds,
        pictures: Vec::new(),
        sounds: Vec::new(),
    };
    let mut protected = false;
    for set in period.all("AdaptationSet") {
        let set_base = base_of(set, &base);
        for representation in set.all("Representation") {
            let pick = |name: &str| {
                representation
                    .attribute(name)
                    .or_else(|| set.attribute(name))
                    .unwrap_or_default()
                    .to_owned()
            };
            let mime = match pick("mimeType") {
                mime if mime.is_empty() => format!("{}/mp4", pick("contentType")),
                mime => mime,
            };
            let picture = mime.starts_with("video/");
            if !picture && !mime.starts_with("audio/") {
                continue;
            }
            // Trick-play pictures (only key frames, for scrubbing) aren't the video.
            let trick = set.all("EssentialProperty").any(|property| {
                property
                    .attribute("schemeIdUri")
                    .is_some_and(|scheme| scheme.contains("trickmode"))
            });
            if trick {
                continue;
            }
            if set.child("ContentProtection").is_some()
                || representation.child("ContentProtection").is_some()
            {
                protected = true;
                continue;
            }
            let track_base = base_of(representation, &set_base);
            let Some(parts) = parts_of([representation, set, period], &track_base, seconds) else {
                continue;
            };
            let size = |name: &str| {
                representation
                    .number(name)
                    .or_else(|| set.number(name))
                    .filter(|size: &u32| *size > 0)
            };
            let track = Track {
                id: representation
                    .attribute("id")
                    .unwrap_or_default()
                    .to_owned(),
                codecs: pick("codecs"),
                bandwidth: representation.number("bandwidth"),
                width: size("width"),
                height: size("height"),
                language: set.attribute("lang").map(str::to_owned),
                mime,
                parts,
            };
            if picture {
                dash.pictures.push(track);
            } else {
                dash.sounds.push(track);
            }
        }
    }
    if dash.pictures.is_empty() && dash.sounds.is_empty() {
        return Err(if protected {
            "This video is protected, so it can't be downloaded".into()
        } else {
            "The stream lists no video Raygun can save".into()
        });
    }
    Ok(dash)
}

/// A track's files: from its own `SegmentTemplate`, `SegmentList` or `SegmentBase`, with what it
/// leaves out taken from its set's and its period's.
fn parts_of(levels: [&Node; 3], base: &Url, seconds: Option<f64>) -> Option<Parts> {
    let chain = |name: &str| -> Vec<&Node> {
        levels
            .iter()
            .filter_map(|level| level.child(name))
            .collect()
    };
    let templates = chain("SegmentTemplate");
    if !templates.is_empty() {
        return from_template(&templates, levels[0], base, seconds);
    }
    let lists = chain("SegmentList");
    if !lists.is_empty() {
        return from_list(&lists, base);
    }
    // One file: its base address is the file itself.
    levels
        .iter()
        .any(|level| level.child("BaseURL").is_some())
        .then(|| Parts::File(base.to_string()))
}

fn inherited<'a>(chain: &[&'a Node], name: &str) -> Option<&'a str> {
    chain.iter().find_map(|node| node.attribute(name))
}

fn from_template(
    templates: &[&Node],
    representation: &Node,
    base: &Url,
    seconds: Option<f64>,
) -> Option<Parts> {
    let id = representation.attribute("id").unwrap_or_default();
    let bandwidth = representation.attribute("bandwidth").unwrap_or_default();
    let number = |name: &str| -> Option<u64> { inherited(templates, name)?.trim().parse().ok() };
    let timescale = number("timescale").filter(|scale| *scale > 0).unwrap_or(1) as f64;
    let first = number("startNumber").unwrap_or(1);
    let media = inherited(templates, "media")?;
    let part = |template: &str, number: u64, time: u64| -> Option<Part> {
        let filled = fill(template, id, bandwidth, number, time)?;
        Some(Part {
            url: base.join(&filled).ok()?.to_string(),
            range: None,
        })
    };
    let init = match inherited(templates, "initialization") {
        Some(template) => Some(part(template, 0, 0)?),
        None => None,
    };
    // When each segment starts and how long it is, in the timescale.
    let mut times: Vec<(u64, u64)> = Vec::new();
    match templates
        .iter()
        .find_map(|node| node.child("SegmentTimeline"))
    {
        Some(timeline) => {
            let mut at = 0u64;
            let runs: Vec<&Node> = timeline.all("S").collect();
            for (index, run) in runs.iter().enumerate() {
                at = run.number("t").unwrap_or(at);
                let length: u64 = run.number("d").filter(|length| *length > 0)?;
                let repeats: i64 = run.number("r").unwrap_or(0);
                let count = if repeats >= 0 {
                    repeats as u64 + 1
                } else {
                    // Until the next run starts, or the video ends.
                    let end = runs
                        .get(index + 1)
                        .and_then(|next| next.number::<u64>("t"))
                        .or_else(|| seconds.map(|seconds| (seconds * timescale).ceil() as u64))?;
                    end.saturating_sub(at).div_ceil(length)
                };
                for _ in 0..count {
                    if times.len() >= MOST_SEGMENTS {
                        return None;
                    }
                    times.push((at, length));
                    at += length;
                }
            }
        }
        None => {
            let length = number("duration").filter(|length| *length > 0)?;
            let count = (seconds? * timescale / length as f64 - 0.001)
                .ceil()
                .max(1.0) as u64;
            if count > MOST_SEGMENTS as u64 {
                return None;
            }
            times.extend((0..count).map(|index| (index * length, length)));
        }
    }
    let media = times
        .into_iter()
        .enumerate()
        .map(|(index, (time, length))| {
            Some((
                part(media, first + index as u64, time)?,
                length as f64 / timescale,
            ))
        })
        .collect::<Option<Vec<_>>>()?;
    (!media.is_empty()).then_some(Parts::Segments { init, media })
}

fn from_list(lists: &[&Node], base: &Url) -> Option<Parts> {
    let number = |name: &str| -> Option<f64> { inherited(lists, name)?.trim().parse().ok() };
    let length = number("duration").unwrap_or(0.0) / number("timescale").unwrap_or(1.0).max(1.0);
    let part = |address: Option<&str>, range: Option<&str>| -> Option<Part> {
        Some(Part {
            url: match address {
                Some(address) => base.join(address).ok()?.to_string(),
                None => base.to_string(),
            },
            range: match range {
                Some(range) => Some(byte_range(range)?),
                None => None,
            },
        })
    };
    let init = match lists.iter().find_map(|list| list.child("Initialization")) {
        Some(node) => Some(part(node.attribute("sourceURL"), node.attribute("range"))?),
        None => None,
    };
    let media = lists
        .iter()
        .find(|list| list.child("SegmentURL").is_some())?
        .all("SegmentURL")
        .take(MOST_SEGMENTS)
        .map(|node| {
            Some((
                part(node.attribute("media"), node.attribute("mediaRange"))?,
                length,
            ))
        })
        .collect::<Option<Vec<_>>>()?;
    Some(Parts::Segments { init, media })
}

/// A template's address: `$RepresentationID$`, `$Bandwidth$`, `$Number%05d$`, `$Time$`, `$$`.
fn fill(template: &str, id: &str, bandwidth: &str, number: u64, time: u64) -> Option<String> {
    let mut out = String::new();
    for (index, piece) in template.split('$').enumerate() {
        if index % 2 == 0 {
            out.push_str(piece);
            continue;
        }
        let (name, width) = match piece.split_once('%') {
            Some((name, format)) => (
                name,
                format.trim_end_matches('d').parse::<usize>().ok()?.min(32),
            ),
            None => (piece, 1),
        };
        match name {
            "" => out.push('$'),
            "RepresentationID" => out.push_str(id),
            "Bandwidth" => out.push_str(bandwidth),
            "Number" => out.push_str(&format!("{number:0width$}")),
            "Time" => out.push_str(&format!("{time:0width$}")),
            _ => return None,
        }
    }
    Some(out)
}

/// A segmented track as files to fetch (named from `prefix`) and the playlist that joins them;
/// `None` for a track that's one file.
pub fn plan(track: &Track, prefix: &str) -> Option<MediaPlan> {
    let Parts::Segments { init, media } = &track.parts else {
        return None;
    };
    let extension = if track.mime.ends_with("/webm") {
        "webm"
    } else {
        "m4s"
    };
    let mut files = Vec::with_capacity(media.len() + 1);
    let longest = media
        .iter()
        .map(|(_, seconds)| *seconds)
        .fold(1.0, f64::max);
    let mut playlist = format!(
        "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:{}\n#EXT-X-PLAYLIST-TYPE:VOD\n",
        longest.ceil() as u64
    );
    if let Some(init) = init {
        let name = format!("{prefix}init.mp4");
        playlist.push_str(&format!("#EXT-X-MAP:URI=\"{name}\"\n"));
        files.push(Fetch {
            url: init.url.clone(),
            range: init.range,
            name,
        });
    }
    for (index, (part, seconds)) in media.iter().enumerate() {
        let name = format!("{prefix}{:05}.{extension}", index + 1);
        playlist.push_str(&format!("#EXTINF:{seconds:.3},\n{name}\n"));
        files.push(Fetch {
            url: part.url.clone(),
            range: part.range,
            name,
        });
    }
    playlist.push_str("#EXT-X-ENDLIST\n");
    Some(MediaPlan { files, playlist })
}

#[cfg(test)]
mod tests {
    use super::*;

    const AT: &str = "https://cdn.example/v/manifest.mpd?token=1";

    fn segments(track: &Track) -> (Option<&Part>, Vec<&str>) {
        match &track.parts {
            Parts::Segments { init, media } => (
                init.as_ref(),
                media.iter().map(|(part, _)| part.url.as_str()).collect(),
            ),
            Parts::File(_) => panic!("one file"),
        }
    }

    #[test]
    fn numbered_templates_cover_the_whole_length() {
        let text = r#"<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT0H0M10.5S">
 <Period>
  <AdaptationSet mimeType="video/mp4">
   <SegmentTemplate timescale="1000" duration="4000" startNumber="0"
     initialization="$RepresentationID$/init.mp4" media="$RepresentationID$/$Number%03d$.m4s?a=1&amp;b=2"/>
   <Representation id="hd" bandwidth="3000000" width="1920" height="1080" codecs="avc1.640028"/>
   <Representation id="sd" bandwidth="800000" width="640" height="360" codecs="avc1.4d401e"/>
  </AdaptationSet>
  <AdaptationSet contentType="audio" lang="en">
   <SegmentTemplate timescale="48000" initialization="a/i.mp4" media="a/$Time$.m4s">
    <SegmentTimeline><S t="0" d="192000" r="1"/><S d="96000"/></SegmentTimeline>
   </SegmentTemplate>
   <Representation id="aud" bandwidth="128000" codecs="mp4a.40.2"/>
  </AdaptationSet>
  <AdaptationSet mimeType="text/vtt"><Representation id="t"/></AdaptationSet>
 </Period>
</MPD>"#;
        let dash = parse(text, AT).unwrap();
        assert_eq!(dash.seconds, Some(10.5));
        assert_eq!(dash.pictures.len(), 2);
        assert_eq!(dash.pictures[0].height, Some(1080));
        let (init, media) = segments(&dash.pictures[0]);
        assert_eq!(init.unwrap().url, "https://cdn.example/v/hd/init.mp4");
        assert_eq!(
            media,
            [
                "https://cdn.example/v/hd/000.m4s?a=1&b=2",
                "https://cdn.example/v/hd/001.m4s?a=1&b=2",
                "https://cdn.example/v/hd/002.m4s?a=1&b=2",
            ]
        );
        let (_, sound) = segments(&dash.sounds[0]);
        assert_eq!(
            sound,
            [
                "https://cdn.example/v/a/0.m4s",
                "https://cdn.example/v/a/192000.m4s",
                "https://cdn.example/v/a/384000.m4s",
            ]
        );
        let plan = plan(&dash.pictures[0], "v").unwrap();
        assert_eq!(plan.files.len(), 4);
        assert!(plan.playlist.contains("#EXT-X-MAP:URI=\"vinit.mp4\""));
        assert!(plan.playlist.contains("#EXTINF:4.000,\nv00001.m4s"));
        assert!(plan.playlist.ends_with("#EXT-X-ENDLIST\n"));
    }

    #[test]
    fn whole_files_and_lists_are_read_too() {
        let text = r#"<MPD mediaPresentationDuration="PT1M">
 <BaseURL>https://media.example/x/</BaseURL>
 <Period>
  <AdaptationSet>
   <Representation id="1" mimeType="video/mp4" height="720" bandwidth="1">
    <BaseURL>DASH_720.mp4?a=1&amp;b=2</BaseURL><SegmentBase indexRange="800-900"/>
   </Representation>
   <Representation id="2" mimeType="audio/mp4">
    <SegmentList timescale="1" duration="10">
     <Initialization range="0-99"/><SegmentURL mediaRange="100-299"/><SegmentURL media="b.mp4"/>
    </SegmentList>
   </Representation>
  </AdaptationSet>
 </Period>
</MPD>"#;
        let dash = parse(text, AT).unwrap();
        assert_eq!(
            dash.pictures[0].parts,
            Parts::File("https://media.example/x/DASH_720.mp4?a=1&b=2".into())
        );
        let (init, media) = segments(&dash.sounds[0]);
        assert_eq!(init.unwrap().range, Some((0, 100)));
        assert_eq!(
            media,
            ["https://media.example/x/", "https://media.example/x/b.mp4"]
        );
    }

    #[test]
    fn live_protected_and_many_part_streams_are_refused() {
        let live = r#"<MPD type="dynamic"><Period/></MPD>"#;
        assert_eq!(
            parse(live, AT).unwrap_err(),
            "Live streams can't be downloaded"
        );
        let protected = r#"<MPD><Period><AdaptationSet mimeType="video/mp4">
<ContentProtection schemeIdUri="urn:uuid:edef8ba9"/><Representation id="1"><BaseURL>a.mp4</BaseURL></Representation>
</AdaptationSet></Period></MPD>"#;
        assert!(parse(protected, AT).unwrap_err().contains("protected"));
        let parts = r#"<MPD><Period duration="PT60S"/><Period duration="PT60S"/></MPD>"#;
        assert!(parse(parts, AT).unwrap_err().contains("several parts"));
        assert!(parse("not xml", AT).is_err());
    }

    #[test]
    fn lengths_are_read() {
        assert_eq!(duration("PT1H2M3.5S"), Some(3723.5));
        assert_eq!(duration("P1DT1S"), Some(86_401.0));
        assert_eq!(duration("10"), None);
    }
}
