import { useNavigate } from '@tanstack/react-router';
import { entryPage as videoPage } from '../watch/continueEntry';
import { useSpokenItem } from '../player/spoken';
import { sendControl, useCurrentItem, usePlayerSelect } from '../player/usePlayback';
import { usePlayAudiobook } from '../audiobooks/useAudiobooks';
import { HOME_HISTORY_LIMIT, playCollection, useHistory } from '../collections/useCollections';
import { ROUTES } from '../manga/medium';
import { entryPage, useOpenTitlePage } from '../manga/titleMenu';
import { fetchContinue } from '../manga/useLibraryActions';
import { useHidden } from '../music/hidden';
import { formatTime } from '../player/formatTime';
import { useContinueListening, usePlayEpisode, usePodcastEvents } from '../podcasts/usePodcasts';
import { useSettings } from '../settings/useSettings';
import { useContinueWatching, useResumeVideo } from '../watch/useWatch';
import { useContinueReading } from './useContinueReading';
import { useRecentVisibility } from './recentVisibility';
export type Kind = 'music' | 'video' | 'podcast' | 'audiobook' | 'manga' | 'novel';
export type Choice = {
  key: string;
  kind: Kind;
  at: number;
  title: string;
  cover: string | null;
  detail?: string | null;
  progress?: number;
  run: () => Promise<unknown>;
};

export const SEPARATE_CONTINUE = ['continueListening', 'continueReading', 'continueWatching'];
const ratio = (position: number | null, duration: number | null) =>
  duration ? Math.max(0, Math.min(1, (position ?? 0) / duration)) : undefined;

/** One recency timeline for mixed listening, watching and reading. Respect the individual
 * Home switches as well as history and hidden songs. Selecting a format shows all its items. */
export function useContinueAll(visible: Set<string>) {
  usePodcastEvents();
  const listening = useContinueListening(12);
  const reading = useContinueReading();
  const watching = useContinueWatching();
  const history = useHistory(HOME_HISTORY_LIMIT);
  const recent = useRecentVisibility();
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
    if (visible.has(group)) {
      groups.add(group);
      choices.push(choice);
    }
  };
  for (const item of watching.data ?? []) {
    add('continueWatching', {
      key: 'video:' + item.key,
      kind: 'video',
      title: item.title,
      at: item.updatedAt ?? 0,
      cover: item.poster,
      detail: item.subtitle ?? formatTime(item.positionMs),
      progress: ratio(item.positionMs, item.durationMs),
      run: async () => {
        const page = videoPage(item);
        if (page) await open(page as { to: string; search: Record<string, string> });
        return resume.mutateAsync(item.key);
      },
    });
  }
  for (const item of listening.data ?? []) {
    add('continueListening', {
      key: 'listening:' + item.episodeId,
      kind: item.kind,
      title: item.kind === 'audiobook' ? item.show : item.title,
      at: item.listenedAt ?? 0,
      cover: item.artworkUrl,
      detail: item.kind === 'audiobook' ? item.title : item.show,
      progress: ratio(item.positionMs, item.durationMs),
      run: () =>
        item.kind === 'audiobook'
          ? book.mutateAsync({ id: item.podcastId, chapterId: item.episodeId })
          : episode.mutateAsync(item.episodeId),
    });
  }
  for (const { entry, medium } of reading.data ?? []) {
    if (medium !== 'manga' && medium !== 'novel') continue;
    add('continueReading', {
      key: 'reading:' + entry.titleId,
      kind: medium,
      title: entry.title,
      at: entry.lastReadAt ?? 0,
      cover: entry.coverUrl,
      detail: entry.authors.join(', '),
      progress: ratio(entry.chapters - entry.unread, entry.chapters),
      run: async () => {
        const chapter = await fetchContinue(medium, entry.titleId);
        await open(entryPage(medium, entry));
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
      if (
        listening.data?.some(
          (item) =>
            item.title === track.title && (item.show === track.artist || item.show === track.album),
        )
      )
        return;
      const resumeHere =
        current &&
        paused != null &&
        !spoken &&
        current.source.kind !== 'station' &&
        current.title === track.title &&
        (current.artist ?? '') === (track.artist ?? '') &&
        (!track.album || !current.album || current.album === track.album);
      add('recentlyPlayed', {
        key: 'music:' + track.trackKey,
        kind: 'music',
        title: track.title,
        at: entry.playedAt ?? 0,
        cover: track.artworkUrl,
        detail: track.artist,
        progress: resumeHere ? ratio(paused, current.durationMs ?? track.durationMs) : undefined,
        run: () =>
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
