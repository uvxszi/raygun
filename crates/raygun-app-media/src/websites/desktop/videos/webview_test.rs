//! Opt in on a Windows desktop with WebView2 installed. No real site, visible
//! window or user profile. This exercises both directions of the native channel.
use super::*;
use crate::websites::desktop::{self, Blocklist, DownloadsMenu, Offers};
use crate::websites::scripts;
use axum::{Router, response::Html, routing::get};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU32};
use tauri::{Url, WebviewUrl, WebviewWindowBuilder};

const MOVIE: &[u8] =
    include_bytes!("../../../../../raygun-app-export/src/remux/fixtures/plain.mp4");

/// Leave the picture and sound intact and exercise hundreds of acknowledgements
/// without committing a large fixture to the repository.
fn movie() -> Vec<u8> {
    const PADDING: usize = 4 * 1024 * 1024;
    let mut file = MOVIE.to_vec();
    file.extend_from_slice(&(PADDING as u32).to_be_bytes());
    file.extend_from_slice(b"free");
    file.resize(MOVIE.len() + PADDING, 0);
    file
}

async fn server() -> Url {
    let mut gif = Vec::new();
    image::codecs::gif::GifEncoder::new(&mut gif)
        .encode(&[100; 50 * 50 * 3], 50, 50, image::ExtendedColorType::Rgb8)
        .unwrap();
    let inline = base64::engine::general_purpose::STANDARD.encode(gif);
    let middle = r#"<iframe width="360" height="320" src="/second"></iframe>"#;
    let inner = r#"<video width="300" height="260" loop muted autoplay playsinline></video>
        <script>fetch('/film').then(r=>r.blob()).then(b=>{
          document.querySelector('video').src=URL.createObjectURL(b);
        });</script>"#;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let top = format!(
        r#"<img alt="Logo" width="80" height="80" src="data:image/gif;base64,{inline}">
        <iframe width="400" height="380" src="http://localhost:{port}/first"></iframe>{inner}"#
    );
    let router = Router::new()
        .route("/", get(move || async move { Html(top) }))
        .route("/first", get(move || async move { Html(middle) }))
        .route("/second", get(move || async move { Html(inner) }))
        .route(
            "/film",
            get(|| async { ([("content-type", "video/mp4")], movie()) }),
        );
    let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    url
}

fn selected(site: &Site, picture: bool, nested: bool) -> PageVideo {
    let until = Instant::now() + Duration::from_secs(15);
    loop {
        {
            let state = site.videos.lock().unwrap();
            let found = if picture {
                state.images().first().copied()
            } else {
                state.listed().into_iter().find(|video| {
                    video.playing
                        && video.blob.is_some()
                        && video.page.ends_with("/second") == nested
                })
            };
            if let Some(video) = found {
                return video.clone();
            }
            assert!(
                Instant::now() < until,
                "No item in WebView2. Video frames {} image frames {}",
                state.frames.len(),
                state.pictures.len()
            );
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn check(window: &WebviewWindow, site: &Arc<Site>, dir: &Path, mode: &str, nested: bool) {
    let cancel = mode == "cancel";
    let mode = if cancel { "file" } else { mode };
    let item = selected(site, mode == "image", nested);
    let token = uuid::Uuid::new_v4().to_string();
    let (sender, input) = mpsc::sync_channel(3);
    let ext = match mode {
        "image" => "image",
        "file" => "mp4",
        _ => item.record.as_str(),
    };
    assert!(!ext.is_empty(), "No recording capability in WebView2");
    let mut file =
        Incoming::create(dir, if mode == "file" { item.blob_size } else { None }, ext).unwrap();
    site.videos.lock().unwrap().player = Some(Active {
        title: item.title.clone(),
        recording: mode == "start",
        frame: item.frame.clone(),
        page: item.page.clone(),
        token: token.clone(),
        sender,
    });
    command(
        window,
        &item.frame,
        &token,
        "begin",
        json!({"mode":mode, "version":item.version, "id":item.id}),
    );
    let started = Instant::now();
    let polled = std::cell::Cell::new(false);
    let result = file.receive(
        input,
        |offset| {
            if cancel {
                site.stop_player(window, false);
            } else {
                command(window, &item.frame, &token, "ack", json!({"offset":offset}));
            }
        },
        || {
            polled.set(true);
            read_piece(window, &token)
        },
    );
    assert_eq!(polled.get(), !nested);
    if cancel {
        assert!(result.is_err());
        assert_eq!(
            file.bytes,
            if nested { MAX_PIECE } else { MAX_PULLED } as u64
        );
        let path = file.path.clone();
        drop(file);
        assert!(!path.exists());
        assert!(site.videos.lock().unwrap().player.is_none());
        return;
    }
    site.videos.lock().unwrap().player = None;
    assert_eq!(result, Ok(()), "{mode}");
    let bytes = std::fs::read(&file.path).unwrap();
    match mode {
        "image" => assert!(bytes.starts_with(b"GIF8")),
        "file" => assert!(bytes == movie()),
        _ => assert!(bytes.len() > 1024),
    }
    eprintln!(
        "WebView2 {mode} ({ext}, nested={nested}): {} bytes in {:?}",
        bytes.len(),
        started.elapsed()
    );
    let downloads = window.state::<Arc<WebsiteDownloadService>>();
    let mut request = site.download_request(
        match mode {
            "image" => "blob:raygun-image".into(),
            "file" => item.blob.clone().unwrap(),
            _ => "blob:raygun-player".into(),
        },
        Some("Saved".into()),
        None,
        Some(bytes.len() as f64),
        None,
    );
    request.image = mode == "image";
    request.page_url = Some(site.home.to_string());
    request.local_file = Some(file.path.to_string_lossy().into_owned());
    request.destination = destination(dir);
    if !request.image {
        request.video = Some(VideoPick {
            pick: Pick::File {
                url: request.url.clone(),
                extension: ext.to_owned(),
            },
            format: Format::Original,
            quality: "Recorded playback".into(),
            cookies: Default::default(),
        });
    }
    let ticket = request.ticket.clone().unwrap();
    file.committed = true;
    let id = downloads.add(request);
    let saved = wait_for_file(&downloads, &id);
    if mode == "start" && ext == "mp4" {
        use raygun_app_export::remux::{Source, Target, convert_with};
        assert_eq!(std::fs::metadata(&saved).unwrap().len(), bytes.len() as u64);
        convert_with(
            &Source::File(saved.clone()),
            Target::Mp4,
            &mut std::io::sink(),
            &AtomicBool::new(false),
            &[],
        )
        .unwrap();
    } else {
        assert!(std::fs::read(&saved).unwrap() == bytes);
    }
    assert_eq!(
        saved.extension().unwrap(),
        if mode == "image" { "gif" } else { ext }
    );
    let entry = downloads
        .list()
        .into_iter()
        .find(|entry| entry.id == id)
        .unwrap();
    assert!(entry.page_only);
    assert_eq!(entry.page_url.as_deref(), Some(site.home.as_str()));
    assert!(downloads.redownload(&id).is_err());
    downloads.clear_tickets(&[ticket]);
    assert!(saved.is_file() && downloads.list().is_empty());
}

fn destination(dir: &Path) -> website_downloads::Destination {
    website_downloads::Destination::Folder {
        uri: dir
            .parent()
            .unwrap()
            .join("chosen")
            .to_string_lossy()
            .into_owned(),
        name: "Test folder".into(),
    }
}

fn wait_for_file(downloads: &WebsiteDownloadService, id: &str) -> PathBuf {
    let end = Instant::now() + Duration::from_secs(15);
    loop {
        if let Some((saved, _)) = downloads.saved_file(id) {
            return PathBuf::from(saved);
        }
        let entry = downloads
            .list()
            .into_iter()
            .find(|entry| entry.id == id)
            .unwrap();
        assert!(
            entry.error.is_none() && Instant::now() < end,
            "{:?}",
            entry.error
        );
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[test]
#[ignore = "uses a real Windows WebView2 runtime and its video encoders"]
fn webview2_nested_player_and_inline_image() {
    let root = tempfile::tempdir().unwrap();
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let url = runtime.block_on(server());
    let site = Arc::new(Site {
        label: "site-test".into(),
        downloads: Mutex::new(DownloadsMenu::default()),
        id: "test".into(),
        home: url.clone(),
        url: Mutex::new(url.clone()),
        title: Mutex::default(),
        block_ads: AtomicBool::new(false),
        block_popups: true,
        blocked: AtomicU32::new(0),
        popup: Mutex::default(),
        popup_item: Mutex::default(),
        list: Blocklist::default(),
        user_agent: Mutex::default(),
        scripts: vec![],
        suggestions: vec![],
        offers: Mutex::new(Offers::default()),
        videos: Mutex::default(),
        background_play: false,
        video_downloads: true,
        video_menu_item: std::sync::OnceLock::new(),
        video_download_gesture: AtomicBool::new(true),
        minimized: AtomicBool::new(false),
        send: Arc::new(|_| {}),
    });
    let app = tauri::Builder::default()
        .any_thread()
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    use crate::export::{ExportService, Outputs};
    tauri_specta::Builder::<tauri::Wry>::new()
        .events(tauri_specta::collect_events![
            crate::events::WebsiteDownloadsEvent
        ])
        .mount_events(&app);
    let outputs = Outputs::new(
        app.handle().clone(),
        root.path().join("exports"),
        root.path().join("share"),
    );
    app.manage(Arc::new(
        ExportService::new(app.handle().clone(), outputs, root.path().join("convert")).unwrap(),
    ));
    app.manage(WebsiteDownloadService::new(
        app.handle().clone(),
        root.path().join("partials"),
        raygun_net::http_client().unwrap(),
    ));
    let window = WebviewWindowBuilder::new(&app, &site.label, WebviewUrl::External(url))
        .visible(false).data_directory(root.path().join("profile"))
        .initialization_script_for_all_frames(scripts::bridge(true))
        .additional_browser_args("--autoplay-policy=no-user-gesture-required --mute-audio --disable-background-timer-throttling")
        .build().unwrap();
    window
        .set_menu(tauri::menu::Menu::new(&window).unwrap())
        .unwrap();
    desktop::install_messages(&window, site.clone());
    let dir = root.path().join("web-files");
    let handle = app.handle().clone();
    let worker = std::thread::spawn(move || {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            check(&window, &site, &dir, "image", false);
            for nested in [true, false] {
                check(&window, &site, &dir, "cancel", nested);
                check(&window, &site, &dir, "file", nested);
                check(&window, &site, &dir, "start", nested);
            }
            let downloads = window.state::<Arc<WebsiteDownloadService>>();
            let mut request = site.download_request(
                site.home.join("film").unwrap().into(),
                Some("Direct.mp4".into()),
                None,
                None,
                None,
            );
            request.destination = destination(&dir);
            request.page_url = Some(site.home.to_string());
            let first = downloads.add(request);
            let original = wait_for_file(&downloads, &first);
            assert!(std::fs::read(&original).unwrap() == movie());
            let second = downloads.redownload(&first).unwrap();
            let again = wait_for_file(&downloads, &second);
            assert!(std::fs::read(&again).unwrap() == movie());
            assert_ne!(original, again);
            assert!(original.is_file());
            let mut item = PageVideo {
                page: "https://www.youtube.com/shorts/TestClip_01".into(),
                record: "mp4".into(),
                ..Default::default()
            };
            let ids = |video: &PageVideo| {
                let menu = site
                    .answer_menu(window.app_handle(), 1, video, &Default::default())
                    .unwrap();
                menu.items()
                    .unwrap()
                    .iter()
                    .map(|item| item.id().as_ref().to_owned())
                    .collect::<Vec<String>>()
            };
            let actions = ids(&item);
            assert!(actions.contains(&"site-test:video-page:1".into()));
            assert!(actions.contains(&"site-test:video-record:1".into()));
            item.page = "https://example.org/shorts/TestClip_01".into();
            assert!(ids(&item).contains(&"site-test:video-page:1".into()));
            item.protected = true;
            let protected = ids(&item);
            assert!(!protected.contains(&"site-test:video-page:1".into()));
            assert!(!protected.contains(&"site-test:video-record:1".into()));
        }));
        handle.exit(0);
        if let Err(error) = result {
            std::panic::resume_unwind(error);
        }
    });
    app.run_return(|_, _| {});
    worker.join().unwrap();
}
