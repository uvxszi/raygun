//! Round 29's open sources against local fixture servers (the real bundles, their addresses
//! pointed at this machine): ESO's Music Archive (CC BY 4.0 tracks credited to their artists) and
//! Open Beelden, the Netherlands Institute for Sound and Vision's open video platform.

use std::path::Path;

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use raygun_model::ExtensionStatus;
use serde_json::{Value, json};

use crate::fixture_tests::serve;
use crate::open_sources_more_tests::{Asked, html, recording};
use crate::{ExtensionHost, ExtensionSource, HostConfig};

/// A first-party extension with each `(from, to)` written into its bundle (`{address}` in `to`
/// becomes the fixture server's) and its network access limited to this machine.
async fn local_host_with(
    name: &str,
    replacements: &[(&str, String)],
    address: std::net::SocketAddr,
) -> ExtensionHost {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../extensions")
        .join(name);
    let mut manifest: Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("raygun-extension.json")).unwrap())
            .unwrap();
    manifest["permissions"]["net"] = json!(["127.0.0.1"]);
    let mut code = std::fs::read_to_string(dir.join("dist/index.js")).unwrap();
    for (from, to) in replacements {
        assert!(code.contains(from), "{name} bundle doesn't hold {from}");
        code = code.replace(from, &to.replace("{address}", &address.to_string()));
    }
    let host = ExtensionHost::start(HostConfig::default()).unwrap();
    let infos = host
        .load(vec![ExtensionSource::built_in(&[
            ("raygun-extension.json", &manifest.to_string()),
            ("dist/index.js", &code),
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

fn count(asked: &Asked, path: &str) -> usize {
    asked
        .lock()
        .unwrap()
        .iter()
        .filter(|each| each.as_str() == path)
        .count()
}

// ---- ESO Music Archive ----

const ESO_MUSIC: &str = "dev.raygun.eso/music";
const ESO_CHARTS: &str = "dev.raygun.eso/charts";

/// The snapshot the bundle starts from.
fn eso_snapshot() -> Value {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../extensions/eso/src/musicSnapshot.json");
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// Every id and title the fixture's "view all" pages list: the snapshot's tracks but "atrest"
/// (taken away), its refused ones, and two added since.
fn eso_listed(snapshot: &Value) -> Vec<(String, String)> {
    let mut listed: Vec<(String, String)> = snapshot["tracks"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| row[0] != "atrest")
        .map(|row| {
            (
                row[0].as_str().unwrap().to_owned(),
                row[1].as_str().unwrap().to_owned(),
            )
        })
        .collect();
    for id in snapshot["refused"].as_array().unwrap() {
        listed.push((id.as_str().unwrap().to_owned(), "Refused".to_owned()));
    }
    listed.push(("roe-comet-dust".to_owned(), "Comet Dust".to_owned()));
    listed.push(("doe-nebula-waltz".to_owned(), "Nebula Waltz".to_owned()));
    listed
}

fn eso_view_all(listed: &[(String, String)], page: usize) -> String {
    let cells: String = listed
        .iter()
        .skip((page - 1) * 100)
        .take(100)
        .map(|(id, title)| {
            format!(
                r#"<td class="imagerow" width="25%"><a href="/public/products/music/{id}/"><img src="" width="122" alt="{title}" /></a></td>"#
            )
        })
        .collect();
    format!(
        r#"<html><body><table class="archive_normal"><tr>{cells}</tr></table><div class="row statusbar"><div class="col-md-3">Showing {} to {} of {}</div></div></body></html>"#,
        (page - 1) * 100 + 1,
        (page * 100).min(listed.len()),
        listed.len()
    )
}

fn eso_track(id: &str, title: &str, about: &str, credit: &str) -> String {
    format!(
        r#"<html><body><div class="row page"><div class="col-md-9 left-column">
        <h1>{title}</h1><div id="audioplayer-{id}"><script type="text/javascript">var config = {{ file: '/public/archives/music/aac/{id}.aac' }};</script></div><br><p><p>{about}</p></p><strong>Credit:</strong><div class="credit">{credit}</div><div class="copyright"><a href="/public/outreach/copyright/">Usage of ESO images, videos, web texts and music</a></div>
        </div><div class="col-md-3 right-column"><div class="object-info"><h3>About the Music</h3><div><table><tr><td class="title">Id:</td><td>{id}</td></tr><tr><td class="title">Release date:</td><td>12 December 2026, 10:00</td></tr><tr><td class="title">Duration:</td><td>03 m 05 s</td></tr></table></div></div>
        <div class="archive_download"><span class="archive_dl_text"><a href="/public/archives/music/wav/{id}.wav">WAV Audio File</a></span></div>
        <div class="archive_download"><span class="archive_dl_text"><a href="/public/archives/music/aac/{id}.aac">AAC Audio File</a></span></div>
        </div></div><h1>Our use of Cookies</h1></body></html>"#
    )
}

fn eso_music_answer(listed: Vec<(String, String)>) -> impl Fn(&str) -> Response + Clone {
    move |path: &str| match path {
        "/public/products/music/viewall/" => html(eso_view_all(&listed, 1)),
        "/public/products/music/roe-comet-dust/" => html(eso_track(
            "roe-comet-dust",
            "Comet Dust",
            "Music composed and performed by Jane Roe.",
            "<p>Music: Jane Roe ( www.janeroe.example )</p>",
        )),
        "/public/products/music/doe-nebula-waltz/" => html(eso_track(
            "doe-nebula-waltz",
            "Nebula Waltz",
            "This music track is released under Creative Commons Attribution Non Commercial No Derivatives license",
            "<p>John Doe</p>",
        )),
        _ => match path
            .strip_prefix("/public/products/music/viewall/list/")
            .and_then(|rest| rest.strip_suffix('/'))
            .and_then(|page| page.parse::<usize>().ok())
        {
            Some(page) => html(eso_view_all(&listed, page)),
            None => StatusCode::NOT_FOUND.into_response(),
        },
    }
}

#[tokio::test]
async fn eso_music_offers_cc_by_tracks_credited_to_their_artists() {
    let snapshot = eso_snapshot();
    let day = snapshot["day"].as_str().unwrap().to_owned();
    let (app, asked) = recording(eso_music_answer(eso_listed(&snapshot)));
    let address = serve(app);
    // An old snapshot, so the archive's lists are read again.
    let host = local_host_with(
        "eso",
        &[
            ("https://www.eso.org", "http://{address}".to_owned()),
            (&format!("\"{day}\""), "\"2020-01-01\"".to_owned()),
        ],
        address,
    )
    .await;

    let found = host.search_music("rain song", 10).await;
    let found = found
        .iter()
        .find(|result| result.provider.extension_id == "dev.raygun.eso")
        .unwrap();
    assert_eq!(found.error, None);
    let rain = found
        .tracks
        .iter()
        .find(|track| track.title == "The rain song")
        .expect("zero-project's The rain song");
    assert_eq!(rain.artist.as_deref(), Some("zero-project"));
    assert_eq!(rain.album.as_deref(), Some("ESO Music Archive"));
    let Some(raygun_model::MediaSource::Url { url, .. }) = &rain.source else {
        panic!("a stream");
    };
    assert_eq!(
        url,
        &format!("http://{address}/public/archives/music/aac/zero-project-the-rain-song.aac")
    );
    // The lists were read through (five pages of 100), and the added tracks' pages once each.
    for page in 2..=5 {
        assert_eq!(
            count(
                &asked,
                &format!("/public/products/music/viewall/list/{page}/")
            ),
            1
        );
    }
    assert_eq!(count(&asked, "/public/products/music/roe-comet-dust/"), 1);
    assert_eq!(count(&asked, "/public/products/music/doe-nebula-waltz/"), 1);

    let search = |query: &'static str| {
        let host = host.clone();
        async move {
            host.search_music(query, 10)
                .await
                .into_iter()
                .find(|result| result.provider.extension_id == "dev.raygun.eso")
                .unwrap()
                .tracks
        }
    };
    // Added since: credited as its page says; the non-commercial one is left out.
    let comet = search("comet dust").await;
    assert_eq!(comet.len(), 1);
    assert_eq!(comet[0].artist.as_deref(), Some("Jane Roe"));
    assert_eq!(comet[0].duration_ms, Some(185_000));
    assert!(search("nebula waltz").await.is_empty());
    // Taken away from the archive, and Stellardrone's NC-ND tracks, aren't offered.
    assert!(search("at rest kevin").await.is_empty());
    assert!(search("stellardrone").await.is_empty());
    // A credit of "ESO" names the musician in the text; New Horizons' artists by their own name.
    let monell = search("universum").await;
    assert!(
        monell
            .iter()
            .any(|track| track.artist.as_deref() == Some("Johan B. Monell")),
        "{monell:?}"
    );
    assert_eq!(
        count(&asked, "/public/products/music/viewall/"),
        1,
        "lists are kept"
    );

    // Albums the tracks name, and each artist's tracks.
    let albums = host.search_albums("biosphere", 10).await;
    let biosphere = albums
        .iter()
        .find(|album| album.id == "album:Biosphere")
        .expect("Biosphere");
    assert_eq!(biosphere.artist.as_deref(), Some("Jennifer Athena Galatis"));
    assert_eq!(biosphere.track_count, Some(17));
    let detail = host
        .music_album(ESO_MUSIC, "album:Biosphere")
        .await
        .unwrap();
    assert_eq!(detail.tracks.len(), 17);
    let releases = host.artist_releases("John Dyson", 10).await;
    let titles: Vec<_> = releases
        .iter()
        .filter(|album| album.provider.extension_id == "dev.raygun.eso")
        .map(|album| album.title.as_str())
        .collect();
    assert!(titles.contains(&"Darklight"), "{titles:?}");
    assert!(
        titles.contains(&"John Dyson in the ESO Music Archive"),
        "{titles:?}"
    );

    // Charts: the newest first; artists take turns in the archive's own.
    let newest = host
        .music_chart(ESO_CHARTS, "newest", None, 5)
        .await
        .unwrap();
    assert_eq!(newest[0].title, "Comet Dust");
    let archive = host
        .music_chart(ESO_CHARTS, "archive", None, 10)
        .await
        .unwrap();
    let artists: std::collections::HashSet<_> = archive
        .iter()
        .filter_map(|track| track.artist.clone())
        .collect();
    assert_eq!(artists.len(), 10, "{archive:?}");
    let rows = host
        .music_tag_songs("Ambient", &[], "genre", None, 10)
        .await;
    let (name, tracks) = rows
        .into_iter()
        .find(|(provider, _)| provider.id == ESO_CHARTS)
        .unwrap()
        .1
        .unwrap();
    assert_eq!(name.as_deref(), Some("Ambient from the ESO Music Archive"));
    assert_eq!(tracks.len(), 10);
    let rows = host.music_tag_songs("Rock", &[], "genre", None, 10).await;
    let rock = rows
        .into_iter()
        .find(|(provider, _)| provider.id == ESO_CHARTS)
        .unwrap()
        .1
        .unwrap();
    assert!(rock.1.is_empty());
    assert_eq!(count(&asked, "/public/products/music/viewall/"), 1);
}

// ---- Open Beelden ----

const OPEN_BEELDEN: &str = "dev.raygun.open-beelden/videos";

/// An `oai_oi` record of a moving image.
fn beelden_record(id: &str, title: &str, date: &str, licence: &str) -> String {
    format!(
        r#"<record><header><identifier>oai:openimages.eu:{id}</identifier><datestamp>2024-12-14T06:00:38Z</datestamp><setSpec>beeldengeluid</setSpec></header><metadata><oai_oi:oi xmlns:oi="http://www.openbeelden.nl/oai/">
        <oi:title xml:lang="nl">{title}</oi:title><oi:title xml:lang="en">{title} (en)</oi:title>
        <oi:creator xml:lang="nl">Haghefilm (producent)</oi:creator><oi:creator xml:lang="en">Haghefilm (producer)</oi:creator>
        <oi:description xml:lang="en">A short film.</oi:description>
        <oi:abstract xml:lang="en">Boats on the Gouwe &amp;amp; the village.</oi:abstract>
        <oi:date>{date}</oi:date><oi:type>Moving Image</oi:type><oi:extent>PT1M22S</oi:extent>
        <oi:medium format="sd">https://www.openbeelden.nl/files/14/{id}.sd.mp4</oi:medium>
        <oi:medium format="hd">https://www.openbeelden.nl/files/14/{id}.hd.mp4</oi:medium>
        <oi:medium format="sd">https://www.openbeelden.nl/files/14/{id}.sd.webm</oi:medium>
        <oi:medium format="sd">https://www.openbeelden.nl/files/14/{id}.sd.ogv</oi:medium>
        <oi:medium format="source">https://www.openbeelden.nl/files/14/{id}.source.mp4</oi:medium>
        <oi:medium format="unknown">https://www.openbeelden.nl/files/14/{id}.orig.webm</oi:medium>
        <oi:medium format="thumbnail">/images/{id}/still.png</oi:medium>
        <oi:spatial xml:lang="en">Alphen aan den Rijn</oi:spatial>
        <oi:attributionName xml:lang="nl">Haghefilm / Nederlands Instituut voor Beeld en Geluid (beheerder)</oi:attributionName>
        <oi:license>{licence}</oi:license></oai_oi:oi></metadata></record>"#
    )
}

const PD_MARK: &str = "https://creativecommons.org/publicdomain/mark/1.0/";
const BY_SA_NL: &str = "https://creativecommons.org/licenses/by-sa/3.0/nl/";
const BY_NC_SA: &str = "https://creativecommons.org/licenses/by-nc-sa/3.0/nl/";

fn beelden_list(records: &[String], token: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><OAI-PMH><ListRecords>{}{token}</ListRecords></OAI-PMH>"#,
        records.concat()
    )
}

fn beelden_entry(kind: &str, id: &str, title: &str, published: &str, licence: &str) -> String {
    format!(
        r#"<entry xmlns:media="http://search.yahoo.com/mrss/"><title>{title}</title><link href="/media/{id}/x"/><id>/mmbase/nr/{kind}/{id}</id><published>{published}T00:00:00Z</published><author><name>Willy Mullens</name></author><summary type="html">&lt;p&gt;Molens langs de Gouwe.&lt;/p&gt;</summary><content type="html">&lt;video poster=&quot;/images/{id}/poster.png&quot; class=&quot;oip_ea_duration_104.2 oip_ea_start_0&quot;&gt;&lt;/video&gt;</content>
        <link rel="enclosure" length="1" href="https://www.openbeelden.nl/files/{id}.orig.webm" type="video/webm"/><format xmlns="http://xmlns.transmission.cc/"><video_codec>unknown</video_codec><height>1080</height></format>
        <link rel="enclosure" length="1" href="https://www.openbeelden.nl/files/{id}.288.mp4" type="video/mp4"/><format xmlns="http://xmlns.transmission.cc/"><video_codec>h264</video_codec><height>288</height></format>
        <link rel="enclosure" length="1" href="https://www.openbeelden.nl/files/{id}.1080.mp4" type="video/mp4"/><format xmlns="http://xmlns.transmission.cc/"><video_codec>h264</video_codec><height>1080</height></format>
        <rights>Licence</rights><link href="{licence}" type="text/html" rel="license"/></entry>"#
    )
}

fn beelden_answer(path: &str) -> Response {
    let xml = |body: String| {
        (
            [(axum::http::header::CONTENT_TYPE, "text/xml; charset=utf-8")],
            body,
        )
            .into_response()
    };
    match path {
        "/feeds/oai/?verb=ListRecords&metadataPrefix=oai_oi&set=beeldengeluid" => {
            xml(beelden_list(
                &[
                    beelden_record("1480517", "Langs de Gouwe", "1923-01-01", PD_MARK),
                    beelden_record("1129715", "Mussert spreekt", "1941-01-01", PD_MARK),
                    beelden_record("700001", "Licht 17/18", "1958-01-01", BY_NC_SA),
                ],
                r#"<resumptionToken cursor="0" completeListSize="250">!f!u!s-beeldengeluid!oai_oi!100</resumptionToken>"#,
            ))
        }
        "/feeds/oai/?verb=ListRecords&resumptionToken=!f!u!s-beeldengeluid!oai_oi!100" => {
            xml(beelden_list(
                &[beelden_record(
                    "23173",
                    "Eerste proef met beeldtelefoon",
                    "1974-03-01",
                    BY_SA_NL,
                )],
                r#"<resumptionToken cursor="100" completeListSize="250">!f!u!s-beeldengeluid!oai_oi!200</resumptionToken>"#,
            ))
        }
        "/feeds/oai/?verb=ListRecords&resumptionToken=!f!u!s-beeldengeluid!oai_oi!200" => {
            xml(beelden_list(
                &[beelden_record(
                    "1129716",
                    "Spiegel der beweging",
                    "1942-01-01",
                    PD_MARK,
                )],
                r#"<resumptionToken cursor="200" completeListSize="250"/>"#,
            ))
        }
        "/feeds/oai/?verb=GetRecord&metadataPrefix=oai_oi&identifier=oai:openimages.eu:1480517" => {
            xml(format!(
                "<OAI-PMH><GetRecord>{}</GetRecord></OAI-PMH>",
                beelden_record("1480517", "Langs de Gouwe", "1923-01-01", PD_MARK)
            ))
        }
        "/feeds/oai/?verb=GetRecord&metadataPrefix=oai_oi&identifier=oai:openimages.eu:1129715" => {
            xml(format!(
                "<OAI-PMH><GetRecord>{}</GetRecord></OAI-PMH>",
                beelden_record("1129715", "Mussert spreekt", "1941-01-01", PD_MARK)
            ))
        }
        "/feeds/oai/?verb=GetRecord&metadataPrefix=oai_oi&identifier=oai:openimages.eu:9" => xml(
            r#"<OAI-PMH><error code="idDoesNotExist">No matching identifier</error></OAI-PMH>"#
                .to_owned(),
        ),
        "/feeds/atom/?search=(molen)%20AND%20date%3A191*" => xml(format!(
            r#"<feed><subtitle>3 search results for "molen"</subtitle>{}{}{}</feed>"#,
            beelden_entry(
                "videofragments",
                "954501",
                "Stadsgezichten van Haarlem",
                "1912-12-31",
                PD_MARK
            ),
            beelden_entry(
                "videofragments",
                "954502",
                "Licht 1/18",
                "1958-01-01",
                BY_NC_SA
            ),
            beelden_entry(
                "imagefragments",
                "954503",
                "Molen (foto)",
                "1915-01-01",
                PD_MARK
            ),
        )),
        _ => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

#[tokio::test]
async fn open_beelden_lists_openly_licensed_videos_and_old_public_domain_films() {
    let (app, asked) = recording(beelden_answer);
    let address = serve(app);
    let host = local_host_with(
        "open-beelden",
        &[("https://www.openbeelden.nl", "http://{address}".to_owned())],
        address,
    )
    .await;

    // Two OAI pages read for the first page: a 1941 film the platform marks public domain by
    // Dutch law and a non-commercial one are left out.
    let popular = host
        .manga_list(OPEN_BEELDEN, crate::manga::MangaList::Popular, 1)
        .await
        .unwrap();
    let titles: Vec<_> = popular
        .items
        .iter()
        .map(|item| item.title.as_str())
        .collect();
    assert_eq!(
        titles,
        ["Langs de Gouwe (en)", "Eerste proef met beeldtelefoon (en)"]
    );
    assert!(popular.has_next_page);
    assert_eq!(
        popular.items[0].cover_url.as_deref(),
        Some(format!("http://{address}/images/1480517/still.png").as_str())
    );
    // The next page starts where the first stopped reading.
    let second = host
        .manga_list(OPEN_BEELDEN, crate::manga::MangaList::Popular, 2)
        .await
        .unwrap();
    assert!(second.items.is_empty());
    assert!(!second.has_next_page);
    // Kept: the same page isn't asked again.
    host.manga_list(OPEN_BEELDEN, crate::manga::MangaList::Popular, 1)
        .await
        .unwrap();
    assert_eq!(
        count(
            &asked,
            "/feeds/oai/?verb=ListRecords&metadataPrefix=oai_oi&set=beeldengeluid"
        ),
        1
    );

    let details = host.manga_details(OPEN_BEELDEN, "1480517").await.unwrap();
    assert_eq!(details.year, Some(1923));
    let description = details.description.unwrap();
    assert!(
        description.starts_with("Boats on the Gouwe & the village."),
        "{description}"
    );
    assert!(
        description.contains("Made by: Haghefilm / Nederlands Instituut voor Beeld en Geluid"),
        "{description}"
    );
    assert!(
        description.contains("Licence: Public Domain Mark"),
        "{description}"
    );
    let servers = host.video_servers(OPEN_BEELDEN, "1480517").await.unwrap();
    let videos = servers[0].videos.as_ref().expect("resolved at once");
    let files: Vec<_> = videos
        .iter()
        .map(|video| {
            (
                video.label.as_deref(),
                video.url.rsplit('/').next().unwrap(),
            )
        })
        .collect();
    // MP4 before WebM, HD before SD; Ogg and the uploaded original left out.
    assert_eq!(
        files,
        [
            (Some("HD MP4"), "1480517.hd.mp4"),
            (Some("SD MP4"), "1480517.sd.mp4"),
            (Some("SD WebM"), "1480517.sd.webm"),
        ]
    );

    let refused = host
        .manga_details(OPEN_BEELDEN, "1129715")
        .await
        .unwrap_err();
    assert!(refused.contains("too recently"), "{refused}");
    let gone = host.manga_details(OPEN_BEELDEN, "9").await.unwrap_err();
    assert!(gone.contains("no longer on Open Beelden"), "{gone}");

    // Search: the Atom feed's Lucene search, a decade as a date prefix; images and
    // non-commercial items left out; heights from the feed, the original's unknown codec left out.
    let found = host
        .manga_search_filtered(
            OPEN_BEELDEN,
            "molen",
            1,
            &crate::open_sources_more_tests::filters(&[("decade", "1910")]),
        )
        .await
        .unwrap();
    let ids: Vec<_> = found.items.iter().map(|item| item.id.as_str()).collect();
    assert_eq!(ids, ["954501"]);
    assert!(!found.has_next_page);
    // Its record doesn't answer (503 here): the search's own entry plays.
    let servers = host.video_servers(OPEN_BEELDEN, "954501").await.unwrap();
    let labels: Vec<_> = servers[0]
        .videos
        .as_ref()
        .unwrap()
        .iter()
        .map(|video| (video.label.clone().unwrap(), video.quality))
        .collect();
    assert_eq!(
        labels,
        [
            ("1080p MP4".to_owned(), Some(1080)),
            ("288p MP4".to_owned(), Some(288))
        ]
    );

    // A busy platform with nothing kept says so.
    let busy = host
        .manga_search_filtered(OPEN_BEELDEN, "fiets", 1, &Default::default())
        .await
        .unwrap_err();
    assert!(busy.contains("Open Beelden is busy"), "{busy}");
}
