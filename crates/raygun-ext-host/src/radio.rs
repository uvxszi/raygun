//! `radio.directory` providers: internet radio stations to find (by name, the most voted for,
//! the most listened to, trending) and to list by country, language or tag. A station is a live
//! stream: the app plays it as a live queue item, and tells the provider when one plays
//! (`played`), as directories that count listens ask.
//!
//! Stations an 18+ filter would hide (marked `nsfw`, or tagged for adults) stay out while the
//! app's 18+ switch is off.

use serde_json::{Value, json};

use crate::ExtensionHost;

pub const RADIO_DIRECTORY: &str = "radio.directory";
/// Most stations kept from one page.
const MAX_STATIONS: usize = 200;
/// Most countries, languages or tags kept from one answer.
const MAX_FACETS: usize = 500;
/// Most tags and languages kept for one station.
const MAX_TAGS: usize = 12;

/// Tags that mark a station for adults.
const ADULT_TAGS: [&str; 10] = [
    "adult", "adults", "xxx", "porn", "porno", "erotic", "erotica", "sex", "hentai", "18+",
];

/// A station a directory listed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Station {
    pub id: String,
    pub name: String,
    pub url: String,
    pub homepage: Option<String>,
    pub favicon: Option<String>,
    pub country: Option<String>,
    pub country_code: Option<String>,
    pub languages: Vec<String>,
    pub tags: Vec<String>,
    pub codec: Option<String>,
    pub bitrate_kbps: Option<u32>,
    pub hls: bool,
    pub votes: Option<u32>,
    pub clicks: Option<u32>,
    /// Marked by its directory, or tagged, for adults.
    pub adult: bool,
}

/// One page of stations, and whether there are more.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct StationPage {
    pub stations: Vec<Station>,
    pub has_more: bool,
}

/// A country, language or tag a directory lists stations by.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Facet {
    pub id: String,
    pub name: String,
    pub stations: u32,
}

/// What a list asks a provider: its method and arguments. `list` is `search`, `votes`,
/// `clicks`, `trending`, `country`, `language` or `tag`.
pub fn ask(list: &str, value: &str, page: u32) -> (&'static str, Value) {
    let page = page.max(1);
    match list {
        "search" => ("search", json!({ "query": value, "page": page })),
        "country" | "language" | "tag" => (
            "browse",
            json!({ "by": list, "value": value, "page": page }),
        ),
        "clicks" | "trending" => ("top", json!({ "list": list, "page": page })),
        _ => ("top", json!({ "list": "votes", "page": page })),
    }
}

impl ExtensionHost {
    /// A page of `list` (see [`ask`]) from one directory; stations for adults stay out while
    /// the 18+ switch is off.
    pub async fn radio_stations(
        &self,
        provider: &str,
        list: &str,
        value: &str,
        page: u32,
    ) -> Result<StationPage, String> {
        let (method, args) = ask(list, value, page);
        let answer = self
            .call_interactive(provider, method, args)
            .await
            .map_err(|error| error.to_string())?;
        let mut page = parse_page(&answer);
        if !self.content().show_nsfw() {
            page.stations.retain(|station| !station.adult);
        }
        Ok(page)
    }

    /// The countries, languages or tags (`by`) one directory lists stations by, those naming
    /// `query` when it isn't empty.
    pub async fn radio_facets(
        &self,
        provider: &str,
        by: &str,
        query: &str,
    ) -> Result<Vec<Facet>, String> {
        let answer = self
            .call_interactive(provider, "facets", json!({ "by": by, "query": query }))
            .await
            .map_err(|error| error.to_string())?;
        let mut facets = parse_facets(&answer);
        if by == "tag" && !self.content().show_nsfw() {
            facets.retain(|facet| !adult_tag(&facet.id) && !adult_tag(&facet.name));
        }
        Ok(facets)
    }

    /// Tells the directory that listed station `id` it plays now (directories count listens).
    pub async fn radio_played(&self, provider: &str, id: &str) -> Result<(), String> {
        self.call(provider, "played", json!({ "id": id }))
            .await
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
}

fn text(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

fn url(value: Option<&Value>) -> Option<String> {
    text(value).filter(|url| url.starts_with("https://") || url.starts_with("http://"))
}

fn count(value: Option<&Value>) -> Option<u32> {
    value
        .and_then(Value::as_f64)
        .filter(|number| number.is_finite() && *number >= 0.0)
        .map(|number| number.min(f64::from(u32::MAX)) as u32)
}

fn words(value: Option<&Value>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let list: Vec<String> = match value {
        Some(Value::Array(items)) => items.iter().filter_map(|item| text(Some(item))).collect(),
        Some(Value::String(joined)) => joined
            .split(',')
            .map(str::trim)
            .filter(|word| !word.is_empty())
            .map(str::to_owned)
            .collect(),
        _ => Vec::new(),
    };
    list.into_iter()
        .filter(|word| seen.insert(word.to_lowercase()))
        .take(MAX_TAGS)
        .collect()
}

/// Whether a tag marks a station for adults.
pub fn adult_tag(tag: &str) -> bool {
    let tag = tag.trim().to_lowercase();
    ADULT_TAGS.contains(&tag.as_str())
}

/// `{ stations: [...], hasMore }`; stations without an id, a name or an http(s) stream are
/// dropped, and so are repeats (by id).
pub fn parse_page(value: &Value) -> StationPage {
    let mut seen = std::collections::HashSet::new();
    let stations = value
        .get("stations")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(parse_station)
        .filter(|station| seen.insert(station.id.clone()))
        .take(MAX_STATIONS)
        .collect();
    StationPage {
        stations,
        has_more: value
            .get("hasMore")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    }
}

fn parse_station(value: &Value) -> Option<Station> {
    let tags = words(value.get("tags"));
    let adult = value.get("nsfw").and_then(Value::as_bool).unwrap_or(false)
        || tags.iter().any(|tag| adult_tag(tag));
    let stream = url(value.get("url"))?;
    Some(Station {
        id: text(value.get("id"))?,
        name: text(value.get("name"))?,
        hls: value.get("hls").and_then(Value::as_bool).unwrap_or(false)
            || raygun_net::manifest::names_hls(&stream),
        url: stream,
        homepage: url(value.get("homepage")),
        favicon: url(value.get("favicon")),
        country: text(value.get("country")),
        country_code: text(value.get("countryCode"))
            .filter(|code| code.len() == 2 && code.chars().all(|c| c.is_ascii_alphabetic()))
            .map(|code| code.to_ascii_uppercase()),
        languages: words(value.get("languages")),
        tags,
        codec: text(value.get("codec")),
        bitrate_kbps: count(value.get("bitrateKbps")).filter(|kbps| *kbps > 0),
        votes: count(value.get("votes")),
        clicks: count(value.get("clicks")),
        adult,
    })
}

/// `{ facets: [{ id, name, stations }] }`; a facet without an id takes its name, and one
/// without either is dropped.
pub fn parse_facets(value: &Value) -> Vec<Facet> {
    let mut seen = std::collections::HashSet::new();
    value
        .get("facets")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|facet| {
            let name = text(facet.get("name")).or_else(|| text(facet.get("id")))?;
            Some(Facet {
                id: text(facet.get("id")).unwrap_or_else(|| name.clone()),
                name,
                stations: count(facet.get("stations")).unwrap_or(0),
            })
        })
        .filter(|facet| seen.insert(facet.id.to_lowercase()))
        .take(MAX_FACETS)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_ask_their_own_methods() {
        assert_eq!(
            ask("search", "jazz", 0),
            ("search", json!({ "query": "jazz", "page": 1 }))
        );
        assert_eq!(
            ask("country", "DE", 2),
            (
                "browse",
                json!({ "by": "country", "value": "DE", "page": 2 })
            )
        );
        assert_eq!(
            ask("trending", "", 1),
            ("top", json!({ "list": "trending", "page": 1 }))
        );
        assert_eq!(
            ask("anything", "", 1),
            ("top", json!({ "list": "votes", "page": 1 }))
        );
    }

    #[test]
    fn pages_keep_stations_that_play() {
        let page = parse_page(&json!({
            "stations": [
                { "id": "a1", "name": " Jazz FM ", "url": "https://jazz.example/stream",
                  "favicon": "https://jazz.example/logo.png", "countryCode": "gb",
                  "country": "The United Kingdom", "tags": "jazz, smooth jazz,Jazz",
                  "languages": ["english"], "codec": "MP3", "bitrateKbps": 128, "votes": 12 },
                { "id": "a2", "name": "No stream" },
                { "id": "a1", "name": "Again", "url": "https://jazz.example/2" },
                { "id": "a3", "name": "FTP", "url": "ftp://x" },
                { "id": "a4", "name": "Night", "url": "http://night.example/live.m3u8",
                  "tags": ["Adult"], "bitrateKbps": 0, "countryCode": "Germany" },
                { "id": "a5", "name": "Marked", "url": "https://m.example/s", "nsfw": true },
            ],
            "hasMore": true,
        }));
        assert_eq!(page.stations.len(), 3);
        let jazz = &page.stations[0];
        assert_eq!(jazz.name, "Jazz FM");
        assert_eq!(jazz.country_code.as_deref(), Some("GB"));
        assert_eq!(jazz.tags, ["jazz", "smooth jazz"]);
        assert_eq!(jazz.bitrate_kbps, Some(128));
        assert!(!jazz.hls && !jazz.adult);
        let night = &page.stations[1];
        assert!(night.hls && night.adult);
        assert_eq!(night.bitrate_kbps, None);
        assert_eq!(night.country_code, None);
        assert!(page.stations[2].adult);
        assert!(page.has_more);
        assert_eq!(parse_page(&json!({})), StationPage::default());
    }

    #[test]
    fn facets_take_names_for_missing_ids() {
        let facets = parse_facets(&json!({ "facets": [
            { "id": "DE", "name": "Germany", "stations": 4000 },
            { "name": "jazz", "stations": 12.0 },
            { "stations": 3 },
            { "id": "de", "name": "Again" },
        ] }));
        assert_eq!(facets.len(), 2);
        assert_eq!(facets[1].id, "jazz");
        assert_eq!(facets[1].stations, 12);
        assert!(adult_tag(" XXX "));
        assert!(!adult_tag("adult contemporary"));
    }
}
