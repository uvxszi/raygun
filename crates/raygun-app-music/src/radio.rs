//! Internet radio: stations from `radio.directory` providers, played as live queue items
//! (`MediaSource::Station`). Every directory is asked at once and their pages are joined, a
//! station two directories share listed once; the directory that listed a station hears when it
//! plays (`played`), once per listen (not on each reconnect).

use std::collections::HashMap;
use std::sync::Arc;

use futures_util::future::join_all;
use raygun_ext_host::radio::{Facet, RADIO_DIRECTORY, Station};
use raygun_model::{
    MediaSource, ProviderInfo, RadioFacet, RadioFacetKind, RadioList, RadioPage, RadioRequest,
    RadioStation, SourceFailure,
};
use tauri::{AppHandle, Manager};

use crate::extensions::ExtensionService;
use crate::playback::PlaybackService;

fn list_name(list: RadioList) -> &'static str {
    match list {
        RadioList::Search => "search",
        RadioList::Votes => "votes",
        RadioList::Clicks => "clicks",
        RadioList::Trending => "trending",
        RadioList::Country => "country",
        RadioList::Language => "language",
        RadioList::Tag => "tag",
    }
}

fn facet_name(kind: RadioFacetKind) -> &'static str {
    match kind {
        RadioFacetKind::Country => "country",
        RadioFacetKind::Language => "language",
        RadioFacetKind::Tag => "tag",
    }
}

/// A directory's station as the app shows it: its provider named, its logo through the cover
/// cache.
fn station_of(
    station: Station,
    provider: &ProviderInfo,
    cover: &dyn Fn(&str) -> String,
) -> RadioStation {
    RadioStation {
        id: station.id,
        provider_id: provider.id.clone(),
        provider_name: provider.name.clone(),
        name: station.name,
        url: station.url,
        homepage: station.homepage,
        favicon_url: station.favicon.as_deref().map(cover),
        country: station.country,
        country_code: station.country_code,
        languages: station.languages,
        tags: station.tags,
        codec: station.codec,
        bitrate_kbps: station.bitrate_kbps,
        hls: station.hls,
        alternates: vec![],
        votes: station.votes,
        clicks: station.clicks,
    }
}

/// Pages from several directories as one: in the directories' order, each station once (by its
/// stream address, which two directories listing the same station share).
fn join_pages(pages: Vec<(Vec<RadioStation>, bool)>) -> (Vec<RadioStation>, bool) {
    let mut seen = std::collections::HashSet::new();
    let mut has_more = false;
    let mut stations = Vec::new();
    for (page, more) in pages {
        has_more |= more;
        for station in page {
            let key =
                tauri::Url::parse(&station.url).map_or_else(|_| station.url.clone(), String::from);
            if seen.insert(key.trim_end_matches('/').to_owned()) {
                stations.push(station);
            }
        }
    }
    (stations, has_more)
}

/// Facets from several directories as one, by id: their counts added, the most stations first.
fn join_facets(lists: Vec<Vec<Facet>>) -> Vec<RadioFacet> {
    let mut joined: Vec<RadioFacet> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for facet in lists.into_iter().flatten() {
        let key = facet.id.to_lowercase();
        match at.get(&key) {
            Some(&index) => joined[index].stations += facet.stations,
            None => {
                at.insert(key, joined.len());
                joined.push(RadioFacet {
                    id: facet.id,
                    name: facet.name,
                    stations: facet.stations,
                });
            }
        }
    }
    joined.sort_by_key(|facet| std::cmp::Reverse(facet.stations));
    joined
}

async fn directories(app: &AppHandle) -> (Vec<ProviderInfo>, raygun_ext_host::ExtensionHost) {
    let extensions = app.state::<Arc<ExtensionService>>().inner().clone();
    let (_ready, host) = extensions.ready().await;
    let providers = host.providers(RADIO_DIRECTORY).await;
    (providers, host.clone())
}

/// A page of stations from every directory.
pub async fn stations(app: &AppHandle, request: RadioRequest) -> Result<RadioPage, String> {
    let (providers, host) = directories(app).await;
    if providers.is_empty() {
        return Err("No radio source is installed".to_owned());
    }
    let list = list_name(request.list);
    let value = request.value.trim().to_owned();
    let page = request.page.max(1);
    let answers = join_all(providers.iter().map(|provider| {
        let host = host.clone();
        let value = value.clone();
        async move {
            host.radio_stations(&provider.id, list, &value, page)
                .await
                .map(|found| (provider, found))
                .map_err(|error| SourceFailure {
                    source: provider.name.clone(),
                    error,
                })
        }
    }))
    .await;
    let images = app.state::<raygun_net::ImageLinks>();
    let cover = |url: &str| images.cover(url, &Default::default());
    let mut pages = Vec::new();
    let mut failures = Vec::new();
    for answer in answers {
        match answer {
            Ok((provider, found)) => pages.push((
                found
                    .stations
                    .into_iter()
                    .map(|station| station_of(station, provider, &cover))
                    .collect(),
                found.has_more,
            )),
            Err(failure) => failures.push(failure),
        }
    }
    if pages.is_empty()
        && let Some(failure) = failures.first()
    {
        return Err(failure.error.clone());
    }
    let (stations, has_more) = join_pages(pages);
    Ok(RadioPage {
        stations,
        has_more,
        failures,
    })
}

/// The countries, languages or tags every directory lists stations by.
pub async fn facets(
    app: &AppHandle,
    kind: RadioFacetKind,
    query: &str,
) -> Result<Vec<RadioFacet>, String> {
    let (providers, host) = directories(app).await;
    if providers.is_empty() {
        return Err("No radio source is installed".to_owned());
    }
    let by = facet_name(kind);
    let answers = join_all(
        providers
            .iter()
            .map(|provider| host.radio_facets(&provider.id, by, query.trim())),
    )
    .await;
    let mut lists = Vec::new();
    let mut first_error = None;
    for answer in answers {
        match answer {
            Ok(list) => lists.push(list),
            Err(error) => {
                first_error.get_or_insert(error);
            }
        }
    }
    match (lists.is_empty(), first_error) {
        (true, Some(error)) => Err(error),
        _ => Ok(join_facets(lists)),
    }
}

/// The directory that listed a station that just started playing hears it.
pub fn heard(app: &AppHandle, source: MediaSource) {
    let MediaSource::Station {
        station_id: Some(id),
        provider_id: Some(provider),
        ..
    } = source
    else {
        return;
    };
    // Incognito: nobody hears what's played.
    if crate::privacy::incognito(app) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let extensions = app.state::<Arc<ExtensionService>>().inner().clone();
        let (_ready, host) = extensions.ready().await;
        let told = raygun_ext_host::in_background(host.radio_played(&provider, &id)).await;
        if let Err(error) = told {
            tracing::debug!(%error, %provider, "the radio directory didn't hear the station played");
        }
    });
}

/// Lists stations (`radio.directory`): by name, the most voted for, listened to or trending,
/// or a country's, a language's or a tag's.
#[tauri::command]
#[specta::specta]
pub async fn radio_stations(app: AppHandle, request: RadioRequest) -> Result<RadioPage, String> {
    // Search's "No 18+": directories rated for adults aren't asked.
    let skip = crate::search_filter::current(&app).await.no_adult;
    raygun_ext_host::without_adult_sources(skip, stations(&app, request)).await
}

/// The countries, languages or tags stations can be listed by, those naming `query` first.
#[tauri::command]
#[specta::specta]
pub async fn radio_facets(
    app: AppHandle,
    kind: RadioFacetKind,
    query: String,
) -> Result<Vec<RadioFacet>, String> {
    facets(&app, kind, &query).await
}

/// Plays `stations` as the queue from `start_index`: each a live item.
#[tauri::command]
#[specta::specta]
pub fn radio_play(
    playback: tauri::State<'_, PlaybackService>,
    stations: Vec<RadioStation>,
    start_index: u32,
) {
    let items = stations.iter().map(RadioStation::queue_item).collect();
    playback.replace(items, Some(start_index as usize), false);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn station(id: &str, url: &str) -> RadioStation {
        RadioStation {
            id: id.into(),
            provider_id: "p".into(),
            provider_name: "P".into(),
            name: id.into(),
            url: url.into(),
            homepage: None,
            favicon_url: None,
            country: None,
            country_code: None,
            languages: Vec::new(),
            tags: Vec::new(),
            codec: None,
            bitrate_kbps: None,
            hls: false,
            alternates: vec![],
            votes: None,
            clicks: None,
        }
    }

    #[test]
    fn pages_join_without_repeating_a_stream() {
        let (stations, more) = join_pages(vec![
            (
                vec![
                    station("a", "https://a.example/live"),
                    station("b", "https://b.example/"),
                ],
                false,
            ),
            (
                vec![
                    station("b2", "https://B.example"),
                    station("c", "https://c.example"),
                ],
                true,
            ),
        ]);
        let ids: Vec<&str> = stations.iter().map(|station| station.id.as_str()).collect();
        assert_eq!(ids, ["a", "b", "c"]);
        assert!(more);
    }

    #[test]
    fn facets_add_up_by_id() {
        let facet = |id: &str, stations: u32| Facet {
            id: id.into(),
            name: id.into(),
            stations,
        };
        let joined = join_facets(vec![
            vec![facet("jazz", 10), facet("rock", 30)],
            vec![facet("Jazz", 25)],
        ]);
        assert_eq!(joined[0].id, "jazz");
        assert_eq!(joined[0].stations, 35);
        assert_eq!(joined[1].id, "rock");
    }

    #[test]
    fn stations_play_and_save_as_live_items() {
        let mut found = station("s1", "https://s.example/stream");
        found.provider_id = "dev.raygun.radio-browser/stations".into();
        let item = found.queue_item();
        assert!(item.source.is_live());
        assert_eq!(item.duration_ms, None);
        assert!(matches!(
            found.track().source,
            Some(MediaSource::Station { station_id: Some(ref id), .. }) if id == "s1"
        ));
    }
}
