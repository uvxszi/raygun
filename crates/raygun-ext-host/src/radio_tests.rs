//! Radio Browser (`extensions/radio-browser`) against a local fixture server: the real bundle,
//! its cluster's address pointed at this machine. Live: `radio_browser_live` (ignored).

use std::path::Path;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::http::{HeaderMap, StatusCode, Uri, header};
use raygun_model::ExtensionStatus;
use serde_json::{Value, json};

use crate::fixture_tests::{json_response, serve};
use crate::{ExtensionHost, ExtensionSource, HostConfig};

const PROVIDER: &str = "dev.raygun.radio-browser/stations";
const CLUSTER: &str = "all.api.radio-browser.info";

/// Each request's path and query, with its User-Agent.
type Asked = Arc<Mutex<Vec<(String, String)>>>;

fn bundle() -> (Value, String) {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../extensions/radio-browser");
    let manifest =
        serde_json::from_str(&std::fs::read_to_string(dir.join("raygun-extension.json")).unwrap())
            .unwrap();
    let code = std::fs::read_to_string(dir.join("dist/index.js")).unwrap();
    (manifest, code)
}

async fn load(manifest: &Value, code: &str) -> ExtensionHost {
    let host = ExtensionHost::start(HostConfig::default()).unwrap();
    let infos = host
        .load(vec![ExtensionSource::built_in(&[
            ("raygun-extension.json", &manifest.to_string()),
            ("dist/index.js", code),
        ])])
        .await;
    assert_eq!(
        infos[0].status,
        ExtensionStatus::Loaded,
        "{:?}",
        infos[0].error
    );
    host
}

fn station(id: &str, name: &str, tags: &str) -> Value {
    json!({
        "stationuuid": id,
        "name": name,
        "url": "http://playlist.example/listen.pls",
        "url_resolved": format!("https://stream.example/{id}"),
        "homepage": "https://station.example",
        "favicon": "https://station.example/logo.png",
        "tags": tags,
        "country": "Germany",
        "countrycode": "DE",
        "language": "german,english",
        "codec": "MP3",
        "bitrate": 128,
        "hls": 0,
        "votes": 10,
        "clickcount": 5,
        "lastcheckok": 1,
    })
}

fn answer(path: &str) -> axum::response::Response {
    if path.starts_with("/json/servers") {
        // Names outside Radio Browser's own are never asked: the cluster's name stands in.
        return json_response(StatusCode::OK, json!([{ "name": "elsewhere.example" }]));
    }
    if path.starts_with("/json/url/") {
        return json_response(
            StatusCode::OK,
            json!({ "ok": true, "message": "retrieved" }),
        );
    }
    if path.starts_with("/json/countries") {
        return json_response(
            StatusCode::OK,
            json!([
                { "name": "Germany", "iso_3166_1": "DE", "stationcount": 6000 },
                { "name": "Nowhere", "iso_3166_1": "", "stationcount": 3 },
                { "name": "Empty", "iso_3166_1": "EM", "stationcount": 0 },
            ]),
        );
    }
    if path.starts_with("/json/tags") {
        return json_response(
            StatusCode::OK,
            json!([
                { "name": "jazz", "stationcount": 900 },
                { "name": "xxx", "stationcount": 4 },
            ]),
        );
    }
    if path.starts_with("/json/stations/search") {
        if path.contains("tag=jazz&tagExact=true") || path.contains("name=") {
            return json_response(
                StatusCode::OK,
                json!([station("named", "Jazz Named", "jazz")]),
            );
        }
        if path.contains("tag=") {
            return json_response(
                StatusCode::OK,
                json!([
                    station("named", "Jazz Named", "jazz"),
                    station("tagged", "Tagged", "jazz,swing")
                ]),
            );
        }
        let mut stations: Vec<Value> = (0..31)
            .map(|index| station(&format!("s{index}"), &format!("Station {index}"), "pop"))
            .collect();
        stations[1] = station("adult", "Late Night", "talk,Adult");
        stations[2] = json!({ "stationuuid": "broken", "name": "No stream" });
        return json_response(StatusCode::OK, json!(stations));
    }
    json_response(StatusCode::NOT_FOUND, json!({}))
}

fn router() -> (Router, Asked) {
    let asked: Asked = Arc::default();
    let requests = asked.clone();
    let app = Router::new().fallback(move |uri: Uri, headers: HeaderMap| {
        let requests = requests.clone();
        async move {
            let path = uri
                .path_and_query()
                .map(ToString::to_string)
                .unwrap_or_default();
            let agent = headers
                .get(header::USER_AGENT)
                .and_then(|value| value.to_str().ok())
                .unwrap_or_default()
                .to_owned();
            requests.lock().unwrap().push((path.clone(), agent));
            answer(&path)
        }
    });
    (app, asked)
}

fn asked_for(asked: &Asked, prefix: &str) -> Vec<String> {
    asked
        .lock()
        .unwrap()
        .iter()
        .filter(|(path, _)| path.starts_with(prefix))
        .map(|(path, _)| path.clone())
        .collect()
}

#[tokio::test]
async fn radio_browser_lists_stations_and_reports_plays() {
    let (app, asked) = router();
    let address = serve(app);
    let (mut manifest, code) = bundle();
    manifest["permissions"]["net"] = json!(["127.0.0.1"]);
    assert!(code.contains(CLUSTER));
    let code = code
        .replace(CLUSTER, &address.to_string())
        .replace("https://${", "http://${");
    let host = load(&manifest, &code).await;

    // The top lists: one more asked than shown, broken stations left out, and adult ones too
    // while 18+ is off.
    let page = host
        .radio_stations(PROVIDER, "trending", "", 1)
        .await
        .unwrap();
    assert!(page.has_more);
    assert_eq!(page.stations.len(), 29);
    assert!(page.stations.iter().all(|station| station.id != "adult"));
    let first = &page.stations[0];
    assert_eq!(first.url, "https://stream.example/s0");
    assert_eq!(first.country_code.as_deref(), Some("DE"));
    assert_eq!(first.languages, ["german", "english"]);
    assert_eq!(first.bitrate_kbps, Some(128));
    let search = asked_for(&asked, "/json/stations/search");
    assert!(
        search[0].contains("hidebroken=true")
            && search[0].contains("order=clicktrend&reverse=true")
            && search[0].contains("offset=0&limit=31"),
        "{search:?}"
    );
    // Every request names Raygun, as Radio Browser asks.
    assert!(
        asked
            .lock()
            .unwrap()
            .iter()
            .all(|(_, agent)| agent.starts_with("Raygun-RadioBrowser/")),
    );
    // The server list was read once, its foreign name passed over for the cluster's.
    assert_eq!(asked_for(&asked, "/json/servers").len(), 1);

    host.content().set_show_nsfw(true);
    let page = host.radio_stations(PROVIDER, "votes", "", 2).await.unwrap();
    assert!(page.stations.iter().any(|station| station.id == "adult"));
    let search = asked_for(&asked, "/json/stations/search");
    assert!(
        search
            .last()
            .unwrap()
            .contains("order=votes&reverse=true&offset=30"),
        "{search:?}"
    );
    host.content().set_show_nsfw(false);

    // Search: stations named so, then those tagged so, each once.
    let found = host
        .radio_stations(PROVIDER, "search", "Jazz", 1)
        .await
        .unwrap();
    let ids: Vec<&str> = found
        .stations
        .iter()
        .map(|station| station.id.as_str())
        .collect();
    assert_eq!(ids, ["named", "tagged"]);

    // By country (a code) and by tag.
    host.radio_stations(PROVIDER, "country", "de", 1)
        .await
        .unwrap();
    host.radio_stations(PROVIDER, "tag", "Jazz", 1)
        .await
        .unwrap();
    let search = asked_for(&asked, "/json/stations/search");
    assert!(search.iter().any(|path| path.contains("countrycode=DE")));
    assert!(
        search
            .iter()
            .any(|path| path.contains("tag=jazz&tagExact=true"))
    );

    // Facets: countries with codes and stations, and tags for adults left out while 18+ is off.
    let countries = host.radio_facets(PROVIDER, "country", "").await.unwrap();
    assert_eq!(countries.len(), 1);
    assert_eq!(
        (countries[0].id.as_str(), countries[0].stations),
        ("DE", 6000)
    );
    let tags = host.radio_facets(PROVIDER, "tag", "").await.unwrap();
    assert_eq!(tags.len(), 1);
    assert!(asked_for(&asked, "/json/countries?")[0].contains("order=stationcount&reverse=true"));

    // A play is one click.
    host.radio_played(PROVIDER, "s0").await.unwrap();
    assert_eq!(asked_for(&asked, "/json/url/"), ["/json/url/s0"]);
}

/// Radio Browser itself: a server from its list, the top lists, a search, facets and a station
/// that answers with sound.
#[tokio::test]
#[ignore = "network"]
async fn radio_browser_live() {
    let (manifest, code) = bundle();
    let host = load(&manifest, &code).await;
    for list in ["votes", "clicks", "trending"] {
        let page = host.radio_stations(PROVIDER, list, "", 1).await.unwrap();
        assert!(page.stations.len() >= 20, "{list}: {}", page.stations.len());
        assert!(page.has_more);
    }
    let found = host
        .radio_stations(PROVIDER, "search", "bbc radio", 1)
        .await
        .unwrap();
    assert!(
        found
            .stations
            .iter()
            .any(|station| station.name.to_lowercase().contains("bbc")),
    );
    let countries = host.radio_facets(PROVIDER, "country", "").await.unwrap();
    assert!(countries.iter().any(|country| country.id == "DE"));
    let german = host
        .radio_stations(PROVIDER, "country", "DE", 1)
        .await
        .unwrap();
    assert!(
        german
            .stations
            .iter()
            .all(|station| station.country_code.as_deref() == Some("DE"))
    );
    let languages = host
        .radio_facets(PROVIDER, "language", "fren")
        .await
        .unwrap();
    assert!(languages.iter().any(|language| language.id == "french"));
    let jazz = host
        .radio_stations(PROVIDER, "tag", "jazz", 1)
        .await
        .unwrap();
    assert!(!jazz.stations.is_empty());
    let station = &jazz.stations[0];
    let client = raygun_net::http_client().unwrap();
    let response = client
        .get(&station.url)
        .header("Icy-MetaData", "1")
        .send()
        .await
        .unwrap();
    assert!(response.status().is_success(), "{}", station.url);
    eprintln!(
        "{} plays {:?}",
        station.name,
        response.headers().get(header::CONTENT_TYPE)
    );
}
