import { commands } from '@raygun/bindings';
import type { HistoryEntry, ListeningItem, SavedTrack } from '@raygun/bindings';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';

import { usePlayAudiobook } from '../audiobooks/useAudiobooks';
import { HOME_HISTORY_LIMIT, playCollection, useHistory } from '../collections/useCollections';
import { unwrapResult } from '../lib/commandResult';
import { ROUTES } from '../manga/medium';
import { entryPage, useOpenTitlePage } from '../manga/titleMenu';
import { fetchContinue } from '../manga/useLibraryActions';
import { creditedArtists } from '../music/artists';
import { useHidden } from '../music/hidden';
import { goToAlbum } from '../music/trackMenu';
import { formatTime } from '../player/formatTime';
import { useSpokenItem } from '../player/spoken';
import { sendControl, useCurrentItem, usePlayerSelect } from '../player/usePlayback';
import { useContinueListening, usePlayEpisode, usePodcastEvents } from '../podcasts/usePodcasts';
import { searchLink } from '../search/searchTypes';
import { useSettings } from '../settings/useSettings';
import { entryPage as videoPage } from '../watch/continueEntry';
import { useContinueWatching, useResumeVideo } from '../watch/useWatch';
import type { RowLink } from './homeRows';
import { useContinueVisibility, useRecentVisibility, videoActivity } from './recentVisibility';
import { CONTINUE_READING_KEY, useContinueReading } from './useContinueReading';

export type Kind = 'music' | 'video' | 'podcast' | 'audiobook' | 'manga' | 'novel';
export type Choice = {
  key: string;
  kind: Kind;
  at: number;
  title: string;
  cover: string | null;
  detail?: string | null;
  progress?: number;
  page: RowLink | (() => Promise<void>);
  resume: () => Promise<unknown>;
  /** Spoken audio can also have an entry in song history. */
  duplicatePlays?: { key: string; at: number }[];
};

export const SEPARATE_CONTINUE = ['continueListening', 'continueReading', 'continueWatching'];
const ratio = (position: number | null, duration: number | null) =>
  duration ? Math.max(0, Math.min(1, (position ?? 0) / duration)) : undefined;

const sameEpisode = (item: ListeningItem, track: SavedTrack) =>
  item.title === track.title && (item.show === track.artist || item.show === track.album);

const songActivity = (entry: HistoryEntry) => ({
  key: 'music:' + entry.track.trackKey,
  at: entry.playedAt ?? 0,
});

/** Only Home changes. The watch history's Remove command would forget position and link data. */
export function useRemoveChoices() {
  const client = useQueryClient();
  const visibility = useContinueVisibility();
  return async (items: Choice[]) => {
    const local = items.flatMap((item) =>
      item.kind === 'music' || item.kind === 'video' ? [item] : (item.duplicatePlays ?? []),
    );
    const keys = items
      .filter((item) => item.kind !== 'music' && item.kind !== 'video')
      .map((item) => item.key);
    if (keys.length) await unwrapResult(commands.continueHide(keys));
    if (local.length) visibility.hide(local);
    if (keys.length)
      await Promise.all([
        client.invalidateQueries({ queryKey: CONTINUE_READING_KEY }),
        client.invalidateQueries({ queryKey: ['podcasts', 'continue'] }),
      ]);
  };
}

/** One recency timeline for mixed listening, watching and reading. Respect the individual
 * Home switches as well as history and hidden songs. Selecting a format shows all its items. */
export function useContinueAll(visible: Set<string>) {
  usePodcastEvents();
  const listening = useContinueListening(12);
  const reading = useContinueReading();
  const watching = useContinueWatching();
  const history = useHistory(HOME_HISTORY_LIMIT);
  const recent = useRecentVisibility();
  const visibility = useContinueVisibility();
  const current = useCurrentItem();
  const spoken = useSpokenItem(current);
  const paused = usePlayerSelect((state) => (state?.status === 'paused' ? state.positionMs : null));
  const keep = useSettings().data?.privacy.history !== false;
  const hidden = useHidden();
  const open = useOpenTitlePage();
  const resume = useResumeVideo();
  const book = usePlayAudiobook();
  const episode = usePlayEpisode();
  const navigate = useNavigate();
  const choices: Choice[] = [];
  const groups = new Set<string>();
  const add = (group: string, choice: Choice) => {
    if (visible.has(group) && visibility.visible(choice)) {
      groups.add(group);
      choices.push(choice);
    }
  };
  for (const item of watching.data ?? []) {
    const page = videoPage(item);
    add('continueWatching', {
      ...videoActivity(item),
      kind: 'video',
      title: item.title,
      cover: item.poster,
      detail: item.subtitle ?? formatTime(item.positionMs),
      progress: ratio(item.positionMs, item.durationMs),
      page: page ?? { to: '/watch/history' },
      resume: async () => {
        if (page) await open(page);
        return resume.mutateAsync(item.key);
      },
    });
  }
  for (const item of listening.data ?? []) {
    const audiobook = item.kind === 'audiobook';
    add('continueListening', {
      key: 'listening:' + (audiobook ? item.podcastId : item.episodeId),
      kind: item.kind,
      title: item.kind === 'audiobook' ? item.show : item.title,
      at: item.listenedAt ?? 0,
      cover: item.artworkUrl,
      detail: item.kind === 'audiobook' ? item.title : item.show,
      progress: ratio(item.positionMs, item.durationMs),
      duplicatePlays: keep
        ? history.data?.filter(({ track }) => sameEpisode(item, track)).map(songActivity)
        : undefined,
      page: { to: audiobook ? '/audiobook' : '/podcast', search: { id: item.podcastId } },
      resume: () =>
        audiobook
          ? book.mutateAsync({ id: item.podcastId, chapterId: item.episodeId })
          : episode.mutateAsync(item.episodeId),
    });
  }
  for (const { entry, medium } of reading.data ?? []) {
    if (medium !== 'manga' && medium !== 'novel') continue;
    const page = entryPage(medium, entry);
    add('continueReading', {
      key: 'reading:' + entry.titleId,
      kind: medium,
      title: entry.title,
      at: entry.lastReadAt ?? 0,
      cover: entry.coverUrl,
      detail: entry.authors.join(', '),
      progress: ratio(entry.chapters - entry.unread, entry.chapters),
      page,
      resume: async () => {
        const chapter = await fetchContinue(medium, entry.titleId);
        await open(page);
        if (chapter)
          await navigate({ to: ROUTES[medium].read, search: { title: entry.titleId, chapter } });
      },
    });
  }
  if (keep)
    (history.data ?? []).forEach((entry, index) => {
      const { track } = entry;
      if (!recent.visible(entry) || hidden.hidesSong(track) || track.source?.kind === 'station')
        return;
      if (listening.data?.some((item) => sameEpisode(item, track))) return;
      const album = track.album?.trim();
      const [artist] = creditedArtists(track.artist);
      // Songs have no individual route. Prefer their album, then artist, then song search.
      const page = album
        ? track.local
          ? { to: '/library/album', search: { album, artist: track.artist ?? '' } }
          : () => goToAlbum(track, (target) => void navigate(target as never))
        : artist
          ? { to: '/artist', search: { name: artist } }
          : searchLink('music', 'songs', track.title);
      const resumeHere =
        current &&
        paused != null &&
        !spoken &&
        current.source.kind !== 'station' &&
        current.title === track.title &&
        (current.artist ?? '') === (track.artist ?? '') &&
        (!track.album || !current.album || current.album === track.album);
      add('recentlyPlayed', {
        ...songActivity(entry),
        kind: 'music',
        title: track.title,
        cover: track.artworkUrl,
        detail: track.artist,
        progress: resumeHere ? ratio(paused, current.durationMs ?? track.durationMs) : undefined,
        page,
        resume: () =>
          resumeHere
            ? sendControl({ type: 'play' })
            : playCollection({
                collection: { kind: 'history' },
                startIndex: index,
                shuffle: false,
              }),
      });
    });
  choices.sort((a, b) => b.at - a.at);
  return {
    combined: visible.has('continueAll') && groups.size > 1,
    choices,
    hasSpoken: !!listening.data?.length,
  };
}
