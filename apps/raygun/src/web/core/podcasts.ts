// Podcasts and audiobooks in the browser (docs/WEB.md), as raygun-app-music's `PodcastService`
// answers them: `podcast.directory` and `audiobook.directory` sources find shows and books, and
// the page reads each feed itself (`feed.ts`); a feed whose site doesn't let web pages read it
// says so. Books whose sources list their chapters (`audiobook:<provider>#<id>`) are asked for
// them; a book kept in the Internet Archive is read from its item there when its own feed can't
// be (LibriVox's feeds refuse web pages, the Archive answers them). Shows, episodes and where
// listening stopped are kept in the `podcasts` table (device-local here).
import type {
  AudiobookPage,
  AudiobookResult,
  AudiobookSummary,
  AudiobookView,
  BookResume,
  EpisodeFilter,
  EpisodeOrder,
  ListeningItem,
  MediaSource,
  PlaybackState,
  PodcastEpisode,
  PodcastPicks,
  PodcastSearchResult,
  PodcastSummary,
  PodcastView,
  QueueItem,
  QueueItemInput,
  SpokenOptions,
} from '@raygun/bindings';

import { bookmarks } from '../../podcasts/bookmarks';
import type { Origin, SpokenLinks } from './spokenLinks';
import type { ExtensionsService } from '../extensions/service';
import { bookName, chapterTitle, simple } from './bookTitles';
import type { BookName } from './bookTitles';
import { stableId } from './catalog';
import { fail } from './context';
import type { CoreContext } from './context';
import { cleanText, parseFeed, plainLine } from './feed';
import type { FeedEpisode, FeedShow } from './feed';

export const PODCAST_DIRECTORY = 'podcast.directory';
export const AUDIOBOOK_DIRECTORY = 'audiobook.directory';

type Kind = 'podcast' | 'audiobook';

export type StoredEpisode = FeedEpisode & {
  unlisted?: boolean;
  id: string;
  positionMs: number;
  playedAt: number | null;
  listenedAt: number | null;
};

export type StoredShow = FeedShow & {
  id: string;
  feedUrl: string;
  kind: Kind;
  subscribedAt: number | null;
  refreshedAt: number;
  openedAt: number;
  order: EpisodeOrder | null;
  speed: number | null;
  /** The Internet Archive item the book is read from when its feed can't be. */
  archiveItem: string | null;
  /** Newest first for podcasts; a book's chapters in order. */
  episodes: StoredEpisode[];
};

/** What a directory said about a book, kept for opening it. */
type BookHint = { provider: string; id: string | null; artworkUrl: string | null };

const SEARCH_LIMIT = 30;
const FRESH_MS = 60 * 60_000;
const SAVE_EVERY_MS = 10_000;
const PLAYED_SHARE = 0.95;
const MAX_CONTINUE = 40;
/** What was taken out of Continue, with when, and how long that's remembered. */
const CONTINUE_HIDDEN = 'home.continueHidden';
const CONTINUE_HIDDEN_MS = 365 * 24 * 60 * 60 * 1000;
/** After the first source answers a book list, the others get this long (less once there are books). */
const GRACE_MS = 3_000;
const EMPTY_GRACE_MS = 6_000;
const PAGE_KEEP_MS = 10 * 60_000;
/** Shows opened but never kept go after this long without being opened again. */
const FORGET_UNKEPT_MS = 30 * 24 * 60 * 60_000;
const LISTED = 'audiobook:';
const NEEDS_SETUP = /^\[raygun:needs-setup\]/;
const ARCHIVE_IMAGE = /^https:\/\/archive\.org\/services\/img\/([^/?#]+)/;
/** Audio files of an Archive item, the format LibriVox reads at first. */
const ARCHIVE_FORMATS = ['64Kbps MP3', 'VBR MP3', '128Kbps MP3', 'MP3', 'Ogg Vorbis'];

export const NEEDS_APP_FEED = (host: string, what: 'podcast' | 'book') =>
  `${host} doesn't let web pages read this ${what === 'book' ? "book's chapter list" : "podcast's feed"}, so it opens only in the Raygun app. Link one in Devices to ${what === 'book' ? 'listen' : 'listen to it'} through it.`;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

const httpUrl = (value: unknown): string | null => {
  const found = text(value);
  return found && /^https?:\/\//i.test(found) ? found : null;
};

export const showIdOf = (feedUrl: string) => stableId('p', feedUrl);
const episodeIdOf = (showId: string, guid: string) => stableId('e', `${showId}\u0000${guid}`);

const listedKey = (provider: string, id: string) => `${LISTED}${provider}#${id}`;

const parseListedKey = (key: string): [string, string] | null => {
  if (!key.startsWith(LISTED)) return null;
  const rest = key.slice(LISTED.length);
  const hash = rest.indexOf('#');
  if (hash <= 0 || hash === rest.length - 1) return null;
  return [rest.slice(0, hash), rest.slice(hash + 1)];
};

const defaultOrder = (book: boolean): EpisodeOrder =>
  book
    ? { sort: 'number', descending: false, filters: [] }
    : { sort: 'date', descending: true, filters: [] };

// A saved filter from a previous session must never hide the whole browser library.
const webOrder = (order: EpisodeOrder | null, book: boolean): EpisodeOrder =>
  order
    ? { ...order, filters: order.filters.filter((filter) => filter !== 'downloaded') }
    : defaultOrder(book);

const sameOrder = (a: EpisodeOrder, b: EpisodeOrder) =>
  a.sort === b.sort &&
  a.descending === b.descending &&
  a.filters.length === b.filters.length &&
  a.filters.every((filter) => b.filters.includes(filter));

/** Titles compared as people read them: case aside, "Chapter 2" before "Chapter 10". */
const natural = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

const passes = (episode: PodcastEpisode, filter: EpisodeFilter) => {
  switch (filter) {
    case 'unplayed':
      return !episode.played;
    case 'started':
      return !episode.played && (episode.positionMs ?? 0) > 0;
    case 'downloaded':
      return false;
  }
};

const progressRank = (episode: PodcastEpisode) =>
  !episode.played && (episode.positionMs ?? 0) > 0 ? 0 : episode.played ? 2 : 1;

/** Episodes (as stored) the way `order` lists them (raygun-app-music `podcasts/order.rs`). */
export const arrange = (episodes: PodcastEpisode[], order: EpisodeOrder): PodcastEpisode[] => {
  const flip = (value: number) => (order.descending ? -value : value);
  const missingLast = (a: number | null, b: number | null) => {
    if (a !== null && b !== null) return flip(a - b);
    if (a !== null) return -1;
    if (b !== null) return 1;
    return 0;
  };
  return episodes
    .map((episode, index) => ({ episode, index }))
    .filter(({ episode }) => order.filters.every((filter) => passes(episode, filter)))
    .sort((a, b) => {
      let byKey = 0;
      switch (order.sort) {
        case 'date':
          byKey = missingLast(a.episode.publishedAt, b.episode.publishedAt);
          break;
        case 'number':
          byKey = missingLast(a.episode.number, b.episode.number);
          break;
        case 'duration':
          byKey = missingLast(a.episode.durationMs, b.episode.durationMs);
          break;
        case 'title':
          byKey = flip(natural(a.episode.title, b.episode.title));
          break;
        case 'unplayed':
          byKey = progressRank(a.episode) - progressRank(b.episode);
          break;
      }
      return byKey || a.index - b.index;
    })
    .map(({ episode }) => episode);
};

/** Where an episode resumes: where listening stopped, or its start once played (or nearly). */
const resumeMs = (episode: StoredEpisode) => {
  const duration = episode.durationMs ?? 0;
  return episode.playedAt !== null ||
    (duration > 0 && episode.positionMs >= duration * PLAYED_SHARE)
    ? 0
    : episode.positionMs;
};

/** The chapter a book goes on from: the one being listened, else the one after the last finished. */
export const resumePoint = (chapters: StoredEpisode[]): number | null => {
  const latest = (row: StoredEpisode) => row.listenedAt ?? row.playedAt ?? 0;
  let listening: number | null = null;
  let finished: number | null = null;
  chapters.forEach((row, index) => {
    if (row.playedAt === null && row.positionMs > 0) {
      const best = listening === null ? null : chapters[listening];
      if (!best || latest(row) >= latest(best)) listening = index;
    }
    if (row.playedAt !== null) {
      const best = finished === null ? null : chapters[finished];
      if (!best || latest(row) >= latest(best)) finished = index;
    }
  });
  if (listening !== null) {
    const row = chapters[listening];
    const done = finished === null ? null : chapters[finished];
    if (!done || (row && latest(row) >= latest(done))) return listening;
  }
  if (finished !== null) {
    const after = chapters.findIndex(
      (row, index) => index > (finished ?? 0) && row.playedAt === null,
    );
    if (after >= 0) return after;
    const first = chapters.findIndex((row) => row.playedAt === null);
    return first >= 0 ? first : null;
  }
  return chapters.length > 0 ? 0 : null;
};

/** How well a book answers a search: the query's words found in its title and author. */
const bookScore = (query: string, book: AudiobookResult) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  const title = simple(book.title);
  const both = `${title} ${simple(book.author ?? '')}`;
  const found = words.filter((word) => both.includes(simple(word))).length / words.length;
  return found + (title === simple(query) ? 1 : title.startsWith(simple(query)) ? 0.5 : 0);
};

const LONG_PAUSE = 5 * 60 * 1000;
const DEFAULT_SPEED = 'spoken.defaultSpeed';
const introMs = (options: SpokenOptions, duration: number | null) =>
  duration !== null && duration <= (options.introSeconds + options.outroSeconds + 1) * 1000
    ? 0
    : options.introSeconds * 1000;

type Follow = {
  origin?: Origin;
  firstPlay?: boolean;
  pausedAt?: number;
  itemId: string | null;
  episodeId: string | null;
  showId: string | null;
  savedMs: number;
  finished: boolean;
  rateBefore: number | null;
};

export type PodcastDeps = {
  links?: SpokenLinks;
  adjust?: (id: string, position: number | null) => void;
  /** Replaces the queue and starts the first item at `startMs`. */
  replaceFrom: (items: QueueItemInput[], startMs: number) => void;
  enqueue: (items: QueueItemInput[], next: boolean) => void;
  setRate: (rate: number) => void;
  /** Whether incognito is on (nothing listened is kept). */
  incognito: () => boolean;
};

export class PodcastsService {
  private readonly pages = new Map<string, { at: number; page: ParsedPage }>();
  private readonly hints = new Map<string, BookHint>();
  private sequence = 0;
  private readonly committed = new Map<string, number>();
  private lastRate = 1;
  private follow: Follow = {
    itemId: null,
    episodeId: null,
    showId: null,
    savedMs: 0,
    finished: false,
    rateBefore: null,
  };

  constructor(
    private readonly context: CoreContext,
    private readonly extensions: ExtensionsService,
    private readonly deps: PodcastDeps,
  ) {}

  // ---- Stored shows ----

  private shows(): StoredShow[] {
    return this.context.store.all<StoredShow>('podcasts');
  }

  private show(id: string): StoredShow | undefined {
    return this.context.store.get<StoredShow>('podcasts', id);
  }

  private showOrFail(id: string): StoredShow {
    return this.show(id) ?? fail('This podcast isn’t on this browser any more. Open it again.');
  }

  private save(show: StoredShow) {
    this.context.store.put('podcasts', show.id, show);
  }

  private changed(id = '') {
    this.context.emit('podcastsChangedEvent', id);
  }

  /** Forgets shows opened once and never kept or listened to, after a while. */
  tidy() {
    const now = this.context.now();
    for (const show of this.shows()) {
      const listened = show.episodes.some((episode) => episode.positionMs > 0 || episode.playedAt);
      if (
        show.subscribedAt === null &&
        !listened &&
        now - show.openedAt > FORGET_UNKEPT_MS &&
        !bookmarks(show.id).length
      ) {
        this.context.store.remove('podcasts', show.id);
      }
    }
  }

  private episodeOf(episodeId: string): { show: StoredShow; episode: StoredEpisode } {
    for (const show of this.shows()) {
      const episode = show.episodes.find((each) => each.id === episodeId);
      if (episode) return { show, episode };
    }
    return fail('This episode was removed');
  }

  private updateEpisodes(
    showId: string,
    change: (episode: StoredEpisode, index: number) => StoredEpisode | null,
  ) {
    const show = this.show(showId);
    if (!show) return 0;
    let count = 0;
    const episodes = show.episodes.map((episode, index) => {
      const next = change(episode, index);
      if (!next) return episode;
      count += 1;
      return next;
    });
    if (count > 0) this.save({ ...show, episodes });
    return count;
  }

  // ---- Reading feeds ----

  private async fetchFeed(feedUrl: string, what: 'podcast' | 'book') {
    let response: Response;
    try {
      response = await fetch(feedUrl, { credentials: 'omit' });
    } catch {
      throw new FeedRefused(NEEDS_APP_FEED(new URL(feedUrl).hostname, what));
    }
    if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(feedUrl).hostname}`);
    return parseFeed(await response.text());
  }

  /** A book's chapters from the Internet Archive item that holds it. */
  private async archiveBook(
    identifier: string,
  ): Promise<{ show: FeedShow; episodes: FeedEpisode[] }> {
    const address = `https://archive.org/metadata/${encodeURIComponent(identifier)}`;
    let item: {
      metadata?: Record<string, unknown>;
      files?: Array<Record<string, unknown>>;
    };
    try {
      const response = await fetch(address, { credentials: 'omit' });
      if (!response.ok) throw new Error(`HTTP ${response.status} from archive.org`);
      item = (await response.json()) as typeof item;
    } catch (error) {
      throw new Error(`The Internet Archive didn't answer: ${message(error)}`, { cause: error });
    }
    const first = (value: unknown) => text(Array.isArray(value) ? value[0] : value);
    const files = item.files ?? [];
    const format = ARCHIVE_FORMATS.find((wanted) => files.some((file) => file.format === wanted));
    const track = (file: Record<string, unknown>) => {
      const number = Number.parseInt(String(file.track ?? ''), 10);
      return Number.isFinite(number) ? number : Number.MAX_SAFE_INTEGER;
    };
    const chosen = files
      .filter((file) => file.format === format && typeof file.name === 'string')
      .sort((a, b) => track(a) - track(b) || natural(String(a.name), String(b.name)));
    if (chosen.length === 0) throw new Error('The Internet Archive has no recording of this book');
    const length = (value: unknown) => {
      const raw = text(value);
      if (!raw) return null;
      const seconds = raw
        .split(':')
        .reduce((total, part) => total * 60 + Number.parseFloat(part), 0);
      return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null;
    };
    const path = (name: string) => name.split('/').map(encodeURIComponent).join('/');
    const metadata = item.metadata ?? {};
    const description = first(metadata.description);
    return {
      show: {
        title: first(metadata.title) ?? identifier,
        author: first(metadata.creator),
        description: description ? cleanText(description) : null,
        artworkUrl: `https://archive.org/services/img/${encodeURIComponent(identifier)}`,
        link: `https://archive.org/details/${encodeURIComponent(identifier)}`,
      },
      episodes: chosen.map((file, index) => {
        const name = String(file.name);
        return {
          guid: name,
          title: text(file.title) ?? name.replace(/\.[^.]+$/, '').replace(/_/g, ' '),
          description: null,
          audioUrl: `https://archive.org/download/${encodeURIComponent(identifier)}/${path(name)}`,
          audioType: name.endsWith('.ogg') ? 'audio/ogg' : 'audio/mpeg',
          durationMs: length(file.length),
          publishedAt: null,
          artworkUrl: null,
          number: index + 1,
        };
      }),
    };
  }

  /** A book whose source lists its chapters (`audiobook:<provider>#<id>`). */
  private async listedBook(provider: string, id: string) {
    const answer = await this.extensions.call<Record<string, unknown>>(provider, 'chapters', {
      id,
    });
    const seen = new Set<string>();
    const chapters = (Array.isArray(answer?.chapters) ? answer.chapters : [])
      .map((value: unknown) => value as Record<string, unknown>)
      .filter((chapter) => httpUrl(chapter.audioUrl))
      .filter((chapter) => {
        const key = text(chapter.id) ?? String(chapter.audioUrl);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    const title = text(answer?.title);
    if (!title || chapters.length === 0) fail("The source didn't list this book's chapters");
    const show: FeedShow = {
      title: title ?? id,
      author: text(answer.author),
      description: text(answer.description),
      artworkUrl: httpUrl(answer.artworkUrl),
      link: httpUrl(answer.link),
    };
    const episodes: FeedEpisode[] = chapters.map((chapter, index) => {
      const duration = typeof chapter.durationMs === 'number' ? chapter.durationMs : null;
      return {
        guid: text(chapter.id) ?? String(chapter.audioUrl),
        title: text(chapter.title) ?? '',
        description: text(chapter.description),
        audioUrl: String(chapter.audioUrl),
        audioType: text(chapter.audioType),
        durationMs: duration && duration > 0 ? Math.round(duration) : null,
        publishedAt: null,
        artworkUrl: null,
        number: index + 1,
      };
    });
    return { show, episodes };
  }

  /** Reads a show's feed (or a book's chapters) and keeps it, with what was listened of it. */
  private async refresh(feedUrl: string, kind: Kind): Promise<StoredShow> {
    const id = showIdOf(feedUrl);
    const revision = ++this.sequence;
    const what = kind === 'audiobook' ? 'book' : 'podcast';
    const listed = parseListedKey(feedUrl);
    let read: { show: FeedShow; episodes: FeedEpisode[] };
    let archiveItem = this.show(id)?.archiveItem ?? null;
    if (listed) {
      read = await this.listedBook(listed[0], listed[1]);
    } else if (archiveItem) {
      read = await this.archiveBook(archiveItem);
    } else {
      try {
        read = await this.fetchFeed(feedUrl, what);
      } catch (error) {
        const hint = this.hints.get(feedUrl);
        const item = hint?.artworkUrl ? ARCHIVE_IMAGE.exec(hint.artworkUrl)?.[1] : undefined;
        if (!(error instanceof FeedRefused) || !item) throw error;
        archiveItem = decodeURIComponent(item);
        read = await this.archiveBook(archiveItem);
      }
    }
    // Re-read after all network awaits. Progress, preferences and faster refreshes may
    // have committed in the meantime. A failed newer request doesn't invalidate this one.
    const before = this.show(id);
    if (before && (this.committed.get(id) ?? 0) > revision) return before;
    const kept = new Map(before?.episodes.map((episode) => [episode.guid, episode]));
    let episodes: StoredEpisode[] = read.episodes.map((episode) => {
      const old = kept.get(episode.guid);
      kept.delete(episode.guid);
      return {
        ...episode,
        id: old?.id ?? episodeIdOf(id, episode.guid),
        positionMs: old?.positionMs ?? 0,
        playedAt: old?.playedAt ?? null,
        listenedAt: old?.listenedAt ?? null,
      };
    });
    const marked = new Set(bookmarks(id).map((mark) => mark.episodeId));
    for (const episode of kept.values()) {
      if (
        marked.has(episode.id) ||
        episode.positionMs > 0 ||
        episode.playedAt !== null ||
        episode.listenedAt !== null
      )
        episodes.push({ ...episode, unlisted: true });
    }
    const book = (before?.kind ?? kind) === 'audiobook';
    if (book) {
      // A book's chapters in order: by their numbers, else as the feed lists them.
      if (episodes.every((episode) => episode.number === null)) {
        episodes = episodes.map((episode, index) => ({ ...episode, number: index + 1 }));
      }
      episodes = episodes
        .map((episode, index) => ({ episode, index }))
        .sort((a, b) => (a.episode.number ?? 0) - (b.episode.number ?? 0) || a.index - b.index)
        .map(({ episode }) => episode);
    }
    const now = this.context.now();
    const show: StoredShow = {
      ...read.show,
      id,
      feedUrl,
      kind: before?.kind ?? kind,
      subscribedAt: before?.subscribedAt ?? null,
      refreshedAt: now,
      openedAt: now,
      order: before?.order ?? null,
      speed: before?.speed ?? null,
      archiveItem,
      artworkUrl:
        read.show.artworkUrl ?? before?.artworkUrl ?? this.hints.get(feedUrl)?.artworkUrl ?? null,
      episodes,
    };
    this.save(show);
    this.committed.set(id, revision);
    return show;
  }

  /** A show by its feed: kept on first sight, read again when it's over an hour old. */
  private async openAs(feedUrl: string, kind: Kind): Promise<string> {
    const address = feedUrl.trim();
    if (!parseListedKey(address) && !/^https?:\/\//i.test(address)) {
      fail('A feed’s address starts with https://');
    }
    const known = this.show(showIdOf(address));
    if (known && this.context.now() - known.refreshedAt < FRESH_MS) {
      this.save({ ...known, openedAt: this.context.now() });
      return known.id;
    }
    try {
      return (await this.refresh(address, kind)).id;
    } catch (error) {
      // A known show opens as it was last read.
      if (known) return known.id;
      throw error;
    }
  }

  // ---- Views ----

  private episodeView(
    show: StoredShow,
    episode: StoredEpisode,
    index: number,
    book: BookName | null,
  ) {
    return {
      id: episode.id,
      podcastId: show.id,
      podcastTitle: book ? book.title : show.title,
      title: book ? chapterTitle(episode.title, book.title) : episode.title,
      description: episode.description,
      publishedAt: episode.publishedAt,
      durationMs: episode.durationMs,
      positionMs: episode.positionMs,
      played: episode.playedAt !== null,
      artworkUrl: episode.artworkUrl ?? show.artworkUrl,
      video: episode.audioType?.startsWith('video/') === true,
      ...(episode.unlisted ? { unlisted: true } : {}),
      download: null,
      number: book ? index + 1 : episode.number,
    } satisfies PodcastEpisode;
  }

  private bookOf(show: StoredShow): BookName {
    return bookName(show.title, show.author);
  }

  private view(show: StoredShow): PodcastView {
    const order = webOrder(show.order, false);
    return {
      id: show.id,
      feedUrl: show.feedUrl,
      title: show.title,
      author: show.author,
      description: show.description,
      artworkUrl: show.artworkUrl,
      link: show.link,
      subscribed: show.subscribedAt !== null,
      episodes: arrange(
        show.episodes.map((episode, index) => this.episodeView(show, episode, index, null)),
        order,
      ),
      order,
      customOrder: !sameOrder(order, defaultOrder(false)),
      episodeCount: show.episodes.length,
      downloaded: 0,
      speed: show.speed,
    };
  }

  private progress(show: StoredShow) {
    const durations = show.episodes.map((episode) => episode.durationMs);
    const known = durations.some((duration) => duration !== null);
    return {
      finished: show.episodes.filter((episode) => episode.playedAt !== null).length,
      totalMs: known
        ? durations.reduce<number>((total, duration) => total + (duration ?? 0), 0)
        : null,
      listenedMs: known
        ? show.episodes.reduce(
            (total, episode) =>
              total + (episode.playedAt !== null ? (episode.durationMs ?? 0) : episode.positionMs),
            0,
          )
        : null,
    };
  }

  // ---- Podcasts ----

  async openFeed(feedUrl: string): Promise<PodcastView> {
    return this.view(this.showOrFail(await this.openAs(feedUrl, 'podcast')));
  }

  async podcast(id: string, refresh: boolean): Promise<PodcastView> {
    const show = this.showOrFail(id);
    if (refresh) {
      return this.view(await this.refresh(show.feedUrl, show.kind));
    }
    return this.view(show);
  }

  subscriptions(): PodcastSummary[] {
    return this.shows()
      .filter((show) => show.kind === 'podcast' && show.subscribedAt !== null)
      .map((show) => ({
        id: show.id,
        feedUrl: show.feedUrl,
        title: show.title,
        author: show.author,
        artworkUrl: show.artworkUrl,
        episodes: show.episodes.length,
        unplayed: show.episodes.filter((episode) => episode.playedAt === null).length,
        latestPublishedAt: show.episodes.reduce<number | null>(
          (latest, episode) =>
            episode.publishedAt !== null && (latest === null || episode.publishedAt > latest)
              ? episode.publishedAt
              : latest,
          null,
        ),
      }))
      .sort((a, b) => (b.latestPublishedAt ?? 0) - (a.latestPublishedAt ?? 0));
  }

  latest(limit: number): PodcastEpisode[] {
    return this.shows()
      .filter((show) => show.kind === 'podcast' && show.subscribedAt !== null)
      .flatMap((show) =>
        show.episodes.map((episode, index) => this.episodeView(show, episode, index, null)),
      )
      .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
      .slice(0, Math.min(200, Math.max(1, limit)));
  }

  setSubscribed(id: string, subscribed: boolean) {
    const show = this.showOrFail(id);
    this.save({ ...show, subscribedAt: subscribed ? this.context.now() : null });
    this.changed(id);
    this.context.emit('quickAccessChangedEvent', 'library');
  }

  setSubscribedMany(ids: string[], subscribed: boolean) {
    let count = 0;
    for (const id of ids) {
      const show = this.show(id);
      if (!show || (show.subscribedAt !== null) === subscribed) continue;
      this.save({ ...show, subscribedAt: subscribed ? this.context.now() : null });
      count += 1;
    }
    if (count > 0) this.changed();
    return count;
  }

  async refreshAll(): Promise<number> {
    let fresh = 0;
    for (const show of this.shows().filter((each) => each.subscribedAt !== null)) {
      const before = new Set(show.episodes.map((episode) => episode.guid));
      try {
        const after = await this.refresh(show.feedUrl, show.kind);
        fresh += after.episodes.filter((episode) => !before.has(episode.guid)).length;
      } catch {
        // One feed failing leaves the others to refresh.
      }
    }
    this.changed();
    return fresh;
  }

  setOrder(id: string, requested: EpisodeOrder | null) {
    const show = this.showOrFail(id);
    const book = show.kind === 'audiobook';
    const order = webOrder(requested, book);
    this.save({ ...show, order: sameOrder(order, defaultOrder(book)) ? null : order });
    this.changed(id);
  }

  options(id: string): SpokenOptions {
    return {
      rewindSeconds: 0,
      introSeconds: 0,
      outroSeconds: 0,
      keepDownloads: 5,
      ...this.context.meta<SpokenOptions>('spoken.options.' + id),
      autoDownload: false,
      defaultSpeed: this.context.meta<number>(DEFAULT_SPEED) ?? null,
    };
  }

  setOptions(id: string, options: SpokenOptions) {
    this.showOrFail(id);
    this.context.setMeta('spoken.options.' + id, {
      introSeconds: Math.min(600, Math.max(0, options.introSeconds)),
      outroSeconds: Math.min(600, Math.max(0, options.outroSeconds)),
      rewindSeconds: Math.min(120, Math.max(0, options.rewindSeconds)),
    });
    this.context.setMeta(DEFAULT_SPEED, options.defaultSpeed ?? undefined);
    this.applySpeed();
    this.changed(id);
  }

  private startMs(id: string, episode: StoredEpisode) {
    const options = this.options(id);
    const rewind =
      episode.listenedAt !== null && this.context.now() - episode.listenedAt >= LONG_PAUSE
        ? options.rewindSeconds * 1000
        : 0;
    return Math.max(introMs(options, episode.durationMs), resumeMs(episode) - rewind);
  }

  applySpeed() {
    const { origin, showId, rateBefore } = this.follow;
    const speed = origin
      ? (origin.speed ?? origin.options.defaultSpeed)
      : showId
        ? (this.show(showId)?.speed ?? this.options(showId).defaultSpeed)
        : null;
    if (speed != null) {
      this.follow.rateBefore ??= this.lastRate;
      if (Math.abs(speed - this.lastRate) >= 0.01) this.deps.setRate(speed);
    } else if (rateBefore !== null) {
      this.follow.rateBefore = null;
      // A set-rate effect may still be in flight.
      this.deps.setRate(rateBefore);
    }
  }

  setSpeed(id: string, speed: number | null) {
    const show = this.showOrFail(id);
    this.save({ ...show, speed });
    if (this.follow.showId === id) this.applySpeed();
    this.changed(id);
  }

  // ---- Directories ----

  /** Every podcast directory at once; results merge by feed, marked when already kept. */
  async directory(query: string | null): Promise<PodcastSearchResult[]> {
    const asked = query?.trim() ?? null;
    if (asked === '') return [];
    const providers = (await this.extensions.listed(PODCAST_DIRECTORY)).filter(
      ({ enabled }) => enabled,
    );
    if (providers.length === 0) fail('No podcast directory is installed');
    const answers = await Promise.all(
      providers.map(async ({ info }) => {
        try {
          const found = await this.extensions.call<unknown>(
            info.id,
            asked === null ? 'top' : 'search',
            asked === null ? { limit: SEARCH_LIMIT } : { query: asked, limit: SEARCH_LIMIT },
          );
          return { info, found: Array.isArray(found) ? found : [], error: null };
        } catch (error) {
          return { info, found: [], error: message(error) };
        }
      }),
    );
    const results: PodcastSearchResult[] = [];
    const seen = new Set<string>();
    const errors: string[] = [];
    for (const answer of answers) {
      if (answer.error && !NEEDS_SETUP.test(answer.error)) {
        errors.push(`${answer.info.name}: ${answer.error}`);
      }
      for (const value of answer.found) {
        const item = value as Record<string, unknown>;
        const title = text(item.title);
        const feedUrl = httpUrl(item.feedUrl);
        if (!title || !feedUrl || seen.has(feedUrl)) continue;
        seen.add(feedUrl);
        const author = text(item.author);
        results.push({
          title: plainLine(title),
          author: author ? plainLine(author) : null,
          feedUrl,
          artworkUrl: httpUrl(item.artworkUrl),
          description: text(item.description),
          subscribed: this.show(showIdOf(feedUrl))?.subscribedAt != null,
        });
      }
    }
    if (results.length === 0 && errors.length > 0) fail(errors.join('\n'));
    return results;
  }

  // ---- Audiobooks ----

  private async bookPage(
    provider: string,
    name: string,
    list: string,
    query: string,
    page: number,
  ): Promise<ParsedPage> {
    const key = JSON.stringify([provider, list, query.toLowerCase(), page]);
    const kept = this.pages.get(key);
    if (kept && this.context.now() - kept.at < PAGE_KEEP_MS) return kept.page;
    const [method, args] =
      list === 'search'
        ? ['search', { query, page }]
        : list === 'subject'
          ? ['subject', { subject: query, page }]
          : list === 'latest'
            ? ['latest', { page }]
            : ['popular', { page }];
    const answer = await this.extensions.call<Record<string, unknown>>(provider, method, args);
    const seen = new Set<string>();
    const books: AudiobookResult[] = [];
    for (const value of Array.isArray(answer?.books) ? answer.books : []) {
      const book = value as Record<string, unknown>;
      const title = text(book.title);
      const id = text(book.id);
      const feedUrl = httpUrl(book.feedUrl) ?? (id ? listedKey(provider, id) : null);
      if (!title || !feedUrl || seen.has(feedUrl)) continue;
      seen.add(feedUrl);
      const artworkUrl = httpUrl(book.artworkUrl);
      this.hints.set(feedUrl, { provider, id, artworkUrl });
      const named = bookName(title, text(book.author));
      books.push({
        title: named.title,
        author: named.author,
        edition: named.edition,
        feedUrl,
        artworkUrl,
        runtime: text(book.runtime),
        language: text(book.language),
        description: text(book.description),
        source: name,
      });
    }
    const parsed = { books, hasMore: answer?.hasMore === true };
    this.pages.set(key, { at: this.context.now(), page: parsed });
    return parsed;
  }

  /**
   * A page of books from every audiobook source at once. Once one has answered the others get a
   * while; books from sources answering later are kept, and the list is told to ask again.
   */
  async bookDirectory(list: string, query: string, page: number): Promise<AudiobookPage> {
    const asked = query.trim();
    const providers = (await this.extensions.listed(AUDIOBOOK_DIRECTORY)).filter(
      ({ enabled }) => enabled,
    );
    if (providers.length === 0) fail('No audiobook source is installed');
    const answers: Array<{ name: string; page?: ParsedPage; error?: string } | undefined> = [];
    const asks = providers.map(({ info }, index) =>
      this.bookPage(info.id, info.name, list, asked, Math.max(1, page)).then(
        (found) => {
          answers[index] = { name: info.name, page: found };
          return found.books.length > 0;
        },
        (error: unknown) => {
          answers[index] = { name: info.name, error: message(error) };
          return false;
        },
      ),
    );
    await new Promise<void>((resolve) => {
      let left = asks.length;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const wait = (ms: number) => {
        if (timer === null) timer = setTimeout(resolve, ms);
      };
      for (const ask of asks) {
        void ask.then((books) => {
          left -= 1;
          if (left === 0) {
            if (timer !== null) clearTimeout(timer);
            resolve();
          } else {
            wait(books ? GRACE_MS : EMPTY_GRACE_MS);
          }
        });
      }
    });
    if (answers.filter(Boolean).length < providers.length) {
      void Promise.all(asks).then((found) => {
        if (found.some(Boolean)) this.context.emit('audiobooksFoundEvent', [list, asked]);
      });
    }
    const pages = answers.filter((answer) => answer?.page).map((answer) => answer!.page!);
    const errors = answers
      .filter((answer) => answer?.error && !NEEDS_SETUP.test(answer.error))
      .map((answer) => `${answer!.name}: ${answer!.error}`);
    if (pages.length === 0 && errors.length > 0) fail(errors.join('\n'));
    // Each source in its own order, taken in turns; a search ranks by how well books answer it.
    const books: AudiobookResult[] = [];
    const longest = Math.max(0, ...pages.map((found) => found.books.length));
    for (let index = 0; index < longest; index += 1) {
      for (const found of pages) {
        const book = found.books[index];
        if (book) books.push(book);
      }
    }
    const ranked =
      list === 'search' && asked
        ? books
            .map((book, index) => ({ book, index, score: bookScore(asked, book) }))
            .sort((a, b) => b.score - a.score || a.index - b.index)
            .map(({ book }) => book)
        : books;
    const shown = new Set<string>();
    return {
      books: ranked.filter((book) => {
        const key = `${simple(book.title)}|${simple(book.author ?? '')}|${book.edition ?? ''}`;
        if (shown.has(key)) return false;
        shown.add(key);
        return true;
      }),
      hasMore: pages.some((found) => found.hasMore),
    };
  }

  async openBook(feedUrl: string): Promise<string> {
    return this.openAs(feedUrl, 'audiobook');
  }

  audiobooks(): AudiobookSummary[] {
    return this.shows()
      .filter((show) => show.kind === 'audiobook' && show.subscribedAt !== null)
      .map((show) => {
        const name = this.bookOf(show);
        const progress = this.progress(show);
        return {
          show,
          summary: {
            id: show.id,
            title: name.title,
            author: name.author,
            edition: name.edition,
            artworkUrl: show.artworkUrl,
            chapters: show.episodes.length,
            finished: progress.finished,
            totalMs: progress.totalMs,
            listenedMs: progress.listenedMs,
          } satisfies AudiobookSummary,
        };
      })
      .sort((a, b) => this.lastListened(b.show) - this.lastListened(a.show))
      .map(({ summary }) => summary);
  }

  private lastListened(show: StoredShow) {
    return Math.max(
      show.subscribedAt ?? 0,
      ...show.episodes.map((episode) => episode.listenedAt ?? episode.playedAt ?? 0),
    );
  }

  audiobook(id: string): AudiobookView {
    const show = this.showOrFail(id);
    const name = this.bookOf(show);
    const at = resumePoint(show.episodes);
    const chapter = at === null ? null : show.episodes[at];
    const resume: BookResume | null =
      at !== null && chapter
        ? {
            chapterId: chapter.id,
            number: at + 1,
            title: chapterTitle(chapter.title, name.title),
            positionMs: resumeMs(chapter),
          }
        : null;
    const order = webOrder(show.order, true);
    const progress = this.progress(show);
    return {
      id: show.id,
      feedUrl: show.feedUrl,
      title: name.title,
      author: name.author,
      edition: name.edition,
      description: show.description,
      artworkUrl: show.artworkUrl,
      link: show.link,
      inLibrary: show.subscribedAt !== null,
      chapters: arrange(
        show.episodes.map((episode, index) => this.episodeView(show, episode, index, name)),
        order,
      ),
      order,
      customOrder: !sameOrder(order, defaultOrder(true)),
      chapterCount: show.episodes.length,
      finished: progress.finished,
      downloaded: 0,
      downloading: 0,
      totalMs: progress.totalMs,
      listenedMs: progress.listenedMs,
      resume,
      speed: show.speed,
    };
  }

  // ---- Playback ----

  /** An episode as a queue item; a book's chapter plays as its author's, on the book's album. */
  private itemFor(show: StoredShow, episode: StoredEpisode): QueueItemInput {
    const book = show.kind === 'audiobook' ? this.bookOf(show) : null;
    return {
      explicit: false,
      title: book ? chapterTitle(episode.title, book.title) : episode.title,
      artist: book ? (book.author ?? book.title) : show.title,
      album: book ? book.title : null,
      durationMs: episode.durationMs,
      artworkUrl: episode.artworkUrl ?? show.artworkUrl,
      mediaKind: episode.audioType?.startsWith('video/') ? 'video' : 'audio',
      source: { kind: 'url', url: episode.audioUrl, headers: {} },
    };
  }

  isLocal(args: Record<string, unknown>) {
    const picks = args.picks as PodcastPicks | undefined;
    const showId = picks?.shows[0] ?? args.id;
    if (typeof showId === 'string') return !!this.show(showId);
    const id = picks?.episodes[0] ?? args.episodeId;
    return this.shows().some((show) => show.episodes.some((episode) => episode.id === id));
  }

  play(episodeId: string, position?: number) {
    const { show, episode } = this.episodeOf(episodeId);
    if (show.kind === 'audiobook' && position !== undefined)
      return this.playBook(show.id, episodeId, position);
    this.deps.replaceFrom(
      [this.itemFor(show, episode)],
      position ?? this.startMs(show.id, episode),
    );
  }

  queue(episodeId: string, next: boolean) {
    const { show, episode } = this.episodeOf(episodeId);
    this.deps.enqueue([this.itemFor(show, episode)], next);
  }

  playBook(id: string, chapterId: string | null, position?: number) {
    const show = this.showOrFail(id);
    if (show.episodes.length === 0) fail('This book has no chapters');
    const start =
      chapterId === null
        ? (resumePoint(show.episodes) ?? 0)
        : show.episodes.findIndex((episode) => episode.id === chapterId);
    if (start < 0) fail('This chapter is no longer in the book');
    const chapters = show.episodes.slice(start);
    this.deps.replaceFrom(
      chapters.map((chapter) => this.itemFor(show, chapter)),
      position ?? this.startMs(id, chapters[0]!),
    );
  }

  queuePicks(picks: PodcastPicks, next: boolean) {
    const items: QueueItemInput[] = [];
    for (const id of picks.shows) {
      const show = this.show(id);
      if (!show) continue;
      const unplayed = show.episodes.filter((episode) => episode.playedAt === null);
      const ordered = show.kind === 'audiobook' ? unplayed : [...unplayed].reverse();
      items.push(...ordered.map((episode) => this.itemFor(show, episode)));
    }
    for (const id of picks.episodes) {
      try {
        const { show, episode } = this.episodeOf(id);
        items.push(this.itemFor(show, episode));
      } catch {
        // Removed since it was picked.
      }
    }
    if (items.length > 0) this.deps.enqueue(items, next);
    return items.length;
  }

  // ---- Played and where listening stopped ----

  setPlayed(episodeId: string, played: boolean) {
    const { show } = this.episodeOf(episodeId);
    const now = this.context.now();
    this.updateEpisodes(show.id, (episode) =>
      episode.id === episodeId
        ? { ...episode, playedAt: played ? now : null, positionMs: played ? episode.positionMs : 0 }
        : null,
    );
    if (this.follow.episodeId === episodeId) this.follow.finished = played;
    this.changed(show.id);
  }

  setAllPlayed(id: string, played: boolean) {
    const now = this.context.now();
    this.updateEpisodes(id, (episode) =>
      (episode.playedAt !== null) === played
        ? null
        : {
            ...episode,
            playedAt: played ? now : null,
            positionMs: played ? episode.positionMs : 0,
          },
    );
    this.changed(id);
  }

  /** Marks played every episode before this one (older ones; a book's earlier chapters). */
  setEarlierPlayed(episodeId: string): number {
    const { show, episode } = this.episodeOf(episodeId);
    const at = show.episodes.findIndex((each) => each.id === episode.id);
    const book = show.kind === 'audiobook';
    const now = this.context.now();
    const count = this.updateEpisodes(show.id, (each, index) =>
      (book ? index < at : index > at) && each.playedAt === null
        ? { ...each, playedAt: now }
        : null,
    );
    this.changed(show.id);
    return count;
  }

  setPlayedPicks(picks: PodcastPicks, played: boolean): number {
    let count = 0;
    for (const id of picks.shows) {
      count += this.updateEpisodes(id, (episode) =>
        (episode.playedAt !== null) === played
          ? null
          : { ...episode, playedAt: played ? this.context.now() : null },
      );
    }
    for (const id of picks.episodes) {
      try {
        const { show } = this.episodeOf(id);
        count += this.updateEpisodes(show.id, (episode) =>
          episode.id === id ? { ...episode, playedAt: played ? this.context.now() : null } : null,
        );
      } catch {
        // Removed since it was picked.
      }
    }
    this.changed();
    return count;
  }

  forgetPosition(episodeId: string) {
    const { show } = this.episodeOf(episodeId);
    this.updateEpisodes(show.id, (episode) =>
      episode.id === episodeId
        ? { ...episode, positionMs: 0, playedAt: null, listenedAt: null }
        : null,
    );
    this.changed(show.id);
  }

  /**
   * Takes items out of Home's Continue (`listening:<episode or book>`) until they're listened to
   * again; their places are kept (raygun-app-base's `continue_hidden`).
   */
  hideFromContinue(keys: string[]): number {
    const now = this.context.now();
    const kept = Object.entries(this.context.meta<Record<string, number>>(CONTINUE_HIDDEN) ?? {});
    this.context.setMeta(CONTINUE_HIDDEN, {
      ...Object.fromEntries(kept.filter(([, at]) => now - at < CONTINUE_HIDDEN_MS)),
      ...Object.fromEntries(keys.map((key) => [key, now])),
    });
    return keys.length;
  }

  /** Podcast episodes and books started and not finished, the last listened first. */
  continueListening(limit: number): ListeningItem[] {
    const items: ListeningItem[] = [];
    for (const show of this.shows()) {
      if (show.kind === 'podcast') {
        for (const episode of show.episodes) {
          if (episode.playedAt !== null || episode.positionMs <= 0) continue;
          items.push({
            kind: 'podcast',
            podcastId: show.id,
            episodeId: episode.id,
            title: episode.title,
            show: show.title,
            author: show.author,
            artworkUrl: episode.artworkUrl ?? show.artworkUrl,
            positionMs: episode.positionMs,
            durationMs: episode.durationMs,
            chapter: null,
            chapters: null,
            listenedAt: episode.listenedAt,
          });
        }
        continue;
      }
      const started = show.episodes.some((episode) => episode.positionMs > 0 || episode.playedAt);
      const done = show.episodes.every((episode) => episode.playedAt !== null);
      const at = resumePoint(show.episodes);
      const chapter = at === null ? undefined : show.episodes[at];
      if (!started || done || at === null || !chapter) continue;
      const name = this.bookOf(show);
      items.push({
        kind: 'audiobook',
        podcastId: show.id,
        episodeId: chapter.id,
        title: chapterTitle(chapter.title, name.title),
        show: name.title,
        author: name.author,
        artworkUrl: show.artworkUrl,
        positionMs: resumeMs(chapter),
        durationMs: chapter.durationMs,
        chapter: at + 1,
        chapters: show.episodes.length,
        listenedAt: this.lastListened(show) || null,
      });
    }
    const hidden = this.context.meta<Record<string, number>>(CONTINUE_HIDDEN) ?? {};
    return items
      .filter((item) => {
        const at =
          hidden[`listening:${item.kind === 'audiobook' ? item.podcastId : item.episodeId}`];
        return at === undefined || (item.listenedAt ?? 0) > at;
      })
      .sort((a, b) => (b.listenedAt ?? 0) - (a.listenedAt ?? 0))
      .slice(0, Math.min(MAX_CONTINUE, Math.max(1, limit)));
  }

  /** What a queue item is when it's a podcast episode or a book's chapter. */
  spokenItem(source: MediaSource) {
    if (source.kind !== 'url') return null;
    const origin = this.deps.links?.origin(source);
    if (origin) return origin.spoken;
    for (const show of this.shows()) {
      const episode = show.episodes.find((each) => each.audioUrl === source.url);
      if (!episode) continue;
      const book = show.kind === 'audiobook' ? this.bookOf(show) : null;
      return {
        kind: show.kind,
        podcastId: show.id,
        episodeId: episode.id,
        show: book ? book.title : show.title,
        author: book ? book.author : show.author,
      };
    }
    return null;
  }

  /**
   * Follows playback: keeps where a playing episode got to, marks it played near its end, and
   * plays each show at its own speed. Called with every state change.
   */
  onPlayback(state: PlaybackState, item: QueueItem | null) {
    const follow = this.follow;
    const rate = state.rate ?? 1;
    this.lastRate = rate;
    if (!item) {
      const restore = follow.rateBefore;
      this.follow = {
        itemId: null,
        episodeId: null,
        showId: null,
        savedMs: 0,
        finished: false,
        rateBefore: null,
      };
      if (restore !== null && Math.abs(rate - restore) >= 0.01) this.deps.setRate(restore);
      return;
    }
    const position = state.positionMs ?? 0;
    if (follow.itemId !== item.id) {
      const found = this.spokenItem(item.source);
      const origin = this.deps.links?.origin(item.source);
      const rateBefore = follow.rateBefore;
      this.follow = {
        itemId: item.id,
        episodeId: found?.episodeId ?? null,
        showId: found?.podcastId ?? null,
        savedMs: position,
        origin,
        firstPlay: true,
        finished: false,
        rateBefore,
      };
      this.applySpeed();
      return;
    }
    const { episodeId, showId, origin } = follow;
    if (!episodeId || !showId) return;
    const duration = state.durationMs ?? item.durationMs ?? 0;
    const now = this.context.now();
    const opts = origin?.options ?? this.options(showId);
    const playing = state.status === 'playing';
    const outro =
      playing &&
      opts.outroSeconds > 0 &&
      duration > (opts.introSeconds + opts.outroSeconds + 1) * 1000 &&
      position >= duration - opts.outroSeconds * 1000;
    if (state.status === 'paused') follow.pausedAt ??= now;
    if (playing) {
      const first = follow.firstPlay;
      const rewind =
        follow.pausedAt !== undefined &&
        now - follow.pausedAt >= LONG_PAUSE &&
        opts.rewindSeconds > 0;
      follow.firstPlay = false;
      follow.pausedAt = undefined;
      const intro = introMs(opts, duration || null);
      if (outro) this.deps.adjust?.(item.id, null);
      else if (rewind)
        this.deps.adjust?.(item.id, Math.max(intro, position - opts.rewindSeconds * 1000));
      else if (first && position < 1000 && position < intro) this.deps.adjust?.(item.id, intro);
    }
    if (this.deps.incognito()) return;
    const nearEnd = outro || (duration > 0 && position >= duration * PLAYED_SHARE);
    if ((state.status === 'ended' || nearEnd) && !follow.finished) {
      follow.finished = true;
      if (origin) return this.deps.links?.save(origin, position, true);
      this.updateEpisodes(showId, (episode) =>
        episode.id === episodeId ? { ...episode, playedAt: now, listenedAt: now } : null,
      );
      this.changed(showId);
      return;
    }
    const paused = ['paused', 'idle', 'error'].includes(state.status);
    const moved = Math.abs(position - follow.savedMs);
    if (follow.finished || (moved < SAVE_EVERY_MS && !(paused && moved >= 1000))) return;
    follow.savedMs = position;
    if (origin) return this.deps.links?.save(origin, position, false);
    this.updateEpisodes(showId, (episode) =>
      episode.id === episodeId
        ? {
            ...episode,
            positionMs: Math.round(position),
            durationMs: episode.durationMs ?? (duration > 0 ? Math.round(duration) : null),
            listenedAt: now,
          }
        : null,
    );
    if (paused) this.changed(showId);
  }
}

type ParsedPage = { books: AudiobookResult[]; hasMore: boolean };

/** A feed the browser may not read (CORS). */
class FeedRefused extends Error {}
