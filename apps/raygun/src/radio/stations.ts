import type { RadioStation, TrackInput } from '@raygun/bindings';

export const streamAddress = (value: string) => {
  try {
    const url = new URL(value.trim());
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      !url.hostname ||
      url.href.length > 4096
    )
      return null;
    if (['localhost', '[::1]'].includes(url.hostname) || url.hostname.startsWith('127.'))
      return null;
    return url.href;
  } catch {
    return null;
  }
};

export const streamIsHls = (url: string) => /\.m3u8(?:$|[?#])/i.test(url);

export const manualStation = (url: string, title: string, hls = false): RadioStation => ({
  id: url,
  providerId: '',
  providerName: '',
  name: title.trim().slice(0, 200) || new URL(url).hostname,
  url,
  hls: hls || streamIsHls(url),
  homepage: null,
  faviconUrl: null,
  country: null,
  countryCode: null,
  languages: [],
  tags: [],
  codec: null,
  bitrateKbps: null,
  votes: null,
  clicks: null,
});

export const asStation = (
  track: Pick<TrackInput, 'title' | 'source' | 'artworkUrl'>,
): RadioStation | null => {
  const { source } = track;
  if (source?.kind !== 'station' || !streamAddress(source.url)) return null;
  return {
    ...manualStation(source.url, track.title, source.hls),
    id: source.stationId || source.url,
    providerId: source.providerId ?? '',
    homepage: source.homepage ?? null,
    faviconUrl: track.artworkUrl,
    ...(source.alternates?.length ? { alternates: source.alternates } : {}),
  };
};

/** The URL parser normalizes the host, preserving case-sensitive paths and tokens. */
export const streamKey = (url: string) => (streamAddress(url) ?? url).replace(/\/+$/, '');
export const presetKey = (station: RadioStation) =>
  station.providerId && station.id
    ? JSON.stringify([station.providerId, station.id])
    : streamKey(station.url);

/** A file of stations, never the media segments inside an HLS stream. */
export const readStations = (text: string): RadioStation[] => {
  if (text.length > 1_048_576 || /^#EXT-X-/im.test(text)) return [];
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim());
  const entries = new Map<string, RadioStation>();
  const add = (title: string, address: string) => {
    const url = streamAddress(address);
    if (url && !entries.has(url) && entries.size < 500) entries.set(url, manualStation(url, title));
  };
  if (lines.some((line) => /^\[playlist\]$/i.test(line) || /^file\d+\s*=/i.test(line))) {
    const files = new Map<number, string>();
    const titles = new Map<number, string>();
    for (const line of lines) {
      const pair = /^(file|title)(\d+)\s*=\s*(.+)$/i.exec(line);
      if (pair)
        (pair[1]?.toLowerCase() === 'file' ? files : titles).set(Number(pair[2]), pair[3] ?? '');
    }
    for (const [n, url] of [...files].sort(([a], [b]) => a - b)) add(titles.get(n) ?? '', url);
  } else {
    let title = '';
    for (const line of lines) {
      if (!line) continue;
      if (/^#EXTINF:/i.test(line)) title = line.slice(line.indexOf(',') + 1).trim();
      else if (!line.startsWith('#')) {
        add(title, line);
        title = '';
      }
    }
  }
  return [...entries.values()];
};

/** Offer backups only when the station's own homepage, country and full name all agree. */
export const withBackups = (stations: RadioStation[]) => {
  const groups = new Map<string, RadioStation[]>();
  const group = (s: RadioStation) =>
    s.homepage
      ? JSON.stringify([
          streamKey(s.homepage),
          s.name.trim().toLowerCase(),
          s.countryCode ?? s.country,
        ])
      : null;
  for (const station of stations) {
    const key = group(station);
    if (key) {
      const matches = groups.get(key) ?? [];
      matches.push(station);
      groups.set(key, matches);
    }
  }
  return stations.map((station) => {
    const similar = groups.get(group(station) ?? '') ?? [];
    const alternatives = similar
      .filter((s) => s.url !== station.url)
      .slice(0, 4)
      .map(({ url, hls }) => ({ url, hls }));
    return alternatives.length && !station.alternates?.length
      ? { ...station, alternates: alternatives }
      : station;
  });
};
