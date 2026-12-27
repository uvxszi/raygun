import { blake2s } from '@noble/hashes/blake2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { ContinueWatching, HistoryEntry } from '@raygun/bindings';
import { useQuery, useQueryClient } from '@tanstack/react-query';

type Plays = Record<string, number>;

function read(key: string): Plays {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}') as Plays;
    return Object.fromEntries(Object.entries(saved).filter(([, at]) => Number.isFinite(at)));
  } catch {
    return {};
  }
}

/** A local display preference, scoped to the latest play. Counts and synced history stay intact. */
function useVisibility<T>(key: string, id: (entry: T) => string, at: (entry: T) => number) {
  const client = useQueryClient();
  const queryKey = [key];
  const load = () => read(key);
  const { data } = useQuery({ queryKey, queryFn: load, initialData: load, staleTime: Infinity });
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
  const hide = (entries: T[]) => {
    const next = new Map(Object.entries(client.getQueryData<Plays>(queryKey) ?? data));
    for (const entry of entries) {
      next.delete(id(entry));
      next.set(id(entry), at(entry));
    }
    write(Object.fromEntries([...next].slice(-500)));
    return () => {
      const restored = { ...client.getQueryData<Plays>(queryKey) };
      for (const entry of entries)
        if (restored[id(entry)] === at(entry)) delete restored[id(entry)];
      write(restored);
    };
  };
  return { visible: (entry: T) => (data[id(entry)] ?? -1) < at(entry), hide, clear };
}

export const useRecentVisibility = () =>
  useVisibility<HistoryEntry>(
    'raygun.home.hiddenRecent',
    (entry) => entry.track.trackKey,
    (entry) => entry.playedAt ?? 0,
  );

/** Video keys may contain a full private link. Keep URLs out of Home's preferences. */
export const videoActivity = (item: ContinueWatching) => ({
  key: 'video:' + bytesToHex(blake2s(new TextEncoder().encode(item.key))),
  at: item.updatedAt ?? 0,
});

/** A song removed from Continue is still listed in Recently played. */
export const useContinueVisibility = () =>
  useVisibility<{ key: string; at: number }>(
    'raygun.home.hiddenContinue',
    (item) => item.key,
    (item) => item.at,
  );
