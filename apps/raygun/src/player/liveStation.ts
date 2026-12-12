import type { PlaybackState, QueueItem } from '@raygun/bindings';
import { useTranslation } from 'react-i18next';

import { usePlayerSelect } from './usePlayback';

/** What the player shows of a live station (internet radio). */
export type LiveStation = {
  /** The current item is live: no length, no seek bar. */
  live: boolean;
  /** What the station says plays now. */
  streamTitle: string | null;
  /** It dropped and is being connected again. */
  reconnecting: boolean;
};

const NOT_LIVE: LiveStation = { live: false, streamTitle: null, reconnecting: false };

const liveOf = (state: PlaybackState | undefined): LiveStation =>
  state?.live
    ? {
        live: true,
        streamTitle: state.streamTitle ?? null,
        reconnecting: state.reconnecting ?? false,
      }
    : NOT_LIVE;

/** The playing item's live state: re-renders only when it changes, not with each report. */
export const useLiveStation = (): LiveStation => usePlayerSelect(liveOf);

/** Whether a queue item or a song is a live station. */
export const isStation = (item: Pick<QueueItem, 'source'> | null | undefined): boolean =>
  item?.source.kind === 'station';

/**
 * The line under a station's name: what it says plays now, else that it's live radio (or that it
 * is being connected again).
 */
export const useLiveByline = (): string | null => {
  const { t } = useTranslation();
  const station = useLiveStation();
  if (!station.live) return null;
  if (station.reconnecting) return t('radio.reconnecting');
  return station.streamTitle ?? t('radio.liveRadio');
};
