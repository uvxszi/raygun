import { commands, events } from '@raygun/bindings';
import type { EngineCommand, PlaybackState, RadioStation } from '@raygun/bindings';

import { ExtensionsService } from '../extensions/service';
import { openCore } from '../test/webCore';
import type { TestCore } from '../test/webCore';
import { askOf, facetsOf, joinFacets, joinPages, pageOf } from './radio';

const PROVIDER = {
  id: 'dev.test/radio',
  extensionId: 'dev.test',
  kind: 'radio.directory',
  name: 'Test radio',
  searchPill: null,
  adult: false,
};

const station = (id: string, url: string): RadioStation => ({
  id,
  providerId: PROVIDER.id,
  providerName: PROVIDER.name,
  name: id,
  url,
  homepage: null,
  faviconUrl: null,
  country: null,
  countryCode: null,
  languages: [],
  tags: [],
  codec: null,
  bitrateKbps: null,
  hls: false,
  votes: null,
  clicks: null,
});

const ok = <T>(answer: { status: 'ok'; data: T } | { status: 'error'; error: unknown }): T => {
  if (answer.status !== 'ok') throw new Error(`expected ok, got ${String(answer.error)}`);
  return answer.data;
};

describe('radio answers, read as the app’s host reads them', () => {
  it('asks each list its own method', () => {
    expect(askOf({ list: 'search', value: ' jazz ', page: 0 })).toEqual([
      'search',
      { query: 'jazz', page: 1 },
    ]);
    expect(askOf({ list: 'country', value: 'DE', page: 2 })).toEqual([
      'browse',
      { by: 'country', value: 'DE', page: 2 },
    ]);
    expect(askOf({ list: 'trending', page: 1 })).toEqual(['top', { list: 'trending', page: 1 }]);
    expect(askOf({ list: 'votes', page: 1 })).toEqual(['top', { list: 'votes', page: 1 }]);
  });

  it('keeps stations that play, adult ones only with 18+ on', () => {
    const answer = {
      stations: [
        {
          id: 'a1',
          name: ' Jazz FM ',
          url: 'https://jazz.example/stream',
          favicon: 'https://jazz.example/logo.png',
          countryCode: 'gb',
          tags: 'jazz, smooth jazz,Jazz',
          languages: ['english'],
          codec: 'MP3',
          bitrateKbps: 128,
          votes: 12,
        },
        { id: 'a2', name: 'No stream' },
        { id: 'a1', name: 'Again', url: 'https://jazz.example/2' },
        { id: 'a3', name: 'FTP', url: 'ftp://x' },
        {
          id: 'a4',
          name: 'Night',
          url: 'http://night.example/live.m3u8',
          tags: ['Adult'],
          bitrateKbps: 0,
          countryCode: 'Germany',
        },
      ],
      hasMore: true,
    };
    const page = pageOf(answer, PROVIDER, false);
    expect(page.hasMore).toBe(true);
    expect(page.stations).toHaveLength(1);
    expect(page.stations[0]).toMatchObject({
      name: 'Jazz FM',
      countryCode: 'GB',
      tags: ['jazz', 'smooth jazz'],
      faviconUrl: 'https://jazz.example/logo.png',
      bitrateKbps: 128,
      providerName: 'Test radio',
    });
    const night = pageOf(answer, PROVIDER, true).stations[1];
    expect(night).toMatchObject({ hls: true, bitrateKbps: null, countryCode: null });
  });

  it('joins directories: each stream once, facet counts added', () => {
    const joined = joinPages([
      { stations: [station('a', 'https://a.example/live/')], hasMore: false },
      {
        stations: [station('a2', 'https://A.example/live'), station('c', 'https://c.example')],
        hasMore: true,
      },
    ]);
    expect(joined.stations.map((one) => one.id)).toEqual(['a', 'c']);
    expect(joined.hasMore).toBe(true);
    expect(
      joinFacets([
        facetsOf({ facets: [{ id: 'jazz', name: 'jazz', stations: 3 }, { name: 'rock' }] }),
        facetsOf({
          facets: [
            { id: 'Jazz', stations: 5 },
            { id: 'pop', stations: 4 },
          ],
        }),
      ]),
    ).toEqual([
      { id: 'jazz', name: 'jazz', stations: 8 },
      { id: 'pop', name: 'pop', stations: 4 },
      { id: 'rock', name: 'rock', stations: 0 },
    ]);
  });
});

describe('radio in the web core', () => {
  let open: TestCore | null = null;
  const played: string[] = [];

  beforeEach(async () => {
    played.length = 0;
    vi.spyOn(ExtensionsService.prototype, 'listed').mockImplementation(async (kind) =>
      kind === 'radio.directory' ? [{ info: PROVIDER, enabled: true }] : [],
    );
    vi.spyOn(ExtensionsService.prototype, 'call').mockImplementation(
      async (_provider, method, args) => {
        const asked = args as Record<string, unknown>;
        if (method === 'played') {
          played.push(String(asked.id));
          return null as never;
        }
        if (method === 'facets') {
          return { facets: [{ id: 'DE', name: 'Germany', stations: 9 }] } as never;
        }
        return {
          stations: [
            { id: `${method}-1`, name: 'One FM', url: 'https://one.example/live' },
            { id: `${method}-2`, name: 'Two FM', url: 'https://two.example/live.m3u8' },
          ],
          hasMore: method === 'top',
        } as never;
      },
    );
    open = await openCore();
  });

  afterEach(() => {
    open?.ipc.uninstall();
    open = null;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('lists stations and facets from the directories', async () => {
    const top = ok(await commands.radioStations({ list: 'votes', page: 1 }));
    expect(top.stations.map((one) => one.name)).toEqual(['One FM', 'Two FM']);
    expect(top.hasMore).toBe(true);
    expect(top.failures).toEqual([]);
    const found = ok(await commands.radioStations({ list: 'search', value: 'one', page: 1 }));
    expect(found.stations[0]?.id).toBe('search-1');
    expect(ok(await commands.radioFacets('country', ''))).toEqual([
      { id: 'DE', name: 'Germany', stations: 9 },
    ]);
  });

  it('plays a station live, tells its directory once, and connects it again when it drops', async () => {
    const loads: Extract<EngineCommand, { type: 'load' }>[] = [];
    const states: PlaybackState[] = [];
    const stopEngine = await events.engineCommandEvent.listen(({ payload }) => {
      if (payload.type === 'load') loads.push(payload);
    });
    const stopState = await events.playbackStateEvent.listen(({ payload }) => states.push(payload));
    const page = ok(await commands.radioStations({ list: 'votes', page: 1 }));
    await commands.radioPlay(page.stations, 1);
    await vi.waitFor(() => expect(loads).toHaveLength(1));
    const first = loads[0] as Extract<EngineCommand, { type: 'load' }>;
    expect(first).toMatchObject({
      url: 'https://two.example/live.m3u8',
      live: true,
      hls: true,
      title: 'Two FM',
    });

    await commands.playbackEngineReport({ loadId: first.loadId, event: { type: 'playing' } });
    await commands.playbackEngineReport({
      loadId: first.loadId,
      event: { type: 'progress', positionMs: 5_000, durationMs: 9_999 },
    });
    await vi.waitFor(() => expect(states.at(-1)).toMatchObject({ status: 'playing', live: true }));
    expect(states.at(-1)?.durationMs).toBeNull();
    expect(played).toEqual(['top-2']);

    await commands.playbackEngineReport({
      loadId: first.loadId,
      event: { type: 'error', message: 'dropped' },
    });
    await vi.waitFor(() => expect(states.at(-1)?.reconnecting).toBe(true));
    await vi.waitFor(() => expect(loads).toHaveLength(2), { timeout: 3_000 });
    const again = loads[1] as Extract<EngineCommand, { type: 'load' }>;
    await commands.playbackEngineReport({ loadId: again.loadId, event: { type: 'playing' } });
    await vi.waitFor(() => expect(states.at(-1)?.reconnecting).toBe(false));
    // Connecting again isn't another listen, and a station is never history.
    expect(played).toEqual(['top-2']);
    expect(ok(await commands.historyRecent(10))).toEqual([]);
    stopEngine();
    stopState();
  });

  it('uses a directory HLS hint even when a station URL has no suffix', async () => {
    const loads: EngineCommand[] = [];
    const stop = await events.engineCommandEvent.listen(({ payload }) => {
      if (payload.type === 'load') loads.push(payload);
    });
    await commands.radioPlay([{ ...station('hls', 'https://radio.example/live'), hls: true }], 0);
    await vi.waitFor(() => expect(loads[0]).toMatchObject({ type: 'load', hls: true, live: true }));
    stop();
  });

  it('tells no directory what plays in incognito', async () => {
    ok(await commands.incognitoSetEnabled(true));
    const loads: Extract<EngineCommand, { type: 'load' }>[] = [];
    const stop = await events.engineCommandEvent.listen(({ payload }) => {
      if (payload.type === 'load') loads.push(payload);
    });
    const page = ok(await commands.radioStations({ list: 'votes', page: 1 }));
    await commands.radioPlay(page.stations, 0);
    await vi.waitFor(() => expect(loads).toHaveLength(1));
    await commands.playbackEngineReport({
      loadId: (loads[0] as { loadId: number }).loadId,
      event: { type: 'playing' },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(played).toEqual([]);
    stop();
  });

  it('says when no radio source is installed', async () => {
    vi.spyOn(ExtensionsService.prototype, 'listed').mockResolvedValue([]);
    const answer = await commands.radioStations({ list: 'votes', page: 1 });
    expect(answer).toEqual({ status: 'error', error: 'No radio source is installed' });
  });
});
