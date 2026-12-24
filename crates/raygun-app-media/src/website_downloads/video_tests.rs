//! Videos looked at, fetched and converted from a small site made of the converter's fixtures.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use tempfile::TempDir;

use super::*;
use crate::export::convert::pipeline;
use crate::export::remux;

type Asked = Arc<Mutex<Vec<(String, HeaderMap)>>>;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../raygun-app-export/src/remux/fixtures")
}

const MASTER: &str = "#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"English\",DEFAULT=YES,URI=\"/pair/audio.m3u8\"
#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,CODECS=\"avc1.4d401e,mp4a.40.2\",AUDIO=\"a\"
/pair/video.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=1920x1080,CODECS=\"hvc1.1.6.L120\",AUDIO=\"a\"
/hevc.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=8000000,AVERAGE-BANDWIDTH=4000000,RESOLUTION=1920x1080,CODECS=\"avc1.640028\",AUDIO=\"a\"
/pair/video.m3u8?q=1080
#EXT-X-STREAM-INF:BANDWIDTH=64000,CODECS=\"mp4a.40.2\"
/pair/audio.m3u8
";

const DASH: &str = r#"<MPD type="static" mediaPresentationDuration="PT2S"><Period>
<AdaptationSet mimeType="video/mp4"><SegmentTemplate duration="1" startNumber="0" initialization="/fmp4/init.mp4" media="/fmp4/seg$Number$.m4s"/>
<Representation id="v" bandwidth="800000" width="1280" height="720" codecs="avc1.64001f"/></AdaptationSet>
</Period></MPD>"#;

/// The same file as picture and as sound: two whole files beside each other.
const WHOLE: &str = r#"<MPD mediaPresentationDuration="PT2S"><Period>
<AdaptationSet mimeType="video/mp4"><Representation id="v" height="360" codecs="avc1.1"><BaseURL>/plain.mp4</BaseURL></Representation></AdaptationSet>
<AdaptationSet mimeType="audio/mp4"><Representation id="a" codecs="mp4a.40.2"><BaseURL>/plain.mp4</BaseURL></Representation></AdaptationSet>
</Period></MPD>"#;

async fn serve(State(asked): State<Asked>, uri: Uri, headers: HeaderMap) -> Response {
    let path = uri.path().to_owned();
    asked.lock().unwrap().push((path.clone(), headers));
    let text = |text: &str| (StatusCode::OK, text.to_owned()).into_response();
    match path.as_str() {
        "/master.m3u8" => text(MASTER),
        "/dash.mpd" => text(DASH),
        "/whole.mpd" => text(WHOLE),
        "/live.m3u8" => text("#EXTM3U\n#EXTINF:4,\na.ts\n"),
        "/ad.m3u8" => text("#EXTM3U\n#EXTINF:30,\na.ts\n#EXT-X-ENDLIST\n"),
        "/drm.m3u8" => text(
            "#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"skd://a\"\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST\n",
        ),
        "/refused.mp4" => StatusCode::FORBIDDEN.into_response(),
        "/page.html" => ([(header::CONTENT_TYPE, "text/html")], "<html>").into_response(),
        path => match std::fs::read(fixtures().join(path.trim_start_matches('/'))) {
            Ok(bytes) if path.ends_with(".mp4") => {
                ([(header::CONTENT_TYPE, "video/mp4")], bytes).into_response()
            }
            Ok(bytes) => bytes.into_response(),
            Err(_) => StatusCode::NOT_FOUND.into_response(),
        },
    }
}

async fn site() -> (String, Asked) {
    let asked = Asked::default();
    let app = Router::new().fallback(serve).with_state(asked.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (at, asked)
}

fn address(url: String) -> Address {
    Address {
        url,
        ..Address::default()
    }
}

fn streams(at: &str, paths: &[&str]) -> VideoAsk {
    VideoAsk {
        ticket: "t".into(),
        page: format!("{at}/watch?v=1#top"),
        user_agent: Some("Page/1".into()),
        streams: paths
            .iter()
            .map(|path| address(format!("{at}{path}")))
            .collect(),
        ..VideoAsk::default()
    }
}

async fn asked(ask: &VideoAsk) -> VideoAnswer {
    let client = raygun_net::http_client().unwrap();
    inspect(&client, ask, VideoResolution::P720).await
}

/// Fetches `pick` and makes it `format`; what the made file holds.
async fn saved(pick: &Pick, format: Format, page: &str) -> (TempDir, remux::Probe) {
    let dir = TempDir::new().unwrap();
    let client = raygun_net::http_client().unwrap();
    let (_keep, mut cancel) = watch::channel(false);
    let video = VideoPick {
        pick: pick.clone(),
        format,
        cookies: BTreeMap::new(),
    };
    let origin = Origin {
        referer: Some(page.to_owned()),
        user_agent: Some("Page/1".into()),
        ..Origin::default()
    };
    let mut last = (0, None);
    let file = fetch(
        &client,
        &video,
        &origin,
        dir.path(),
        &mut Validator::default(),
        &mut cancel,
        &mut |have, whole| last = (have, whole),
    )
    .await
    .unwrap();
    assert!(last.0 > 0);
    assert_eq!(last.1, Some(last.0));
    let request = pipeline::Request {
        source: pipeline::Source {
            info: crate::export::video::remux_info(dir.path().to_owned(), file.clone()).await,
            dir: dir.path().to_owned(),
            file,
        },
        target: format.target(128).unwrap(),
        subtitles: Vec::new(),
        title: "A video".into(),
        work: dir.path().join("made"),
    };
    let made = pipeline::convert_with(None, None, &request, Arc::default(), Arc::new(|_| {}))
        .await
        .unwrap();
    let probe = remux::probe(&remux::Source::File(made.path)).unwrap();
    (dir, probe)
}

#[tokio::test]
async fn a_master_playlist_offers_each_size_once() {
    let (at, seen) = site().await;
    // The page loaded the master and the variant it plays, then an ad.
    let mut ask = streams(&at, &["/ad.m3u8", "/pair/video.m3u8", "/master.m3u8"]);
    ask.seconds = Some(2.0);
    let answer = asked(&ask).await;
    assert_eq!(answer.error, None);
    let labels: Vec<&str> = answer
        .qualities
        .iter()
        .map(|quality| quality.label.as_str())
        .collect();
    assert_eq!(labels, ["1080p", "360p"]);
    // 720p is wanted: the best below it.
    assert_eq!(answer.chosen, 1);
    // H.264 before HEVC, and the average rate for the size.
    let best = &answer.qualities[0];
    assert_eq!(
        best.pick,
        Pick::Hls {
            url: format!("{at}/pair/video.m3u8?q=1080"),
            audio: Some(format!("{at}/pair/audio.m3u8")),
        }
    );
    assert!(best.size.as_deref().unwrap().starts_with("about "));
    let ids: Vec<Format> = best.formats.iter().map(|format| format.id).collect();
    assert_eq!(ids, [Format::Mp4, Format::Mkv, Format::M4a, Format::Mp3]);
    // Asked for as the page would.
    let seen = seen.lock().unwrap();
    let (_, headers) = seen
        .iter()
        .find(|(path, _)| path == "/master.m3u8")
        .unwrap();
    assert_eq!(headers[header::USER_AGENT], "Page/1");
    assert_eq!(headers[header::REFERER], format!("{at}/watch?v=1").as_str());
}

#[tokio::test]
async fn a_stream_with_its_sound_apart_becomes_one_file() {
    let (at, seen) = site().await;
    let answer = asked(&streams(&at, &["/master.m3u8"])).await;
    let pick = &answer.qualities[0].pick;
    let (_dir, probe) = saved(pick, Format::Mp4, &at).await;
    assert!(probe.video.is_some() && probe.audio.is_some());
    // The sound alone doesn't fetch the picture.
    seen.lock().unwrap().clear();
    let (_dir, probe) = saved(pick, Format::M4a, &at).await;
    assert!(probe.video.is_none() && probe.audio.is_some());
    assert!(
        !seen
            .lock()
            .unwrap()
            .iter()
            .any(|(path, _)| path.ends_with(".m2t"))
    );
}

#[tokio::test]
async fn dash_streams_are_saved_too() {
    let (at, _) = site().await;
    let answer = asked(&streams(&at, &["/dash.mpd"])).await;
    assert_eq!(answer.qualities[0].label, "720p");
    assert_eq!(answer.seconds, Some(2.0));
    let (_dir, probe) = saved(&answer.qualities[0].pick, Format::Mp4, &at).await;
    assert!(probe.video.is_some());

    let answer = asked(&streams(&at, &["/whole.mpd"])).await;
    assert_eq!(answer.qualities[0].label, "360p");
    let (_dir, probe) = saved(&answer.qualities[0].pick, Format::Mkv, &at).await;
    assert!(probe.video.is_some() && probe.audio.is_some());
}

#[tokio::test]
async fn a_file_is_offered_as_it_is_first() {
    let (at, _) = site().await;
    let ask = VideoAsk {
        sources: vec![
            Address {
                label: "480p".into(),
                ..address(format!("{at}/plain.mp4"))
            },
            address(format!("{at}/refused.mp4")),
        ],
        ..streams(&at, &[])
    };
    let answer = asked(&ask).await;
    assert_eq!(answer.qualities.len(), 1);
    let quality = &answer.qualities[0];
    assert_eq!(quality.label, "480p");
    assert_eq!(quality.size.as_deref(), Some("20 KB"));
    let formats: Vec<&str> = quality
        .formats
        .iter()
        .map(|format| format.label.as_str())
        .collect();
    assert_eq!(formats, ["MP4", "MKV", "M4A", "MP3"]);
    assert_eq!(quality.formats[0].id, Format::Original);
    let (_dir, probe) = saved(&quality.pick, Format::Mkv, &at).await;
    assert!(probe.video.is_some());
}

#[tokio::test]
async fn what_cant_be_saved_says_why() {
    let (at, _) = site().await;
    let error = async |ask: VideoAsk| asked(&ask).await.error.unwrap();
    assert_eq!(error(streams(&at, &["/live.m3u8"])).await, LIVE);
    assert_eq!(error(streams(&at, &["/drm.m3u8"])).await, PROTECTED);
    assert_eq!(error(streams(&at, &[])).await, FED);
    assert_eq!(error(streams(&at, &["/page.html"])).await, NOTHING);
    let protected = VideoAsk {
        protected: true,
        ..streams(&at, &["/master.m3u8"])
    };
    assert_eq!(error(protected).await, PROTECTED);
    let refused = VideoAsk {
        sources: vec![address(format!("{at}/refused.mp4"))],
        ..streams(&at, &[])
    };
    assert!(error(refused).await.contains("HTTP 403"));
}

#[test]
fn cookies_and_the_page_stay_with_their_sites() {
    let video = VideoPick {
        pick: Pick::File {
            url: "https://cdn.example/a.mp4".into(),
            extension: "mp4".into(),
        },
        format: Format::Original,
        cookies: BTreeMap::from([("example.org".to_owned(), "secret=1".to_owned())]),
    };
    assert!(video.plain());
    assert_eq!(video.origin(&Origin::default()).cookies, None);
    assert_eq!(
        referer("https://example.org/watch?v=1#t", "https://cdn.example/a").as_deref(),
        Some("https://example.org/")
    );
    assert_eq!(
        referer("https://example.org/watch?v=1#t", "https://example.org/a").as_deref(),
        Some("https://example.org/watch?v=1")
    );
    assert_eq!(referer("about:blank", "https://example.org/a"), None);
}

#[test]
fn picks_travel_through_the_browser_unchanged() {
    let pick = Pick::Hls {
        url: "https://cdn.example/v.m3u8".into(),
        audio: None,
    };
    let json = serde_json::to_value(&pick).unwrap();
    assert_eq!(json["kind"], "hls");
    let back: VideoPick =
        serde_json::from_value(serde_json::json!({ "pick": json, "format": "mp3" })).unwrap();
    assert_eq!(back.pick, pick);
    assert_eq!(back.extension(), "mp3");
}
