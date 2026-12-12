import type { MusicChart, OnlineTrack } from '@raygun/bindings';
import { Link } from '@tanstack/react-router';
import { Play } from 'lucide-react';
import { useQueries } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { fromOnlineTrack } from '../collections/useCollections';
import { HomeCarousel, HomeSection, RowSkeleton } from '../home/HomeSection';
import { Artwork } from '../library/Artwork';
import { songCover } from '../library/coverTargets';
import { playResults } from '../search/useOnlineSearch';
import { useInView } from '../shell/useInView';
import { chartSongsQuery, mixCharts, useChartRegion, useChartSongs } from './useDiscovery';
import { Carousel } from '../shell/Carousel';
import { NowPlayingBars } from '../player/NowPlayingBars';
import { usePlayingMatch } from '../player/usePlayingMatch';
import { SkeletonSwap } from '../shell/SkeletonSwap';
import { SourceIssue } from '../shell/SourceIssue';
import { SongMarks } from './SongMarks';
import { TrackMoreButton } from '../collections/TrackMoreButton';
import type { TrackMenuExtras } from './useTrackMenu';
import { CARD_MENU_BESIDE } from '../manga/CardPlayButton';
import { ExplicitMark } from './ExplicitMark';
import { useHidden } from './hidden';
import { songReveal } from './reveal';

/** Songs shown in a row; the chart's page has the rest. */
const ROW_SONGS = 20;

const CARD = 'w-36 shrink-0 sm:w-40';

const SongCard: FC<{
  song: OnlineTrack;
  /** The song's place in its chart; a row mixing sources numbers nothing. */
  rank: number | null;
  playing: 'playing' | 'paused' | null;
  onPlay: () => void;
  menu: TrackMenuExtras;
}> = ({ song, rank, playing, onPlay, menu }) => {
  const { t } = useTranslation();
  return (
    <li className={`${CARD} relative`} data-reveal={songReveal(song.title, song.artist)}>
      <TrackMoreButton
        track={fromOnlineTrack(song)}
        extras={menu}
        className={CARD_MENU_BESIDE}
        iconSize={16}
      />
      <button
        type="button"
        onClick={onPlay}
        aria-label={t('discover.playChart', { name: song.title })}
        data-testid="chart-song"
        className="group hover:bg-surface flex w-full flex-col gap-2 rounded-xl p-2 text-left"
      >
        <span className="relative block">
          <Artwork
            url={song.artworkUrl}
            fallback={songCover(song)}
            className="w-full rounded-lg shadow-lg"
            iconSize={40}
          />
          {(rank !== null || playing) && (
            <span className="bg-background/80 absolute top-1.5 left-1.5 flex items-center gap-1 rounded-md px-1.5 text-xs font-bold tabular-nums">
              {playing && <NowPlayingBars playing={playing === 'playing'} />}
              {rank}
            </span>
          )}
          <span className="bg-primary text-background absolute right-2 bottom-2 grid size-10 translate-y-1 place-items-center rounded-full opacity-0 shadow-lg transition group-hover:translate-y-0 group-hover:opacity-100 group-focus-visible:opacity-100">
            <Play aria-hidden size={18} fill="currentColor" />
          </span>
        </span>
        <span
          className={`flex min-w-0 items-center gap-1 text-sm font-semibold ${playing ? 'text-primary' : ''}`}
        >
          <span className="truncate">{song.title}</span>
          {song.explicit && <ExplicitMark />}
          <SongMarks title={song.title} artist={song.artist} />
        </span>
        <span className="text-muted -mt-1 truncate text-xs">{song.artist}</span>
      </button>
    </li>
  );
};

/**
 * Song cards for `songs`, each playing the whole list from itself. The menu and the playing mark
 * are worked out once for the row, not per card. On Home (`home`), songs marked Not interested
 * or by hidden artists stay out, and the menu offers Not interested.
 */
const SongCards: FC<{
  songs: OnlineTrack[];
  home?: boolean;
  limit?: number;
  /** Number the cards as the chart places them (not when a row mixes sources). */
  ranked?: boolean;
}> = ({ songs, home = false, limit, ranked = true }) => {
  const playing = usePlayingMatch();
  const hidden = useHidden();
  const shown = home ? songs.filter((song) => !hidden.hidesSong(song)) : songs;
  return (
    <>
      {shown.slice(0, limit ?? shown.length).map((song, index) => {
        const play = () => void playResults(shown, song);
        return (
          <SongCard
            key={`${song.title}-${index}`}
            song={song}
            rank={ranked ? index + 1 : null}
            playing={playing(song)}
            onPlay={play}
            menu={{ onPlay: play, notInterested: home }}
          />
        );
      })}
    </>
  );
};

/** How long a mixed row waits for its slower sources once one has answered. */
const MIX_WAIT_MS = 3_000;

/**
 * Charts of one kind as one of Home's rows (Popular now, Trending, New releases…): every source's
 * songs taken in turn (`mixCharts`), so no one source fills the row. Placeholders show while the
 * chart list or the songs load (`charts` is null until the list comes), so the row keeps its
 * place; the row waits up to `MIX_WAIT_MS` after the first answer for the rest, and leaves out a
 * source that fails. With nothing to show it is quietly left out.
 */
export const HomeChartRow: FC<{ charts: MusicChart[] | null; title: string; homeId: string }> = ({
  charts,
  title,
  homeId,
}) => {
  const [ref, seen] = useInView<HTMLDivElement>();
  const region = useChartRegion();
  const asked = charts ?? [];
  const answers = useQueries({
    queries: asked.map((chart) => chartSongsQuery(chart.provider.id, chart.id, region, seen)),
  });
  const firstAnswered = answers.some((answer) => answer.isSuccess);
  const allSettled = answers.every((answer) => answer.isSuccess || answer.isError);
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!firstAnswered || allSettled) return;
    const timer = window.setTimeout(() => setWaited(true), MIX_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [firstAnswered, allSettled]);
  const list = mixCharts(answers.map((answer) => answer.data ?? []));
  const hidden = useHidden();
  const left = list.filter((song) => !hidden.hidesSong(song));
  const ready = charts !== null && (allSettled || waited) && left.length > 0;
  if (charts !== null && (charts.length === 0 || (allSettled && left.length === 0))) {
    return <div ref={ref} />;
  }
  const answered = asked.filter((_, index) => (answers[index]?.data?.length ?? 0) > 0);
  const named = answered.length > 0 ? answered : asked;
  const single = asked.length === 1 ? asked[0] : undefined;
  return (
    <div ref={ref}>
      <HomeSection
        id={homeId}
        title={title}
        all={
          single
            ? { to: '/music/chart', search: { provider: single.provider.id, id: single.id } }
            : charts
              ? { to: '/music/charts' }
              : undefined
        }
        source={
          named.length > 0
            ? [...new Set(named.map((chart) => chart.provider.name))].join(', ')
            : null
        }
        testId="chart-row"
      >
        <SkeletonSwap ready={ready} skeleton={<RowSkeleton card={CARD} />}>
          <HomeCarousel tight>
            <SongCards songs={list} home limit={ROW_SONGS} ranked={single !== undefined} />
          </HomeCarousel>
        </SkeletonSwap>
      </HomeSection>
    </div>
  );
};

/**
 * A chart as a row of songs (M46.9), as Browse lists every chart. It loads when it comes near
 * the window; a song plays the chart from there.
 */
export const ChartRow: FC<{ chart: MusicChart; title?: string }> = ({ chart, title }) => {
  const { t } = useTranslation();
  const [ref, seen] = useInView<HTMLDivElement>();
  const songs = useChartSongs(chart.provider.id, chart.id, seen);
  const heading = title ?? chart.name;
  const all = { to: '/music/chart', search: { provider: chart.provider.id, id: chart.id } };
  const list = songs.data ?? [];
  if (songs.isSuccess && list.length === 0) return <div ref={ref} />;
  return (
    <div ref={ref}>
      <section aria-label={heading} data-testid="chart-row" className="flex flex-col gap-1">
        <div className="flex items-baseline gap-3">
          <h2 className="min-w-0 truncate text-lg font-semibold">
            <Link to={all.to} search={all.search} className="hover:underline">
              {heading}
            </Link>
          </h2>
          <span className="text-muted truncate text-xs">{chart.provider.name}</span>
          <Link
            to={all.to}
            search={all.search}
            className="text-muted hover:text-foreground ml-auto shrink-0 text-sm font-semibold"
          >
            {t('discover.seeAll')}
          </Link>
        </div>
        {songs.error ? (
          <SourceIssue compact source={chart.provider.name} onRetry={() => void songs.refetch()}>
            {songs.error.message}
          </SourceIssue>
        ) : (
          <SkeletonSwap ready={list.length > 0} skeleton={<RowSkeleton card={CARD} />}>
            <Carousel className="-mx-4 gap-1 px-2 lg:-mx-2">
              <SongCards songs={list} limit={ROW_SONGS} />
            </Carousel>
          </SkeletonSwap>
        )}
      </section>
    </div>
  );
};

/**
 * A source's songs for a genre or a mood (M46.19), as a row like a chart's: the whole row plays
 * from the song pressed.
 */
export const SongsRow: FC<{ heading: string; source: string; songs: OnlineTrack[] }> = ({
  heading,
  source,
  songs,
}) => (
  <section aria-label={heading} data-testid="tag-source-row" className="flex flex-col gap-1">
    <div className="flex items-baseline gap-3">
      <h2 className="min-w-0 truncate text-lg font-semibold">{heading}</h2>
      <span className="text-muted truncate text-xs">{source}</span>
    </div>
    <Carousel className="-mx-4 gap-1 px-2 lg:-mx-2">
      <SongCards songs={songs} />
    </Carousel>
  </section>
);
