// Radio Browser (radio-browser.info): an open, community-kept directory of internet radio
// stations, its data in the public domain. As its API asks, a client picks one of its servers
// from the list the cluster publishes (`all.api.radio-browser.info/json/servers`, kept a day and
// shuffled), tries the next one when a server fails, names itself in its User-Agent, and reports
// a click (`/json/url/<station>`) only when a station really plays. No key or account.
import { defineProvider, query, registerProvider } from '@raygun/sdk';
import type { RadioFacet, RadioStation, RadioStationPage } from '@raygun/sdk';

/** How Raygun names itself to Radio Browser. */
const USER_AGENT = 'Raygun-RadioBrowser/1.0.0';
const CLUSTER = 'all.api.radio-browser.info';
const PAGE_SIZE = 30;
/** Servers kept this long before the list is read again, ms. */
const SERVERS_FOR = 24 * 60 * 60 * 1000;
/** Servers tried for one request. */
const TRIES = 3;
const MOST_FACETS = 300;
const ADULT_TAGS = new Set(['adult', 'adults', 'xxx', 'porn', 'porno', 'erotic', 'erotica', 'sex']);

type Server = { name?: string };
type Kept = { at: number; names: string[] };

type ApiStation = {
  stationuuid?: string;
  name?: string;
  url?: string;
  url_resolved?: string;
  homepage?: string;
  favicon?: string;
  tags?: string;
  country?: string;
  countrycode?: string;
  language?: string;
  codec?: string;
  bitrate?: number;
  hls?: number | boolean;
  votes?: number;
  clickcount?: number;
  lastcheckok?: number | boolean;
};

type ApiFacet = { name?: string; iso_3166_1?: string; stationcount?: number };

const shuffled = <T>(items: T[]): T[] => {
  const list = [...items];
  for (let index = list.length - 1; index > 0; index -= 1) {
    const other = Math.floor(Math.random() * (index + 1));
    [list[index], list[other]] = [list[other] as T, list[index] as T];
  }
  return list;
};

const asked = (url: string) => raygun.http.fetch(url, { headers: { 'User-Agent': USER_AGENT } });

/** The servers to ask, in this device's shuffled order; the cluster's own name when the list can't be read. */
const servers = async (): Promise<string[]> => {
  const kept = raygun.storage.get<Kept>('servers');
  if (kept && Date.now() - kept.at < SERVERS_FOR && kept.names.length > 0) return kept.names;
  try {
    const response = await asked(`https://${CLUSTER}/json/servers`);
    if (response.ok) {
      const names = [
        ...new Set(
          (await response.json<Server[]>())
            .map((server) => server.name?.trim().toLowerCase() ?? '')
            .filter((name) => name.endsWith('.api.radio-browser.info')),
        ),
      ];
      if (names.length > 0) {
        const order = shuffled(names);
        raygun.storage.set('servers', { at: Date.now(), names: order });
        return order;
      }
    }
  } catch (error) {
    raygun.log.warn('Radio Browser: the server list could not be read', String(error));
  }
  return kept?.names.length ? kept.names : [CLUSTER];
};

/** A server that failed goes last for the rest of the day. */
const demote = (name: string) => {
  const kept = raygun.storage.get<Kept>('servers');
  if (!kept || kept.names.length < 2) return;
  raygun.storage.set('servers', {
    at: kept.at,
    names: [...kept.names.filter((other) => other !== name), name],
  });
};

/** `path` (with its query) from the first server that answers. */
const ask = async <T>(path: string): Promise<T> => {
  const names = (await servers()).slice(0, TRIES);
  let failure: unknown = null;
  for (const name of names) {
    const url = `https://${name}${path}`;
    try {
      const response = await asked(url);
      if (response.ok) return await response.json<T>();
      failure = new Error(`HTTP ${response.status} from ${url}`);
      // A request the API refuses fails the same on every server.
      if (response.status >= 400 && response.status < 500 && response.status !== 429) break;
    } catch (error) {
      failure = error;
    }
    demote(name);
  }
  throw failure instanceof Error ? failure : new Error(String(failure));
};

const text = (value: string | undefined | null): string | null => value?.trim() || null;
const web = (value: string | undefined | null): string | null => {
  const url = text(value);
  return url && /^https?:\/\//i.test(url) ? url : null;
};
const words = (value: string | undefined | null): string[] => [
  ...new Set(
    (value ?? '')
      .split(',')
      .map((word) => word.trim())
      .filter(Boolean),
  ),
];
const truthy = (value: number | boolean | undefined) => value === true || value === 1;

const toStation = (station: ApiStation): RadioStation | null => {
  const id = text(station.stationuuid);
  const name = text(station.name);
  const url = web(station.url_resolved) ?? web(station.url);
  if (!id || !name || !url) return null;
  const tags = words(station.tags).slice(0, 12);
  const code = text(station.countrycode);
  return {
    id,
    name,
    url,
    homepage: web(station.homepage),
    favicon: web(station.favicon),
    country: text(station.country),
    countryCode: code && /^[A-Za-z]{2}$/.test(code) ? code.toUpperCase() : null,
    languages: words(station.language).slice(0, 6),
    tags,
    codec: text(station.codec),
    bitrateKbps: station.bitrate && station.bitrate > 0 ? station.bitrate : null,
    hls: truthy(station.hls) || /\.m3u8(\?|$)/i.test(url),
    votes: station.votes ?? null,
    clicks: station.clickcount ?? null,
    nsfw: tags.some((tag) => ADULT_TAGS.has(tag.toLowerCase())),
  };
};

type Search = Record<string, string | number | boolean>;

/** One page of `/json/stations/search`, asked for one more than shown to know whether there are more. */
const stations = async (params: Search, page: number): Promise<RadioStationPage> => {
  const found = await ask<ApiStation[]>(
    `/json/stations/search?${query({
      hidebroken: true,
      order: 'clickcount',
      reverse: true,
      ...params,
      offset: (Math.max(page, 1) - 1) * PAGE_SIZE,
      limit: PAGE_SIZE + 1,
    })}`,
  );
  const list = found.map(toStation).filter((station) => station !== null);
  return { stations: list.slice(0, PAGE_SIZE), hasMore: found.length > PAGE_SIZE };
};

const ORDERS = { votes: 'votes', clicks: 'clickcount', trending: 'clicktrend' } as const;

const titleCase = (name: string) =>
  name.replace(/(^|[\s-])\p{L}/gu, (start) => start.toUpperCase());

const toFacets = (by: 'country' | 'language' | 'tag', found: ApiFacet[]): RadioFacet[] =>
  found
    .map((facet): RadioFacet | null => {
      const name = text(facet.name);
      if (!name) return null;
      const stations = facet.stationcount ?? 0;
      if (by === 'country') {
        const code = text(facet.iso_3166_1);
        return code && /^[A-Za-z]{2}$/.test(code)
          ? { id: code.toUpperCase(), name, stations }
          : null;
      }
      // Languages and tags are listed by their own (lowercase) names.
      return { id: name, name: by === 'language' ? titleCase(name) : name, stations };
    })
    .filter((facet) => facet !== null && facet.stations > 0) as RadioFacet[];

const FACET_PATHS = { country: 'countries', language: 'languages', tag: 'tags' } as const;

registerProvider(
  defineProvider({
    kind: 'radio.directory',
    id: 'stations',
    name: 'Radio Browser',

    async search({ query: words, page }) {
      const term = words.trim();
      if (!term) return { stations: [], hasMore: false };
      // Stations named so first, then stations tagged so.
      const [byName, byTag] = await Promise.allSettled([
        stations({ name: term }, page),
        stations({ tag: term.toLowerCase() }, page),
      ]);
      if (byName.status === 'rejected' && byTag.status === 'rejected') throw byName.reason;
      const seen = new Set<string>();
      const list = [
        ...(byName.status === 'fulfilled' ? byName.value.stations : []),
        ...(byTag.status === 'fulfilled' ? byTag.value.stations : []),
      ].filter((station) => {
        if (seen.has(station.id)) return false;
        seen.add(station.id);
        return true;
      });
      return {
        stations: list,
        hasMore:
          (byName.status === 'fulfilled' && byName.value.hasMore) ||
          (byTag.status === 'fulfilled' && byTag.value.hasMore),
      };
    },

    async top({ list, page }) {
      return stations({ order: ORDERS[list] ?? 'votes' }, page);
    },

    async browse({ by, value, page }) {
      const term = value.trim();
      if (!term) return { stations: [], hasMore: false };
      if (by === 'country') {
        return stations(
          /^[A-Za-z]{2}$/.test(term)
            ? { countrycode: term.toUpperCase() }
            : { country: term, countryExact: true },
          page,
        );
      }
      if (by === 'language')
        return stations({ language: term.toLowerCase(), languageExact: true }, page);
      return stations({ tag: term.toLowerCase(), tagExact: true }, page);
    },

    async facets({ by, query: filter }) {
      const term = filter.trim().toLowerCase();
      const path = FACET_PATHS[by] ?? 'tags';
      const found = await ask<ApiFacet[]>(
        `/json/${path}${term ? `/${encodeURIComponent(term)}` : ''}?${query({
          order: 'stationcount',
          reverse: true,
          hidebroken: true,
          limit: MOST_FACETS,
        })}`,
      );
      return { facets: toFacets(by, found) };
    },

    async played({ id }) {
      // Radio Browser counts one click a day per listener and station.
      await ask<unknown>(`/json/url/${encodeURIComponent(id)}`);
    },
  }),
);
