import type { ChartGroup, OnlineTrack } from '@raygun/bindings';
import { useSearch } from '@tanstack/react-router';
import { LoaderCircle, Play, Shuffle, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import type { FC, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Artwork } from '../library/Artwork';
import { useMixedCharts } from '../music/mixedCharts';
import { useHidden } from '../music/hidden';
import { chartsOfGroup, useChartSongs, useMusicCharts } from '../music/useDiscovery';
import { OnlineTrackRow } from '../search/OnlineTrackRow';
import { playResults } from '../search/useOnlineSearch';
import { TopBar } from '../shell/TopBar';
import { SourceIssue } from '../shell/SourceIssue';
import { joinCount, useSongsLength } from '../music/collectionLength';
import { usePlayContext } from '../music/playContext';

/** A chart's page (M46.9): its songs in order, played from any of them. */
export const MusicChartPage: FC = () => {
  const { t } = useTranslation();
  const { provider, id } = useSearch({ from: '/music/chart' });
  const charts = useMusicCharts();
  const chart = charts.data?.charts.find(
    (candidate) => candidate.provider.id === provider && candidate.id === id,
  );
  const songs = useChartSongs(provider, id);
  const list = songs.data ?? [];
  usePlayContext(
    chart
      ? {
          kind: 'chart',
          name: chart.name,
          subtitle: chart.provider.name,
          artworkUrl: chart.artworkUrl ?? list[0]?.artworkUrl ?? null,
          to: '/music/chart',
          search: { provider, id },
        }
      : null,
  );
  return (
    <ChartDetails
      title={chart?.name ?? t('discover.chart')}
      subtitle={chart?.provider.name ?? t('discover.chart')}
      description={chart?.description}
      list={list}
      image={chart?.artworkUrl}
      loading={songs.isPending}
      error={songs.error?.message}
    />
  );
};

/** A Home row at full length. The filter is temporary, source choices persist for this row. */
export function MixedChart({ id, group }: { id: string; group: ChartGroup }) {
  const { t } = useTranslation();
  const all = useMusicCharts();
  const charts = chartsOfGroup(all.data?.charts ?? [], group);
  const mix = useMixedCharts(id, charts, true);
  const [provider, setProvider] = useState('');
  const hidden = useHidden();
  const index = mix.asked.findIndex((c) => c.provider.id === provider);
  const list = (index < 0 ? mix.songs : (mix.lists[index] ?? [])).filter(
    (song) => !hidden.hidesSong(song),
  );
  const title =
    group === 'top'
      ? t('discover.popularNow')
      : group === 'trending'
        ? t('discover.trending')
        : t(`discover.groups.${group}`);
  const subtitle =
    index < 0 ? mix.asked.map((c) => c.provider.name).join(', ') : mix.asked[index]!.provider.name;
  const loading = all.isPending || !mix.complete;
  usePlayContext({
    kind: 'chart',
    name: title,
    subtitle,
    artworkUrl: list[0]?.artworkUrl ?? null,
    to: '/music/charts',
    search: { mix: id },
  });
  const chip =
    'shrink-0 rounded-full px-3 py-1.5 text-sm aria-pressed:bg-primary aria-pressed:text-background bg-surface';
  return (
    <ChartDetails
      title={title}
      subtitle={subtitle}
      list={list}
      loading={loading}
      error={all.error?.message}
    >
      <div
        className="flex flex-wrap items-center gap-2"
        role="group"
        aria-label={t('discover.filterSources')}
      >
        <button
          type="button"
          className={chip}
          aria-pressed={index < 0}
          onClick={() => setProvider('')}
        >
          {t('discover.allSources')}
        </button>
        {mix.asked.map((chart) => (
          <button
            type="button"
            key={chart.provider.id}
            className={chip}
            aria-pressed={provider === chart.provider.id}
            onClick={() => setProvider(chart.provider.id)}
          >
            {chart.provider.name}
          </button>
        ))}
        {charts.length > 1 && (
          <button
            type="button"
            className="text-muted hover:text-primary flex items-center gap-1 p-2 text-sm"
            onClick={mix.choose}
          >
            <SlidersHorizontal aria-hidden size={16} />
            {t('discover.chooseSources')}
          </button>
        )}
      </div>
      {mix.sheet}
      {mix.failed > 0 && (
        <p className="text-muted text-sm">{t('discover.sourcesFailed', { count: mix.failed })}</p>
      )}
      {!loading && !list.length && <p className="text-muted">{t('discover.noSongs')}</p>}
    </ChartDetails>
  );
}

function ChartDetails({
  title,
  subtitle,
  description,
  list,
  image,
  loading,
  error,
  children,
}: {
  title: string;
  subtitle: string;
  description?: string | null;
  list: OnlineTrack[];
  image?: string | null;
  loading: boolean;
  error?: string;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const length = useSongsLength(list);
  const play = (shuffle: boolean) => {
    if (list.length === 0) return;
    const start = shuffle ? list[Math.floor(Math.random() * list.length)] : list[0];
    void playResults(list, start as OnlineTrack);
  };
  const artwork = image ?? list.find((song) => song.artworkUrl)?.artworkUrl ?? null;

  return (
    <section data-testid="music-chart-page" className="flex flex-col gap-6">
      <TopBar back fallback="/browse" plainTitle title={t('discover.chart')} />
      <header className="flex flex-col items-center gap-4 sm:flex-row sm:items-end sm:gap-6">
        <Artwork url={artwork} className="size-40 rounded-lg shadow-xl sm:size-48" iconSize={56} />
        <div className="flex min-w-0 flex-col items-center gap-2 sm:items-start">
          <span className="text-muted text-xs font-semibold tracking-wide uppercase">
            {subtitle}
          </span>
          <h1 className="text-center text-3xl font-black tracking-tight sm:text-left sm:text-5xl">
            {title}
          </h1>
          {description && <p className="text-muted text-sm">{description}</p>}
          {list.length > 0 && (
            <p className="text-muted text-sm">
              {joinCount(t('discover.songs', { count: list.length }), length)}
            </p>
          )}
        </div>
      </header>
      <div className="flex gap-3">
        <button
          type="button"
          disabled={list.length === 0}
          onClick={() => play(false)}
          className="bg-primary text-background flex items-center gap-2 rounded-full px-6 py-2.5 font-semibold disabled:opacity-50"
        >
          <Play aria-hidden size={18} fill="currentColor" />
          {t('library.playAll')}
        </button>
        <button
          type="button"
          disabled={list.length === 0}
          onClick={() => play(true)}
          className="bg-surface flex items-center gap-2 rounded-full px-6 py-2.5 disabled:opacity-50"
        >
          <Shuffle aria-hidden size={18} />
          {t('library.shuffle')}
        </button>
      </div>
      {children}
      {loading && (
        <LoaderCircle aria-label={t('discover.loading')} className="text-muted animate-spin" />
      )}
      {error && <SourceIssue>{error}</SourceIssue>}
      <ol className="flex flex-col">
        {list.map((song, index) => (
          <li key={`${song.title}-${index}`} className="flex items-center gap-3">
            <span className="text-muted w-6 shrink-0 text-right text-sm tabular-nums">
              {index + 1}
            </span>
            <div className="min-w-0 flex-1">
              <OnlineTrackRow track={song} onPlay={(tapped) => void playResults(list, tapped)} />
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
