import type { PlaybackState, QueueItem, QueueItemInput } from '@raygun/bindings';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ExtensionsService } from '../extensions/service';
import { openCore } from '../test/webCore';
import { bookName, chapterTitle } from './bookTitles';
import { cleanText, durationMs, parseFeed } from './feed';
import { PodcastsService, arrange, resumePoint, showIdOf } from './podcasts';
import type { StoredEpisode } from './podcasts';

const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"
  xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Moon Talk &amp; More</title>
    <itunes:author>Ann Example</itunes:author>
    <description>Short.</description>
    <itunes:summary>About the moon.</itunes:summary>
    <itunes:image href="https://cdn.test/show.jpg"/>
    <link>https://moon.test</link>
    <item>
      <title>Episode 2: Tides</title>
      <guid>ep-2</guid>
      <pubDate>Tue, 02 Jun 2026 10:00:00 GMT</pubDate>
      <itunes:duration>1:02:03</itunes:duration>
      <description>Short one</description>
      <content:encoded><![CDATA[<p>The <b>long</b> one.</p><p>Second paragraph.</p>]]></content:encoded>
      <enclosure url="https://cdn.test/2.mp3" type="audio/mpeg" length="1"/>
    </item>
    <item>
      <title>Episode 1</title>
      <guid>ep-1</guid>
      <pubDate>Mon, 01 Jun 2026 10:00:00 GMT</pubDate>
      <itunes:duration>95</itunes:duration>
      <enclosure url="https://cdn.test/1.mp3" type="audio/mpeg" length="1"/>
    </item>
    <item>
      <title>No audio</title>
      <enclosure url="https://cdn.test/1.pdf" type="application/pdf"/>
    </item>
  </channel>
</rss>`;

const state = (patch: Partial<PlaybackState>): PlaybackState =>
  ({
    status: 'playing',
    positionMs: 0,
    durationMs: 600_000,
    rate: 1,
    ...patch,
  }) as PlaybackState;

const itemOf = (id: string, input: QueueItemInput): QueueItem =>
  ({ ...input, id }) as unknown as QueueItem;

type Answers = Record<string, (args: Record<string, unknown>) => unknown>;

const fakeDirectory = (kinds: Record<string, Answers>) => {
  const extensions = {
    listed: async (kind: string) =>
      kinds[kind]
        ? [
            {
              info: {
                id: `dev.test/${kind}`,
                extensionId: 'dev.test',
                kind,
                name: kind === 'podcast.directory' ? 'Test podcasts' : 'Test books',
                searchPill: null,
                adult: false,
              },
              enabled: true,
            },
          ]
        : [],
    call: async (providerId: string, method: string, args: Record<string, unknown>) => {
      const kind = providerId.split('/')[1] ?? '';
      const answer = kinds[kind]?.[method];
      if (!answer) throw new Error(`no method ${method}`);
      return answer(args);
    },
  };
  return extensions as unknown as ExtensionsService;
};

const setUp = async (kinds: Record<string, Answers> = {}) => {
  const open = await openCore();
  const played: Array<{ items: QueueItemInput[]; startMs: number }> = [];
  const rates: number[] = [];
  const podcasts = new PodcastsService(open.core.context, fakeDirectory(kinds), {
    replaceFrom: (items, startMs) => played.push({ items, startMs }),
    enqueue: () => undefined,
    setRate: (rate) => rates.push(rate),
    incognito: () => false,
  });
  return { open, podcasts, played, rates };
};

const respond = (routes: Record<string, () => Response>) =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    const route = routes[url];
    if (!route) throw new TypeError('Failed to fetch');
    return route();
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('feeds', () => {
  it('reads a show and its playable episodes', () => {
    const { show, episodes } = parseFeed(FEED);
    expect(show).toMatchObject({
      title: 'Moon Talk & More',
      author: 'Ann Example',
      artworkUrl: 'https://cdn.test/show.jpg',
      link: 'https://moon.test',
    });
    expect(episodes.map((episode) => episode.title)).toEqual(['Episode 2: Tides', 'Episode 1']);
    expect(episodes[0]).toMatchObject({
      guid: 'ep-2',
      durationMs: 3_723_000,
      audioUrl: 'https://cdn.test/2.mp3',
      publishedAt: Date.UTC(2026, 5, 2, 10),
      description: 'The long one.\n\nSecond paragraph.',
    });
  });

  it('says plainly what isn’t a feed', () => {
    expect(() => parseFeed('<html><body>Hi</body></html>')).toThrow(
      "This address isn't a podcast feed",
    );
    expect(() => parseFeed('<rss><channel><title></title></channel></rss>')).toThrow(
      'This feed has no title',
    );
  });

  it('reads durations and descriptions', () => {
    expect(durationMs('03:05')).toBe(185_000);
    expect(durationMs('soon')).toBeNull();
    expect(cleanText('<ul><li>One</li><li>Two</li></ul>')).toBe('• One\n• Two');
  });
});

describe('book names', () => {
  it('tidies what catalogues call books and chapters', () => {
    expect(
      bookName('Count of Monte Cristo, The by Alexandre Dumas (1802 - 1870)', 'LibriVox'),
    ).toEqual({ title: 'The Count of Monte Cristo', author: 'Alexandre Dumas', edition: null });
    expect(bookName('Pride and Prejudice (version 3)', 'Austen, Jane')).toEqual({
      title: 'Pride and Prejudice',
      author: 'Jane Austen',
      edition: 'Version 3',
    });
    expect(chapterTitle('01 - Chapter 01', 'Moby Dick')).toBe('Chapter 1');
    expect(chapterTitle('Moby Dick - Chapter 003 - read by Ann', 'Moby Dick')).toBe('Chapter 3');
  });
});

describe('episode order', () => {
  const episode = (id: string, publishedAt: number | null, played = false) => ({
    id,
    podcastId: 'p',
    podcastTitle: 'Show',
    title: id,
    description: null,
    publishedAt,
    durationMs: null,
    positionMs: 0,
    played,
    artworkUrl: null,
    video: false,
    download: null,
    number: null,
  });

  it('sorts with missing values last and filters', () => {
    const listed = [episode('b', 2), episode('none', null), episode('c', 3, true)];
    expect(
      arrange(listed, { sort: 'date', descending: true, filters: [] }).map((each) => each.id),
    ).toEqual(['c', 'b', 'none']);
    expect(
      arrange(listed, { sort: 'date', descending: false, filters: ['unplayed'] }).map(
        (each) => each.id,
      ),
    ).toEqual(['b', 'none']);
  });

  it('goes on from the chapter after the last finished', () => {
    const chapter = (playedAt: number | null, positionMs = 0, listenedAt = playedAt) =>
      ({ playedAt, positionMs, listenedAt }) as StoredEpisode;
    expect(resumePoint([chapter(5), chapter(null), chapter(null)])).toBe(1);
    expect(resumePoint([chapter(5), chapter(null), chapter(null, 1000, 9)])).toBe(2);
    // Listening that stopped before the last chapter was finished gives way to the next one.
    expect(resumePoint([chapter(5), chapter(null), chapter(null, 1000, 3)])).toBe(1);
    expect(resumePoint([])).toBeNull();
  });
});

describe('podcasts', () => {
  it('searches directories, marks kept shows and keeps where listening stopped', async () => {
    const { podcasts, played, open } = await setUp({
      'podcast.directory': {
        search: () => [
          { title: 'Moon Talk', feedUrl: 'https://feeds.test/moon', author: 'Ann' },
          { title: 'Again', feedUrl: 'https://feeds.test/moon' },
          { title: '', feedUrl: 'https://feeds.test/nameless' },
        ],
      },
    });
    respond({ 'https://feeds.test/moon': () => new Response(FEED) });
    const found = await podcasts.directory('moon');
    expect(found).toEqual([expect.objectContaining({ title: 'Moon Talk', subscribed: false })]);

    const view = await podcasts.openFeed('https://feeds.test/moon');
    expect(view.episodes.map((episode) => episode.title)).toEqual([
      'Episode 2: Tides',
      'Episode 1',
    ]);
    podcasts.setSubscribed(view.id, true);
    expect(podcasts.subscriptions()).toEqual([
      expect.objectContaining({ title: 'Moon Talk & More', episodes: 2, unplayed: 2 }),
    ]);
    expect((await podcasts.directory('moon'))[0]?.subscribed).toBe(true);

    const first = view.episodes[0]!;
    podcasts.play(first.id);
    expect(played[0]).toMatchObject({ startMs: 0 });
    const input = played[0]!.items[0]!;
    expect(input).toMatchObject({ title: 'Episode 2: Tides', artist: 'Moon Talk & More' });
    const queued = itemOf('q1', input);
    expect(podcasts.spokenItem(queued.source)).toMatchObject({
      kind: 'podcast',
      episodeId: first.id,
    });

    podcasts.onPlayback(state({ positionMs: 0 }), queued);
    podcasts.onPlayback(state({ positionMs: 42_000 }), queued);
    expect((await podcasts.podcast(view.id, false)).episodes[0]?.positionMs).toBe(42_000);
    expect(podcasts.continueListening(10)).toEqual([
      expect.objectContaining({ kind: 'podcast', episodeId: first.id, positionMs: 42_000 }),
    ]);
    // Taken out of Continue: gone from it, its place kept, back once it's listened to again.
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(Date.now() + 1_000);
    expect(podcasts.hideFromContinue([`listening:${first.id}`])).toBe(1);
    expect(podcasts.continueListening(10)).toEqual([]);
    podcasts.play(first.id);
    expect(played[1]?.startMs).toBe(42_000);
    now.mockReturnValue(Date.now() + 60_000);
    podcasts.onPlayback(state({ positionMs: 60_000 }), queued);
    expect(podcasts.continueListening(10)).toHaveLength(1);
    now.mockRestore();

    podcasts.onPlayback(state({ positionMs: 590_000 }), queued);
    expect((await podcasts.podcast(view.id, false)).episodes[0]?.played).toBe(true);
    expect(
      open.core.context.store.get('podcasts', showIdOf('https://feeds.test/moon')),
    ).toBeTruthy();
  });

  it('merges progress and preferences made during overlapping reads, keeping a missing episode', async () => {
    const { podcasts, played, rates } = await setUp();
    const url = 'https://feeds.test/moon';
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(FEED));
    const { id, episodes } = await podcasts.openFeed(url);
    podcasts.setSubscribed(id, true);
    let one!: (r: Response) => void, two!: (r: Response) => void;
    fetch
      .mockImplementationOnce(
        () =>
          new Promise<Response>((r) => {
            one = r;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Response>((r) => {
            two = r;
          }),
      );
    const older = podcasts.podcast(id, true);
    const newer = podcasts.podcast(id, true);
    podcasts.setSubscribed(id, false);
    const episodeId = episodes[0]!.id;
    podcasts.play(episodeId);
    const item = itemOf('q1', played[0]!.items[0]!);
    podcasts.onPlayback(state({ rate: 1.1 }), item);
    podcasts.setSpeed(id, 1.75);
    podcasts.onPlayback(state({ positionMs: 42000, rate: 1.75 }), item);
    podcasts.setOrder(id, { sort: 'title', descending: false, filters: ['downloaded'] });
    two(new Response(FEED.replace('Moon Talk', 'New').replace(/<item>[\s\S]*?<\/item>/, '')));
    await newer;
    one(new Response(FEED));
    const after = await older;
    expect(after).toMatchObject({
      title: 'New & More',
      subscribed: false,
      speed: 1.75,
      order: { sort: 'title', filters: [] },
    });
    expect(after.episodes).toHaveLength(2);
    expect(after.episodes.find((e) => e.id === episodeId)).toMatchObject({
      positionMs: 42000,
      unlisted: true,
    });
    podcasts.onPlayback(state({ rate: 1.75 }), null);
    expect(rates).toEqual([1.75, 1.1]);
    podcasts.setOrder(id, null);
    fetch.mockResolvedValueOnce(new Response(FEED));
    const back = await podcasts.podcast(id, true);
    expect(back.customOrder).toBe(false);
    expect(back.episodes[0]).toMatchObject({ id: episodeId, positionMs: 42000 });
    expect(back.episodes[0]?.unlisted).toBeFalsy();
  });

  it('separates spoken speed and rewinds only after a long break, preserving an exact bookmark', async () => {
    const { podcasts, played, rates, open } = await setUp();
    const url = 'https://feeds.test/moon';
    respond({ [url]: () => new Response(FEED) });
    const { id, episodes } = await podcasts.openFeed(url);
    const episodeId = episodes[0]!.id;
    podcasts.setOptions(id, {
      ...podcasts.options(id),
      defaultSpeed: 1.4,
      introSeconds: 10,
      rewindSeconds: 15,
    });
    podcasts.play(episodeId);
    expect(played[0]!.startMs).toBe(10000);
    const queued = itemOf('q1', played[0]!.items[0]!);
    podcasts.onPlayback(state({ rate: 1.1 }), queued);
    podcasts.onPlayback(state({ rate: 1.4, positionMs: 42000 }), queued);
    podcasts.play(episodeId);
    expect(played[1]!.startMs).toBe(42000);
    vi.spyOn(open.core.context, 'now').mockReturnValue(open.core.context.now() + 301000);
    podcasts.play(episodeId);
    expect(played[2]!.startMs).toBe(27000);
    podcasts.play(episodeId, 4000);
    expect(played[3]!.startMs).toBe(4000);
    podcasts.onPlayback(state({ rate: 1.4 }), null);
    expect(rates).toEqual([1.4, 1.1]);
  });

  it('says when a feed’s site doesn’t let web pages read it', async () => {
    const { podcasts } = await setUp();
    respond({});
    await expect(podcasts.openFeed('https://closed.test/feed')).rejects.toThrow(
      "closed.test doesn't let web pages read this podcast's feed",
    );
  });

  it('says when no directory is installed', async () => {
    const { podcasts } = await setUp();
    await expect(podcasts.directory('moon')).rejects.toThrow('No podcast directory is installed');
  });
});

describe('audiobooks', () => {
  it('reads a book whose feed refuses web pages from its Internet Archive item', async () => {
    const { podcasts, played } = await setUp({
      'audiobook.directory': {
        search: () => ({
          books: [
            {
              id: 'moon_book_librivox',
              title: 'First Men in the Moon, The by H. G. Wells (1866 - 1946)',
              author: 'LibriVox',
              feedUrl: 'https://librivox.test/rss/1',
              artworkUrl: 'https://archive.org/services/img/moon_book_librivox',
            },
          ],
          hasMore: false,
        }),
      },
    });
    respond({
      'https://archive.org/metadata/moon_book_librivox': () =>
        Response.json({
          metadata: { title: 'The First Men in the Moon', creator: 'H. G. Wells' },
          files: [
            {
              name: 'moon_02_wells_64kb.mp3',
              format: '64Kbps MP3',
              title: '02 - Chapter 2',
              track: '2',
              length: '61.5',
            },
            {
              name: 'moon_01_wells_64kb.mp3',
              format: '64Kbps MP3',
              title: '01 - Chapter 1',
              track: '1',
              length: '1:00',
            },
            { name: 'moon_01_wells.mp3', format: '128Kbps MP3', title: 'Chapter 1' },
          ],
        }),
    });
    const page = await podcasts.bookDirectory('search', 'moon', 1);
    expect(page.books).toEqual([
      expect.objectContaining({
        title: 'The First Men in the Moon',
        author: 'H. G. Wells',
        source: 'Test books',
      }),
    ]);
    const id = await podcasts.openBook('https://librivox.test/rss/1');
    const book = podcasts.audiobook(id);
    expect(book.chapters.map((chapter) => chapter.title)).toEqual(['Chapter 1', 'Chapter 2']);
    expect(book.chapters[0]?.durationMs).toBe(60_000);
    expect(book.resume).toMatchObject({ number: 1, title: 'Chapter 1' });

    podcasts.setSubscribed(id, true);
    expect(podcasts.audiobooks()).toEqual([
      expect.objectContaining({ title: 'The First Men in the Moon', chapters: 2 }),
    ]);
    podcasts.playBook(id, null);
    expect(played[0]?.items.map((item) => [item.title, item.artist, item.album])).toEqual([
      ['Chapter 1', 'H. G. Wells', 'The First Men in the Moon'],
      ['Chapter 2', 'H. G. Wells', 'The First Men in the Moon'],
    ]);
    expect(played[0]?.items[0]?.source).toEqual({
      kind: 'url',
      url: 'https://archive.org/download/moon_book_librivox/moon_01_wells_64kb.mp3',
      headers: {},
    });
  });

  it('asks the source for chapters of a book without a feed', async () => {
    const { podcasts } = await setUp({
      'audiobook.directory': {
        popular: () => ({ books: [{ id: 'b1', title: 'Moon Poems' }], hasMore: true }),
        chapters: () => ({
          title: 'Moon Poems',
          author: 'Ann',
          chapters: [{ id: 'c1', title: 'Whole book', audioUrl: 'https://audio.test/b1.mp3' }],
        }),
      },
    });
    const page = await podcasts.bookDirectory('popular', '', 1);
    expect(page).toMatchObject({ hasMore: true });
    const feedUrl = page.books[0]!.feedUrl;
    expect(feedUrl).toBe('audiobook:dev.test/audiobook.directory#b1');
    const book = podcasts.audiobook(await podcasts.openBook(feedUrl));
    expect(book).toMatchObject({ title: 'Moon Poems', author: 'Ann', chapterCount: 1 });
  });
});
