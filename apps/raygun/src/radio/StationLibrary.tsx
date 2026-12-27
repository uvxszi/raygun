import type { RadioStation, TrackInput } from '@raygun/bindings';
import { Link } from '@tanstack/react-router';
import { History, Music2, Radio, Search } from 'lucide-react';
import { useState } from 'react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { SaveButton } from '../collections/SaveButton';
import { useFavorites } from '../collections/useCollections';
import { searchLink } from '../search/searchTypes';
import { Picture } from '../shell/Picture';
import { Sheet } from '../shell/Sheet';
import { AddStation } from './AddStation';
import { clearRadioHistory, useRadioHistory } from './history';
import { asStation, presetKey } from './stations';
import { playStations } from './useRadio';
import { useKeepsStations } from './useStationHistory';

const songsFromTitle = (title: string): TrackInput => {
  const parts = title.split(/\s+[–—-]\s+/);
  const artist = parts.length > 1 ? (parts.shift() ?? null) : null;
  return {
    title: parts.join(' - '),
    artist,
    source: null,
    artworkUrl: null,
    album: null,
    durationMs: null,
  };
};

const Presets: FC<{ label: string; stations: RadioStation[] }> = ({ label, stations }) => {
  const { t } = useTranslation();
  if (stations.length === 0) return null;
  return (
    <section aria-label={label} className="flex flex-col gap-1">
      <h3 className="text-muted text-xs font-medium">{label}</h3>
      <div className="flex gap-2 overflow-x-auto py-1">
        {stations.map((station, index) => (
          <button
            type="button"
            key={presetKey(station)}
            title={station.name}
            aria-label={t('radio.play', { name: station.name })}
            onClick={() => void playStations(stations, index)}
            className="bg-surface hover:bg-primary/15 flex max-w-48 shrink-0 items-center gap-2 rounded-full py-1.5 pr-3 pl-1.5 text-sm font-medium"
          >
            <Picture
              src={station.faviconUrl}
              fit="object-contain"
              className="size-7 shrink-0 rounded-full"
              placeholder={
                <span className="grid size-full place-items-center">
                  <Radio size={15} aria-hidden />
                </span>
              }
            />
            <span className="truncate">{station.name}</span>
          </button>
        ))}
      </div>
    </section>
  );
};

const Heard: FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t } = useTranslation();
  const { songs, stations } = useRadioHistory();
  return (
    <Sheet title={t('radio.history')} onClose={onClose}>
      <div className="flex flex-col gap-3 p-3">
        <Presets stations={stations} label={t('radio.recent')} />
        {songs.length > 0 && <h3 className="font-semibold">{t('radio.heard')}</h3>}
        {songs.map(({ title, station, at }) => (
          <div key={at + title} className="flex items-center gap-2">
            <Music2 aria-hidden size={16} className="text-muted shrink-0" />
            <Link
              {...searchLink('music', 'songs', title)}
              onClick={onClose}
              className="group flex min-w-0 flex-1 items-center gap-2"
            >
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium group-hover:underline">{title}</span>
                <span className="text-muted truncate text-xs">
                  {station} · {new Date(at).toLocaleString()}
                </span>
              </div>
              <Search size={16} aria-hidden />
            </Link>
            <SaveButton track={songsFromTitle(title)} compact />
          </div>
        ))}
        <button
          type="button"
          className="text-primary self-start py-2 text-sm"
          onClick={() => {
            clearRadioHistory();
            onClose();
          }}
        >
          {t('radio.clear')}
        </button>
      </div>
    </Sheet>
  );
};

export const StationLibrary: FC = () => {
  const { t } = useTranslation();
  const favorite = useFavorites();
  const saved = (favorite.data ?? []).map(asStation).filter((s): s is RadioStation => s !== null);
  const { stations, songs } = useRadioHistory();
  const record = useKeepsStations();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <AddStation />
        {record && stations.length + songs.length > 0 && (
          <button
            type="button"
            className="text-muted hover:text-primary flex items-center gap-1.5 rounded-full px-2 py-1.5 text-sm"
            onClick={() => setOpen(true)}
          >
            <History size={16} aria-hidden />
            {t('radio.history')}
          </button>
        )}
      </div>
      <Presets label={t('radio.savedStations')} stations={saved} />
      {record && <Presets label={t('radio.recent')} stations={stations.slice(0, 10)} />}
      {record && open && <Heard onClose={() => setOpen(false)} />}
    </div>
  );
};
