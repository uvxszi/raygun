import { useEffect } from 'react';

import { useCurrentItem, usePlayerSelect } from '../player/usePlayback';
import { useIncognito } from '../privacy/useIncognito';
import { useSettings } from '../settings/useSettings';
import { heard } from './history';
import { asStation } from './stations';

export const useKeepsStations = () => {
  const privacy = useSettings().data?.privacy;
  const incognito = useIncognito();
  return (
    !!privacy &&
    privacy.history !== false &&
    privacy.recentlyPlayed !== false &&
    incognito.ready &&
    !incognito.on
  );
};

/** Only an actual play counts. A tap, a listed station and a failed connection do not. */
export const useStationHistory = () => {
  const keep = useKeepsStations();
  const current = useCurrentItem();
  const title = usePlayerSelect((state) =>
    state?.live && state.status === 'playing' ? (state.streamTitle ?? '') : null,
  );
  useEffect(() => {
    if (!keep || !current || title === null) return;
    const station = asStation(current);
    if (station) heard(station, title);
  }, [current, keep, title]);
};
