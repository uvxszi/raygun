import type { HistoryEntry } from '@raygun/bindings';
import { useQuery, useQueryClient } from '@tanstack/react-query';

const key = 'raygun.home.hiddenRecent';
const queryKey = [key];
type Plays = Record<string, number>;

function read(): Plays {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}') as Plays;
    return Object.fromEntries(Object.entries(saved).filter(([, at]) => Number.isFinite(at)));
  } catch {
    return {};
  }
}

export const shown = (hidden: Plays, entry: HistoryEntry) =>
  (hidden[entry.track.trackKey] ?? -1) < (entry.playedAt ?? 0);

/** A local display preference, scoped to the latest play. Counts and synced history stay intact. */
export function useRecentVisibility() {
  const client = useQueryClient();
  const { data } = useQuery({ queryKey, queryFn: read, initialData: read, staleTime: Infinity });
  const write = (next: Plays) => {
    client.setQueryData(queryKey, next);
    try {
      if (Object.keys(next).length) localStorage.setItem(key, JSON.stringify(next));
      else localStorage.removeItem(key);
    } catch {
      /* Still works for this session. */
    }
  };
  const clear = () => write({});
  const hide = (entries: HistoryEntry[]) => {
    const next = { ...data };
    for (const entry of entries) next[entry.track.trackKey] = entry.playedAt ?? 0;
    write(
      Object.fromEntries(
        Object.entries(next)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 500),
      ),
    );
    return () => {
      const restored = { ...client.getQueryData<Plays>(queryKey) };
      for (const { track, playedAt } of entries)
        if (restored[track.trackKey] === (playedAt ?? 0)) delete restored[track.trackKey];
      write(restored);
    };
  };
  return { visible: (entry: HistoryEntry) => shown(data, entry), hide, clear };
}
