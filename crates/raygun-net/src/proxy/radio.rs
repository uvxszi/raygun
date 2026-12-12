//! Live radio stations at `/stream/<token>` (`MediaSource::Station`). The station is asked for
//! its "now playing" titles (`Icy-MetaData: 1`); when it sends them (SHOUTcast and Icecast put a
//! metadata block after every `icy-metaint` bytes of sound), they're taken out of the bytes the
//! engine gets and handed to whoever registered the station. Old SHOUTcast servers answer with an
//! `ICY 200 OK` status line, which isn't HTTP: those are read over a plain connection.
//!
//! When an MP3 or AAC station drops the connection or stops sending, it's connected again with
//! growing waits while the engine keeps its connection: those streams are frames that each start
//! with a sync word, so the engine reads on across the gap. Other formats (Ogg, FLAC) start
//! with headers a second stream would repeat: their body ends instead, and the player connects
//! the station again itself.

use std::sync::Arc;
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use futures_util::StreamExt;
use futures_util::stream::BoxStream;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// Hears what a station says plays now: `None` when it stops saying.
pub type TitleSink = Arc<dyn Fn(Option<String>) + Send + Sync>;

/// Longest a station may take to answer.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(15);
/// A station sending nothing this long has dropped: it's connected again.
const SILENT_LIMIT: Duration = Duration::from_secs(12);
/// The waits before each try to connect a dropped station again, while the engine waits.
const RETRY_WAITS: [Duration; 4] = if cfg!(test) {
    [Duration::from_millis(1); 4]
} else {
    [
        Duration::from_millis(500),
        Duration::from_secs(1),
        Duration::from_secs(2),
        Duration::from_secs(4),
    ]
};
/// Sound received after connecting that counts as the station playing again (its tries start
/// afresh): a few seconds of a typical stream.
const STEADY_BYTES: usize = 128 * 1024;
/// The biggest header block a station may send over a plain connection.
const MAX_HEAD_BYTES: usize = 16 * 1024;
/// The longest gap between metadata blocks believed (SHOUTcast uses 8 or 16 KiB).
const MAX_METAINT: usize = 1 << 20;

type ByteStream = BoxStream<'static, Result<Bytes, std::io::Error>>;

/// A station's answer: its type, where its titles are, and its bytes.
struct Upstream {
    content_type: Option<String>,
    metaint: Option<usize>,
    body: ByteStream,
}

/// Serves the station at `url`, its titles going to `titles`.
pub(super) async fn serve(
    client: &reqwest::Client,
    url: &str,
    titles: Option<TitleSink>,
) -> Response {
    if !crate::network_mode::allows(url) {
        return super::offline_response();
    }
    let upstream = match connect(client, url).await {
        Ok(upstream) => upstream,
        Err(error) => {
            tracing::warn!(%error, "radio station didn't answer");
            return (StatusCode::BAD_GATEWAY, error).into_response();
        }
    };
    let content_type = upstream
        .content_type
        .clone()
        .filter(|kind| kind.starts_with("audio/") || kind.starts_with("application/ogg"))
        .unwrap_or_else(|| "audio/mpeg".to_owned());
    let resumable = resumable(&content_type);
    let relay = Relay {
        client: client.clone(),
        url: url.to_owned(),
        titles,
        reader: IcyReader::new(upstream.metaint),
        upstream: Some(upstream),
        resumable,
        retries: 0,
        since_connect: 0,
        title: None,
    };
    let body = futures_util::stream::unfold(relay, |mut relay| async move {
        let chunk = relay.next().await?;
        Some((chunk, relay))
    });
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCEPT_RANGES, "none")
        .body(Body::from_stream(crate::network_mode::until_offline(
            url,
            Box::pin(body),
        )))
        .unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response())
}

/// MP3 and AAC (ADTS) streams: frames with sync words, which read on across a new connection.
fn resumable(content_type: &str) -> bool {
    let kind = content_type
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    matches!(
        kind.as_str(),
        "audio/mpeg" | "audio/mp3" | "audio/aac" | "audio/aacp" | "audio/x-aac" | "audio/mpeg3"
    )
}

/// The station's bytes for the engine, its titles taken out, connected again when it drops.
struct Relay {
    client: reqwest::Client,
    url: String,
    titles: Option<TitleSink>,
    reader: IcyReader,
    upstream: Option<Upstream>,
    resumable: bool,
    retries: usize,
    /// Sound sent since the last connection.
    since_connect: usize,
    title: Option<String>,
}

impl Relay {
    async fn next(&mut self) -> Option<Result<Bytes, std::io::Error>> {
        loop {
            let Some(upstream) = self.upstream.as_mut() else {
                if !self.resumable || self.retries >= RETRY_WAITS.len() {
                    tracing::info!("the radio station dropped; the player connects it again");
                    return None;
                }
                tokio::time::sleep(RETRY_WAITS[self.retries]).await;
                self.retries += 1;
                match connect(&self.client, &self.url).await {
                    Ok(upstream) => {
                        tracing::info!(try_number = self.retries, "radio station connected again");
                        self.reader = IcyReader::new(upstream.metaint);
                        self.upstream = Some(upstream);
                        self.since_connect = 0;
                    }
                    Err(error) => tracing::info!(%error, "radio station still away"),
                }
                continue;
            };
            match tokio::time::timeout(SILENT_LIMIT, upstream.body.next()).await {
                Ok(Some(Ok(bytes))) => {
                    let mut sound = Vec::with_capacity(bytes.len());
                    if let Some(title) = self.reader.feed(&bytes, &mut sound)
                        && title != self.title
                    {
                        self.title = title.clone();
                        if let Some(titles) = &self.titles {
                            titles(title);
                        }
                    }
                    if sound.is_empty() {
                        continue;
                    }
                    self.since_connect += sound.len();
                    if self.since_connect >= STEADY_BYTES {
                        self.retries = 0;
                    }
                    return Some(Ok(Bytes::from(sound)));
                }
                Ok(Some(Err(error))) => {
                    tracing::info!(%error, "radio station's connection broke");
                    self.upstream = None;
                }
                Ok(None) => {
                    tracing::info!("radio station ended its stream");
                    self.upstream = None;
                }
                Err(_) => {
                    tracing::info!("radio station went silent");
                    self.upstream = None;
                }
            }
        }
    }
}

/// Asks the station for its stream and titles: over HTTP, else over a plain connection for an
/// `http://` station whose answer isn't HTTP (`ICY 200 OK`).
async fn connect(client: &reqwest::Client, url: &str) -> Result<Upstream, String> {
    let request = crate::with_user_agent(
        client.get(url).header("Icy-MetaData", "1"),
        std::iter::empty(),
    );
    let error = match tokio::time::timeout(ANSWER_TIMEOUT, request.send()).await {
        Err(_) => return Err("The station didn't answer in time".to_owned()),
        Ok(Ok(response)) if response.status().is_success() => {
            let header = |name: &str| {
                response
                    .headers()
                    .get(name)
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_owned)
            };
            return Ok(Upstream {
                content_type: header("content-type"),
                metaint: header("icy-metaint").and_then(|value| metaint(&value)),
                body: response
                    .bytes_stream()
                    .map(|chunk| chunk.map_err(std::io::Error::other))
                    .boxed(),
            });
        }
        Ok(Ok(response)) => return Err(format!("The station answered {}", response.status())),
        Ok(Err(error)) => error,
    };
    if error.is_timeout() || error.is_connect() || !url.starts_with("http://") {
        return Err(error.to_string());
    }
    tokio::time::timeout(ANSWER_TIMEOUT, connect_plain(url))
        .await
        .map_err(|_| "The station didn't answer in time".to_owned())?
        .map_err(|plain| format!("{error}; {plain}"))
}

fn metaint(value: &str) -> Option<usize> {
    value
        .trim()
        .parse::<usize>()
        .ok()
        .filter(|every| (1..=MAX_METAINT).contains(every))
}

/// An `http://` station over a plain connection, for servers answering `ICY 200 OK`.
async fn connect_plain(url: &str) -> Result<Upstream, String> {
    let parsed = reqwest::Url::parse(url).map_err(|error| error.to_string())?;
    let host = parsed.host_str().ok_or("no host")?.to_owned();
    let port = parsed.port_or_known_default().unwrap_or(80);
    let mut path = parsed.path().to_owned();
    if let Some(query) = parsed.query() {
        path.push('?');
        path.push_str(query);
    }
    let mut stream = tokio::net::TcpStream::connect((host.as_str(), port))
        .await
        .map_err(|error| error.to_string())?;
    let host_header = match parsed.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.clone(),
    };
    let request = format!(
        "GET {path} HTTP/1.0\r\nHost: {host_header}\r\nUser-Agent: {}\r\nAccept: */*\r\n\
         Icy-MetaData: 1\r\nConnection: close\r\n\r\n",
        crate::user_agent()
    );
    stream
        .write_all(request.as_bytes())
        .await
        .map_err(|error| error.to_string())?;
    let mut head = Vec::new();
    let mut buffer = [0u8; 4096];
    let end = loop {
        if let Some(end) = find(&head, b"\r\n\r\n") {
            break end;
        }
        if head.len() > MAX_HEAD_BYTES {
            return Err("The station's answer has no end to its headers".to_owned());
        }
        let read = stream
            .read(&mut buffer)
            .await
            .map_err(|error| error.to_string())?;
        if read == 0 {
            return Err("The station closed the connection".to_owned());
        }
        head.extend_from_slice(&buffer[..read]);
    };
    let rest = head.split_off(end + 4);
    let head = String::from_utf8_lossy(&head).into_owned();
    let answer = parse_head(&head)?;
    let first = futures_util::stream::iter((!rest.is_empty()).then(|| Ok(Bytes::from(rest))));
    let more = futures_util::stream::unfold(stream, |mut stream| async move {
        let mut buffer = vec![0u8; 16 * 1024];
        match stream.read(&mut buffer).await {
            Ok(0) => None,
            Ok(read) => {
                buffer.truncate(read);
                Some((Ok(Bytes::from(buffer)), stream))
            }
            Err(error) => Some((Err(error), stream)),
        }
    });
    Ok(Upstream {
        content_type: answer.content_type,
        metaint: answer.metaint,
        body: first.chain(more).boxed(),
    })
}

#[derive(Debug, PartialEq, Eq)]
struct Head {
    content_type: Option<String>,
    metaint: Option<usize>,
}

/// A plain answer's status line (`ICY 200 OK` or `HTTP/1.x 200`) and the headers that matter.
fn parse_head(head: &str) -> Result<Head, String> {
    let mut lines = head.split("\r\n");
    let status = lines.next().unwrap_or_default();
    let mut parts = status.split_whitespace();
    let protocol = parts.next().unwrap_or_default();
    let code = parts.next().unwrap_or_default();
    if !(protocol == "ICY" || protocol.starts_with("HTTP/")) {
        return Err(format!(
            "The station's answer isn't one Raygun reads ({status})"
        ));
    }
    if code != "200" {
        return Err(format!("The station answered {code}"));
    }
    let mut answer = Head {
        content_type: None,
        metaint: None,
    };
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        match name.trim().to_ascii_lowercase().as_str() {
            "content-type" => answer.content_type = Some(value.trim().to_owned()),
            "icy-metaint" => answer.metaint = metaint(value),
            _ => {}
        }
    }
    Ok(answer)
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

/// Takes ICY metadata blocks out of a station's bytes: `metaint` bytes of sound, one length
/// byte (×16), that many bytes of metadata, and again.
#[derive(Debug)]
struct IcyReader {
    metaint: Option<usize>,
    state: IcyState,
}

#[derive(Debug)]
enum IcyState {
    /// This many bytes of sound before the next length byte.
    Sound(usize),
    /// Reading a metadata block of this length.
    Meta { length: usize, text: Vec<u8> },
}

impl IcyReader {
    fn new(metaint: Option<usize>) -> Self {
        Self {
            metaint,
            state: IcyState::Sound(metaint.unwrap_or(usize::MAX)),
        }
    }

    /// Puts `chunk`'s sound into `sound`; returns the last title a metadata block in it named
    /// (`Some(None)` for a block saying no title), `None` when it held no title.
    fn feed(&mut self, mut chunk: &[u8], sound: &mut Vec<u8>) -> Option<Option<String>> {
        let Some(metaint) = self.metaint else {
            sound.extend_from_slice(chunk);
            return None;
        };
        let mut title = None;
        while !chunk.is_empty() {
            match &mut self.state {
                IcyState::Sound(left) => {
                    if *left == 0 {
                        // The length byte.
                        let length = usize::from(chunk[0]) * 16;
                        chunk = &chunk[1..];
                        self.state = if length == 0 {
                            IcyState::Sound(metaint)
                        } else {
                            IcyState::Meta {
                                length,
                                text: Vec::with_capacity(length),
                            }
                        };
                        continue;
                    }
                    let take = (*left).min(chunk.len());
                    sound.extend_from_slice(&chunk[..take]);
                    *left -= take;
                    chunk = &chunk[take..];
                }
                IcyState::Meta { length, text } => {
                    let take = (*length - text.len()).min(chunk.len());
                    text.extend_from_slice(&chunk[..take]);
                    chunk = &chunk[take..];
                    if text.len() == *length {
                        if let Some(found) = stream_title(text) {
                            title = Some(found);
                        }
                        self.state = IcyState::Sound(metaint);
                    }
                }
            }
        }
        title
    }
}

/// `StreamTitle='Artist - Song';` from a metadata block: `Some(None)` when it's empty, `None`
/// when the block names no title. Stations send UTF-8, or Latin-1 when that fails.
fn stream_title(block: &[u8]) -> Option<Option<String>> {
    let end = block
        .iter()
        .position(|byte| *byte == 0)
        .unwrap_or(block.len());
    let block = &block[..end];
    let text = match std::str::from_utf8(block) {
        Ok(text) => text.to_owned(),
        Err(_) => block.iter().map(|byte| char::from(*byte)).collect(),
    };
    let start = text.find("StreamTitle='")? + "StreamTitle='".len();
    let rest = &text[start..];
    let value = match rest.find("';") {
        Some(end) => &rest[..end],
        None => rest.trim_end_matches('\''),
    };
    let value = value.trim();
    // Some stations send only a separator, or the station's own blank.
    let meaningful = !value.is_empty() && value.chars().any(char::is_alphanumeric);
    Some(meaningful.then(|| value.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(text: &str) -> Vec<u8> {
        let mut bytes = text.as_bytes().to_vec();
        let padded = bytes.len().div_ceil(16) * 16;
        bytes.resize(padded, 0);
        let mut out = vec![(padded / 16) as u8];
        out.extend(bytes);
        out
    }

    #[test]
    fn titles_come_out_of_the_sound() {
        let mut stream = vec![1u8; 8];
        stream.extend(block("StreamTitle='Miles Davis - So What';StreamUrl='';"));
        stream.extend([2u8; 8]);
        stream.push(0); // an empty block: no change
        stream.extend([3u8; 8]);
        stream.extend(block("StreamTitle='Caf\u{e9} del Mar - Tune';"));
        stream.extend([4u8; 3]);
        // Fed in pieces of every size, the same comes out.
        for size in [1, 2, 5, 7, 16, 1000] {
            let mut reader = IcyReader::new(Some(8));
            let mut sound = Vec::new();
            let mut titles = Vec::new();
            for piece in stream.chunks(size) {
                if let Some(title) = reader.feed(piece, &mut sound) {
                    titles.push(title);
                }
            }
            let mut expected = vec![1u8; 8];
            expected.extend([2u8; 8]);
            expected.extend([3u8; 8]);
            expected.extend([4u8; 3]);
            assert_eq!(sound, expected, "pieces of {size}");
            assert_eq!(
                titles.last().cloned().flatten().as_deref(),
                Some("Café del Mar - Tune")
            );
            if size <= 16 {
                assert!(titles.contains(&Some("Miles Davis - So What".to_owned())));
            }
        }
    }

    #[test]
    fn titles_read_latin1_and_blanks() {
        assert_eq!(
            stream_title(b"StreamTitle='Caf\xe9';"),
            Some(Some("Café".to_owned()))
        );
        assert_eq!(stream_title(b"StreamTitle='';\0\0"), Some(None));
        assert_eq!(stream_title(b"StreamTitle=' - ';"), Some(None));
        assert_eq!(
            stream_title(b"StreamTitle='Rock 'n' Roll - Band';"),
            Some(Some("Rock 'n' Roll - Band".to_owned()))
        );
        assert_eq!(stream_title(b"StreamUrl='x';"), None);
    }

    #[test]
    fn without_metaint_everything_is_sound() {
        let mut reader = IcyReader::new(None);
        let mut sound = Vec::new();
        assert_eq!(reader.feed(b"StreamTitle='x';", &mut sound), None);
        assert_eq!(sound, b"StreamTitle='x';");
    }

    #[test]
    fn plain_answers_read_icy_status_lines() {
        assert_eq!(
            parse_head(
                "ICY 200 OK\r\nicy-name:Jazz\r\ncontent-type: audio/mpeg\r\nicy-metaint:16000"
            ),
            Ok(Head {
                content_type: Some("audio/mpeg".into()),
                metaint: Some(16000),
            })
        );
        assert!(parse_head("HTTP/1.0 200 OK\r\nContent-Type: audio/aacp").is_ok());
        assert!(parse_head("ICY 401 Service Unavailable").is_err());
        assert!(parse_head("SOMETHING else").is_err());
        assert_eq!(metaint("0"), None);
        assert_eq!(metaint(" 8192 "), Some(8192));
    }

    #[test]
    fn only_frame_streams_carry_on_across_connections() {
        assert!(resumable("audio/mpeg"));
        assert!(resumable("audio/aacp; charset=x"));
        assert!(!resumable("application/ogg"));
        assert!(!resumable("audio/flac"));
    }

    #[tokio::test]
    async fn a_station_is_relayed_without_its_titles_and_its_answer_read() {
        use tokio::net::TcpListener;
        // An old SHOUTcast server: `ICY 200 OK`, a title every 8 bytes.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            // HTTP's try, then the plain connection's.
            for _ in 0..2 {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = vec![0u8; 2048];
                let read = socket.read(&mut request).await.unwrap();
                let request = String::from_utf8_lossy(&request[..read]).to_lowercase();
                assert!(request.contains("icy-metadata: 1"));
                let mut answer =
                    b"ICY 200 OK\r\ncontent-type:audio/mpeg\r\nicy-metaint:8\r\n\r\n".to_vec();
                answer.extend([7u8; 8]);
                answer.extend(block("StreamTitle='Now - Here';"));
                answer.extend([9u8; 4]);
                let _ = socket.write_all(&answer).await;
            }
        });
        let heard = Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink: TitleSink = {
            let heard = heard.clone();
            Arc::new(move |title| heard.lock().unwrap().push(title))
        };
        let client = crate::http_client().unwrap();
        let response = serve(&client, &format!("http://{address}/stream"), Some(sink)).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "audio/mpeg"
        );
        let body = tokio::time::timeout(
            Duration::from_secs(30),
            axum::body::to_bytes(response.into_body(), 1 << 20),
        )
        .await
        .unwrap()
        .unwrap();
        let mut expected = vec![7u8; 8];
        expected.extend([9u8; 4]);
        assert_eq!(body.to_vec(), expected);
        assert_eq!(*heard.lock().unwrap(), vec![Some("Now - Here".to_owned())]);
    }
}
