//! Optional page-link downloads for the desktop websites browser. The user
//! chooses a page and a destination. The browser sends no cookies or headers to
//! the tool, which writes a single input to this download's private work folder.
use super::*;
use raygun_model::YouTubeLinkKind;

/// Return the page the tool may visit. YouTube links get a canonical single
/// video address. Never pass a playlist, channel or credentials instead.
pub fn video_page(address: &str) -> Option<String> {
    if !supported() || address.len() > 4096 {
        return None;
    }
    let mut url = url::Url::parse(address).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let host = url.domain()?.trim_end_matches('.');
    if !host.contains('.')
        || [".localhost", ".local", ".lan", ".internal", ".home.arpa"]
            .iter()
            .any(|suffix| host.ends_with(suffix))
    {
        return None;
    }
    if ["youtube.com", "youtube-nocookie.com", "youtu.be"]
        .iter()
        .any(|domain| {
            host == *domain
                || host
                    .strip_suffix(domain)
                    .is_some_and(|prefix| prefix.ends_with('.'))
        })
    {
        return parse_link(address)
            .filter(|link| link.kind == YouTubeLinkKind::Video)
            .map(|link| link.url);
    }
    url.set_fragment(None);
    Some(url.into())
}

impl YtDlpService {
    /// Use the same tools as the YouTube queue but keep the file, history and
    /// cancellation in the browser's normal Downloads and Files flow.
    pub async fn fetch_page_video(
        &self,
        address: &str,
        dir: &Path,
        cancel: Arc<Notify>,
        progress: impl Fn(u64, Option<u64>) + Send + Sync + 'static,
    ) -> Result<String, String> {
        let url = video_page(address).ok_or("Choose a single video on a public website")?;
        let _turn = tokio::select! {
            lock = self.turn.lock() => lock,
            () = cancel.notified() => return Err("Cancelled".into()),
        };
        let program = self.ready().await?;
        let ffmpeg = self.ffmpeg();
        raygun_net::network_mode::check_online()?;
        save(&program, ffmpeg.as_deref(), &url, dir, cancel, progress).await
    }
}

async fn save(
    program: &Path,
    ffmpeg: Option<&Path>,
    url: &str,
    dir: &Path,
    cancel: Arc<Notify>,
    progress: impl Fn(u64, Option<u64>) + Send + Sync + 'static,
) -> Result<String, String> {
    tokio::fs::create_dir_all(dir)
        .await
        .map_err(|e| e.to_string())?;
    let mut command = command(program);
    let combined = "b[ext=mp4]/b[ext=webm]/b[ext=mov]/b[ext=mkv]";
    let format = match ffmpeg {
        Some(path) => {
            command
                .arg("--ffmpeg-location")
                .arg(path)
                .args(["--merge-output-format", "mp4"]);
            format!("bv*[ext=mp4]+ba[ext=m4a]/{combined}")
        }
        None => combined.to_owned(),
    };
    command.args([
        "--ignore-config", "--no-plugin-dirs", "--no-cache-dir", "--xff", "never",
        "--no-playlist", "--playlist-items", "1", "--match-filters", "!is_live & !has_drm",
        "--abort-on-unavailable-fragments", "--no-warnings", "--newline", "--progress",
        "--progress-template",
        &format!("download:{PROGRESS} %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s"),
        "-S", "res:1080", "-f", &format, "-o",
    ])
    .arg(dir.join("page.%(ext)s"))
    .args(["--print", &format!("after_move:{FILE} %(filepath)s")])
    .arg("--").arg(url);

    let result = run(command, cancel, move |line| {
        if let Some((done, total)) = progress_bytes(line) {
            progress(done, total);
        }
    })
    .await;
    let file = result.map_err(|_| "No downloadable video was found at the page link. Try Record playback in the player menu.")?;
    let name = file
        .file_name()
        .and_then(|part| part.to_str())
        .unwrap_or_default();
    let meta = tokio::fs::symlink_metadata(&file).await.ok();
    if file.parent() != Some(dir)
        || !matches!(name, "page.mp4" | "page.webm" | "page.mkv" | "page.mov")
        || !meta.is_some_and(|meta| meta.is_file() && meta.len() > 0)
    {
        return Err("The page didn't return a complete video file".into());
    }
    Ok(name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_pages_and_single_youtube_videos_are_offered() {
        assert_eq!(
            video_page("https://media.example/watch?id=3#t=4").as_deref(),
            Some("https://media.example/watch?id=3")
        );
        assert_eq!(
            video_page("https://m.youtube.com/shorts/TestClip_01?feature=share").as_deref(),
            Some("https://www.youtube.com/watch?v=TestClip_01")
        );
        for url in [
            "file:///video.mp4",
            "--flag",
            "http://localhost/watch",
            "https://127.0.0.1/clip",
            "http://host.local/watch",
            "https://user:secret@video.example/video",
            "https://youtube.com/playlist?list=PL12345678900",
            "https://www.youtube.com/shorts/bad",
        ] {
            assert!(video_page(url).is_none(), "{url}");
        }
    }

    #[tokio::test]
    #[ignore = "requires yt-dlp on PATH, uses only a local synthetic test site"]
    async fn one_page_one_video() {
        use axum::{Router, response::Html, routing::get};
        const CLIP: &[u8] =
            include_bytes!("../../../raygun-app-export/src/remux/fixtures/plain.mp4");
        let program = on_path("yt-dlp").expect("yt-dlp on PATH");
        let dir = tempfile::tempdir().unwrap();
        let extra = Arc::new(AtomicBool::new(false));
        let other = extra.clone();
        let app = Router::new()
            .route("/", get(|| async { Html(r#"<title>One clip</title><video src="/first.mp4"></video><video src="/second.mp4"></video>"#) }))
            .route("/first.mp4", get(|| async { ([("content-type", "video/mp4")], CLIP) }))
            .route("/second.mp4", get(move || async move {
                other.store(true, Ordering::SeqCst);
                ([("content-type", "video/mp4")], CLIP)
            }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let file = save(&program, None, &url, dir.path(), Arc::default(), |_, _| {})
            .await
            .unwrap();
        assert_eq!(file, "page.mp4");
        assert!(std::fs::read(dir.path().join(file)).unwrap() == CLIP);
        assert!(!extra.load(Ordering::SeqCst));
        server.abort();
    }
}
