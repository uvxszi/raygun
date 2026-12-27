// Internet radio in the browser (raygun-app-music's radio.rs and raygun-ext-host's radio.rs):
// stations from `radio.directory` sources, every directory asked at once and their pages joined
// (a station two directories share listed once), played as live queue items. The directory that
// listed a station hears when it plays, once per listen and never in incognito.
import type {
  ProviderInfo_Serialize,
  QueueItem,
  QueueItemInput,
  RadioFacet,
  RadioFacetKind,
  RadioPage,
  RadioRequest,
  RadioStation,
  Settings,
  SourceFailure,
} from '@raygun/bindings';

import type { ExtensionsService } from '../extensions/service';

const RADIO_DIRECTORY = 'radio.directory';
const MAX_STATIONS = 200;
const MAX_FACETS = 500;
const MAX_TAGS = 12;
const ADULT_TAGS = new Set([
  'adult',
  'adults',
  'xxx',
  'porn',
  'porno',
  'erotic',
  'erotica',
  'sex',
  'hentai',
  '18+',
]);

export const NO_RADIO_SOURCE = 'No radio source is installed';

type Raw = Record<string, unknown>;

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);

const webUrl = (value: unknown) => {
  const url = text(value);
  return url && /^https?:\/\//.test(url) ? url : null;
};

const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.min(Math.floor(value), 4_294_967_295)
    : null;

/** A list of words, or one comma-separated string: each once, at most `MAX_TAGS`. */
const words = (value: unknown): string[] => {
  const list = Array.isArray(value)
    ? value.map(text).filter((word): word is string => word !== null)
    : typeof value === 'string'
      ? value
          .split(',')
          .map((word) => word.trim())
          .filter(Boolean)
      : [];
  const seen = new Set<string>();
  return list
    .filter((word) => {
      const key = word.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_TAGS);
};

export const adultTag = (tag: string) => ADULT_TAGS.has(tag.trim().toLowerCase());

const namesHls = (url: string) => {
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.m3u8');
  } catch {
    return false;
  }
};

/** A directory's station as the app shows it, with whether it's for adults; null when it can't play. */
export const stationOf = (
  raw: unknown,
  provider: ProviderInfo_Serialize,
): { station: RadioStation; adult: boolean } | null => {
  const value = (raw ?? {}) as Raw;
  const url = webUrl(value.url);
  const id = text(value.id);
  const name = text(value.name);
  if (!url || !id || !name) return null;
  const tags = words(value.tags);
  const code = text(value.countryCode);
  const bitrate = count(value.bitrateKbps);
  return {
    adult: value.nsfw === true || tags.some(adultTag),
    station: {
      id,
      providerId: provider.id,
      providerName: provider.name,
      name,
      url,
      homepage: webUrl(value.homepage),
      faviconUrl: webUrl(value.favicon),
      country: text(value.country),
      countryCode: code && /^[a-z]{2}$/i.test(code) ? code.toUpperCase() : null,
      languages: words(value.languages),
      tags,
      codec: text(value.codec),
      bitrateKbps: bitrate && bitrate > 0 ? bitrate : null,
      hls: value.hls === true || namesHls(url),
      votes: count(value.votes),
      clicks: count(value.clicks),
    },
  };
};

/** A `search`/`top`/`browse` answer: stations that play, each id once. */
export const pageOf = (
  answer: unknown,
  provider: ProviderInfo_Serialize,
  showNsfw: boolean,
): { stations: RadioStation[]; hasMore: boolean } => {
  const raw = (answer ?? {}) as Raw;
  const seen = new Set<string>();
  const read: { station: RadioStation; adult: boolean }[] = [];
  for (const entry of Array.isArray(raw.stations) ? raw.stations : []) {
    const one = stationOf(entry, provider);
    if (!one || seen.has(one.station.id)) continue;
    seen.add(one.station.id);
    read.push(one);
    if (read.length >= MAX_STATIONS) break;
  }
  return {
    stations: read.filter(({ adult }) => showNsfw || !adult).map(({ station }) => station),
    hasMore: raw.hasMore === true,
  };
};

/** A `facets` answer: each id once, a facet named by its id when it has no name. */
export const facetsOf = (answer: unknown): RadioFacet[] => {
  const raw = (answer ?? {}) as Raw;
  const seen = new Set<string>();
  const facets: RadioFacet[] = [];
  for (const entry of Array.isArray(raw.facets) ? raw.facets : []) {
    const value = (entry ?? {}) as Raw;
    const name = text(value.name) ?? text(value.id);
    if (!name) continue;
    const id = text(value.id) ?? name;
    if (seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());
    facets.push({ id, name, stations: count(value.stations) ?? 0 });
    if (facets.length >= MAX_FACETS) break;
  }
  return facets;
};

/** What each list asks a directory (raygun-ext-host's `radio::ask`). */
export const askOf = (request: RadioRequest): [string, Record<string, unknown>] => {
  const page = Math.max(1, request.page);
  const value = (request.value ?? '').trim();
  switch (request.list) {
    case 'search':
      return ['search', { query: value, page }];
    case 'country':
    case 'language':
    case 'tag':
      return ['browse', { by: request.list, value, page }];
    case 'clicks':
    case 'trending':
      return ['top', { list: request.list, page }];
    default:
      return ['top', { list: 'votes', page }];
  }
};

const streamKey = (url: string) => {
  try {
    return new URL(url).href.replace(/\/+$/, '');
  } catch {
    return url;
  }
};

/** Pages from several directories as one: in the directories' order, each stream once. */
export const joinPages = (pages: { stations: RadioStation[]; hasMore: boolean }[]) => {
  const seen = new Set<string>();
  const stations: RadioStation[] = [];
  let hasMore = false;
  for (const page of pages) {
    hasMore ||= page.hasMore;
    for (const station of page.stations) {
      const key = streamKey(station.url);
      if (seen.has(key)) continue;
      seen.add(key);
      stations.push(station);
    }
  }
  return { stations, hasMore };
};

/** Facets from several directories as one, by id: counts added, the most stations first. */
export const joinFacets = (lists: RadioFacet[][]): RadioFacet[] => {
  const joined: RadioFacet[] = [];
  const at = new Map<string, number>();
  for (const facet of lists.flat()) {
    const key = facet.id.toLowerCase();
    const index = at.get(key);
    if (index === undefined) {
      at.set(key, joined.length);
      joined.push({ ...facet });
    } else {
      const kept = joined[index] as RadioFacet;
      kept.stations += facet.stations;
    }
  }
  return joined.sort((a, b) => b.stations - a.stations);
};

/** A station as a queue item: its name, its logo, no length, live (`RadioStation::queue_item`). */
export const stationItem = (station: RadioStation): QueueItemInput => ({
  title: station.name,
  artist: null,
  album: null,
  durationMs: null,
  artworkUrl: station.faviconUrl,
  mediaKind: 'audio',
  explicit: false,
  source: {
    kind: 'station',
    url: station.url,
    stationId: station.id || null,
    providerId: station.providerId || null,
    ...(station.hls ? { hls: true } : {}),
    ...(station.alternates?.length ? { alternates: station.alternates } : {}),
    homepage: station.homepage,
  },
});

type Page = { stations: RadioStation[]; hasMore: boolean };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export type RadioDeps = {
  settings: () => Settings;
  incognito: () => boolean;
  replace: (items: QueueItemInput[], startIndex: number) => void;
};

export class RadioService {
  constructor(
    private readonly extensions: ExtensionsService,
    private readonly deps: RadioDeps,
  ) {}

  /** The directories to ask: switched on, and none rated for adults under Search's "No 18+". */
  private async directories() {
    const noAdult = this.deps.settings().searchFilter?.noAdult === true;
    const providers = (await this.extensions.listed(RADIO_DIRECTORY))
      .filter(({ enabled, info }) => enabled && !(noAdult && info.adult))
      .map(({ info }) => info);
    if (providers.length === 0) throw new Error(NO_RADIO_SOURCE);
    return providers;
  }

  /** A page of stations from every directory. */
  async stations(request: RadioRequest): Promise<RadioPage> {
    const providers = await this.directories();
    const [method, args] = askOf(request);
    const showNsfw = this.deps.settings().showNsfw;
    const pages: Page[] = [];
    const failures: SourceFailure[] = [];
    const answers = await Promise.all(
      providers.map(async (provider): Promise<Page | SourceFailure> => {
        try {
          return pageOf(await this.extensions.call(provider.id, method, args), provider, showNsfw);
        } catch (error) {
          return { source: provider.name, error: message(error) };
        }
      }),
    );
    for (const answer of answers) {
      if ('stations' in answer) pages.push(answer);
      else failures.push(answer);
    }
    const first = failures[0];
    if (pages.length === 0 && first) throw new Error(first.error);
    return { ...joinPages(pages), failures };
  }

  /** The countries, languages or tags every directory lists stations by. */
  async facets(kind: RadioFacetKind, query: string): Promise<RadioFacet[]> {
    const providers = await this.directories();
    const showNsfw = this.deps.settings().showNsfw;
    const answers = await Promise.all(
      providers.map(async (provider): Promise<{ facets: RadioFacet[] } | { error: string }> => {
        try {
          const answer = await this.extensions.call(provider.id, 'facets', {
            by: kind,
            query: query.trim(),
          });
          const facets = facetsOf(answer);
          return {
            facets:
              kind === 'tag' && !showNsfw
                ? facets.filter((facet) => !adultTag(facet.id) && !adultTag(facet.name))
                : facets,
          };
        } catch (error) {
          return { error: message(error) };
        }
      }),
    );
    const lists: RadioFacet[][] = [];
    let failed: string | null = null;
    for (const answer of answers) {
      if ('facets' in answer) lists.push(answer.facets);
      else failed ??= answer.error;
    }
    if (lists.length === 0 && failed !== null) throw new Error(failed);
    return joinFacets(lists);
  }

  /** Plays `stations` as the queue from `startIndex`: each a live item. */
  play(stations: RadioStation[], startIndex: number) {
    if (stations.length === 0) return;
    this.deps.replace(stations.map(stationItem), startIndex);
  }

  /** A station started playing: the directory that listed it hears it (none in incognito). */
  heard(item: QueueItem) {
    const source = item.source;
    if (source.kind !== 'station' || !source.stationId || !source.providerId) return;
    if (this.deps.incognito()) return;
    this.extensions.call(source.providerId, 'played', { id: source.stationId }).catch(() => {
      // The directory not hearing it changes nothing here.
    });
  }
}
