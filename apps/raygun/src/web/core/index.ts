// Raygun on the web's core (docs/WEB.md): answers the commands the page sends, by their Rust
// names, from services that keep their data in the browser. Commands without a web
// implementation get an empty answer or a clear "not on the web" error (fallback.ts).
import type {
  AppInfo,
  EpisodeOrder,
  MediaSource,
  PodcastPicks,
  SpokenOptions,
  CollectionPlayRequest,
  DeviceState,
  EngineReport,
  ExtensionInstallRequest,
  FilterValue,
  LibraryList,
  MangaBrowseMode,
  ReaderMode,
  VideoSourcePlay,
  PlayContext,
  PlayRequest,
  PlaybackControl,
  QueueItem,
  QueueItemInput,
  QuickAccessItem,
  QuickAccessList,
  QuickAccessNames,
  RadioFacetKind,
  RadioRequest,
  RadioStation,
  RailPin,
  SettingChange,
  SettingValue,
  StorageInfo,
  SyncKind,
  TrackInput,
  TrackSaves,
} from '@raygun/bindings';

import { ExtensionsService } from '../extensions/service';
import { SyncEngine } from '../sync/engine';
import type { Connect } from '../sync/engine';
import { isLinkText, parseInvite } from '../sync/protocol';
import { connectWebRtc } from '../sync/webrtc';
import { BrowserFiles, isBrowserFile } from './browserFiles';
import { CatalogService, mediumOf } from './catalog';
import { ChartsService } from './charts';
import { RadioService } from './radio';
import { CollectionsService, queueItemOf } from './collections';
import { SyncedRows, createContext, fail } from './context';
import type { CoreContext } from './context';
import { fallbackAnswer } from './fallback';
import type { CommandAnswers } from './fallback';
import { PlaybackService, queueInputOf } from './playback';
import { PodcastsService } from './podcasts';
import { SpokenLinks } from './spokenLinks';
import { remoteState, subscribeRemote } from '../remoteState';
import type { Found } from './playback';
import { SETTINGS_DEFAULTS, SettingsService } from './settings';
import { WebSources } from './sources';
import { Store } from './store';
import type { Backend } from './store';

export type Handler = (args: Record<string, unknown>) => unknown;

/**
 * A linked app answering commands for the page (web/remote/): it returns its answer, or null to
 * leave the command to the page; `local` is the page's own answer, for falling back to.
 */
export type RemoteHandler = (
  command: string,
  args: Record<string, unknown>,
  local: () => Promise<unknown>,
) => Promise<unknown> | null;

let remoteHandler: RemoteHandler | null = null;

/**
 * A linked app finding what a queued song plays from (web/remote/): null when it can't, and the
 * page's own sources look.
 */
export type RemoteFinder = (item: QueueItem) => Promise<Found | null>;

let remoteFinder: RemoteFinder | null = null;

export const setRemoteFinder = (finder: RemoteFinder | null) => {
  remoteFinder = finder;
};

/** Sets (or, with null, takes away) the linked app that answers for the page. */
export const setRemoteHandler = (handler: RemoteHandler | null) => {
  remoteHandler = handler;
};

export type WebCoreOptions = {
  backend: Backend;
  answers: CommandAnswers;
  /** Raygun's version (the app's package). */
  version: string;
  /** Where the YouTube embed host page is served (`embed/youtube.html` beside the app). */
  youTubeEmbed: string;
  now?: () => number;
  debug?: boolean;
  /** How to reach another device (WebRTC; tests connect two cores directly). */
  connect?: Connect;
};

/** Linked devices sync at least this often while the page is open. */
const SYNC_EVERY_MS = 5 * 60_000;
/** When incognito was turned on (`local_meta`), or nothing while it's off. */
const INCOGNITO = 'incognito.since';
/** How often the change log is looked at for changes to send. */
const WATCH_EVERY_MS = 10_000;

export type WebCore = {
  invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>;
  context: CoreContext;
  settings: SettingsService;
  collections: CollectionsService;
  playback: PlaybackService;
  sync: SyncEngine;
  /** Starts timers (the playback watchdog); the page calls it once. */
  start: () => void;
  /** Waits for every change so far to be saved (tests). */
  flush: () => Promise<void>;
};

const motion = (): DeviceState['motion'] =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 'reduced'
    : 'full';

const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';

const fixedItem = (kind: string, to: string, search: Record<string, string>, name: string) =>
  ({
    kind,
    to,
    search,
    name,
    subtitle: null,
    artworkUrl: null,
    artworkUrls: [],
    pinned: false,
    library: true,
    removable: false,
    addedAt: 0,
    playedAt: 0,
  }) satisfies QuickAccessItem;

export const createWebCore = async (options: WebCoreOptions): Promise<WebCore> => {
  const store = await Store.open(options.backend);
  const context = createContext(store, options.now);
  const settings = new SettingsService(context);
  const collections = new CollectionsService(context);
  const extensions = new ExtensionsService(context, () => settings.stored());
  const catalog = new CatalogService(
    context,
    extensions,
    () => settings.stored(),
    (request) => context.emit('videoPlayerEvent', { kind: 'open', json: JSON.stringify(request) }),
  );
  const charts = new ChartsService(extensions);
  const sources = new WebSources(context, extensions);

  const files: BrowserFiles = new BrowserFiles(context, (items, index, shuffle) =>
    playback.replace(items, index, shuffle),
  );
  const find = async (item: QueueItem): Promise<Found> => {
    const source = item.source;
    // Opaque browser file IDs and object URLs never go to a device or source.
    if (source.kind === 'localFile' && isBrowserFile(source.path)) return files.find(source.path);
    if (source.kind === 'lookup') {
      const local = files.match(source.title, source.artist, source.album);
      if (local) return files.find(local);
    }
    // A linked app in use looks first: its sources, files and headers the page can't reach.
    if (source.kind !== 'youTube') {
      const remote = await remoteFinder?.(item).catch(() => null);
      if (remote) return remote;
    }
    switch (source.kind) {
      case 'url':
        return { kind: 'url', url: source.url };
      case 'station':
        return { kind: 'url', url: source.url, hls: source.hls };
      case 'youTube':
        return { kind: 'youTube', videoId: source.videoId };
      case 'localFile':
        return {
          kind: 'error',
          message: "This song's file is on another device, so it can't play in the browser",
        };
      case 'lookup': {
        const found = await extensions.streamFor(item).catch(() => null);
        if (found?.kind === 'url') return { kind: 'url', url: found.url };
        if (found?.kind === 'youTube') return { kind: 'youTube', videoId: found.videoId };
        return {
          kind: 'error',
          message:
            'No source in this browser plays this song. Add sources in Browse â†’ Extensions; only those whose sites allow web pages work here.',
        };
      }
    }
  };

  const spokenLinks = new SpokenLinks(
    () => remoteHandler,
    () => incognito().on,
  );
  const playback = new PlaybackService(context, {
    spokenLinks,
    find,
    settings: () => settings.stored(),
    played: (item) => {
      const kept = settings.stored().privacy.history && !incognito().on;
      if (!kept) return;
      collections.recordPlay({
        title: item.title,
        artist: item.artist,
        album: item.album,
        durationMs: item.durationMs,
        artworkUrl: item.artworkUrl,
        source: item.source,
        explicit: item.explicit,
      });
    },
    youTubeEmbed: () => options.youTubeEmbed,
    changed: (state, item) => podcasts.onPlayback(state, item),
    stationPlayed: (item) => radio.heard(item),
  });

  const radio = new RadioService(extensions, {
    settings: () => settings.stored(),
    incognito: () => incognito().on,
    replace: (items, startIndex) => playback.replace(items, startIndex, false),
  });

  const podcasts = new PodcastsService(context, extensions, {
    links: spokenLinks,
    adjust: (id, position) =>
      queueMicrotask(() => {
        if (playback.core.currentItem()?.id !== id) return;
        if (position === null) playback.apply(playback.core.finishSpoken(id));
        else playback.control({ type: 'seek', positionMs: position });
      }),
    replaceFrom: (items, startMs) => playback.replace(items, 0, false, startMs),
    enqueue: (items, next) => (next ? playback.enqueueNext(items) : playback.enqueue(items, false)),
    setRate: (rate) => playback.control({ type: 'setRate', rate }),
    incognito: () => incognito().on,
  });

  const quickAccess = (names: QuickAccessNames): QuickAccessList => {
    const listed: QuickAccessItem[] = [
      fixedItem('favorites', '/library', { view: 'favorites' }, names.favorites),
    ];
    if (files.folders().length)
      listed.push(fixedItem('localFiles', '/local-files', {}, names.localFiles));
    for (const playlist of collections.playlists()) {
      listed.push({
        ...fixedItem('playlist', '/library/playlist', { id: playlist.id }, playlist.name),
        artworkUrls: playlist.artworkUrls,
        removable: true,
      });
    }
    // Pins lead in their own order and always show; comics, books, videos and sites show only
    // while pinned (quick_access.rs).
    const place = (item: { to: string; search: Record<string, string> }) =>
      `${item.to}?${new URLSearchParams(Object.entries(item.search).sort()).toString()}`;
    const pins = (settings.stored().rail.pins as RailPin[]) ?? [];
    const pinned = new Set(pins.map(place));
    const items: QuickAccessItem[] = pins.map((pin) => {
      const own = listed.find((item) => place(item) === place(pin));
      return {
        ...(own ?? fixedItem(pin.kind, pin.to, pin.search, pin.name)),
        artworkUrl: own?.artworkUrl ?? pin.artworkUrl,
        pinned: true,
        removable: own?.removable ?? pin.kind !== 'favorites',
        addedAt: pin.pinnedAt,
        playedAt: pin.playedAt,
      };
    });
    items.push(...listed.filter((item) => !pinned.has(place(item))));
    return { items, more: 0 };
  };

  const sync = new SyncEngine(context, options.connect ?? connectWebRtc, (summary) => {
    // What came in shows at once, as on a phone after a sync.
    playback.settingsChanged(settings.stored());
    context.emit('syncChangedEvent', summary.changed);
    context.emit('settingsChangedEvent', 'sync');
    context.emit('quickAccessChangedEvent', 'sync');
  });

  /** Links with the app whose link code was scanned or pasted, then syncs with it. */
  const linkWith = async (text: string) => {
    const invite = parseInvite(text);
    if (!invite) {
      fail(
        isLinkText(text)
          ? "That device's Raygun can't link with a browser yet. Update it, then show its code again."
          : "That isn't a Raygun link code. Open Devices on the other device and scan the code it shows.",
      );
      return;
    }
    const peer = await sync.link(invite);
    await sync.syncWith(peer.deviceId).catch(() => undefined);
  };

  const syncStatus = () => sync.status();

  const incognito = () => {
    const since = context.meta<number | null>(INCOGNITO) ?? null;
    return { on: since !== null, sinceMs: since };
  };

  const handlers: Record<string, Handler> = {
    // File and directory picker commands are always answered here, including while linked.
    local_folders: () => files.folders(),
    local_folder_add: () => files.addFolder(),
    local_files_add_files: () => files.addFiles(),
    local_folder_remove: ({ id }) => files.remove(String(id)),
    local_folders_rescan: ({ id }) => files.rescan(typeof id === 'string' ? id : null),
    web_local_list: () => files.list(),
    web_local_read: ({ id }) => files.read(String(id)),
    web_local_forget: ({ id }) => files.forget(String(id)),
    web_local_import: ({ selected, folder }) =>
      files.importFiles(selected as File[], folder === true),
    web_local_play: ({ id }) =>
      files.start({ startTrackId: String(id), shuffle: false, selection: { kind: 'allTracks' } }),
    library_status: () => files.status(),
    library_rescan: () => files.rescan(null),
    library_albums: ({ artist }) => files.albums(typeof artist === 'string' ? artist : null),
    library_artists: () => files.artists(),
    library_album_tracks: ({ artist, album }) =>
      files.tracks().filter((track) => track.albumArtist === artist && track.album === album),
    library_tracks: ({ offset, limit }) =>
      files.tracks().slice(Number(offset), Number(offset) + Number(limit)),
    library_play: ({ request }) => files.start(request as PlayRequest),
    // ---- This device ----
    app_info: (): AppInfo => ({
      name: 'Raygun',
      version: options.version,
      platform: 'web',
      arch: 'browser',
      debug: options.debug ?? false,
    }),
    storage_info: (): StorageInfo => ({
      mode: 'portable',
      root: 'This browser (IndexedDB)',
      logs: '',
      webview: '',
    }),
    device_state: (): DeviceState => ({
      foreground: visible(),
      powerSave: false,
      motion: motion(),
    }),
    device_set_visible: () => null,
    network_status: () => ({
      offline: typeof navigator !== 'undefined' && navigator.onLine === false,
      dataSaver: false,
      mobileData: false,
    }),

    // ---- Incognito (privacy.rs): nothing played or searched is remembered while on ----
    incognito_status: () => incognito(),
    incognito_set_enabled: ({ enabled }) => {
      context.setMeta(INCOGNITO, enabled === true ? context.now() : null);
      const status = incognito();
      context.emit('incognitoEvent', status);
      return status;
    },

    // ---- Settings ----
    settings_get: () => settings.load(),
    settings_defaults: () => ({ ...structuredClone(SETTINGS_DEFAULTS), windowFrame: 'system' }),
    settings_update: ({ change }) => {
      const next = settings.update([change as SettingChange]);
      playback.settingsChanged(settings.stored());
      // Pins live in the settings (`rail`), as in quick_access.rs.
      context.emit('quickAccessChangedEvent', 'settings');
      return next;
    },
    settings_update_many: ({ changes }) => {
      const next = settings.update(changes as SettingChange[]);
      playback.settingsChanged(settings.stored());
      context.emit('quickAccessChangedEvent', 'settings');
      return next;
    },

    // ---- Favorites, playlists, history ----
    favorites_list: () => collections.favorites(),
    favorite_get: ({ track }) => collections.isFavorite(track as TrackInput),
    favorite_set: ({ track, favorite }) => {
      collections.setFavorite(track as TrackInput, favorite === true);
      return null;
    },
    favorites_set_many: ({ tracks, favorite }) => {
      collections.setFavorites(tracks as TrackInput[], favorite === true);
      return null;
    },
    favorite_move: ({ trackKey, beforeKey }) => {
      collections.moveFavorite(String(trackKey), (beforeKey as string | null) ?? null);
      return null;
    },
    favorites_set_order: ({ trackKeys }) => {
      collections.setFavoritesOrder(trackKeys as string[]);
      return null;
    },
    collections_saves: ({ track }) => collections.saves(track as TrackInput),
    collections_set_saves: ({ track, saves }) => {
      collections.setSaves(track as TrackInput, saves as TrackSaves);
      return null;
    },
    collections_saved_index: () => collections.savedIndex(),
    collections_saved_keys: () => collections.savedKeys(),
    playlists_list: () => collections.playlists(),
    playlist_get: ({ id }) => collections.playlist(String(id)),
    playlist_create: ({ name }) => collections.createPlaylist(String(name)),
    playlist_rename: ({ id, name }) => {
      collections.renamePlaylist(String(id), String(name));
      return null;
    },
    playlist_delete: ({ id }) => {
      collections.deletePlaylist(String(id));
      return null;
    },
    playlist_add: ({ id, tracks, duplicates }) =>
      collections.addToPlaylist(String(id), tracks as TrackInput[], duplicates === true),
    playlist_remove_item: ({ itemId }) => {
      collections.removePlaylistItem(String(itemId));
      return null;
    },
    playlist_move_item: ({ itemId, beforeItemId }) => {
      collections.movePlaylistItem(String(itemId), (beforeItemId as string | null) ?? null);
      return null;
    },
    playlist_set_order: ({ playlistId, itemIds }) => {
      collections.setPlaylistOrder(String(playlistId), itemIds as string[]);
      return null;
    },
    playlists_merge: ({ ids, name, skipDuplicates, removeMerged }) =>
      collections.mergePlaylists(
        ids as string[],
        String(name),
        skipDuplicates === true,
        removeMerged === true,
      ),
    history_recent: ({ limit }) => collections.history(Number(limit) || 50),
    history_clear: () => {
      collections.clearHistory();
      return null;
    },
    history_remove: ({ trackKeys }) => collections.forgetPlays(trackKeys as string[]),
    continue_hide: ({ keys }) => podcasts.hideFromContinue(keys as string[]),
    recent_contexts: () => collections.recentContexts(),
    recent_contexts_add: ({ context: played }) => {
      const kept = settings.stored().privacy.recentlyPlayed && !incognito().on;
      if (kept) collections.addRecentContext(played as PlayContext);
      return null;
    },
    quick_access_list: ({ names }) => quickAccess(names as QuickAccessNames),
    collection_play: ({ request }) => {
      const asked = request as CollectionPlayRequest;
      const tracks = collections.tracksOf(asked.collection, asked.order);
      if (tracks.length === 0) fail('Nothing to play here yet');
      playback.replace(tracks.map(queueItemOf), asked.startIndex, asked.shuffle);
      return null;
    },

    // ---- Playback ----
    playback_get_state: () => playback.core.state(),
    playback_get_queue: () => playback.core.queue(),
    playback_enqueue: ({ items, playNow }) => {
      playback.enqueue(items as QueueItemInput[], playNow === true);
      return null;
    },
    playback_replace: ({ items, startIndex }) => {
      playback.replace(items as QueueItemInput[], (startIndex as number | null) ?? null);
      return null;
    },
    playback_queue_tracks: ({ tracks, next }) => {
      const inputs = (tracks as TrackInput[]).map(queueInputOf);
      if (next === true) playback.enqueueNext(inputs);
      else playback.enqueue(inputs, false);
      return null;
    },
    playback_control: ({ control }) => {
      playback.control(control as PlaybackControl);
      return null;
    },
    playback_engine_report: ({ report }) => {
      playback.report(report as EngineReport);
      return null;
    },
    playback_arm_context: ({ context: armed }) => {
      playback.arm((armed as PlayContext | null) ?? null);
      return null;
    },
    playback_restore: () => {
      playback.restore();
      return null;
    },
    playback_set_video: () => null,
    youtube_embed_url: () => options.youTubeEmbed,

    // ---- Devices and sync ----
    sync_status: syncStatus,
    sync_set_enabled: syncStatus,
    sync_now: async ({ deviceId }) => {
      if (typeof deviceId === 'string') await sync.syncWith(deviceId);
      else await sync.syncAll();
      return syncStatus();
    },
    sync_remove_peer: ({ deviceId }) => {
      sync.removePeer(String(deviceId));
      return syncStatus();
    },
    sync_set_kinds: ({ kinds }) => {
      sync.setKinds(kinds as SyncKind[]);
      return syncStatus();
    },
    sync_set_device_name: ({ name }) => {
      sync.setName(String(name));
      return syncStatus();
    },
    sync_join: async ({ text }) => {
      await linkWith(String(text));
      return syncStatus();
    },
    sync_open_pairing: () =>
      fail(
        'A browser canâ€™t be reached by other devices. Show the code on the other device and scan it here.',
      ),
    sync_undo_last: () => fail('Undoing a sync isnâ€™t available in the browser.'),
    connect_link_code: async ({ text }) => {
      await linkWith(String(text));
      return [];
    },
    connect_devices: () => [],
    connect_status: () => ({ thisDevice: sync.name(), session: null, asking: null, error: null }),
    devices_set_sharing: () => null,

    // ---- Sources (Raygun's own extensions, sandboxed) ----
    extensions_list: () => extensions.list(),
    extension_diagnostics: ({ id }) => extensions.diagnostics(String(id)),
    extensions_reload: () => {
      extensions.reload();
      return extensions.list();
    },
    extension_uninstall: ({ extensionId }) => {
      extensions.uninstall(String(extensionId));
      return extensions.list();
    },
    extension_setting_set: ({ extensionId, key, value }) => {
      extensions.setSetting(String(extensionId), String(key), value as SettingValue);
      return extensions.list();
    },
    extension_clear_data: ({ extensionId }) => {
      extensions.clearData(String(extensionId));
      return extensions.list();
    },
    extension_repos: () => extensions.repos(),
    extension_suggested_repos: () => extensions.suggested(),
    extension_repo_add: ({ url }) => extensions.addRepo(String(url)),
    extension_repo_remove: ({ id }) => extensions.removeRepo(String(id)),
    extension_catalog: ({ refresh }) => extensions.catalog(refresh === true),
    extension_install: async ({ repoId, extensionId }) => {
      await extensions.install(String(repoId), String(extensionId));
      extensions.reload(String(extensionId));
      await extensions.start();
      return extensions.list();
    },
    extension_installs_enqueue: ({ entries }) =>
      extensions.enqueue(entries as ExtensionInstallRequest[]),
    extension_installs_status: () => extensions.installStatus(),
    extension_installs_dismiss: () => extensions.dismiss(),
    extension_installs_cancel: ({ extensionId }) => extensions.cancel(String(extensionId)),
    extension_installs_cancel_all: () => extensions.cancel(null),
    extension_installs_retry: () => extensions.retry(),
    extension_repo_preview: ({ url }) => extensions.preview(String(url)),
    // Sources → Add (sources.ts): read by the page; a linked app in use answers these itself.
    sources_detect: ({ address }) => sources.detect(String(address)),
    sources_add: ({ address }) => sources.add(String(address)),
    sources_queue_status: () => sources.status(),
    sources_queue_add: ({ text }) => sources.enqueue(String(text)),
    sources_queue_cancel: ({ id }) => sources.cancel((id as number | null) ?? null),
    sources_queue_retry: () => sources.retry(),
    sources_queue_dismiss: ({ id }) => sources.dismiss((id as number | null) ?? null),
    sources_queue_signed_in: () => sources.status(),
    sources_queue_local_address: () => null,
    extension_catalog_refresh_repo: async ({ repoId }) => {
      const repo = extensions.repos().find((candidate) => candidate.id === repoId);
      if (repo) await extensions.catalog(true, [repo]);
      return extensions.catalog(false);
    },
    extension_open_website: ({ id }) => {
      const website = extensions.list().find((extension) => extension.id === id)?.website;
      if (!website) fail('This source has no website.');
      window.open(String(website), '_blank', 'noopener');
      return null;
    },
    online_search: async ({ query, filtered }) => {
      const trimmed = String(query).trim();
      // Each source's answer shows as it comes (`SearchProgressEvent`), as in the apps.
      const providers = trimmed
        ? await extensions.searchMusic(trimmed, (result, total) =>
            context.emit('searchProgressEvent', {
              query: trimmed,
              total,
              part: { kind: 'songs', unfiltered: filtered === false, result },
            }),
          )
        : [];
      // The best of each source first: one with a stream of its own leads.
      const top = providers
        .flatMap((result) => result.tracks.slice(0, 2))
        .sort((a, b) => Number(b.source !== null) - Number(a.source !== null))
        .slice(0, 5);
      const library = trimmed
        ? files
            .tracks()
            .filter((track) =>
              [track.title, track.artist, track.album].some((text) =>
                text.toLowerCase().includes(trimmed.toLowerCase()),
              ),
            )
            .slice(0, 50)
        : [];
      return { library, top, providers };
    },
    // ---- Podcasts and audiobooks ----
    podcast_search: ({ query }) => podcasts.directory(String(query ?? '')),
    podcast_top: () => podcasts.directory(null),
    podcast_open_feed: ({ feedUrl }) => podcasts.openFeed(String(feedUrl)),
    podcast_get: ({ id, refresh }) => podcasts.podcast(String(id), refresh === true),
    podcast_set_subscribed: ({ id, subscribed }) => {
      podcasts.setSubscribed(String(id), subscribed === true);
      return null;
    },
    podcast_set_subscribed_many: ({ ids, subscribed }) =>
      podcasts.setSubscribedMany(ids as string[], subscribed === true),
    podcast_subscriptions: () => podcasts.subscriptions(),
    podcast_latest: ({ limit }) => podcasts.latest(Number(limit) || 50),
    podcast_refresh_all: () => podcasts.refreshAll(),
    podcast_play: ({ episodeId }) => {
      podcasts.play(String(episodeId));
      return null;
    },
    podcast_queue: ({ episodeId, next }) => {
      podcasts.queue(String(episodeId), next === true);
      return null;
    },
    podcast_queue_picks: ({ picks, next }) =>
      podcasts.queuePicks(picks as PodcastPicks, next === true),
    podcast_set_played: ({ episodeId, played }) => {
      podcasts.setPlayed(String(episodeId), played === true);
      return null;
    },
    podcast_set_all_played: ({ id, played }) => {
      podcasts.setAllPlayed(String(id), played === true);
      return null;
    },
    podcast_set_earlier_played: ({ episodeId }) => podcasts.setEarlierPlayed(String(episodeId)),
    podcast_set_played_picks: ({ picks, played }) =>
      podcasts.setPlayedPicks(picks as PodcastPicks, played === true),
    podcast_forget_position: ({ episodeId }) => {
      podcasts.forgetPosition(String(episodeId));
      return null;
    },
    podcast_set_episode_order: ({ id, order }) => {
      podcasts.setOrder(String(id), order as EpisodeOrder | null);
      return null;
    },
    podcast_set_speed: ({ id, speed }) => {
      podcasts.setSpeed(String(id), typeof speed === 'number' ? speed : null);
      return null;
    },
    podcast_continue_listening: ({ limit }) => podcasts.continueListening(Number(limit) || 20),
    podcast_open_page: ({ url }) => {
      const address = String(url);
      if (/^https?:\/\//i.test(address)) window.open(address, '_blank', 'noopener');
      return null;
    },
    spoken_options: ({ id }) => podcasts.options(String(id)),
    spoken_set_options: ({ id, options }) => {
      podcasts.setOptions(String(id), options as SpokenOptions);
      return null;
    },
    spoken_play_from: ({ episodeId, positionMs }) => {
      podcasts.play(String(episodeId), Number(positionMs));
      return null;
    },
    spoken_item: ({ source }) => {
      // The command bridge may have cloned the source. Prefer the playing queue entry.
      const current = playback.core.currentItem()?.source;
      const asked = source as MediaSource;
      return podcasts.spokenItem(
        current?.kind === 'url' && asked.kind === 'url' && current.url === asked.url
          ? current
          : asked,
      );
    },
    audiobooks: () => podcasts.audiobooks(),
    audiobook: ({ id }) => podcasts.audiobook(String(id)),
    audiobook_open: ({ feedUrl }) => podcasts.openBook(String(feedUrl)),
    audiobook_play: ({ id, chapterId }) => {
      podcasts.playBook(String(id), (chapterId as string | null) ?? null);
      return null;
    },
    audiobook_directory: ({ list, query, page }) =>
      podcasts.bookDirectory(String(list ?? 'popular'), String(query ?? ''), Number(page) || 1),

    radio_stations: ({ request }) => radio.stations(request as RadioRequest),
    radio_facets: ({ kind, query }) => radio.facets(kind as RadioFacetKind, String(query ?? '')),
    radio_play: ({ stations, startIndex }) => {
      radio.play(stations as RadioStation[], Number(startIndex) || 0);
      return null;
    },
    music_charts: ({ region }) => charts.charts((region as string | null) ?? null),
    music_chart: ({ providerId, chartId, region }) =>
      charts.chart(String(providerId), String(chartId), (region as string | null) ?? null),

    // ---- Comics, books and videos from sources ----
    manga_sources: () => catalog.sources('manga'),
    novel_sources: () => catalog.sources('novel'),
    video_sources: () => catalog.sources('video'),
    manga_browse: ({ sourceId, mode, query, page }) =>
      catalog.browse(
        'manga',
        String(sourceId),
        mode as MangaBrowseMode,
        query as string | null,
        Number(page) || 1,
      ),
    novel_browse: ({ sourceId, mode, query, page }) =>
      catalog.browse(
        'novel',
        String(sourceId),
        mode as MangaBrowseMode,
        query as string | null,
        Number(page) || 1,
      ),
    video_browse: ({ sourceId, mode, query, page }) =>
      catalog.browse(
        'video',
        String(sourceId),
        mode as MangaBrowseMode,
        query as string | null,
        Number(page) || 1,
      ),
    catalog_search: ({ medium, sourceId, query, page, filters }) =>
      catalog.search(
        mediumOf(medium),
        String(sourceId),
        String(query ?? ''),
        Number(page) || 1,
        (filters as Record<string, FilterValue> | null) ?? {},
      ),
    catalog_filters: ({ sourceId }) => catalog.filters(String(sourceId)),
    catalog_global_search: ({ medium, query, sources }) =>
      catalog.globalSearch(
        mediumOf(medium),
        String(query ?? ''),
        (sources as string[] | null) ?? [],
      ),
    catalog_open_page: async ({ sourceId, url }) => {
      const address =
        (url as string | null) ??
        extensions.list().find((extension) => String(sourceId).startsWith(`${extension.id}/`))
          ?.website ??
        null;
      if (!address) fail('This source has no website.');
      window.open(String(address), '_blank', 'noopener');
      return null;
    },
    manga_title: ({ sourceId, mangaId, refresh }) =>
      catalog.mangaTitle('manga', String(sourceId), String(mangaId), refresh === true),
    novel_title: ({ sourceId, novelId, refresh }) =>
      catalog.mangaTitle('novel', String(sourceId), String(novelId), refresh === true),
    video_title: ({ sourceId, remoteId, refresh }) =>
      catalog.videoTitle(String(sourceId), String(remoteId), refresh === true),
    manga_chapters: ({ titleId }) => catalog.chapters(String(titleId)),
    manga_chapter: ({ titleId, chapterId }) =>
      catalog.chapterPages(String(titleId), String(chapterId)),
    novel_chapter: ({ titleId, chapterId }) =>
      catalog.novelChapter(String(titleId), String(chapterId)),
    manga_set_reader_mode: ({ titleId, mode }) => {
      catalog.setReaderMode(String(titleId), (mode as ReaderMode | null) ?? null);
      return null;
    },
    manga_set_progress: ({ chapterId, page, total }) => {
      catalog.setProgress(String(chapterId), Number(page), Number(total));
      return null;
    },
    novel_set_progress: ({ chapterId, offset, total }) => {
      catalog.setProgress(String(chapterId), Number(offset), Number(total));
      return null;
    },
    manga_set_read: ({ chapterId, read }) => {
      catalog.setRead([String(chapterId)], read === true);
      return null;
    },
    novel_set_read: ({ chapterId, read }) => {
      catalog.setRead([String(chapterId)], read === true);
      return null;
    },
    library_set_chapters_read: ({ chapterIds, read }) => {
      catalog.setRead(chapterIds as string[], read === true);
      return null;
    },
    library_mark_read: ({ titleIds, read }) => {
      catalog.markTitlesRead(titleIds as string[], read === true);
      return null;
    },
    library_mark_previous_read: ({ chapterId }) => {
      catalog.markPreviousRead(String(chapterId));
      return null;
    },
    manga_set_in_library: ({ titleId, inLibrary }) => {
      catalog.setInLibrary(String(titleId), inLibrary === true);
      return null;
    },
    novel_set_in_library: ({ titleId, inLibrary }) => {
      catalog.setInLibrary(String(titleId), inLibrary === true);
      return null;
    },
    video_set_in_library: ({ titleId, inLibrary }) => {
      catalog.setInLibrary(String(titleId), inLibrary === true);
      return null;
    },
    manga_library: () => catalog.library('manga'),
    novel_library: () => catalog.library('novel'),
    video_library: () => catalog.library('video'),
    library_title_marks: ({ titleId }) => catalog.marks(String(titleId)),
    library_set_list: ({ titleIds, list }) => {
      catalog.setMark(titleIds as string[], { list: (list as LibraryList | null) ?? null });
      return null;
    },
    library_set_favorite: ({ titleIds, favorite }) => {
      catalog.setMark(titleIds as string[], { favorite: favorite === true });
      return null;
    },
    library_set_pinned: ({ titleIds, pinned }) => {
      catalog.setMark(titleIds as string[], { pinned: pinned === true });
      return null;
    },
    library_remove: ({ titleIds }) => {
      catalog.remove(titleIds as string[]);
      return null;
    },
    library_continue: ({ titleId }) => catalog.continueChapter(String(titleId)),
    manga_update_status: () => catalog.updateStatus(),
    manga_update_library: () => catalog.updateLibrary(),
    app_open_page: ({ url }) => {
      const address = String(url);
      if (!/^https?:\/\//i.test(address)) fail('Only web pages open from here.');
      window.open(address, '_blank', 'noopener');
      return null;
    },
    video_servers: ({ sourceId, episodeId }) =>
      catalog.servers(String(sourceId), String(episodeId)),
    video_links: ({ sourceId, serverId }) => catalog.links(String(sourceId), String(serverId)),
    video_source_play: ({ request }) => {
      catalog.play(request as VideoSourcePlay);
      return null;
    },
    video_source_watch: async ({ titleId, episodeId }) => {
      await catalog.watch(String(titleId), (episodeId as string | null) ?? null);
      return null;
    },
    video_set_episode_watched: ({ titleId, episodeId, watched }) => {
      catalog.setWatched(String(titleId), String(episodeId), watched === true);
      return null;
    },
    video_continue_watching: () => catalog.continueWatching(),
    video_history: () => catalog.continueWatching(true),
    video_resume: async ({ key }) => {
      await catalog.resume(String(key), false);
      return null;
    },
    video_play_from_start: async ({ key }) => {
      await catalog.resume(String(key), true);
      return null;
    },
    video_remove: ({ key }) => {
      catalog.forgetProgress([String(key)]);
      return null;
    },
    video_remove_many: ({ keys }) => catalog.forgetProgress(keys as string[]),
    video_mark_watched: ({ key }) => {
      catalog.setRead([String(key)], true);
      return null;
    },
    video_player_report: ({ report }) => {
      catalog.report(String(report));
      return null;
    },
  };

  const local = async (command: string, args: Record<string, unknown>) => {
    const handler = handlers[command];
    if (!handler) {
      if (options.debug) console.debug('[raygun web] no web implementation:', command);
      // What fell back, for checking the web build's screens (docs/WEB.md, the audit).
      (globalThis as { __RAYGUN_WEB_FALLBACKS__?: string[] }).__RAYGUN_WEB_FALLBACKS__?.push(
        command,
      );
      return fallbackAnswer(options.answers, command);
    }
    return handler(args);
  };

  const spokenPlayback = new Set([
    'podcast_play',
    'podcast_queue',
    'podcast_queue_picks',
    'audiobook_play',
    'spoken_play_from',
  ]);
  const invoke = async (command: string, args: Record<string, unknown>) => {
    if (command.startsWith('web_local_')) return local(command, args);
    if (spokenPlayback.has(command)) {
      const { connected, available } = remoteState();
      if ((connected || available) && !podcasts.isLocal(args)) {
        return spokenLinks.play(
          command,
          args,
          (items, ms) => playback.replace(items, 0, false, ms),
          (items, next) => (next ? playback.enqueueNext(items) : playback.enqueue(items, false)),
        );
      }
      return local(command, args);
    }
    const remote = remoteHandler?.(command, args, () => local(command, args));
    if (!remote) return local(command, args);
    const result = await remote;
    if (command === 'podcast_set_speed' || command === 'spoken_set_options') {
      spokenLinks.update(
        playback.core.queue().items.map((item) => item.source),
        String(args.id),
        command === 'spoken_set_options'
          ? { options: args.options as SpokenOptions }
          : { speed: typeof args.speed === 'number' ? args.speed : null },
      );
      podcasts.applySpeed();
    }
    return result;
  };

  /**
   * Keeps linked devices in sync while the page is open and shown: soon after a change here, and
   * every few minutes anyway (device_link.rs does the same in the apps).
   */
  const autoSync = () => {
    let seen = -1;
    let lastRound = 0;
    setInterval(() => {
      if (!visible() || sync.peers().length === 0) return;
      const latest = new SyncedRows(context).latestSeq();
      const now = context.now();
      if (latest === seen && now - lastRound < SYNC_EVERY_MS) return;
      seen = latest;
      lastRound = now;
      void sync.syncAll().then(() => {
        seen = new SyncedRows(context).latestSeq();
      });
    }, WATCH_EVERY_MS);
  };

  return {
    invoke,
    context,
    settings,
    collections,
    playback,
    sync,
    start: () => {
      playback.start();
      subscribeRemote(spokenLinks.flush);
      podcasts.tidy();
      autoSync();
      void extensions.start().then(() => extensions.installStarters());
    },
    flush: () => store.flush(),
  };
};
