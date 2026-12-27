import type { ChartGroup, MusicChart, OnlineTrack } from '@raygun/bindings';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';

import { SourcePicker } from './ChartSourcePicker';
import { chartKey, chartSongsQuery, mixCharts, useChartRegion } from './useDiscovery';

export const HOME_GROUPS: Readonly<Record<string, ChartGroup>> = {
  popularMusic: 'top',
  trendingMusic: 'trending',
  newReleases: 'new',
  viralMusic: 'viral',
  undergroundMusic: 'underground',
};

const identity = (song: OnlineTrack) => JSON.stringify([song.title, song.artist]);

/** Leave space for other sources while they're loading. The first few picks are playable
 * immediately. Retain every displayed track in its slot as each remaining source answers. */
export function stableMix(lists: OnlineTrack[][], previous: string[], complete: boolean) {
  const candidates = complete ? lists : lists.map((list) => list.slice(0, 6));
  const available = new Map(candidates.flat().map((track) => [identity(track), track]));
  const first = previous.flatMap((key) => available.get(key) ?? []);
  return mixCharts(candidates, first);
}

function excluded(key: string): string[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(data)) return data.filter((id) => typeof id === 'string');
  } catch {
    /* Use all sources when storage is unavailable. */
  }
  return [];
}

/** Share a row's preferences and displayed order with its Show all page. A source switch
 * deliberately starts a new mix. Server results remain subject to the usual chart cache. */
export function useMixedCharts(id: string, charts: MusicChart[], enabled: boolean) {
  const client = useQueryClient();
  const region = useChartRegion();
  const [choosing, setChoosing] = useState(false);
  const key = 'raygun.chart.sources.' + id;
  const { data: off } = useQuery({
    queryKey: [key],
    queryFn: () => excluded(key),
    initialData: () => excluded(key),
    staleTime: Infinity,
  });
  const selected = charts.filter((c) => !off.includes(c.provider.id));
  // If the only selected source disappeared, don't strand a row with no way to edit it.
  const asked = selected.length ? selected : charts;
  const signature = JSON.stringify([id, region, asked.map(chartKey)]);
  const result = useQueries({
    queries: asked.map((chart) => chartSongsQuery(chart.provider.id, chart.id, region, enabled)),
    combine: (answers) => ({
      lists: answers.map((answer) => answer.data ?? []),
      complete: answers.every((answer) => answer.isSuccess || answer.isError),
      failed: answers.filter((answer) => answer.isError).length,
    }),
  });
  const songs = useMemo(() => {
    const previous = client.getQueryData<string[]>(['chartOrder', signature]) ?? [];
    return stableMix(result.lists, previous, result.complete);
  }, [client, signature, result.lists, result.complete]);
  useEffect(() => {
    if (songs.length) client.setQueryData(['chartOrder', signature], songs.map(identity));
  }, [songs, signature, client]);
  const include = (source: string, on: boolean) => {
    const before = selected.length ? off : [];
    const next = on ? before.filter((s) => s !== source) : [...before, source];
    client.setQueryData([key], next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Kept for this session. */
    }
  };
  const sheet = choosing && (
    <SourcePicker
      charts={charts}
      asked={asked}
      include={include}
      close={() => setChoosing(false)}
    />
  );
  return { ...result, asked, songs, sheet, choose: () => setChoosing(true) };
}
