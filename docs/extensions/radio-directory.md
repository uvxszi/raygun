# Internet radio: `radio.directory`

A radio directory finds internet radio stations: by name, in its top lists (most voted, most
listened, trending) and by country, language or tag. Raygun shows them on the Radio page
(Browse → Browse all → Radio) and in Search → Audio → Stations, asks every directory at once, and
plays a station live in the music player: no length or seek bar, what the station says it plays
under its name, and a new connection when the stream stalls.

## Why a kind of its own

Stations are not songs, podcasts or videos, and the other kinds don't fit them:

- A station is a live stream with no end. `music.metadata` and `music.stream` answer songs the
  resolver matches by title, artist and length and plays from any source; a station is played
  only from the address its directory gives, never matched, downloaded, recorded, trimmed or
  crossfaded, and is kept in favorites and playlists as that station.
- Directories list stations by facets songs don't have (country, language, tag, each with how
  many stations it has), and their fields (codec, bitrate, votes, homepage, logo) are a station's.
- Directories that count listens want a click only when a station really plays (`played`), which
  Raygun calls once per play after the stream starts, and never in incognito.

## Calls

| Call     | Receives                  | Answers            | Required |
| -------- | ------------------------- | ------------------ | -------- |
| `search` | `{ query, page }`         | `RadioStationPage` | yes      |
| `top`    | `{ list, page }`          | `RadioStationPage` | yes      |
| `browse` | `{ by, value, page }`     | `RadioStationPage` | no       |
| `facets` | `{ by, query }`           | `{ facets }`       | no       |
| `played` | `{ id }`                  | nothing            | no       |

Pages count from 1; every call but `played` has 12 s.

- `list` is `votes`, `clicks` or `trending`; `by` is `country`, `language` or `tag`.
- `browse` receives a facet's `id`: a country's ISO 3166-1 code, a language's or tag's name.
- `played` receives the `id` of a station the provider listed, as it listed it.

### Stations

```ts
import type { RadioFacet, RadioStationPage } from '@raygun/sdk';

const page: RadioStationPage = {
  stations: [
    {
      id: '96062a7b-0601-11e8-ae97-52543be04c81',
      name: 'Example FM',
      // The stream itself; playlists (.pls, .m3u) already read.
      url: 'https://stream.example.org/live.mp3',
      homepage: 'https://example.org',
      favicon: 'https://example.org/logo.png',
      country: 'Germany',
      countryCode: 'DE',
      languages: 'german,english',
      tags: ['jazz', 'swing'],
      codec: 'MP3',
      bitrateKbps: 128,
    },
  ],
  // Raygun asks for the next page while this is true.
  hasMore: true,
};

const facets: RadioFacet[] = [{ id: 'DE', name: 'Germany', stations: 6000 }];

export { facets, page };
```

- A station needs an `id`, a `name` and an `http(s)` `url`; repeats of an `id` are dropped, a
  page keeps at most 200 stations and a station 12 tags and languages. When several directories
  answer, a stream address listed twice keeps the first directory's station.
- `hls` marks an `.m3u8` stream (addresses ending so are found anyway).
- A station with `nsfw`, or tagged `adult`, `xxx`, `porn`, `erotic`, `sex`, `hentai` or `18+`, is
  hidden while the user's 18+ switch is off, and so are such tags in `facets` (at most 500).

## Example: Radio Browser

Radio Browser (https://www.radio-browser.info) is an open, community-kept directory of stations
whose data is in the public domain. Its API asks clients to pick one of the servers the cluster
lists, to send a User-Agent naming the client, and to count a click only when a station plays.

```sh
pnpm raygun-ext init ../my-extensions/radio-stations --kind radio.directory --id dev.example.radio-stations --name "Radio Stations"
```

<!-- example: radio.directory dev.example.radio-stations Radio Stations -->

```json
{
  "id": "dev.example.radio-stations",
  "name": "Radio Stations",
  "version": "0.1.0",
  "apiVersion": 1,
  "runtime": "js",
  "entry": "dist/index.js",
  "description": "Internet radio stations from Radio Browser's open directory.",
  "website": "https://www.radio-browser.info",
  "provides": ["radio.directory"],
  "permissions": { "net": ["all.api.radio-browser.info", "*.api.radio-browser.info"] },
  "contentRating": "suggestive"
}
```

```ts
// Radio Stations: a radio directory (`radio.directory`) of Radio Browser's stations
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
    name: 'Radio Stations',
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
```

Raygun's own Radio Browser extension (`extensions/radio-browser`) also keeps the server list a
day, moves on to another server when one fails, merges stations named and tagged as a search
asks, and marks adult-tagged stations.
