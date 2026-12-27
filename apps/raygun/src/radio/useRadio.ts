import { commands } from '@raygun/bindings';
import type { RadioFacetKind, RadioList, RadioStation, TrackInput } from '@raygun/bindings';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';

import { unwrapResult } from '../lib/commandResult';
import { rememberPlay } from '../music/playContext';
import { streamKey, withBackups } from './stations';

const RADIO = ['radio'] as const;

/** The provider kind that lists stations; directories waiting for a key are counted in a line. */
export const RADIO_KINDS = ['radio.directory'];

/** The radio directories' stations for `list` (and `value`: a search, a country, a language or a tag), a page at a time. */
export const useStations = (list: RadioList, value = '', enabled = true) => {
  const wanted = value.trim();
  const needsValue =
    list === 'search' || list === 'country' || list === 'language' || list === 'tag';
  return useInfiniteQuery({
    queryKey: [...RADIO, 'stations', list, wanted],
    queryFn: ({ pageParam }) =>
      unwrapResult(commands.radioStations({ list, value: wanted, page: pageParam })),
    initialPageParam: 1,
    getNextPageParam: (last, pages) => (last.hasMore ? pages.length + 1 : undefined),
    enabled: enabled && (!needsValue || wanted !== ''),
    staleTime: 10 * 60_000,
  });
};

/** Every station the pages so far hold, each once (by its stream). */
export const stationsOf = (pages: { stations: RadioStation[] }[] | undefined): RadioStation[] => {
  const seen = new Set<string>();
  return withBackups(
    (pages ?? [])
      .flatMap((page) => page.stations)
      .filter((station) => {
        const key = streamKey(station.url);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }),
  );
};

/** The countries, languages or tags stations are listed by. */
export const useRadioFacets = (kind: RadioFacetKind, enabled = true) =>
  useQuery({
    queryKey: [...RADIO, 'facets', kind],
    queryFn: () => unwrapResult(commands.radioFacets(kind, '')),
    enabled,
    staleTime: 60 * 60_000,
  });

/** Plays `stations` from `index`, each a live item of the queue. */
export const playStations = async (stations: RadioStation[], index: number) => {
  await rememberPlay();
  await commands.radioPlay(stations, index);
};

/** A station as the song lists, Favorites and playlists keep it: a live source, no length. */
export const stationTrack = (station: RadioStation): TrackInput => ({
  title: station.name,
  artist: null,
  album: null,
  durationMs: null,
  artworkUrl: station.faviconUrl ?? null,
  source: {
    kind: 'station',
    url: station.url,
    stationId: station.id || null,
    providerId: station.providerId || null,
    ...(station.hls ? { hls: true } : {}),
    ...(station.alternates?.length ? { alternates: station.alternates } : {}),
    homepage: station.homepage ?? null,
  },
});

/** "Germany · MP3 128 kbps": where a station is and how it sounds, as far as its directory says. */
export const stationFacts = (station: RadioStation): string =>
  [
    station.country,
    [station.codec, station.bitrateKbps ? `${station.bitrateKbps} kbps` : null]
      .filter(Boolean)
      .join(' '),
  ]
    .filter(Boolean)
    .join(' · ');
