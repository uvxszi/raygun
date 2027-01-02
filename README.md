# ![Raygun](docs/images/raygun.svg)

<p align="center">
  <a href="https://github.com/uvxszi/raygun/releases/latest"><strong>Download Raygun</strong></a>
  &nbsp; · &nbsp;
  <a href="https://uvxszi.github.io/raygun/"><strong>Open the web player</strong></a>
  &nbsp; · &nbsp;
  <a href="docs/PLATFORMS.md">Choose an installer</a>
</p>

Raygun brings music, podcasts, audiobooks, films, series, comics and books into one library. Open files on your device or add sources through extensions and Stremio addons. Pick up where you left off from Home, or link your devices to share playlists and progress.

[![Raygun Home in a desktop browser with Quick access, recently played songs, favorites and the playback queue](docs/images/desktop-home.png)](https://uvxszi.github.io/raygun/)

<p align="center">
  <img src="docs/images/phone-home.png" width="32%" alt="Home with bottom tabs and the mini player" />
  <img src="docs/images/phone-player.png" width="32%" alt="Full player with album artwork and playback controls" />
  <img src="docs/images/phone-playlist.png" width="32%" alt="Playlist with cover art and a sortable track list" />
</p>

_The screenshots show the web player at desktop and phone sizes with a fictional music library and original cover art._

## Features

**Music**

- Search across every installed source, with songs, artists, albums and playlists, and results ranked across sources.
- A queue with shuffle, repeat, play next, crossfade and a sleep timer; a 10-band equalizer, loudness normalization, and per-song trims and volume.
- A library of favorites, playlists (sortable, with drag-to-reorder), followed artists, saved albums and local folders.
- Downloads for offline playback and export as files (MP3, FLAC, WAV), with retries and fallback to other sources.
- Discovery: charts from chart extensions, genres, moods, decades and generated mixes.
- Synced and plain lyrics from lyrics extensions, an editor for words and timings, and on-device transcription.
- Import from playlist links, CSV exports, pasted lists or screenshots of song lists.

**Podcasts and audiobooks**

- RSS and Atom feeds, podcast directories from extensions, episode downloads and resume.
- Public-domain audiobooks from LibriVox and Loyal Books, with chapters in order.
- Captions from feed transcripts or speech-to-text (Whisper on the device, or an OpenAI-compatible service).

**Video**

- Stremio addons (catalogs, streams, subtitles), video-source extensions and public-domain films from the Internet Archive.
- A player with HLS and DASH, subtitle search, styling and delay, chapter marks, intro skipping, picture-in-picture and gestures.
- Playback sessions that resume and move to the next episode, fall back to other links when one fails, and remember the last source per series.
- Downloads, Continue watching, and trailers on title pages.

**Comics and books**

- Manga sources (Mihon-style catalogs with filters), novel sources, local CBZ/ZIP and EPUB files.
- A paged and webtoon comic reader and a reflowing novel reader with read-aloud.
- Library categories, status lists, filters and sorting, library updates and chapter downloads.
- Export to CBZ with ComicInfo, PDF, EPUB or plain text.

**Across the app**

- A library per medium plus an All view, Home rows for what's in progress, recently played and popular, and a configurable layout (tabs, sections and their order).
- On Home, tap a cover in **Continue where you left off** to open its page or use the separate button to resume. Hold a card or choose **⋮ → Select** to remove several items from the row and keep your progress.
- Device linking: linked devices sync settings, favorites, playlists and history over the local network, and either can play on the other. A web remote works from any browser on the network.
- An MCP server (off by default) that lets AI assistants search, play and manage the queue.
- Websites in a built-in browser kept apart from the app (its own process on Android, its own profile on Windows), with an ad, tracker, popup and redirect blocker. You can [save media or clear data for a single website](docs/website-media.md).
- A content filter for 18+ material, a separate switch for explicit music, and interface translations.
- AI settings for on-device speech models and online providers (OpenAI-compatible endpoints, Claude, DeepL), with API keys kept in an encrypted store.
- Portable desktop builds that keep all their data in one folder beside the executable.

## Platforms

| Platform                                | Get started                                                                                                         |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| [Web](https://uvxszi.github.io/raygun/) | Try it in your browser. Your library stays in that browser. [See which features require a linked app](docs/WEB.md). |
| Android                                 | Install the universal APK on Android 7.0 or later.                                                                  |
| Windows                                 | Choose an installer or portable build for x64, x86 or ARM64. Requires WebView2.                                     |
| Linux                                   | Choose an AppImage, Debian, RPM, Flatpak or Arch package.                                                           |
| macOS                                   | Choose a disk image for Apple silicon or Intel.                                                                     |

See [platforms and packages](docs/PLATFORMS.md) for available architectures and installation details.

## Extensions and repositories

Raygun is a client: it runs the add-ons people install. The sources it ships and suggests serve only public-domain or openly licensed content.

- **First-party extensions** are built into the app from `extensions/`: Internet Archive (public-domain films and openly licensed audio), Internet Archive comics, LibriVox, Loyal Books, MusicBrainz (metadata and cover art), Pepper&Carrot, Project Gutenberg, Standard Ebooks, Wikisource, Wikimedia Commons, NASA, Blender's open movies and xkcd.
- **Repositories** are managed under Browse → ⋯ → Repositories. [Paraline](https://github.com/uvxszi/paraline-raygun), Raygun's own repository of public-domain and openly licensed sources, is added by default and is the only suggestion. Any other repository is added by its address: Raygun reads Raygun indexes, Shosetsu repositories (Lua novel sources), Miru repositories and the Nuclear plugin registry (plugins are converted at install). Stremio addons are added by address too; OpenSubtitles v3 comes preinstalled for subtitles.
- **Writing extensions:** extensions are TypeScript on `@raygun/sdk` (`packages/sdk`), built and tested with its `raygun-ext` CLI (`init`, `build`, `dev --android`). Debug builds of the app hot-reload extensions while they are being developed.
- Raygun does not solve captchas or other bot checks for sources.

## Building from source

Raygun uses Tauri v2 with a Rust core and a React and TypeScript interface.

### Requirements

- Node.js 24 or later and pnpm 12
- Rust 1.95 or later
- For Android: the Android SDK (platform 37), NDK 28.2.13676358 and JDK 21, with `ANDROID_HOME` and `NDK_HOME` set

```bash
pnpm install
pnpm dev                 # desktop window
pnpm android:dev         # emulator or connected device
pnpm lint && pnpm type-check && pnpm test
cargo test --workspace   # includes a check that the TypeScript bindings are current
cargo clippy --workspace --all-targets -- -D warnings
pnpm bindings            # regenerate the TypeScript bindings after changing commands or shared types
pnpm build:extensions    # rebuild the first-party extensions' bundles
```

Continuous integration (`.github/workflows/ci.yml`) runs these checks and builds a debug Android APK. Tags matching `v*` build the [desktop packages and signed Android APKs](docs/PLATFORMS.md) with release notes from `docs/releases/<tag>.md`. The [release workflow](.github/workflows/release.yml) checks the uploaded installers before publishing.

## Repository layout

| Path                           | Contents                                                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/raygun/`                 | The React interface (`src/`) and the Tauri shell (`src-tauri/`, with the Android project in `gen/android`)                                             |
| `crates/`                      | The Rust core: services and commands (`raygun-app`), database, playback, resolver, extension host, networking, MCP server, LAN remote, device sync, AI |
| `plugins-mobile/raygun-audio/` | The native Android plugin: Media3 audio and video playback, storage, speech                                                                            |
| `packages/`                    | `@raygun/sdk`, the Nuclear plugin converter, and TypeScript bindings generated from Rust                                                               |
| `extensions/`                  | First-party extensions                                                                                                                                 |
| `repo/`                        | Raygun's extension repository, generated by `raygun-ext pack`                                                                                          |
| `docs/`                        | Roadmap, architecture, milestone specs and research notes                                                                                              |

## Documentation

- [docs/ROADMAP.md](docs/ROADMAP.md): phases and milestones
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the system is put together
- `docs/phases/`: one spec per milestone, with its design decisions and verification
- [docs/feature-parity.md](docs/feature-parity.md): features of the reference apps and where Raygun stands
- [docs/TRANSLATING.md](docs/TRANSLATING.md): adding and updating translations

## License

Raygun is licensed under the [GNU Affero General Public License v3.0 only](LICENSE). The extension SDK (`packages/sdk`) is MIT-licensed. Third-party material is listed in [NOTICE](NOTICE) and in the headers of adapted source files.
