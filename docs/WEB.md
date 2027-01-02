# Raygun on the web

Raygun's own interface, built for a browser tab and published with GitHub Pages
(`https://<owner>.github.io/raygun/`). It keeps its library, settings and history in the browser,
links and syncs with the Raygun apps on phones and computers, finds and plays music through Raygun's
own sources, and installs as a web app.

```bash
pnpm --filter @raygun/app dev:pages      # dev server: http://localhost:1430/raygun/
pnpm --filter @raygun/app build:pages    # apps/raygun/dist-web (RAYGUN_WEB_BASE sets the base path)
pnpm --filter @raygun/app preview:pages  # serves dist-web: http://localhost:1431/raygun/
```

The Tauri builds are unchanged: `vite.config.ts`, `index.html` and `src/main.tsx` stay theirs.
`vite.pages.config.ts` extends that config and swaps the page's entry for `src/web/entry.tsx`.

Home has a small **Get the app** shortcut in its toolbar. The × hides the entire shortcut in
that browser. **More → Get the app** always opens the latest GitHub release.

Below 1024 CSS pixels the web player uses bottom tabs. Open quick access from the Raygun
icon or search from Browse. Widen the window to bring back the sidebar and desktop search bar.

## Why this shape

Raygun's logic is Rust behind Tauri commands. Three ways to put it in a browser were weighed:

- **Rust compiled to WebAssembly.** The pure crates would compile (`raygun-model`,
  `raygun-playback`, `raygun-resolver`), but the services they serve don't: `raygun-app` is built on
  Tauri, tokio, SQLite through sqlx, QuickJS and the network stack, and pieces like
  `raygun-playback` need clocks and randomness that `wasm32-unknown-unknown` lacks without
  wasm-bindgen. It would mean a second build toolchain for every web build and still a browser
  version of every service.
- **The page as a remote for a running Raygun.** A page served over https can't call `http://`
  addresses on the local network (mixed content), nor open sockets. It would need a relay server,
  and do nothing without a device nearby.
- **A web core in the page, plus sync** (chosen). The page answers the commands the interface sends
  itself, for what a browser can do, and links with the apps for the rest of the user's world. A
  browser can reach a device on the local network over WebRTC, so the apps gained a WebRTC
  listener for device sync, and nothing else is needed: no server, no relay.

## The web core (`apps/raygun/src/web/`)

- `ipc.ts` stands in for Tauri's IPC: `window.__TAURI_INTERNALS__.invoke` and the event plugin.
  The generated bindings (`packages/bindings`) are used unchanged; commands go to the core by their
  Rust names, events come back through the bindings' own `listen`. A thrown string is a command's
  error, as Rust's `Err` is.
- `core/index.ts` routes commands to services. A command without a web implementation goes first
  to the remote handler when one is set (`setRemoteHandler`: a linked app answering for the page;
  `web/remoteState.ts` `useRemoteConnected()` says whether one is connected, so "needs the app"
  parts can turn on), then gets an answer of its own type from `fallback.ts`: reads get an empty value (`[]`, `null`, `false`,
  objects field by field), actions answering a `Result` get the error saying it needs the Raygun
  app and pointing to Devices to link one. The empty values are made at build time from the bindings' types by
  `web-build/commandAnswers.ts` (the TypeScript compiler; a virtual module), so new commands are
  covered without changes here.
- Storage (`core/store.ts`): IndexedDB (`raygun-web`), read into memory when the page opens and
  written through on each change. A version that lacks a table gets it on the next open. The page
  asks the browser to keep it (`navigator.storage.persist()`); a private window that refuses
  storage still runs, keeping nothing.
- Settings (`core/settings.ts`): one synced `setting` row per key with the value as JSON, as
  Rust keeps them, over Rust's defaults: `pnpm bindings` writes
  `packages/bindings/src/settings-defaults.json` beside the bindings, and the bindings test fails
  when it is stale. The window frame is the browser's own.
- Favorites, playlists, history and what was played from (`core/collections.ts`): the synced
  tables with Rust's columns, HLC stamps (BigInts: they don't fit a JS number), tombstones and
  order rules (positions, midpoints, renumbering), song identity from `music/trackKey.ts`.
- Playback (`core/playbackCore.ts`, `core/playback.ts`): `raygun-playback`'s state machine ported
  line for line, and a small service that finds what each song plays from and drives the page's
  HTML5 and YouTube engines (`engine/useEngineHost`) with the same `EngineCommand`s and reports as
  the desktop app. YouTube songs play in the embed host page from `raygun-net` (served as
  `embed/youtube.html`). Plays count for history as in `raygun-app` `history.rs`. The queue is kept
  and comes back paused.
- Device sync (`sync/`), sources (`extensions/`): below.

`appInfo().platform` is `web`. Screens that can't work in a tab hide their parts there (Devices
shows no sharing switch, no nearby devices and no code of its own).

## Sync with the apps

A browser can't be reached, so it always connects; the apps listen.

- **Listener** (`crates/raygun-sync/src/web.rs`): an ICE-lite WebRTC peer (str0m) on UDP
  8840–8849, on every LAN address and loopback, with fixed ICE credentials and a fixed DTLS
  certificate kept in `local_meta` (`sync_web_config`), so everything a browser needs fits in the
  link code and nothing has to travel back before the connection is up. Each browser gets a
  negotiated data channel (id 0). Its bytes are a sync connection exactly as over TCP: the Noise
  `XX` handshake, then the length-prefixed JSON messages, handled by the same `Engine` code
  (`Channel` is generic over its stream).
- **Link code**: while sync runs, the code Devices → Show code makes (`LinkInvite`) also carries
  `sync`, `key`, `pair` (a sync pairing code), `ice`, `fp` (the certificate's SHA-256), `udp` and
  `ips`. Apps reading it pass over those fields. The browser scans it (camera) or takes it pasted,
  builds the app's side of the connection from it (`sync/webrtc.ts`), checks the app's Noise key
  against the code before sending anything, and pairs with the code.
- **Security**: the browser's DTLS certificate can't be known beforehand, so the app doesn't check
  it; the Noise handshake inside authenticates both ends (the browser checks the app's key from the
  code; the app knows the browser by its key once paired with the one-time code), as over plain TCP.
- **Crypto**: str0m's own RustCrypto backend pulls in aws-lc for certificates, so the listener
  gives str0m dimpl's RustCrypto backend directly and makes its certificate with rcgen on `ring`
  (already in the tree). Browser connections carry no media; SRTP is never keyed.
- **Browser side**: Noise XX in TypeScript (`sync/noise.ts`, `@noble` ciphers, curves and hashes),
  the same framing and messages (`sync/channel.ts`, JSON keeping 64-bit integers whole), the merge
  rules of `raygun-db::sync` (`sync/merge.ts`: last writer wins by `(updated_at_hlc,
  origin_device)`, one live favorite per song, device-only settings stay), sessions and peers
  (`sync/engine.ts`). It syncs on changes and every five minutes while the page is open and shown.
- **On the apps**: a browser is a sync peer without an address; the apps skip it when they sync
  with linked devices, and it syncs whenever it connects. Android 17's local network permission
  covers the listener as it covers the sync server.

Check it from a PC: `cargo run -p raygun-sync --example peer -- <dir> serve --bind 127.0.0.1
--web` prints a link code for browsers; paste it into Devices → Scan a link code.

## The app as a back end

While a linked app is reachable, the page uses it for everything a browser can't do itself: every
source and format the app runs (Raygun's extensions without the browser's CORS limits, Stremio,
Kodi, Mihon, Shosetsu, Nuclear, servers), searches, catalogues and readers, and downloads, which
land on that device. The page keeps its own library, settings, history and player. The player
and download controls show their destinations separately.

Radio, podcast and audiobook Play commands keep the browser's queue. For a linked podcast or
book, `spoken_resolve` returns the media addresses, show and episode IDs, position and playback
preferences. A bookmark in a book includes the chapters that follow it. The page sends progress
to the originating app with `spoken_save_position`. It serializes writes for each episode and
holds unsent updates in memory across disconnections until the same device reconnects. Closing
the page can discard unsent updates. Switching devices invalidates an unfinished connection.
The browser keeps any notes you attach to bookmarks in its own storage.

- **Channel**: the browser opens a second negotiated data channel (id 1, `raygun-remote`) on a
  connection of its own and runs the same Noise `XX` handshake on it (`raygun-sync` `remote.rs`).
  The app answers only a browser whose key is a paired device's, then keeps the channel open both
  ways. Each frame's plaintext starts with a kind byte: JSON in parts, or a piece of a body (a
  request id, then bytes). Either lane starts with its first bytes, and the listener queues what
  doesn't fit SCTP's send buffer until the browser acknowledges more.
- **Commands** (`raygun-app` `web_remote.rs`): `call {id, cmd, args}` runs through Tauri's own
  invoke path on the main window's webview (`Webview::on_message`, the app's invoke key), so a
  command answers exactly as for the app's own screens; the answer is `ok`, `err` or `denied`.
  Denied: the app's settings, player, windows, pairing, backups and data, permissions, files
  outside Raygun's data, and what each side keeps itself (library, history, quick access)
  (`DENIED`, `DENIED_PREFIXES`; a test checks each names real commands). While the app's window is
  closed (Android, swiped away) commands answer that Raygun needs opening there.
- **Songs**: `resolve {id, item}` finds what a queued song plays from with the app's resolver,
  without its player: a proxy link (`/stream/` with the source's headers, `/media/` for HLS, said
  by `hls`) or a YouTube video for the page's embed. The web core asks it first
  (`setRemoteFinder`) for songs to look up, files and streams that need headers, and plays the
  answer from its `__remote/` path in the page's engines (HLS through hls.js over the same route);
  when the app finds nothing the page's own sources look.
- **Videos**: commands that start a video (`video_play`, `stremio_play`, `video_resume`, …) run the
  app's session as for itself, but the app's player stays shut: while a linked browser started
  one, `video::open_player`/`update_player` send its messages to that browser as
  `video-player-event`s (`RemoteViewer`, streams linked through `/media/`), and the page's
  desktop-style player (`video/VideoPlayer.tsx`) plays them from `__remote/` paths (HLS and DASH
  through its media engine, subtitles through `__remote/subtitle/`). Its reports
  (`video_player_report`, taken only from that browser) go into the app's report queue, so links
  fall back, episodes follow and progress is kept on the app, where Continue watching (asked
  through the channel) reads it; video progress isn't a synced table.
- **Events**: the events the page's screens follow (sources, searches as they answer, downloads,
  catalogue and podcast changes) come as `event {event, payload}`; the app's player, prompts and
  settings stay its own.
- **Pictures and media**: answers carry the app's proxy links (`http://127.0.0.1:<port>/cover/…`).
  The page shows them as its own `__remote/…` paths (`web/remote/rewrite.ts`) and turns them back
  into the app's form in what it sends or keeps, so stored and synced rows read the same
  everywhere. The service worker (`web-build/remoteWorker.ts`) answers those paths, and app links
  still in their own form, by asking the page over a MessagePort; the page fetches through the app
  (`fetch {id, path, range}` → `head`, body pieces, `end`, from the proxy on loopback, its routes
  only) in 512 KB ranges as the browser reads, so audio and video seek and stream
  (`web/remote/media.ts`). HLS and DASH playlists get their links rewritten on the way.
- **Page side** (`web/remote/`): `backend.ts` connects to the chosen linked app (else the one
  synced with last), sets the web core's `setRemoteHandler`, and sends commands there unless the
  page keeps them (`routing.ts`) or the app denies them. If a connection drops during a request,
  the browser can repeat independent lookups such as searches. Changes already sent to the app
  are never replayed against the browser's own library. New requests use the browser while it
  reconnects after 2 s, 5 s, 15 s, 30 s, then every minute and when the tab or network returns.
  `web/remoteState.ts` reports the selected device. Devices offers a "Sources from your apps"
  switch and a choice of app. Browse says "via <device>".
- Download lists and spoken details refresh when the linked device changes. Clearing recent
  library downloads in the browser affects only its history for the selected device. Saved
  items remain in each media tab. The native app keeps its own website download history.

Check it from a PC: `peer -- <dir> serve --bind 127.0.0.1 --web --remote` answers the back-end
channel as a stand-in: `test_echo`, `video_play` opening the page's player on a tone with
subtitles, songs resolved to that tone (an HLS playlist for one titled "Hls"), and proxy paths
with ranges.

## Sources

Raygun's own JavaScript extensions run in the browser (`extensions/`). Each runs in an iframe
sandboxed without `allow-same-origin`: an opaque origin with no access to Raygun's storage,
cookies or page. Inside, the `raygun` host API is built as the apps' QuickJS prelude builds it, over
the browser's `fetch`, `DOMParser` and timers, with the manifest's network permissions enforced;
the page calls providers by `postMessage`. Packages come from repositories (Paraline by default),
checked against their SHA-256 and unpacked in the browser.

The browser makes the requests, so a source works only where its site lets web pages read it
(CORS). The sandbox's `fetch` leaves out a source's own `User-Agent` (the browser names itself, and
a header of its own would make the browser ask the site first) and adds `origin=*` to MediaWiki
`api.php` requests, which is how those APIs answer web pages. A source that fails says why. Other
formats (Nuclear, Shosetsu, Kodi, Mihon, Stremio addons) need the app.

- **Starter sources** come from Paraline. `WEB_STARTER_SOURCES` in
  `extensions/webSources.ts` lists candidates, including Radio Browser. The page stores successful
  installs and explicit cancellations or removals separately in `ext.starterChoices`. A failed or
  interrupted install stays eligible at the next start. An older installation's offer list cannot
  distinguish earlier removals from failures, so the migration preserves those choices. The user
  can still install individual sources in Browse.
- **Compatibility** labels show direct browser support, relay use, a linked app or an unverified
  source. Some sites block requests from a browser. Examples include Open Beelden and several
  first-party comics providers. A configured relay can handle permitted requests to these sites.
  Other provider formats and the Internet Archive PDF chapter renderer require a linked app.
- **Source activity** on an extension's details page shows the latest response time, calls,
  failures, and last successful and failed requests by provider for this session. Refresh reads
  counters without sending a test request. The counters hold no search terms, URLs, or response
  text. A direct or relayed extension fetch observes its requested timeout within 1–60 seconds.
- **Music**: Search → Music (`online_search`; each source's answer is sent as a
  `SearchProgressEvent` as it comes, so the slowest doesn't hold Search back), playback (`music.stream` candidates for songs
  found elsewhere) and charts (`core/charts.ts`: `music_charts`, `music_chart`; Home's chart rows).
- **Comics, books and videos** (`core/catalog.ts`): `manga.source`, `novel.source` and
  `video.source` answer the catalogue commands the UI uses (`*_sources`, `*_browse`,
  `catalog_search`, `catalog_filters`, `catalog_global_search`, `*_title`, `manga_chapter`,
  `novel_chapter`, `video_servers`, `video_links`, `video_source_play`/`_watch`, progress, read
  marks, the library and its marks, Continue watching). Titles opened or saved are kept in the
  `titles` table (device-local, as in the app; ids are stable hashes of medium, source and remote
  id). Comic pages are the sources' picture addresses (an `<img>` needs no CORS); book text is
  parsed in the page (`core/passage.ts`: headings, paragraphs, code, pictures, rules; nothing
  from the source's HTML is put on the page); videos open the page's own player
  (`videoPlayerEvent`, as on desktop) with the link's address, reporting where they got to for
  Continue watching. PDF chapters and torrents need the app.
- **Podcasts and audiobooks** (`core/podcasts.ts`, `PodcastsService`): `podcast.directory`
  sources search and list top shows (`podcast_search`, `podcast_top`, merged by feed); the page
  reads each feed itself (`core/feed.ts`, as `podcast_feed.rs` reads RSS and Atom: descriptions
  as plain text, episodes with an audio or video enclosure). `audiobook.directory` sources list
  and search books (`audiobook_directory`: every source at once, late answers announced by
  `AudiobooksFoundEvent`); a book without a feed is `audiobook:<provider>#<id>` and its source's
  `chapters` are asked; a book whose feed refuses web pages but whose source lists it in the
  Internet Archive (LibriVox) is read from that item's MP3s (`archive.org/metadata/<id>`). Names
  are tidied as the app tidies them (`core/bookTitles.ts`, ported from `podcasts/titles.rs`).
  Shows, episodes, played marks, where listening stopped (followed from playback every 10 s and
  on pause, played near the end), episode order and speed are kept in the `podcasts` table
  (device-local); subscriptions, the library's books, latest episodes, Continue listening and
  `spoken_item` (captions aside, the player shows the show or book) work from it. A feed whose
  site refuses web pages says so and points to Devices. When Web Audio cannot read a stream,
  the player can fall back to ordinary media playback where the browser permits it.
  A refresh merges metadata by episode ID and preserves user changes made while the feed was
  loading. Episodes omitted from a rolling feed keep their progress and are marked as unlisted.
  The show settings include rewind after five minutes away, intro and outro skips and a spoken
  playback speed. A per-show speed takes priority. The native app can automatically save new
  episodes of followed podcasts. Its retention limit counts only completed automatic downloads
  with a usable file. Manual downloads remain independent.
- **Radio** supports saved stations, presets, custom HTTP(S) addresses and M3U/PLS imports.
  Favorite and playlist entries retain their station identity, stream, alternatives and HLS hint.
  A stalled station can retry or move to an alternative stream. The listener can retry immediately
  or move on to the next station. The device keeps a short list of stations and song titles when
  the source provides them and history is enabled. Incognito skips recording them.
- **Home** combines in-progress items across media, with filters and separate rows available in
  Edit Home. Hiding a recent song keeps its play count and offers Undo. Charts display the first
  responding source, add later songs without moving visible cards, and let the user choose
  sources for each row or filter a mix on its full page.

Sessions and cookies: a sandboxed source sends no cookies and keeps none (the browser doesn't let
a page set other sites' cookies), so sources that need a sign-in work only with keys set in their
settings. Extensions' own storage (`raygun.storage`) is kept per extension in IndexedDB.

## Relay

Sites that send no CORS headers can't be read by a web page, so the sources built on them
(`APP_ONLY_SOURCES`) work in a plain browser only through a linked app, or through a relay: a small
server that fetches what such a source asks for and answers the page with CORS headers.
`tools/web-relay/` is one, a Cloudflare Worker that the project or a person deploys themselves
(its README has the steps; nothing is deployed for anyone by default).

It isn't an open proxy. It fetches only `https` addresses on hosts in its allowlist, which
`tools/web-relay/build_allowlist.mjs` generates from the `net` permissions of the first-party
extensions (a source allowed any host adds nothing; the tests fail when the committed list is
stale). It takes GET and HEAD, and POST only on hosts whose sources send it; it drops cookies both
ways, along with the page's origin, referrer and proxy headers; it follows redirects only to allowed
hosts; it caps answers at 16 MiB and forwards `Range`; it answers CORS only for its configured
origins (`https://uvxszi.github.io` and `http://localhost:*` by default), and refuses requests naming
none; and it limits requests per address (Workers' rate limiting binding, else a count in memory).

The page side (`extensions/relay.ts`):

- The address is built in (`VITE_RAYGUN_RELAY`, which `.github/workflows/pages.yml` takes from the
  repository variable `RAYGUN_WEB_RELAY` when set) or typed in Settings → Browse (`WebRelay`, web
  only: Use a relay for sources, Relay address), kept in this browser's `localStorage`
  (`raygun.web.relay`), not in the synced settings.
- The sandbox's `fetch` tries the site first. A host that refuses (the browser's fetch fails) is
  remembered for the session and asked through the relay from then on; a source in
  `APP_ONLY_SOURCES` goes through the relay from the start. The sandbox doesn't call the relay
  itself (its opaque origin is `null`): it asks the page, which checks the address against the
  manifest's permissions again and sends it from Raygun's own origin. Pictures, songs and videos
  are addresses the page's `<img>`, `<audio>` and `<video>` load straight from the site; they never
  go through the relay.
- With a relay set, app-only sources install from the catalogue and their descriptions say they
  work through the relay; without one they keep "Needs the app". PDF books stay app-only.

Privacy: the relay sees the requests sources make through it (searches, titles opened) and the
browser's IP address, as the sites do, and whatever its host logs. Requests to sites that answer web
pages never reach it.

## Installable

The build adds `manifest.webmanifest`, icons and a service worker (`sw.js`, written by
`web-build/plugin.ts` after the build) that keeps the app's files for starts without a network:
the page itself is asked for first, the hashed files come from the cache. Routes live in the URL
fragment, so Pages needs no fallback page.

## Local files

Library → Local files accepts selected files, folders and dropped files. When available,
`showDirectoryPicker` opens folders read-only. Rescan updates the listing and can request read
permission again. A failed scan leaves the previous listing intact. Individual files and folder
imports without directory access are copies in IndexedDB, subject to the browser's storage limit.
Removing an item in Raygun clears the browser entry or copy and leaves the original alone.
A file inside a connected folder can reappear on a later rescan.

The browser supports local audio and video using its available codecs, images, CBZ comics,
EPUB, plain text and Markdown, and PDF where a PDF viewer is available. Reading and viewing
positions are local to the browser. Incognito skips saving progress. The picker, file handles
and object URLs stay in the browser even when a linked app answers other commands.

## What works and what doesn't

Works: the interface, settings, favorites, playlists, history and what was played from (kept and
synced); linking and syncing with the apps; Search → Music and playback through Raygun's sources
that allow web pages; charts on Home; books and videos from those sources (Browse, Search, title
pages, the book reader, the video player, the library, Continue watching); podcasts (search, top
shows, subscriptions, episodes, playback, progress) and audiobooks (LibriVox, Gutenberg
audiobooks: search, a book's page, chapters, playback, resuming); internet radio (Radio Browser:
`/radio`'s lists, countries, languages and tags, Search → Audio → Stations, live playback that
connects a dropped station again, a click reported per play and none in incognito;
`web/core/radio.ts`; stations play from their own addresses, so a station's "now playing" title,
which the apps read from the stream at their proxy, isn't shown, and on the published https page
an http-only station plays only where the browser can upgrade it to https); songs with a stream
address or a YouTube id; the queue and its restore; YouTube's player; installing as a web app.
With a linked app reachable, also its sources in every format, catalogues, searches, readers'
pages and downloads to that device.

### Browser limits

- Some online comics, podcast feeds and audiobooks reject cross-origin requests. Source badges
  show which can use a relay or a linked app. Downloading episodes requires a linked app.
- Online PDF chapter rendering and torrents require the app.
- Downloads, exports, recordings, yt-dlp, torrents, casting, the LAN remote, Connect (playing on
  another device), on-device AI (transcription, translation, OCR) and the apps' system integrations:
  they need the app; downloads and exports work through a linked app, landing on it.
- Through a linked app, a video page link (`format: 'page'`) and trailers still open on the app.
- Sources whose sites don't allow web pages, and sources in other formats: they need the app
  (the first, or a relay: see Relay).

### Hidden or marked in the browser

`shell/NeedsApp.tsx` (`useNeedsApp`, `NeedsApp`, `NeedsAppNote`) hides or marks what only the app
can do while the page runs on the web without a linked app answering for it (with one,
`useRemoteConnected()`, they come back). The catalogue's own rows say "Needs the app"
(`lib/webBuild.ts` tells catalogue rows they're on the web without a query each).

| Where | What | Why |
| --- | --- | --- |
| Library → Local files | shows how each folder is stored | the browser can retain read-only access or store a copy |
| Settings → Data | the screen is a note | backups, caches, storage and erasing are the app's files |
| More | Offline mode and Data Saver row hidden | they steer the app's network stack |
| About | Crash logs and Logs folder hidden | the logs are the app's files |
| Comic, book and video title pages | Download and Export hidden | downloads and exports write files through the app |
| Podcast and audiobook pages | offline actions and Downloaded filter hidden when unlinked | a linked app manages offline copies |
| Extension catalogue | shows direct, relay, linked or unverified support | providers have different network and format requirements |

Answered in the page so they work: incognito (`incognito_*`), library updates
(`manga_update_library`), opening pages (`app_open_page`, `catalog_open_page`,
`extension_open_website`: a new tab), install queue cancel and retry, repository previews.

Checking the build: `globalThis.__RAYGUN_WEB_FALLBACKS__`, when a page sets it to an array, gets
the name of every command that fell back, so a script driving the preview build (Playwright) can
click through each route's buttons and list what fell back or changed nothing.

## Publishing

`.github/workflows/pages.yml` builds `dist-web` and publishes it on pushes to `main` (and when
run by hand). GitHub Pages must be switched on once for the repository with GitHub Actions as its
source (Settings → Pages, or `gh api -X POST repos/<owner>/<repo>/pages -f build_type=workflow`).
The `github-pages` environment allows the default branch to publish.

## Next steps

- More of the shared logic as WebAssembly where it pays off (the resolver's ranking).
