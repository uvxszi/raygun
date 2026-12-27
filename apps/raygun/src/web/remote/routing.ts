// Which commands a linked app answers for the page. The page keeps its own library, settings,
// history, player and links (synced with the apps anyway); everything else (sources, catalogues,
// searches, downloads on the app) goes to the app while one is in use. Commands the app runs only
// for itself answer `denied` and the page answers them (backend.ts remembers which).

const KEEP_PREFIXES = [
  'local_folder',
  'local_files_',
  'web_local_',
  'settings_',
  'sync_',
  'connect_',
  'devices_',
  'device_',
  'network_',
  'playback_',
  'favorite',
  'playlist',
  'collection',
  'history_',
  'recent_contexts',
  'quick_access_',
  'hidden_',
  'incognito_',
  'plugin:',
];

const KEEP = new Set([
  'radio_play',
  'podcast_play',
  'podcast_queue',
  'podcast_queue_picks',
  'audiobook_play',
  'spoken_item',
  'spoken_play_from',
  'app_info',
  'storage_info',
  'youtube_embed_url',
  'fonts_list',
]);

export const goesToApp = (command: string) =>
  !KEEP.has(command) && !KEEP_PREFIXES.some((prefix) => command.startsWith(prefix));

/** A lost reply doesn't mean a command failed. Only replay lookups that make sense
 * independently in the browser, without IDs from the linked app's library. */
const BROWSER_LOOKUPS = new Set([
  'extensions_list',
  'extension_catalog',
  'online_search',
  'catalog_search',
  'catalog_global_search',
  'catalog_filters',
  'manga_sources',
  'novel_sources',
  'video_sources',
  'manga_browse',
  'novel_browse',
  'video_browse',
  'music_chart',
  'music_charts',
  'radio_stations',
  'radio_facets',
  'podcast_search',
  'podcast_top',
  'audiobook_directory',
]);

export const canRepeatInBrowser = (command: string) => BROWSER_LOOKUPS.has(command);
