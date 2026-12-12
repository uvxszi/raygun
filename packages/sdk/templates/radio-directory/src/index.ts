// __NAME__: a radio directory (`radio.directory`) of Radio Browser's stations
// (https://www.radio-browser.info), an open directory whose data is in the public domain. As its
// API asks, it picks one of the servers the cluster lists, names itself in its User-Agent, and
// counts a click only when a station plays (`played`).
//
// Extensions run in QuickJS, not a browser or Node: there is no `fetch`, `URL`, `setTimeout` or
// `require`. Use the `raygun` global (requests reach only the manifest's `permissions.net`) and
// the helpers from '@raygun/sdk'. Try a call with
// `pnpm exec raygun-ext test stations top list=votes`.
import { defineProvider, fetchJson, query, registerProvider } from '@raygun/sdk';
import type { RadioFacet, RadioStation, RadioStationPage } from '@raygun/sdk';

const CLUSTER = 'all.api.radio-browser.info';
const HEADERS = { 'User-Agent': 'MyRadioExtension/0.1' };
const PAGE_SIZE = 30;

type ApiStation = {
  stationuuid: string;
  name: string;
  url_resolved?: string;
  url: string;
  homepage?: string;
  favicon?: string;
  tags?: string;
  country?: string;
  countrycode?: string;
  language?: string;
  codec?: string;
  bitrate?: number;
  hls?: number;
  votes?: number;
  clickcount?: number;
};
type ApiFacet = { name: string; iso_3166_1?: string; stationcount: number };

/** One of the cluster's servers, picked once and kept. */
const server = async (): Promise<string> => {
  const kept = raygun.storage.get<string>('server');
  if (kept) return kept;
  const servers = await fetchJson<{ name: string }[]>(`https://${CLUSTER}/json/servers`, {
    headers: HEADERS,
  });
  const names = servers.map((each) => each.name).filter((name) => name.endsWith(CLUSTER.slice(3)));
  const picked = names[Math.floor(Math.random() * names.length)] ?? CLUSTER;
  raygun.storage.set('server', picked);
  return picked;
};

const ask = async <T>(path: string): Promise<T> =>
  fetchJson<T>(`https://${await server()}${path}`, { headers: HEADERS });

const toStation = (station: ApiStation): RadioStation => ({
  id: station.stationuuid,
  name: station.name.trim(),
  url: station.url_resolved || station.url,
  homepage: station.homepage || null,
  favicon: station.favicon || null,
  country: station.country || null,
  countryCode: station.countrycode || null,
  languages: station.language ?? '',
  tags: station.tags ?? '',
  codec: station.codec || null,
  bitrateKbps: station.bitrate || null,
  hls: station.hls === 1,
  votes: station.votes ?? null,
  clicks: station.clickcount ?? null,
});

/** A page of `/json/stations/search`, one more asked for than shown to know if there are more. */
const stations = async (
  params: Record<string, string | number | boolean>,
  page: number,
): Promise<RadioStationPage> => {
  const found = await ask<ApiStation[]>(
    `/json/stations/search?${query({
      hidebroken: true,
      order: 'clickcount',
      reverse: true,
      ...params,
      offset: (page - 1) * PAGE_SIZE,
      limit: PAGE_SIZE + 1,
    })}`,
  );
  return { stations: found.slice(0, PAGE_SIZE).map(toStation), hasMore: found.length > PAGE_SIZE };
};

const ORDERS = { votes: 'votes', clicks: 'clickcount', trending: 'clicktrend' };
const PATHS = { country: 'countries', language: 'languages', tag: 'tags' };

registerProvider(
  defineProvider({
    kind: 'radio.directory',
    id: 'stations',
    name: '__NAME__',
    search: ({ query: name, page }) => stations({ name }, page),
    top: ({ list, page }) => stations({ order: ORDERS[list] }, page),
    browse: ({ by, value, page }) =>
      stations(
        by === 'country'
          ? { countrycode: value }
          : by === 'language'
            ? { language: value, languageExact: true }
            : { tag: value, tagExact: true },
        page,
      ),
    async facets({ by }) {
      const found = await ask<ApiFacet[]>(
        `/json/${PATHS[by]}?${query({ order: 'stationcount', reverse: true, limit: 200 })}`,
      );
      const facets: RadioFacet[] = found.map((facet) => ({
        id: by === 'country' ? (facet.iso_3166_1 ?? facet.name) : facet.name,
        name: facet.name,
        stations: facet.stationcount,
      }));
      return { facets };
    },
    async played({ id }) {
      await ask(`/json/url/${encodeURIComponent(id)}`);
    },
  }),
);
