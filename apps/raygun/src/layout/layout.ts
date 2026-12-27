import type { LayoutItem, LayoutPrefs } from '@raygun/bindings';

/**
 * How the app's screens are arranged (M46.5): each list in the user's order, each entry shown or
 * hidden. Rust stores and checks it (`LayoutPrefs` in raygun-model); this side fills in what an
 * older stored row lacks, the same way, so the UI never sees a partial list.
 */
export type Layout = Required<LayoutPrefs>;
export type LayoutSurface = keyof Layout;

/** Matches `LAYOUT_*` in raygun-model: every entry in its default order, and whether it shows. */
export const LAYOUT_ENTRIES: Record<LayoutSurface, readonly (readonly [string, boolean])[]> = {
  tabs: [
    ['home', true],
    ['library', true],
    ['browse', true],
    ['more', true],
    ['watch', false],
    ['music', false],
    ['comics', false],
    ['books', false],
    ['podcasts', false],
    ['search', false],
    ['updates', false],
    ['downloads', false],
    ['settings', false],
  ],
  libraryMedia: [
    ['all', true],
    ['music', true],
    ['manga', true],
    ['novel', true],
    ['video', true],
    ['websites', true],
  ],
  audioViews: [
    ['all', true],
    ['podcasts', true],
    ['audiobooks', true],
    ['playlists', true],
    ['favorites', true],
    ['downloaded', true],
    ['albums', true],
    ['artists', true],
    ['tracks', true],
  ],
  homeSections: [
    ['getStarted', true],
    ['continueAll', true],
    ['continueWatching', true],
    ['continueReading', true],
    ['continueListening', true],
    ['madeForYou', true],
    ['quickAccess', true],
    ['topArtists', true],
    ['recentlyPlayed', true],
    ['newEpisodes', true],
    ['popularMusic', true],
    ['trendingMusic', true],
    ['newReleases', true],
    ['followedReleases', true],
    ['popularVideos', true],
    ['popularComics', true],
    ['popularBooks', true],
    ['popularAudiobooks', true],
    ['popularPodcasts', true],
    ['charts', true],
    ['viralMusic', true],
    ['genres', true],
    ['decades', true],
    ['undergroundMusic', true],
  ],
  browseTabs: [
    ['search', true],
    ['discover', true],
    ['sources', true],
    ['extensions', true],
  ],
  browseSections: [
    ['video', true],
    ['audio', true],
    ['manga', true],
    ['novel', true],
    ['websites', true],
  ],
  moreEntries: [
    ['updates', true],
    ['downloads', true],
    ['categories', true],
    ['sources', true],
    ['ai', true],
    ['devices', true],
    ['settings', true],
    ['about', true],
  ],
};

/** Entries that can't be hidden: More and Settings lead everywhere else; Browse keeps Search. */
export const LOCKED: Partial<Record<LayoutSurface, string[]>> = {
  tabs: ['more'],
  moreEntries: ['settings'],
  browseTabs: ['search'],
};

export const LAYOUT_SURFACES = Object.keys(LAYOUT_ENTRIES) as LayoutSurface[];

export const isLayoutSurface = (value: unknown): value is LayoutSurface =>
  typeof value === 'string' && value in LAYOUT_ENTRIES;

/**
 * Matches `LAYOUT_RENAMED` in raygun-model: entries saved under an id they've since lost, with
 * the id they have now, so a stored layout keeps their place and whether they show.
 */
export const LAYOUT_RENAMED: ReadonlyMap<string, string> = new Map([['yourMusic', 'quickAccess']]);

/**
 * `saved` in its order with only known ids (renamed ones under their new id), then the missing
 * defaults after their neighbour.
 */
const arrange = (
  saved: LayoutItem[] | undefined,
  defaults: readonly (readonly [string, boolean])[],
): LayoutItem[] => {
  const items: LayoutItem[] = [];
  for (const item of saved ?? []) {
    const id = LAYOUT_RENAMED.get(item.id) ?? item.id;
    const known = defaults.some(([option]) => option === id);
    if (known && !items.some((other) => other.id === id)) items.push({ ...item, id });
  }
  defaults.forEach(([id, visible], index) => {
    if (items.some((item) => item.id === id)) return;
    let at = 0;
    for (let before = index - 1; before >= 0; before -= 1) {
      const position = items.findIndex((item) => item.id === defaults[before]![0]);
      if (position >= 0) {
        at = position + 1;
        break;
      }
    }
    items.splice(at, 0, { id, visible });
  });
  return items;
};

/** Every list whole, in the user's order where they set one. */
export const withLayout = (layout: LayoutPrefs | undefined): Layout =>
  Object.fromEntries(
    LAYOUT_SURFACES.map((surface) => [
      surface,
      arrange(layout?.[surface], LAYOUT_ENTRIES[surface]),
    ]),
  ) as Layout;

export const LAYOUT_DEFAULTS: Layout = withLayout(undefined);
