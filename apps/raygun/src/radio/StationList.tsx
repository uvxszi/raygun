import type { RadioStation } from '@raygun/bindings';
import { Radio } from 'lucide-react';
import { memo, useCallback, useMemo } from 'react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { SaveButton } from '../collections/SaveButton';
import { TrackMoreButton } from '../collections/TrackMoreButton';
import { useCurrentItem } from '../player/usePlayback';
import { Picture } from '../shell/Picture';
import { VirtualRows } from '../shell/VirtualRows';
import { rowsEqual } from '../shell/windowedRows';
import type { RowProps } from '../shell/windowedRows';
import { playStations, stationFacts, stationTrack } from './useRadio';

/** Tags shown on a station's row; the rest are in its directory. */
const SHOWN_TAGS = 3;

type StationRowProps = {
  station: RadioStation;
  index: number;
  playing: boolean;
  onPlay: (index: number) => void;
  row: RowProps;
};

/** A station: its logo, name, where it is and how it sounds, a few tags, and its ⋮ menu. */
const StationRowView: FC<StationRowProps> = ({ station, index, playing, onPlay, row }) => {
  const { t } = useTranslation();
  const track = useMemo(() => stationTrack(station), [station]);
  const facts = stationFacts(station);
  const tags = station.tags.slice(0, SHOWN_TAGS);
  return (
    <li {...row} data-testid="station-row" className="flex items-center gap-1">
      <button
        type="button"
        aria-label={t('radio.play', { name: station.name })}
        aria-current={playing ? 'true' : undefined}
        onClick={() => onPlay(index)}
        className="hover:bg-surface flex min-w-0 flex-1 items-center gap-3 rounded-lg p-2 text-left"
      >
        <Picture
          src={station.faviconUrl}
          className="bg-surface size-12 shrink-0 rounded-lg"
          fit="object-contain"
          placeholder={
            <span className="text-muted grid size-full place-items-center">
              <Radio aria-hidden size={22} />
            </span>
          }
        />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span
            className={`truncate text-sm font-medium ${playing ? 'text-primary' : ''}`}
            title={station.name}
          >
            {station.name}
          </span>
          {facts && <span className="text-muted truncate text-xs">{facts}</span>}
          {tags.length > 0 && (
            <span className="flex min-w-0 gap-1 overflow-hidden">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="bg-surface text-muted shrink-0 rounded-full px-2 py-0.5 text-3xs"
                >
                  {tag}
                </span>
              ))}
            </span>
          )}
        </span>
      </button>
      <SaveButton track={track} compact />
      <TrackMoreButton track={track} extras={{ onPlay: () => onPlay(index) }} />
    </li>
  );
};

const StationRow = memo(StationRowView, rowsEqual);

/**
 * Stations as rows; a tap plays the list from that station (each a live item). Long lists draw
 * only the rows near the screen.
 */
export const StationList: FC<{ stations: RadioStation[]; label: string }> = ({
  stations,
  label,
}) => {
  const current = useCurrentItem();
  // The station playing, by its stream.
  const playingUrl = current?.source.kind === 'station' ? current.source.url : null;
  const onPlay = useCallback((index: number) => void playStations(stations, index), [stations]);
  const keyOf = useCallback((station: RadioStation) => `${station.providerId}:${station.id}`, []);
  return (
    <VirtualRows
      items={stations}
      keyOf={keyOf}
      rowRem={4.5}
      aria-label={label}
      data-testid="station-list"
      className="flex flex-col"
      renderRow={(station, index, row) => (
        <StationRow
          station={station}
          index={index}
          playing={station.url === playingUrl}
          onPlay={onPlay}
          row={row}
        />
      )}
    />
  );
};
