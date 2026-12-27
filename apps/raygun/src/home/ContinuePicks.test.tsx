import type { ContinueWatching, ListeningItem, SavedTrack } from '@raygun/bindings';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { AppShellWrapper } from '../shell/AppShell.test-wrapper';
import { bindingsMock, emitEvent } from '../test/bindingsMock';
import { libraryEntry } from '../test/libraryEntry';

vi.mock('@raygun/bindings', async () => (await import('../test/bindingsMock')).bindingsMock);

const ok = <T,>(data: T) => ({ status: 'ok' as const, data });
const { commands } = bindingsMock;

const reading = [
  {
    medium: 'manga',
    entry: libraryEntry({ titleId: 't1', title: 'Frieren', lastReadAt: 2, sourceId: 's' }),
  },
  {
    medium: 'novel',
    entry: libraryEntry({ titleId: 't2', title: 'Dracula', lastReadAt: 1, sourceId: 's' }),
  },
];

const episode: ListeningItem = {
  kind: 'podcast',
  podcastId: 'p1',
  episodeId: 'e7',
  title: 'Episode Seven',
  show: 'The Example Show',
  author: null,
  artworkUrl: null,
  positionMs: 1_000,
  durationMs: 60_000,
  chapter: null,
  chapters: null,
  listenedAt: 1,
};

const saved = (title: string): SavedTrack => ({
  trackKey: `nina simone|${title.toLowerCase()}`,
  title,
  artist: 'Nina Simone',
  album: null,
  durationMs: 180_000,
  artworkUrl: null,
  source: null,
  local: false,
  addedAt: null,
  playCount: 0,
});

/** A finger held on an element, then let go (its release clicks). */
const hold = async (element: HTMLElement) => {
  fireEvent.pointerDown(element, { pointerType: 'touch', clientX: 5, clientY: 5 });
  await act(() => new Promise((resolve) => setTimeout(resolve, 420)));
  fireEvent.pointerUp(element);
  fireEvent.click(element);
};

const book: ListeningItem = {
  ...episode,
  kind: 'audiobook',
  podcastId: 'b1',
  episodeId: 'c4',
  title: 'Chapter 4',
  show: 'Pride and Prejudice',
  chapter: 4,
  chapters: 37,
};

const film: ContinueWatching = {
  key: 'source:films:film1',
  title: 'A film',
  sourceId: 'films',
  remoteId: 'film1',
  subtitle: null,
  poster: 'https://example.org/poster.jpg',
  positionMs: 1200,
  durationMs: 4000,
  updatedAt: 10,
  watched: false,
};

describe('Continue where you left off', () => {
  beforeEach(() => {
    AppShellWrapper.seedCore();
    commands.continueReading.mockResolvedValue(ok(reading));
    commands.videoContinueWatching.mockResolvedValue(ok([film]));
    commands.podcastContinueListening.mockResolvedValue(ok([book, episode]));
    commands.historyRecent.mockResolvedValue(ok([{ track: saved('Sinnerman'), playedAt: 8 }]));
  });

  it('links the thumbnail and text to each page without resuming', async () => {
    const user = userEvent.setup();
    const router = await AppShellWrapper.mount('/');
    const row = within(await screen.findByTestId('continue-all'));
    for (const [name, page] of [
      ['Pride and Prejudice', '/audiobook?id=b1'],
      ['Episode Seven', '/podcast?id=p1'],
      ['Frieren', '/manga/title?source=s&id=r'],
      ['Dracula', '/novel/title?source=s&id=r'],
      ['Sinnerman', '/artist?name=Nina+Simone'],
      ['A film', '/watch/video?source=films&id=film1'],
    ] as const) {
      const link = await row.findByRole('link', { name });
      expect(link).toHaveAttribute('href', page);
      expect(within(link).queryByRole('button')).toBeNull();
    }
    const cover = within(row.getByRole('link', { name: film.title })).getByTestId('artwork-image');
    await user.click(cover);
    await waitFor(() => expect(router.state.location.pathname).toBe('/watch/video'));
    expect(commands.videoResume).not.toHaveBeenCalled();
    expect(commands.videoSourceWatch).not.toHaveBeenCalled();
  });

  it('keeps a separate keyboard-accessible play button that resumes the video', async () => {
    const user = userEvent.setup();
    await AppShellWrapper.mount('/');
    const row = within(await screen.findByTestId('continue-all'));
    (await row.findByRole('button', { name: 'Resume A film' })).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(commands.videoResume).toHaveBeenCalledWith(film.key));
    expect(commands.videoResume).toHaveBeenCalledTimes(1);
  });

  it('holds, picks across formats, selects all shown and keeps playback and reading progress', async () => {
    const user = userEvent.setup();
    const router = await AppShellWrapper.mount('/');
    const row = within(await screen.findByTestId('continue-all'));
    await hold(await row.findByRole('link', { name: film.title }));
    await user.click(row.getByRole('link', { name: 'Frieren' }));
    await user.click(row.getByRole('checkbox', { name: 'Pick Episode Seven' }));
    await user.click(row.getByRole('button', { name: 'Audiobooks' }));
    const bar = within(row.getByRole('toolbar'));
    await user.click(bar.getByRole('button', { name: 'Select all' }));
    expect(bar.getByText('4 selected')).toBeInTheDocument();
    expect(row.queryByRole('button', { name: /^Resume / })).toBeNull();
    expect(router.state.location.pathname).toBe('/');
    expect(commands.videoResume).not.toHaveBeenCalled();
    expect(commands.libraryContinue).not.toHaveBeenCalled();
    commands.podcastContinueListening.mockResolvedValue(ok([]));
    commands.continueReading.mockResolvedValue(ok(reading.slice(1)));
    await user.click(bar.getByRole('button', { name: 'Remove from Continue' }));
    await waitFor(() => expect(row.queryByRole('toolbar')).toBeNull());
    expect(commands.continueHide).toHaveBeenCalledWith([
      'reading:t1',
      'listening:b1',
      'listening:e7',
    ]);
    expect(commands.videoRemoveMany).not.toHaveBeenCalled();
    expect(commands.videoRemove).not.toHaveBeenCalled();
    expect(commands.libraryRemove).not.toHaveBeenCalled();
    expect(commands.podcastForgetPosition).not.toHaveBeenCalled();
    expect(row.queryByText(film.title)).toBeNull();
    expect(row.getByText('Dracula')).toBeInTheDocument();
    expect(row.getByText('Sinnerman')).toBeInTheDocument();
  });

  it('hides one song via its menu, preserving history and showing it again after a later play', async () => {
    const user = userEvent.setup();
    await AppShellWrapper.mount('/');
    const row = within(await screen.findByTestId('continue-all'));
    await user.click(await row.findByRole('button', { name: 'Options for Sinnerman' }));
    await user.click(screen.getByRole('menuitem', { name: 'Remove from Continue' }));
    await waitFor(() => expect(row.queryByText('Sinnerman')).toBeNull());
    expect(
      within(screen.getByTestId('recently-played')).getByText('Sinnerman'),
    ).toBeInTheDocument();
    expect(commands.historyRemove).not.toHaveBeenCalled();
    expect(commands.collectionPlay).not.toHaveBeenCalled();
    cleanup();
    await AppShellWrapper.mount('/');
    const restored = within(await screen.findByTestId('continue-all'));
    expect(restored.queryByText('Sinnerman')).toBeNull();
    cleanup();
    commands.historyRecent.mockResolvedValue(ok([{ track: saved('Sinnerman'), playedAt: 11 }]));
    await AppShellWrapper.mount('/');
    expect(
      await within(await screen.findByTestId('continue-all')).findByText('Sinnerman'),
    ).toBeInTheDocument();
  });

  it('keeps picks for retry if hiding fails, then removes the spoken entry and its song duplicate', async () => {
    const user = userEvent.setup();
    commands.historyRecent.mockResolvedValue(
      ok([{ track: { ...saved(episode.title), artist: episode.show }, playedAt: 5 }]),
    );
    commands.continueHide.mockResolvedValueOnce({ status: 'error', error: 'Try again later' });
    await AppShellWrapper.mount('/');
    const row = within(await screen.findByTestId('continue-all'));
    await user.click(await row.findByRole('checkbox', { name: 'Pick A film' }));
    await user.click(row.getByRole('checkbox', { name: 'Pick Episode Seven' }));
    const remove = row.getByRole('button', { name: 'Remove from Continue' });
    await user.click(remove);
    expect(await screen.findByText('Try again later')).toBeInTheDocument();
    expect(row.getByText('2 selected')).toBeInTheDocument();
    expect(row.getByText(film.title)).toBeInTheDocument();
    commands.podcastContinueListening.mockResolvedValue(ok([book]));
    await user.click(remove);
    await waitFor(() => expect(row.queryByRole('toolbar')).toBeNull());
    expect(row.queryByText(film.title)).toBeNull();
    expect(row.queryByText(episode.title)).toBeNull();
    expect(commands.historyRemove).not.toHaveBeenCalled();
  });

  it('opens a source album from its song card without playing it', async () => {
    const user = userEvent.setup();
    commands.historyRecent.mockResolvedValue(
      ok([{ track: { ...saved('Sinnerman'), album: 'Pastel Blues' }, playedAt: 11 }]),
    );
    commands.musicFindAlbum.mockResolvedValue(ok({ provider: { id: 'catalog' }, id: 'record' }));
    const router = await AppShellWrapper.mount('/');
    const row = within(await screen.findByTestId('continue-all'));
    await user.click(await row.findByRole('button', { name: 'Sinnerman' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/music/album'));
    expect(router.state.location.search).toEqual({ provider: 'catalog', id: 'record' });
    expect(commands.collectionPlay).not.toHaveBeenCalled();
  });

  it('keeps Play separate even if the source no longer has a title page', async () => {
    const user = userEvent.setup();
    commands.continueReading.mockResolvedValue(ok([]));
    commands.historyRecent.mockResolvedValue(ok([]));
    commands.podcastContinueListening.mockResolvedValue(ok([]));
    commands.videoContinueWatching.mockResolvedValue(
      ok([{ ...film, sourceId: null, remoteId: null }]),
    );
    const router = await AppShellWrapper.mount('/');
    const row = within(await screen.findByRole('region', { name: 'Continue watching' }));
    expect(row.getByRole('button', { name: 'Resume A film' })).toBeInTheDocument();
    await user.click(row.getByTestId('continue-card'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/watch/history'));
    expect(commands.videoResume).not.toHaveBeenCalled();
  });

  it('keeps hidden videos out when Home switches back to a single row and until watched again', async () => {
    const user = userEvent.setup();
    commands.historyRecent.mockResolvedValue(ok([]));
    commands.podcastContinueListening.mockResolvedValue(ok([]));
    const link = {
      ...film,
      key: 'url:https://example.org/private.mp4',
      link: true,
      title: 'A link',
    };
    commands.videoContinueWatching.mockResolvedValue(ok([film, link]));
    await AppShellWrapper.mount('/');
    const row = within(await screen.findByTestId('continue-all'));
    await user.click(row.getByRole('button', { name: 'Options for A link' }));
    await user.click(screen.getByRole('menuitem', { name: 'Select' }));
    await user.click(row.getByRole('button', { name: 'Comics' }));
    await user.click(row.getByRole('button', { name: 'More for Continue where you left off' }));
    await user.click(screen.getByRole('menuitem', { name: 'Select all' }));
    await user.click(row.getByRole('button', { name: 'Books' }));
    await user.click(row.getByRole('link', { name: 'Dracula' }));
    commands.continueReading.mockResolvedValue(ok([]));
    await user.click(row.getByRole('button', { name: 'Remove from Continue' }));
    const videos = within(await screen.findByRole('region', { name: 'Continue watching' }));
    expect(videos.getByText(film.title)).toBeInTheDocument();
    expect(videos.queryByText(link.title)).toBeNull();
    expect(localStorage.getItem('raygun.home.hiddenContinue')).not.toContain('private.mp4');
    commands.videoContinueWatching.mockResolvedValue(ok([film, { ...link, updatedAt: 12 }]));
    emitEvent('watchChangedEvent', link.key);
    expect(await videos.findByText(link.title)).toBeInTheDocument();
    await user.click(videos.getByRole('button', { name: 'Options for A link' }));
    await user.click(screen.getByRole('menuitem', { name: 'Remove from Continue watching' }));
    await waitFor(() => expect(videos.queryByText(link.title)).toBeNull());
    expect(commands.videoRemove).not.toHaveBeenCalled();
    await user.click(videos.getByRole('checkbox', { name: 'Select A film' }));
    await user.click(videos.getByRole('button', { name: 'Remove from Continue' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Continue watching' })).toBeNull(),
    );
    expect(commands.videoRemoveMany).not.toHaveBeenCalled();
  });
});

describe("Home's Continue rows: one item's menu and holding", () => {
  beforeEach(() => {
    AppShellWrapper.seedCore();
  });

  it('combines formats by activity, filters and resumes the right episode', async () => {
    const user = userEvent.setup();
    commands.continueReading.mockResolvedValue(ok(reading));
    commands.podcastContinueListening.mockResolvedValue(ok([{ ...episode, listenedAt: 9 }]));
    commands.historyRecent.mockResolvedValue(ok([{ track: saved('Sinnerman'), playedAt: 8 }]));
    await AppShellWrapper.mount('/');
    const row = await screen.findByTestId('continue-all');
    await within(row).findByRole('button', { name: 'Comics' });
    expect(
      within(row)
        .getAllByRole('button', { name: /^Resume / })
        .map((btn) => btn.getAttribute('aria-label')),
    ).toEqual(['Resume Episode Seven', 'Resume Sinnerman', 'Resume Frieren', 'Resume Dracula']);
    await user.click(within(row).getByRole('button', { name: 'Podcasts' }));
    expect(within(row).queryByText('Sinnerman')).not.toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Resume Episode Seven' }));
    await waitFor(() => expect(commands.podcastPlay).toHaveBeenCalledWith('e7'));
  });

  it('takes one episode or one book out of Continue listening from its menu', async () => {
    const user = userEvent.setup();
    commands.podcastContinueListening.mockResolvedValue(ok([book, episode]));
    await AppShellWrapper.mount('/');
    const row = await screen.findByTestId('continue-listening');
    for (const [name, key] of [
      ['Pride and Prejudice: Chapter 4', 'listening:b1'],
      ['The Example Show: Episode Seven', 'listening:e7'],
    ] as const) {
      await user.click(within(row).getByRole('button', { name: `Options for ${name}` }));
      await user.click(screen.getByRole('menuitem', { name: 'Remove from Continue' }));
      await waitFor(() => expect(commands.continueHide).toHaveBeenCalledWith([key]));
    }
    expect(commands.podcastForgetPosition).not.toHaveBeenCalled();
  });

  it('picks a Continue listening card held by a finger, then more by taps, and removes them', async () => {
    const user = userEvent.setup();
    commands.podcastContinueListening.mockResolvedValue(ok([book, episode]));
    await AppShellWrapper.mount('/');
    const row = await screen.findByTestId('continue-listening');
    const [bookCard, episodeCard] = within(row).getAllByTestId('listening-card');
    await hold(bookCard!);
    expect(commands.audiobookPlay).not.toHaveBeenCalled();
    expect(await within(row).findByText('1 selected')).toBeInTheDocument();
    await user.click(episodeCard!);
    expect(commands.podcastPlay).not.toHaveBeenCalled();
    expect(within(row).getByText('2 selected')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Remove from Continue' }));
    await waitFor(() =>
      expect(commands.continueHide).toHaveBeenCalledWith(['listening:b1', 'listening:e7']),
    );
  });

  it("starts picking from a card's Select and takes everything with the row's Select all", async () => {
    const user = userEvent.setup();
    commands.continueReading.mockResolvedValue(ok(reading));
    await AppShellWrapper.mount('/');
    const row = await screen.findByTestId('continue-reading');
    await user.click(within(row).getByRole('button', { name: 'Options for Frieren' }));
    await user.click(screen.getByRole('menuitem', { name: 'Select' }));
    expect(await within(row).findByText('1 selected')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'More for Continue reading' }));
    await user.click(screen.getByRole('menuitem', { name: 'Select all' }));
    expect(await within(row).findByText('2 selected')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Remove from Continue' }));
    await waitFor(() =>
      expect(commands.continueHide).toHaveBeenCalledWith(['reading:t1', 'reading:t2']),
    );
  });

  it('takes one title out of Continue reading from its menu', async () => {
    const user = userEvent.setup();
    commands.continueReading.mockResolvedValue(ok(reading));
    await AppShellWrapper.mount('/');
    const row = await screen.findByTestId('continue-reading');
    await user.click(within(row).getByRole('button', { name: 'Options for Dracula' }));
    await user.click(screen.getByRole('menuitem', { name: 'Remove from Continue' }));
    await waitFor(() => expect(commands.continueHide).toHaveBeenCalledWith(['reading:t2']));
  });

  it("holds a song to pick it, and removes one from Recently played in the song's menu", async () => {
    const user = userEvent.setup();
    commands.historyRecent.mockResolvedValue(
      ok([
        { track: saved('Sinnerman'), playedAt: 2 },
        { track: saved('Feeling Good'), playedAt: 1 },
      ]),
    );
    await AppShellWrapper.mount('/');
    const recent = await screen.findByTestId('recently-played');
    await hold((await within(recent).findAllByTestId('saved-track-row'))[0]!);
    expect(commands.collectionPlay).not.toHaveBeenCalled();
    expect(await within(recent).findByText('1 selected')).toBeInTheDocument();
    await user.keyboard('{Escape}');

    await user.click(within(recent).getByRole('button', { name: 'More for Feeling Good' }));
    await user.click(await screen.findByRole('button', { name: 'Hide until played again' }));
    expect(commands.historyRemove).not.toHaveBeenCalled();
    await waitFor(() => expect(within(recent).queryByText('Feeling Good')).toBeNull());
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await within(recent).findByText('Feeling Good')).toBeInTheDocument();
  });
});

describe("Home's Continue rows: picking and the bar", () => {
  beforeEach(() => {
    AppShellWrapper.seedCore();
  });

  it('takes picked titles out of Continue reading, keeping their places', async () => {
    const user = userEvent.setup();
    commands.continueReading.mockResolvedValue(ok(reading));
    await AppShellWrapper.mount('/');
    const row = await screen.findByTestId('continue-reading');
    expect(within(row).queryByTestId('continue-pick-bar')).not.toBeInTheDocument();

    await user.click(within(row).getByRole('checkbox', { name: 'Pick Frieren' }));
    const bar = await within(row).findByRole('toolbar', { name: 'Continue reading: actions' });
    expect(within(bar).getByText('1 selected')).toBeInTheDocument();
    await user.click(within(bar).getByRole('button', { name: 'Remove from Continue' }));
    await waitFor(() => expect(commands.continueHide).toHaveBeenCalledWith(['reading:t1']));
    await waitFor(() =>
      expect(within(row).queryByTestId('continue-pick-bar')).not.toBeInTheDocument(),
    );
  });

  it('marks picked comics and books read, each through its own medium', async () => {
    const user = userEvent.setup();
    commands.continueReading.mockResolvedValue(ok(reading));
    commands.libraryMarkRead.mockResolvedValue(ok(null));
    await AppShellWrapper.mount('/');
    const row = await screen.findByTestId('continue-reading');
    await user.click(within(row).getByRole('checkbox', { name: 'Pick Frieren' }));
    const bar = await within(row).findByRole('toolbar');
    await user.click(within(bar).getByRole('button', { name: 'Select all' }));
    await user.click(within(bar).getByRole('button', { name: 'Mark as read' }));
    await waitFor(() =>
      expect(commands.libraryMarkRead).toHaveBeenCalledWith('manga', ['t1'], true),
    );
    expect(commands.libraryMarkRead).toHaveBeenCalledWith('novel', ['t2'], true);
  });

  it('asks before taking picked titles out of the library', async () => {
    const user = userEvent.setup();
    commands.continueReading.mockResolvedValue(ok(reading));
    commands.libraryRemove.mockResolvedValue(ok(null));
    await AppShellWrapper.mount('/');
    const row = await screen.findByTestId('continue-reading');
    await user.click(within(row).getByRole('checkbox', { name: 'Pick Dracula' }));
    await user.click(await within(row).findByRole('button', { name: 'Remove from library' }));
    expect(commands.libraryRemove).not.toHaveBeenCalled();
    const ask = within(row).getByRole('alertdialog');
    await user.click(within(ask).getByRole('button', { name: 'Remove from library' }));
    await waitFor(() =>
      expect(commands.libraryRemove).toHaveBeenCalledWith('novel', ['t2'], true, false),
    );
  });

  it('marks picked episodes played and takes others out of Continue listening', async () => {
    const user = userEvent.setup();
    commands.podcastContinueListening.mockResolvedValue(ok([episode]));
    commands.podcastSetPlayedPicks.mockResolvedValue(ok(1));
    await AppShellWrapper.mount('/');
    const row = await screen.findByTestId('continue-listening');
    await user.click(
      within(row).getByRole('checkbox', { name: 'Pick The Example Show: Episode Seven' }),
    );
    await user.click(await within(row).findByRole('button', { name: 'Mark as played' }));
    await waitFor(() =>
      expect(commands.podcastSetPlayedPicks).toHaveBeenCalledWith(
        { shows: [], episodes: ['e7'] },
        true,
      ),
    );

    await user.click(
      within(row).getByRole('checkbox', { name: 'Pick The Example Show: Episode Seven' }),
    );
    await user.click(await within(row).findByRole('button', { name: 'Remove from Continue' }));
    await waitFor(() => expect(commands.continueHide).toHaveBeenCalledWith(['listening:e7']));
  });

  it('takes picked songs out of Recently played', async () => {
    const user = userEvent.setup();
    commands.historyRecent.mockResolvedValue(
      ok([
        { track: saved('Sinnerman'), playedAt: 2 },
        { track: saved('Feeling Good'), playedAt: 1 },
      ]),
    );
    await AppShellWrapper.mount('/');
    const recent = await screen.findByTestId('recently-played');
    await user.click(await within(recent).findByRole('checkbox', { name: 'Pick Feeling Good' }));
    await user.click(
      await within(recent).findByRole('button', { name: 'Hide until played again' }),
    );
    expect(commands.historyRemove).not.toHaveBeenCalled();
    await waitFor(() => expect(within(recent).queryByText('Feeling Good')).toBeNull());
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await within(recent).findByText('Feeling Good')).toBeInTheDocument();
    expect(commands.collectionPlay).not.toHaveBeenCalled();
  });
});
