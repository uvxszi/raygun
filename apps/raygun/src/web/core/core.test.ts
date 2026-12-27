import { commands, events } from '@raygun/bindings';
import type { EngineCommand, PlaybackState, TrackInput } from '@raygun/bindings';

import { ExtensionsService } from '../extensions/service';
import { NOT_ON_THE_WEB } from './fallback';
import { setRemoteState } from '../remoteState';
import { goesToApp } from '../remote/routing';
import { setRemoteHandler } from './index';
import { openCore } from '../test/webCore';
import type { TestCore } from '../test/webCore';

const track = (title: string, artist: string, extra: Partial<TrackInput> = {}): TrackInput => ({
  title,
  artist,
  album: null,
  durationMs: 200_000,
  artworkUrl: null,
  source: null,
  ...extra,
});

const ok = <T>(answer: { status: 'ok'; data: T } | { status: 'error'; error: unknown }): T => {
  if (answer.status !== 'ok') throw new Error(`expected ok, got ${String(answer.error)}`);
  return answer.data;
};

let open: TestCore | null = null;
const start = async (...args: Parameters<typeof openCore>) => {
  open?.ipc.uninstall();
  open = await openCore(...args);
  return open;
};

afterEach(() => {
  open?.ipc.uninstall();
  open = null;
});

describe('the web core behind the bindings', () => {
  it('says it is Raygun on the web', async () => {
    await start();
    const info = await commands.appInfo();
    expect(info).toMatchObject({ name: 'Raygun', version: '9.9.9', platform: 'web' });
    expect((await commands.deviceState()).foreground).toBe(true);
  });

  it('keeps settings across a reload, over Rust’s defaults', async () => {
    const first = await start();
    const defaults = await commands.settingsDefaults();
    expect(defaults.windowFrame).toBe('system');
    const changed = ok(await commands.settingsUpdate({ key: 'accent', value: 'teal' }));
    expect(changed.accent).toBe('teal');
    const tables = await first.saved();
    const setting = tables.setting?.find(([key]) => key === 'accent')?.[1] as {
      value: string;
      updated_at_hlc: bigint;
    };
    expect(setting.value).toBe('"teal"');
    expect(typeof setting.updated_at_hlc).toBe('bigint');

    await start(tables);
    const reloaded = ok(await commands.settingsGet());
    expect(reloaded.accent).toBe('teal');
    expect(reloaded.theme).toBe(defaults.theme);
  });

  it('turns the "No 18+" pill on with 18+ content, as Rust does', async () => {
    await start();
    const settings = ok(await commands.settingsUpdate({ key: 'showNsfw', value: true }));
    expect(settings.searchFilter.noAdult).toBe(true);
  });

  it('keeps stations playable and distinct across favorites, playlists and reloads', async () => {
    const first = await start();
    const station = (id: string) =>
      track(`Jazz FM (${id})`, '', {
        artist: null,
        durationMs: null,
        source: {
          kind: 'station',
          providerId: 'p',
          stationId: id,
          url: `https://radio.example/${id}`,
          hls: true,
        },
      });
    const london = station('London');
    const miami = station('Miami');
    ok(await commands.favoriteSet(london, true));
    ok(await commands.favoriteSet(miami, true));
    const list = ok(await commands.playlistCreate('Stations'));
    expect(ok(await commands.playlistAdd(list.id, [london, miami], false)).added).toBe(2);
    await start(await first.saved());
    expect(ok(await commands.favoritesList())).toHaveLength(2);
    ok(await commands.favoriteSet(london, false));
    const [left] = ok(await commands.favoritesList());
    expect(left).toMatchObject({ trackKey: 'station:id:1:p:Miami', source: miami.source });
    expect(ok(await commands.collectionsSaves(london))).toEqual({
      favorite: false,
      playlistIds: [list.id],
    });
    expect(ok(await commands.collectionsSaves({ ...miami, title: 'Another name' }))).toEqual({
      favorite: true,
      playlistIds: [list.id],
    });
    expect(ok(await commands.playlistGet(list.id)).items.map((item) => item.track.source)).toEqual([
      london.source,
      miami.source,
    ]);
  });

  it('keeps favorites and playlists', async () => {
    const first = await start();
    ok(await commands.favoriteSet(track('Song A', 'Artist'), true));
    ok(await commands.favoriteSet(track('Song B', 'Artist', { durationMs: 1234.6 }), true));
    // Favoriting again, under a decorated title, finds the same song.
    ok(await commands.favoriteSet(track('Song A - Remastered 2011', 'Artist'), true));
    const favorites = ok(await commands.favoritesList());
    expect(favorites.map((favorite) => favorite.title)).toEqual(['Song B', 'Song A']);
    expect(favorites[0]?.durationMs).toBe(1235);

    const playlist = ok(await commands.playlistCreate('  Road trip  '));
    expect(playlist.name).toBe('Road trip');
    const added = ok(
      await commands.playlistAdd(
        playlist.id,
        [track('Song A', 'Artist'), track('Song C', 'Other')],
        false,
      ),
    );
    expect(added).toEqual({ added: 2, already: 0 });
    const again = ok(await commands.playlistAdd(playlist.id, [track('Song A', 'Artist')], false));
    expect(again).toEqual({ added: 0, already: 1 });
    const saves = ok(await commands.collectionsSaves(track('Song A', 'Artist')));
    expect(saves).toEqual({ favorite: true, playlistIds: [playlist.id] });

    const detail = ok(await commands.playlistGet(playlist.id));
    const [first_, second] = detail.items;
    ok(await commands.playlistMoveItem(second!.id, first_!.id));
    const moved = ok(await commands.playlistGet(playlist.id));
    expect(moved.items.map((item) => item.track.title)).toEqual(['Song C', 'Song A']);

    await start(await first.saved());
    expect(ok(await commands.playlistsList()).map((list) => [list.name, list.itemCount])).toEqual([
      ['Road trip', 2],
    ]);
    ok(await commands.favoriteSet(track('Song A', 'Artist'), false));
    expect(ok(await commands.favoritesList()).map((favorite) => favorite.title)).toEqual([
      'Song B',
    ]);
    expect((await commands.playlistCreate('   ')).status).toBe('error');
  });

  it('answers commands it has no implementation of', async () => {
    await start();
    expect(ok(await commands.libraryStatus())).toEqual({
      roots: [],
      trackCount: 0,
      scanning: false,
    });
    const refused = await commands.podcastDownload('episode');
    expect(refused).toEqual({ status: 'error', error: NOT_ON_THE_WEB });
    await expect(commands.ttsSetAvailable(true)).resolves.toBeNull();
  });

  it("lets a remote answer first, with the page's own answer to fall back to", async () => {
    await start();
    const asked: string[] = [];
    setRemoteHandler((command, _args, local) => {
      asked.push(command);
      if (command === 'podcast_set_subscribed') return Promise.resolve(null);
      return command === 'library_status' ? local() : null;
    });
    try {
      expect(await commands.podcastSetSubscribed('feed', true)).toEqual({
        status: 'ok',
        data: null,
      });
      expect(ok(await commands.libraryStatus()).trackCount).toBe(0);
      ok(await commands.playlistsList());
      expect(asked).toEqual(['podcast_set_subscribed', 'library_status', 'playlists_list']);
    } finally {
      setRemoteHandler(null);
    }
  });

  it('resolves linked chapters and episodes on their app, plays here and serialises progress', async () => {
    const { core } = await start();
    const calls: Array<[string, Record<string, unknown>]> = [];
    const entry = {
      item: {
        ...track('A chapter', 'Reader'),
        explicit: false,
        mediaKind: 'audio',
        source: { kind: 'url', url: 'https://audio.test/a.mp3', headers: {} },
      },
      spoken: {
        kind: 'audiobook',
        episodeId: 'chapter',
        podcastId: 'book',
        show: 'Example',
        author: 'Reader',
      },
      resumeMs: 42000,
      speed: 1.5,
      options: {
        rewindSeconds: 10,
        introSeconds: 0,
        outroSeconds: 0,
        defaultSpeed: null,
        autoDownload: false,
        keepDownloads: 5,
      },
    };
    let release!: () => void;
    setRemoteState({ connected: true, deviceId: 'original' });
    setRemoteHandler((command, args) => {
      if (!goesToApp(command)) return null;
      calls.push([command, args]);
      if (command === 'spoken_resolve') {
        const answer = [structuredClone(entry)];
        if ((args.request as { kind: string }).kind === 'bookmark') {
          const next = structuredClone(entry);
          next.item.title = 'Following chapter';
          next.spoken.episodeId = 'next';
          answer.push(next);
        }
        return Promise.resolve(answer);
      }
      if (command === 'spoken_save_position' && !release)
        return new Promise<void>((done) => {
          release = done;
        });
      return Promise.resolve(null);
    });
    try {
      for (const command of [
        'radio_play',
        'podcast_play',
        'podcast_queue',
        'podcast_queue_picks',
        'audiobook_play',
        'spoken_play_from',
      ])
        expect(goesToApp(command)).toBe(false);
      ok(await commands.audiobookPlay('book', 'chapter'));
      expect(calls[0]).toEqual([
        'spoken_resolve',
        { request: { kind: 'audiobook', id: 'book', chapterId: 'chapter' } },
      ]);
      const item = core.playback.core.currentItem()!;
      expect(item.title).toBe('A chapter');
      expect(ok(await commands.spokenItem(structuredClone(item.source)))).toEqual(entry.spoken);
      expect(core.playback.core.state()).toMatchObject({ positionMs: 42000, rate: 1.5 });
      const loadId = core.playback.core.currentLoadId;
      core.playback.report({ loadId, event: { type: 'playing' } });
      core.playback.report({
        loadId,
        event: { type: 'progress', positionMs: 60000, durationMs: 100000 },
      });
      core.playback.report({
        loadId,
        event: { type: 'progress', positionMs: 99000, durationMs: 100000 },
      });
      expect(calls.slice(1)).toEqual([
        [
          'spoken_save_position',
          { podcastId: 'book', episodeId: 'chapter', positionMs: 60000, finished: false },
        ],
      ]);
      release();
      await vi.waitFor(() =>
        expect(calls[2]).toEqual([
          'spoken_save_position',
          expect.objectContaining({ finished: true }),
        ]),
      );
      ok(await commands.podcastQueue('ep', true));
      expect(core.playback.core.queue().items).toHaveLength(2);
      expect(calls[3]).toEqual([
        'spoken_resolve',
        { request: { kind: 'episode', episodeId: 'ep' } },
      ]);
      ok(await commands.spokenPlayFrom('chapter', 12_000));
      expect(calls[4]).toEqual([
        'spoken_resolve',
        { request: { kind: 'bookmark', episodeId: 'chapter' } },
      ]);
      expect(core.playback.core.state().positionMs).toBe(12_000);
      expect(core.playback.core.queue().items.map((item) => item.title)).toEqual([
        'A chapter',
        'Following chapter',
      ]);
      ok(await commands.podcastPlay('chapter'));
      setRemoteState({ connected: true, deviceId: 'other' });
      core.playback.report({
        loadId: core.playback.core.currentLoadId,
        event: { type: 'progress', positionMs: 67000, durationMs: 100000 },
      });
      expect(calls.filter(([name]) => name === 'spoken_save_position')).toHaveLength(2);
    } finally {
      setRemoteHandler(null);
      setRemoteState({ connected: false, deviceId: null });
    }
  });

  it('plays through the page’s engine and counts the play in history', async () => {
    await start();
    const loads: EngineCommand[] = [];
    const states: PlaybackState[] = [];
    const stopEngine = await events.engineCommandEvent.listen(({ payload }) => loads.push(payload));
    const stopState = await events.playbackStateEvent.listen(({ payload }) => states.push(payload));
    const song = track('Streamed', 'Artist', {
      source: { kind: 'url', url: 'https://example.com/song.mp3', headers: {} },
      durationMs: 100_000,
    });
    ok(await commands.favoriteSet(song, true));
    ok(
      await commands.collectionPlay({
        collection: { kind: 'favorites' },
        startIndex: 0,
        shuffle: false,
      }),
    );
    await vi.waitFor(() => expect(loads.some((command) => command.type === 'load')).toBe(true));
    const load = loads.find((command) => command.type === 'load');
    if (load?.type !== 'load') throw new Error('no load');
    expect(load.url).toBe('https://example.com/song.mp3');
    expect(load.autoplay).toBe(true);

    await commands.playbackEngineReport({ loadId: load.loadId, event: { type: 'playing' } });
    for (let position = 0; position <= 52_000; position += 1_000) {
      await commands.playbackEngineReport({
        loadId: load.loadId,
        event: { type: 'progress', positionMs: position, durationMs: 100_000 },
      });
    }
    await vi.waitFor(() => expect(states.at(-1)?.status).toBe('playing'));
    const history = ok(await commands.historyRecent(10));
    expect(history.map((entry) => entry.track.title)).toEqual(['Streamed']);
    // Taken out of Recently played, every play of it.
    expect(ok(await commands.historyRemove([history[0]!.track.trackKey, 'unknown']))).toBe(1);
    expect(ok(await commands.historyRecent(10))).toEqual([]);
    stopEngine();
    stopState();
  });

  it('says a song with nothing to play from can’t play here', async () => {
    await start();
    const states: PlaybackState[] = [];
    const stop = await events.playbackStateEvent.listen(({ payload }) => states.push(payload));
    await commands.playbackQueueTracks([track('Lookup only', 'Artist')], false);
    await commands.playbackControl({ type: 'play' });
    await vi.waitFor(() => expect(states.at(-1)?.status).toBe('error'));
    expect(states.at(-1)?.error).toMatch(/No source in this browser/);
    stop();
  });

  it('sends each music source’s answer as it comes', async () => {
    await start();
    const provider = {
      id: 'dev.test/songs',
      extensionId: 'dev.test',
      kind: 'music.metadata',
      name: 'Test songs',
      searchPill: null,
      adult: false,
    };
    const answer = { provider, tracks: [], error: null, fromListings: false };
    vi.spyOn(ExtensionsService.prototype, 'searchMusic').mockImplementation(
      async (_query, each) => {
        each?.(answer, 2);
        return [answer];
      },
    );
    const parts: unknown[] = [];
    const stop = await events.searchProgressEvent.listen(({ payload }) => parts.push(payload));
    const results = ok(await commands.onlineSearch(' moon ', true));
    expect(results.providers).toHaveLength(1);
    await vi.waitFor(() =>
      expect(parts).toEqual([
        { query: 'moon', total: 2, part: { kind: 'songs', unfiltered: false, result: answer } },
      ]),
    );
    stop();
    vi.restoreAllMocks();
  });
});
