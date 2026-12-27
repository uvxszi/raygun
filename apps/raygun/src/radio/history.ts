import type { RadioStation } from '@raygun/bindings';
import { create } from 'zustand';

import { presetKey, streamAddress } from './stations';

export type HeardSong = { station: string; title: string; at: number };
type History = { stations: RadioStation[]; songs: HeardSong[] };
const STORAGE = 'raygun.radio.history.v1';
const read = (): History => {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE) ?? 'null') as History | null;
    if (stored && Array.isArray(stored.stations) && Array.isArray(stored.songs)) {
      return {
        stations: stored.stations.filter((s) => s?.name && streamAddress(s.url)).slice(0, 30),
        songs: stored.songs
          .filter((s) => typeof s?.title === 'string' && typeof s.station === 'string')
          .slice(0, 100),
      };
    }
  } catch {
    /* Unavailable or old browser storage. */
  }
  return { stations: [], songs: [] };
};

export const useRadioHistory = create<History>(() => read());
const save = (history: History) => {
  useRadioHistory.setState(history);
  try {
    if (history.stations.length || history.songs.length)
      localStorage.setItem(STORAGE, JSON.stringify(history));
    else localStorage.removeItem(STORAGE);
  } catch {
    /* The current window still has its list. */
  }
};

export const clearRadioHistory = () => save({ stations: [], songs: [] });

export const heard = (station: RadioStation, title?: string | null) => {
  const { stations, songs } = useRadioHistory.getState();
  const key = presetKey(station);
  const name = title?.trim().slice(0, 300);
  const newSong =
    name &&
    name !== station.name &&
    (songs[0]?.title !== name || songs[0]?.station !== station.name);
  const changed = !stations[0] || presetKey(stations[0]) !== key || stations[0].url !== station.url;
  if (!changed && !newSong) return;
  save({
    stations: changed
      ? [station, ...stations.filter((entry) => presetKey(entry) !== key)].slice(0, 30)
      : stations,
    songs: newSong
      ? [{ station: station.name, title: name, at: Date.now() }, ...songs].slice(0, 100)
      : songs,
  });
};
