import type { QueueItem, RadioStation } from '@raygun/bindings';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { clearRadioHistory, useRadioHistory } from './history';
import { AppShellWrapper } from '../shell/AppShell.test-wrapper';
import { bindingsMock, EMPTY_QUEUE, emitEvent, IDLE_STATE } from '../test/bindingsMock';
import { sourceExtension } from '../test/sourceExtension';

vi.mock('@raygun/bindings', async () => (await import('../test/bindingsMock')).bindingsMock);

const ok = <T,>(data: T) => ({ status: 'ok' as const, data });
const { commands } = bindingsMock;

const station = (id: string, name: string, extra: Partial<RadioStation> = {}): RadioStation => ({
  id,
  providerId: 'dev.raygun.radio-browser/stations',
  providerName: 'Radio Browser',
  name,
  url: `https://stream.example/${id}`,
  homepage: 'https://station.example',
  faviconUrl: null,
  country: 'Germany',
  countryCode: 'DE',
  languages: ['german'],
  tags: ['jazz', 'swing', 'bebop', 'more'],
  codec: 'MP3',
  bitrateKbps: 128,
  hls: false,
  votes: 10,
  clicks: 4,
  ...extra,
});

const STATIONS = [station('a', 'Jazz Radio'), station('b', 'Swing FM')];

const liveItem = (name: string): QueueItem => ({
  id: `id-${name}`,
  title: name,
  artist: null,
  album: null,
  durationMs: null,
  artworkUrl: null,
  mediaKind: 'audio',
  source: {
    kind: 'station',
    url: 'https://stream.example/a',
    stationId: 'a',
    providerId: 'dev.raygun.radio-browser/stations',
    homepage: 'https://station.example',
  },
});

describe('Internet radio', () => {
  beforeEach(() => {
    clearRadioHistory();
    AppShellWrapper.seedCore();
    commands.extensionsList.mockResolvedValue(ok([sourceExtension(['radio.directory'])]));
    commands.radioStations.mockResolvedValue(
      ok({ stations: STATIONS, hasMore: false, failures: [] }),
    );
    commands.radioFacets.mockResolvedValue(
      ok([
        { id: 'DE', name: 'Germany', stations: 6000 },
        { id: 'FR', name: 'France', stations: 3000 },
      ]),
    );
    commands.radioPlay.mockResolvedValue(undefined);
  });

  it('lists the top stations and plays the list from the one tapped', async () => {
    const user = userEvent.setup();
    await AppShellWrapper.mount('/radio');
    const list = await screen.findByTestId('station-list');
    expect(commands.radioStations).toHaveBeenCalledWith({ list: 'votes', value: '', page: 1 });
    const rows = within(list).getAllByTestId('station-row');
    expect(rows).toHaveLength(2);
    // Where it is, how it sounds, and three of its tags.
    expect(within(rows[0] as HTMLElement).getByText('Germany · MP3 128 kbps')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText('bebop')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).queryByText('more')).not.toBeInTheDocument();

    await user.click(within(list).getByRole('button', { name: 'Play Swing FM' }));
    expect(commands.radioPlay).toHaveBeenCalledWith(STATIONS, 1);
  });

  it('saves a manual stream and backup without a directory', async () => {
    const user = userEvent.setup();
    commands.extensionsList.mockResolvedValue(ok([]));
    await AppShellWrapper.mount('/radio');
    await user.click(await screen.findByRole('button', { name: 'Add station' }));
    const form = await screen.findByRole('dialog', { name: 'Add station' });
    await user.type(within(form).getByLabelText('Station name (optional)'), 'Local news');
    await user.type(within(form).getByLabelText('Stream URL'), 'https://radio.test/live');
    await user.type(
      within(form).getByLabelText('Backup stream URL (optional)'),
      'https://radio.test/alt.m3u8',
    );
    await user.click(within(form).getByRole('button', { name: 'Save to Favorites' }));
    expect(commands.favoritesSetMany).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          title: 'Local news',
          source: expect.objectContaining({
            kind: 'station',
            url: 'https://radio.test/live',
            alternates: [{ url: 'https://radio.test/alt.m3u8', hls: true }],
          }),
        }),
      ],
      true,
    );
  });

  it('offers a direct directory install and a refreshed catalog', async () => {
    const user = userEvent.setup();
    commands.extensionsList.mockResolvedValue(ok([]));
    const entry = {
      id: 'dev.raygun.radio-browser',
      repoId: 'paraline',
      name: 'Radio Browser',
      state: 'available',
    };
    commands.extensionCatalog.mockImplementation(async (refresh: boolean) =>
      ok([{ entries: refresh ? [entry] : [], repo: { id: 'paraline' } }]),
    );
    await AppShellWrapper.mount('/radio');
    await user.click(await screen.findByRole('button', { name: 'Refresh sources' }));
    await user.click(await screen.findByRole('button', { name: 'Install Radio Browser' }));
    expect(commands.extensionInstall).toHaveBeenCalledWith('paraline', entry.id);
  });

  it('does not keep the station or its titles in incognito', async () => {
    commands.incognitoStatus.mockResolvedValue({ on: true, sinceMs: 1 });
    await AppShellWrapper.mount('/radio');
    await screen.findByTestId('station-list');
    act(() => {
      emitEvent('queueEvent', { ...EMPTY_QUEUE, items: [liveItem('Private')], order: [0] });
      emitEvent('playbackStateEvent', {
        ...IDLE_STATE,
        status: 'playing',
        currentItemId: 'id-Private',
        live: true,
        streamTitle: 'Secret song',
      });
    });
    await screen.findByText('Secret song');
    expect(useRadioHistory.getState()).toEqual({ stations: [], songs: [] });
  });

  it('lists stations by country', async () => {
    const user = userEvent.setup();
    await AppShellWrapper.mount('/radio?tab=countries');
    const facets = await screen.findByTestId('radio-facets');
    expect(commands.radioFacets).toHaveBeenCalledWith('country', '');
    await user.type(screen.getByRole('searchbox', { name: 'Find a country' }), 'fra');
    expect(await within(facets).findByText('France')).toBeInTheDocument();
    expect(within(facets).queryByText('Germany')).not.toBeInTheDocument();
    await user.click(within(facets).getByRole('link', { name: /France/ }));
    await screen.findByTestId('station-list');
    expect(commands.radioStations).toHaveBeenLastCalledWith({
      list: 'country',
      value: 'FR',
      page: 1,
    });
  });

  it('finds stations in Search → Audio → Stations', async () => {
    await AppShellWrapper.mount('/browse?tab=search&type=music&view=stations&q=jazz');
    await screen.findByTestId('station-list');
    expect(commands.radioStations).toHaveBeenCalledWith({ list: 'search', value: 'jazz', page: 1 });
  });

  it('points to Browse when no radio source is installed', async () => {
    commands.extensionsList.mockResolvedValue(ok([]));
    await AppShellWrapper.mount('/radio');
    expect(await screen.findByTestId('no-sources')).toBeInTheDocument();
    expect(commands.radioStations).not.toHaveBeenCalled();
  });

  it('shows a station live: no seek bar, what it plays now, no download', async () => {
    await AppShellWrapper.mount();
    act(() => {
      emitEvent('queueEvent', { ...EMPTY_QUEUE, items: [liveItem('Jazz Radio')], order: [0] });
      emitEvent('playbackStateEvent', {
        ...IDLE_STATE,
        status: 'playing',
        currentItemId: 'id-Jazz Radio',
        positionMs: 30_000,
        durationMs: null,
        live: true,
        streamTitle: 'Miles Davis - So What',
      });
    });
    const bar = await screen.findByTestId('mini-player');
    expect(await within(bar).findByText('Miles Davis - So What')).toBeInTheDocument();
    expect(within(bar).queryByRole('slider', { name: 'Seek' })).not.toBeInTheDocument();
    expect(within(bar).queryByRole('button', { name: /Download/ })).not.toBeInTheDocument();

    act(() => {
      emitEvent('playbackStateEvent', {
        ...IDLE_STATE,
        status: 'buffering',
        currentItemId: 'id-Jazz Radio',
        durationMs: null,
        live: true,
        reconnecting: true,
      });
    });
    expect(await within(bar).findByText('Connecting again…')).toBeInTheDocument();
  });

  it("offers a station's own menu: no download, edits or lyrics", async () => {
    const user = userEvent.setup();
    await AppShellWrapper.mount('/radio');
    const list = await screen.findByTestId('station-list');
    await user.click(within(list).getAllByRole('button', { name: /More for/ })[0] as HTMLElement);
    const more = await screen.findByTestId('track-more-actions');
    expect(
      within(more).getByRole('button', { name: "Open the station's website" }),
    ).toBeInTheDocument();
    expect(within(more).getByRole('button', { name: 'Play next' })).toBeInTheDocument();
    expect(within(more).queryByRole('button', { name: 'Download' })).not.toBeInTheDocument();
    expect(within(more).queryByRole('button', { name: /Edit/ })).not.toBeInTheDocument();
  });
});
