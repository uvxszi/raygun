// ESO's Music Archive (eso.org/public/products/music/): the one music ESO releases under Creative
// Commons Attribution 4.0 (eso.org/public/outreach/copyright: "An exception for this is the Music
// Archive"), credited to its artists. A track whose page names another licence is left out:
// Stellardrone's 66 say "Creative Commons Attribution Non Commercial No Derivatives".
//
// The archive has no API and names a track's artist only on its own page, so the 461 pages were
// read once into `musicSnapshot.json` (`tools/music-snapshot.mjs`). The source starts from it and,
// once a week, reads the archive's lists (five "view all" pages of 100) for tracks added or taken
// away since; only an added track's page is read, a few at a time, and kept in storage.
import { defineProvider, fetchText, registerProvider } from '@raygun/sdk';
import type { Album, Artist, Chart, Track } from '@raygun/sdk';

import { totalOf, trackOf, trackPage, viewAllTracks } from './musicPages';
import type { ListedTrack, MusicTrack } from './musicPages';
import snapshot from './musicSnapshot.json';

/** id, title, artist, album, seconds, release day, file (`aac`, `mp3`, `wav` or a path). */
export type SnapshotRow = [
  string,
  string,
  string,
  string | null,
  number | null,
  string | null,
  string,
];

const SNAPSHOT = snapshot.tracks as SnapshotRow[];
const SNAPSHOT_DAY: string = snapshot.day;
const SNAPSHOT_REFUSED: string[] = snapshot.refused;

const BASE = 'https://www.eso.org';
const AGENT = 'Raygun/1.0 ( https://github.com/uvxszi/raygun )';
const ARCHIVE = 'ESO Music Archive';
const LICENCE = 'CC BY 4.0';
const DAY_MS = 24 * 60 * 60 * 1000;
/** How often the archive's lists are read again. */
const REFRESH_MS = 7 * DAY_MS;
/** After a failed read, the next try waits this long. */
const RETRY_MS = DAY_MS;
/** New tracks' pages read in one call at most, and at once. */
const PAGES_PER_CALL = 12;
const PAGES_AT_ONCE = 4;
/** "View all" pages read at most (100 tracks each). */
const MOST_LIST_PAGES = 20;
/** Bump when what's kept changes. */
const STORE = 'music.v1';

type Stored = {
  /** When the lists were last read through (Unix ms). */
  checkedAt: number;
  /** When a read last failed. */
  failedAt: number;
  /** Tracks the archive added since the snapshot, as their pages give them. */
  added: MusicTrack[];
  /** Tracks the archive's lists no longer show. */
  gone: string[];
  /** Added tracks whose page names another licence. */
  refused: string[];
  /** Added tracks whose page is still to be read, as the list shows them. */
  pending: ListedTrack[];
};

const fromRow = ([id, title, artist, album, seconds, released, file]: SnapshotRow): MusicTrack => ({
  id,
  title,
  artist,
  album,
  durationMs: seconds === null ? null : seconds * 1000,
  released,
  file: file.startsWith('/') ? file : `/public/archives/music/${file}/${id}.${file}`,
});

const emptyStore = (): Stored => ({
  checkedAt: Date.parse(`${SNAPSHOT_DAY}T00:00:00Z`) || 0,
  failedAt: 0,
  added: [],
  gone: [],
  refused: [],
  pending: [],
});

let stored: Stored | null = null;
const store = (): Stored => {
  if (!stored) {
    let saved: Partial<Stored> | null = null;
    try {
      saved = raygun.storage.get<Partial<Stored>>(STORE);
    } catch {
      // Without a store, what's read is kept this run.
    }
    stored = { ...emptyStore(), ...(saved && typeof saved === 'object' ? saved : {}) };
  }
  return stored;
};
const save = () => {
  try {
    raygun.storage.set(STORE, store());
  } catch {
    // A full store keeps it for this run.
  }
};

let tracks: Map<string, MusicTrack> | null = null;

/** Every track offered: the snapshot and what was added since, less what's gone. */
const offered = (): Map<string, MusicTrack> => {
  if (!tracks) {
    const kept = store();
    const gone = new Set(kept.gone);
    tracks = new Map();
    for (const row of SNAPSHOT) {
      if (!gone.has(row[0])) tracks.set(row[0], fromRow(row));
    }
    for (const track of kept.added) {
      if (!gone.has(track.id)) tracks.set(track.id, track);
    }
  }
  return tracks;
};

const fetchPage = (path: string) =>
  fetchText(`${BASE}${path}`, { headers: { 'User-Agent': AGENT, Accept: 'text/html' } });

/** Every track the archive lists, or null when the lists couldn't be read through. */
const listAll = async (): Promise<ListedTrack[] | null> => {
  const first = await fetchPage('/public/products/music/viewall/');
  const listed = viewAllTracks(first);
  const total = totalOf(first);
  if (listed.length === 0 || total === null) return null;
  const pages = Math.min(MOST_LIST_PAGES, Math.ceil(total / listed.length));
  const rest = await Promise.all(
    Array.from({ length: pages - 1 }, (_, index) =>
      fetchPage(`/public/products/music/viewall/list/${index + 2}/`).then(viewAllTracks),
    ),
  );
  const all = new Map<string, ListedTrack>();
  for (const track of [listed, ...rest].flat()) all.set(track.id, track);
  return all.size >= total ? [...all.values()] : null;
};

/** Reads the pages of tracks added since, a few per call. */
const readPending = async (kept: Stored) => {
  const batch = kept.pending.slice(0, PAGES_PER_CALL);
  for (let at = 0; at < batch.length; at += PAGES_AT_ONCE) {
    const part = batch.slice(at, at + PAGES_AT_ONCE);
    const read = await Promise.allSettled(
      part.map(async ({ id }) => trackPage(await fetchPage(`/public/products/music/${id}/`), id)),
    );
    read.forEach((answer, index) => {
      const { id } = part[index]!;
      if (answer.status === 'rejected') {
        raygun.log.warn(`ESO music page ${id} not read:`, String(answer.reason));
        return;
      }
      kept.pending = kept.pending.filter((track) => track.id !== id);
      const track = answer.value && trackOf(answer.value);
      if (track) kept.added = [...kept.added.filter((each) => each.id !== id), track];
      else kept.refused = [...new Set([...kept.refused, id])];
    });
  }
};

let refreshing: Promise<void> | null = null;

/** Reads the archive's lists again once a week, and pages of tracks added since. */
const refresh = async () => {
  const kept = store();
  const now = Date.now();
  if (now - kept.checkedAt >= REFRESH_MS && now - kept.failedAt >= RETRY_MS) {
    try {
      const listed = await listAll();
      if (!listed) throw new Error("the archive's lists couldn't be read through");
      const ids = new Set(listed.map((track) => track.id));
      const known = new Set([
        ...SNAPSHOT.map((row) => row[0]),
        ...SNAPSHOT_REFUSED,
        ...kept.added.map((track) => track.id),
        ...kept.refused,
      ]);
      kept.gone = [...known].filter((id) => !ids.has(id));
      kept.added = kept.added.filter((track) => ids.has(track.id));
      kept.pending = listed.filter((track) => !known.has(track.id));
      kept.checkedAt = now;
    } catch (error) {
      kept.failedAt = now;
      raygun.log.warn("ESO's Music Archive not read again:", String(error));
    }
  }
  if (kept.pending.length > 0) await readPending(kept);
  save();
  tracks = null;
};

/** The tracks offered, after a weekly look at what the archive added. */
const catalogue = async (): Promise<MusicTrack[]> => {
  const kept = store();
  const due =
    kept.pending.length > 0 ||
    (Date.now() - kept.checkedAt >= REFRESH_MS && Date.now() - kept.failedAt >= RETRY_MS);
  if (due) {
    refreshing ??= refresh().finally(() => {
      refreshing = null;
    });
    await refreshing;
  }
  return [...offered().values()];
};

// ---- Words and order ----

/** Lowercase words of letters and digits, single-spaced. */
const simple = (text: string | null | undefined) =>
  (text ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const wordsOf = (text: string | null | undefined) => simple(text).split(' ').filter(Boolean);

const atMost = (limit: number, fallback: number) => Math.max(1, Math.min(limit || fallback, 500));

/** Newest on the archive first; then by title. */
const newestFirst = (a: MusicTrack, b: MusicTrack) =>
  (b.released ?? '').localeCompare(a.released ?? '') || a.title.localeCompare(b.title);

/**
 * The tracks with artists taking turns, so a row isn't one artist's 77 tracks in a row: each
 * artist's newest first, the artists in order of their newest.
 */
const takingTurns = (list: MusicTrack[]): MusicTrack[] => {
  const byArtist = new Map<string, MusicTrack[]>();
  for (const track of [...list].sort(newestFirst)) {
    const key = simple(track.artist);
    byArtist.set(key, [...(byArtist.get(key) ?? []), track]);
  }
  const queues = [...byArtist.values()];
  const turns: MusicTrack[] = [];
  for (let round = 0; turns.length < list.length; round += 1) {
    for (const queue of queues) {
      const track = queue[round];
      if (track) turns.push(track);
    }
  }
  return turns;
};

const albumName = (track: MusicTrack) => track.album ?? ARCHIVE;

const toTrack = (track: MusicTrack): Track => ({
  id: track.id,
  title: track.title,
  artist: track.artist,
  album: albumName(track),
  durationMs: track.durationMs,
  source: { kind: 'url', url: `${BASE}${track.file}`, headers: {} },
});

/** Tracks whose words hold every word asked for; matches in the title first. */
const searchTracks = (query: string, all: MusicTrack[]) => {
  const wanted = wordsOf(query);
  if (wanted.length === 0) return [];
  const scored: { track: MusicTrack; score: number }[] = [];
  for (const track of all) {
    const title = wordsOf(track.title);
    const about = [...title, ...wordsOf(track.artist), ...wordsOf(track.album)];
    if (!wanted.every((word) => about.some((part) => part.startsWith(word)))) continue;
    const inTitle = wanted.filter((word) => title.some((part) => part.startsWith(word))).length;
    const exact = simple(track.title) === simple(query) ? 100 : 0;
    const byArtist = simple(track.artist) === simple(query) ? 50 : 0;
    scored.push({ track, score: exact + byArtist + inTitle * 10 });
  }
  return scored
    .sort((a, b) => b.score - a.score || newestFirst(a.track, b.track))
    .map((entry) => entry.track);
};

// ---- Albums: the albums tracks name, and each artist's tracks ----

type Group = { id: string; album: Album; tracks: MusicTrack[] };

const ARCHIVE_ID = 'archive';
const groupYear = (list: MusicTrack[]) => {
  const years = list.map((track) => Number(track.released?.slice(0, 4))).filter(Boolean);
  return years.length > 0 ? Math.min(...years) : null;
};

/** The archive's groups: named albums (`album:<name>`), artists' tracks (`artist:<name>`), all. */
const groupsOf = (all: MusicTrack[]): Group[] => {
  const albums = new Map<string, MusicTrack[]>();
  const artists = new Map<string, MusicTrack[]>();
  for (const track of all) {
    if (track.album) albums.set(track.album, [...(albums.get(track.album) ?? []), track]);
    artists.set(track.artist, [...(artists.get(track.artist) ?? []), track]);
  }
  const groups: Group[] = [];
  for (const [name, list] of albums) {
    const names = new Set(list.map((track) => track.artist));
    const tracksOf = [...list].sort((a, b) => a.title.localeCompare(b.title));
    groups.push({
      id: `album:${name}`,
      tracks: tracksOf,
      album: {
        id: `album:${name}`,
        title: name,
        artist: names.size === 1 ? [...names][0]! : 'Various artists',
        year: groupYear(list),
        trackCount: list.length,
        kind: names.size === 1 ? 'album' : 'compilation',
      },
    });
  }
  for (const [name, list] of artists) {
    groups.push({
      id: `artist:${name}`,
      tracks: [...list].sort(newestFirst),
      album: {
        id: `artist:${name}`,
        title: `${name} in the ${ARCHIVE}`,
        artist: name,
        year: groupYear(list),
        trackCount: list.length,
        kind: 'compilation',
      },
    });
  }
  groups.push({
    id: ARCHIVE_ID,
    tracks: takingTurns(all),
    album: {
      id: ARCHIVE_ID,
      title: ARCHIVE,
      artist: 'Various artists',
      year: groupYear(all),
      trackCount: all.length,
      kind: 'compilation',
    },
  });
  return groups;
};

const metadata = defineProvider({
  kind: 'music.metadata',
  id: 'music',
  name: ARCHIVE,

  async search({ query, limit }) {
    const found = searchTracks(query, await catalogue());
    return { tracks: found.slice(0, atMost(limit, 20)).map(toTrack) };
  },

  async searchArtists({ query, limit }) {
    const wanted = wordsOf(query);
    if (wanted.length === 0) return { artists: [] };
    const names = new Map<string, string>();
    for (const track of await catalogue()) names.set(simple(track.artist), track.artist);
    const artists: Artist[] = [...names.values()]
      .filter((name) => {
        const words = wordsOf(name);
        return wanted.every((word) => words.some((part) => part.startsWith(word)));
      })
      .map((name) => ({ id: name, name }));
    return { artists: artists.slice(0, atMost(limit, 20)) };
  },

  async searchAlbums({ query, limit }) {
    const wanted = wordsOf(query);
    if (wanted.length === 0) return { albums: [] };
    const albums = groupsOf(await catalogue())
      .filter(({ album }) => {
        const words = wordsOf(`${album.title} ${album.artist ?? ''}`);
        return wanted.every((word) => words.some((part) => part.startsWith(word)));
      })
      .map(({ album }) => album);
    return { albums: albums.slice(0, atMost(limit, 20)) };
  },

  async album({ id }) {
    const group = groupsOf(await catalogue()).find((each) => each.id === id);
    if (!group) throw new Error(`The ${ARCHIVE} no longer has this album`);
    return { album: group.album, tracks: group.tracks.map(toTrack) };
  },

  async artistReleases({ query, limit }) {
    const wanted = simple(query);
    if (!wanted) return { releases: [] };
    const releases = groupsOf(await catalogue())
      .filter(
        ({ id, tracks: list }) =>
          id !== ARCHIVE_ID && list.some((track) => simple(track.artist) === wanted),
      )
      .map(({ album }) => album)
      .sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
    return { releases: releases.slice(0, atMost(limit, 50)) };
  },
});

// ---- Charts: the archive by date, and its sound for genres and moods ----

const CREDIT = `ESO and its artists, ${LICENCE}`;

/** Genres and moods the archive's ambient and electronic space music answers. */
const SOUNDS = new Set([
  'ambient',
  'electronic',
  'electronica',
  'space',
  'space music',
  'soundtrack',
  'score',
  'instrumental',
  'new age',
  'downtempo',
  'cinematic',
  'chill',
  'focus',
  'sleep',
  'calm',
  'relax',
  'study',
]);

const charts = defineProvider({
  kind: 'music.charts',
  id: 'charts',
  name: ARCHIVE,

  async charts() {
    const list: Chart[] = [
      {
        id: 'archive',
        name: ARCHIVE,
        description: `Space-inspired music, ${CREDIT}`,
        group: 'top',
      },
      {
        id: 'newest',
        name: `${ARCHIVE}: newest`,
        description: `Latest additions, ${CREDIT}`,
        group: 'new',
      },
    ];
    return { charts: list };
  },

  async chart({ id, limit }) {
    const all = await catalogue();
    const count = atMost(limit, 100);
    if (id === 'newest') return { tracks: [...all].sort(newestFirst).slice(0, count).map(toTrack) };
    if (id === 'archive') {
      return { tracks: takingTurns(all).slice(0, count).map(toTrack) };
    }
    throw new Error(`The ${ARCHIVE} has no such chart`);
  },

  async tagSongs({ tag, aliases, limit }) {
    const asked = [tag, ...aliases].map((name) => simple(name));
    if (!asked.some((name) => SOUNDS.has(name))) return { tracks: [] };
    const all = await catalogue();
    return {
      tracks: takingTurns(all).slice(0, atMost(limit, 30)).map(toTrack),
      name: `${tag} from the ${ARCHIVE}`,
    };
  },
});

// Streams for the archive's tracks found elsewhere (a saved or imported song by one of its artists).
const streams = defineProvider({
  kind: 'music.stream',
  id: 'stream',
  name: ARCHIVE,

  async candidates({ title, artist, limit }) {
    const wanted = simple(title.replace(/\([^)]*\)|\[[^\]]*\]/g, ' '));
    const by = simple(artist);
    if (!wanted || !by) return { candidates: [] };
    const found = (await catalogue()).filter(
      (track) =>
        simple(track.title.replace(/\([^)]*\)/g, ' ')) === wanted &&
        (simple(track.artist).includes(by) || by.includes(simple(track.artist))),
    );
    return {
      candidates: found.slice(0, Math.max(1, limit)).map((track) => ({
        id: track.id,
        title: track.title,
        artist: track.artist,
        durationMs: track.durationMs,
        quality: track.file.split('.').pop()!.toUpperCase(),
        source: { kind: 'url', url: `${BASE}${track.file}`, headers: {} },
      })),
    };
  },
});

export const registerMusic = () => {
  registerProvider(metadata);
  registerProvider(charts);
  registerProvider(streams);
};
