import { useMutation } from '@tanstack/react-query';
import { Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useBookDirectory, useOpenAudiobook, usePlayAudiobook } from '../audiobooks/useAudiobooks';
import { useHasProvider } from '../extensions/useExtensions';
import { Artwork } from '../library/Artwork';
import { feedKey, useHidden } from '../music/hidden';
import { useOpenFeed, usePlayEpisode, useTopPodcasts } from '../podcasts/usePodcasts';
import { playStations, stationsOf, useStations } from '../radio/useRadio';
import { SourceIssue } from '../shell/SourceIssue';

type Pick = {
  kind: 'radio' | 'podcast' | 'audiobook';
  title: string;
  cover: string | null;
  play: () => Promise<unknown>;
};

/** One action per available format. Each shares the directory query with its regular shelf. */
export function StartPicks() {
  const { t } = useTranslation();
  const hidden = useHidden();
  const radioEnabled = useHasProvider('radio.directory') === true;
  const podcastsEnabled = useHasProvider('podcast.directory') === true;
  const booksEnabled = useHasProvider('audiobook.directory') === true;
  const stations = stationsOf(useStations('clicks', '', radioEnabled).data?.pages);
  const podcasts = useTopPodcasts(podcastsEnabled);
  const books = useBookDirectory('popular', '', booksEnabled);
  const open = useOpenFeed();
  const episode = usePlayEpisode();
  const openBook = useOpenAudiobook();
  const playBook = usePlayAudiobook();
  const start = useMutation({ mutationFn: (pick: Pick) => pick.play() });
  const station = radioEnabled && stations[0];
  const show =
    podcastsEnabled && podcasts.data?.find((item) => !hidden.hidesItem(feedKey(item.feedUrl)));
  const book =
    booksEnabled &&
    books.data?.pages[0]?.books.find((item) => !hidden.hidesItem(feedKey(item.feedUrl)));
  const choices: Pick[] = [];
  if (station)
    choices.push({
      kind: 'radio',
      title: station.name,
      cover: station.faviconUrl,
      play: () => playStations(stations, 0),
    });
  if (show)
    choices.push({
      kind: 'podcast',
      title: show.title,
      cover: show.artworkUrl,
      play: async () => {
        const feed = await open.mutateAsync(show.feedUrl);
        const first =
          feed.episodes.find((item) => !item.unlisted && !item.played) ??
          feed.episodes.find((item) => !item.unlisted);
        if (!first) throw new Error(t('home.mix.noEpisode'));
        return episode.mutateAsync(first.id);
      },
    });
  if (book)
    choices.push({
      kind: 'audiobook',
      title: book.title,
      cover: book.artworkUrl,
      play: async () => {
        const id = await openBook.mutateAsync(book.feedUrl);
        return playBook.mutateAsync({ id, chapterId: null });
      },
    });
  if (!choices.length) return null;
  return (
    <>
      <div
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-2"
        data-testid="start-picks"
      >
        {choices.map((pick) => (
          <button
            key={pick.kind}
            type="button"
            aria-label={t('home.tryNow', { name: pick.title })}
            disabled={start.isPending}
            className="bg-background hover:text-primary flex min-w-0 items-center gap-3 rounded-2xl p-2 text-left disabled:opacity-60"
            onClick={() => start.mutate(pick)}
          >
            <Artwork url={pick.cover} className="size-12 shrink-0 rounded-xl" iconSize={20} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-muted truncate text-xs">{t(`home.mix.${pick.kind}`)}</span>
              <span className="truncate text-sm font-semibold">{pick.title}</span>
            </span>
            <Play
              aria-hidden
              className="text-primary me-2 shrink-0"
              size={16}
              fill="currentColor"
            />
          </button>
        ))}
      </div>
      {start.error && <SourceIssue compact>{start.error.message}</SourceIssue>}
    </>
  );
}
