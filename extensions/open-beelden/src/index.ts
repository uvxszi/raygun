// Open Beelden (openbeelden.nl, "Open Images"): the Netherlands Institute for Sound and Vision's
// open video platform, with Polygoon newsreels, Haghefilm's films of the 1910s and 1920s, nature
// footage from Stichting Natuurbeelden and VPRO's and others' uploads. Every item carries its
// licence (https://www.openbeelden.nl/api); only CC0, CC BY and CC BY-SA items are offered, and
// items under the Public Domain Mark only when published more than 95 years ago, as the platform
// marks them by Dutch law (records.ts, `refusal`).
//
// The platform has two keyless feeds: OAI-PMH (`/feeds/oai/`, 100 records a page with every file
// and the licence; lists and a title's record) and Atom (`/feeds/atom/?search=`, its Lucene search,
// 25 results). Both can take a minute to answer when the platform is busy, and a request waits
// 28 s (`timeoutMs`, inside a call's 30 s): answers are kept (lists and searches in storage, for hours), a list read lately is
// shown when the platform doesn't answer, and the error says the platform was slow.
import { defineProvider, registerProvider, selectValue } from '@raygun/sdk';
import type { MangaPage, SelectFilter, Video } from '@raygun/sdk';

import { BASE, atomItems, licenceOf, oaiError, oaiItem, oaiPage, refusal, yearOf } from './records';
import type { Item } from './records';

const AGENT = 'Raygun/1.0 ( https://github.com/uvxszi/raygun )';
const NAME = 'Open Beelden';
/**
 * Its feeds take 10–60 s when busy: a request waits this long, just inside the 30 s a call is
 * given (lists read lately answer when it runs out).
 */
const WAIT_MS = 28_000;
/** Least time left worth asking for a list's further OAI page. */
const FURTHER_PAGE_MS = 6_000;
const HOUR_MS = 60 * 60 * 1000;
/** Lists and searches kept this long before they're asked again. */
const KEEP_MS = 12 * HOUR_MS;
/** A list or search shown from storage when the platform doesn't answer: up to a week old. */
const STALE_MS = 7 * 24 * HOUR_MS;
/** OAI pages (100 records) one list page reads at most, looking for items it may offer. */
const OAI_PAGES_PER_PAGE = 2;
/** A list page stops reading more OAI pages once it has this many items. */
const ENOUGH = 12;
/** Bump when what's kept changes. */
const STORE = 'lists.v1';
/** Lists and searches kept at most. */
const KEPT_LISTS = 40;

/** The platform's collections (OAI sets) that hold items Raygun may offer. */
const COLLECTIONS: [string, string][] = [
  ['all', 'Everything'],
  ['beeldengeluid', 'Sound and Vision (newsreels and old films)'],
  ['stichting_natuurbeelden', 'Stichting Natuurbeelden (nature)'],
  ['vpro', 'VPRO'],
  ['celluloidremix', 'Celluloid Remix'],
  ['euscreen', 'EUscreen'],
  ['nimk', 'NIMk (media art)'],
];

const collection: SelectFilter = {
  kind: 'select',
  key: 'collection',
  label: 'Collection',
  options: COLLECTIONS.map(([value, label]) => ({ value, label })),
  default: 'all',
};

const DECADES = [
  '1890',
  '1900',
  '1910',
  '1920',
  '1930',
  '1940',
  '1950',
  '1960',
  '1970',
  '1980',
  '1990',
  '2000',
  '2010',
];
const decade: SelectFilter = {
  kind: 'select',
  key: 'decade',
  label: 'Made in',
  options: [
    { value: 'any', label: 'Any time' },
    ...DECADES.map((start) => ({ value: start, label: `The ${start}s` })),
  ],
  default: 'any',
};

// ---- Requests ----

/** Why a request to the platform failed, in a sentence. */
const failure = (error: unknown): Error => {
  const text = String(error instanceof Error ? error.message : error);
  if (/time(?:d)?\s*out|timeout|deadline|in time/i.test(text)) {
    return new Error(
      `${NAME} didn't answer within half a minute; its feeds are often slow, so try again in a minute\n${text}`,
    );
  }
  return error instanceof Error ? error : new Error(text);
};

const get = async (path: string, waitMs = WAIT_MS): Promise<string> => {
  let response;
  try {
    response = await raygun.http.fetch(`${BASE}${path}`, {
      headers: { 'User-Agent': AGENT, Accept: 'application/xml, application/atom+xml' },
      timeoutMs: waitMs,
    });
  } catch (error) {
    throw failure(error);
  }
  if (response.status === 502 || response.status === 503 || response.status === 504) {
    throw new Error(`${NAME} is busy (HTTP ${response.status}); try again in a minute`);
  }
  if (!response.ok) throw new Error(`${NAME} answered HTTP ${response.status}`);
  return response.text();
};

// ---- Kept lists and searches ----

type Kept = { at: number; page: MangaPage };
type Stored = {
  lists: Record<string, Kept>;
  /** Where each collection's list pages start in its OAI list, by page (1 = 0). */
  starts: Record<string, number[]>;
};

let stored: Stored | null = null;
const store = (): Stored => {
  if (!stored) {
    let saved: Partial<Stored> | null = null;
    try {
      saved = raygun.storage.get<Partial<Stored>>(STORE);
    } catch {
      // Without a store, lists are kept this run.
    }
    stored = {
      lists: saved?.lists && typeof saved.lists === 'object' ? saved.lists : {},
      starts: saved?.starts && typeof saved.starts === 'object' ? saved.starts : {},
    };
  }
  return stored;
};
const save = () => {
  const kept = store();
  const keys = Object.keys(kept.lists).sort((a, b) => kept.lists[b]!.at - kept.lists[a]!.at);
  for (const key of keys.slice(KEPT_LISTS)) delete kept.lists[key];
  try {
    raygun.storage.set(STORE, kept);
  } catch {
    // A full store keeps them for this run.
  }
};

/** Items read lately, by id: a title's page needs no other request. */
const items = new Map<string, Item>();
const remember = (item: Item) => {
  items.delete(item.id);
  items.set(item.id, item);
  if (items.size > 400) items.delete(items.keys().next().value!);
};

/** A list or search: kept, else read (`read`), else kept up to a week when the platform fails. */
const kept = async (key: string, read: () => Promise<MangaPage>): Promise<MangaPage> => {
  const lists = store().lists;
  const old = lists[key];
  if (old && Date.now() - old.at < KEEP_MS) return old.page;
  try {
    const page = await read();
    lists[key] = { at: Date.now(), page };
    save();
    return page;
  } catch (error) {
    if (old && Date.now() - old.at < STALE_MS) {
      raygun.log.warn(`${NAME}: showing a list kept from before:`, String(error));
      return old.page;
    }
    throw error;
  }
};

const card = (item: Item) => ({ id: item.id, title: item.title, coverUrl: item.thumbnail });

// ---- Lists: a collection's OAI records, newest first ----

const oaiPath = (set: string, cursor: number) => {
  const prefix = set === 'all' ? '' : `s-${set}!`;
  return cursor === 0
    ? `/feeds/oai/?verb=ListRecords&metadataPrefix=oai_oi${set === 'all' ? '' : `&set=${set}`}`
    : `/feeds/oai/?verb=ListRecords&resumptionToken=${encodeURIComponent(`!f!u!${prefix}oai_oi!${cursor}`)}`;
};

/**
 * A page of a collection: OAI pages read from where the page before ended, until it has enough
 * items Raygun may offer or two pages were read. Pages start where the last one read ended
 * (kept in storage), so items left out don't leave a page empty.
 */
const collectionPage = async (set: string, page: number): Promise<MangaPage> => {
  const starts = (store().starts[set] ??= [0]);
  let cursor = starts[page - 1] ?? (page - 1) * 100 * OAI_PAGES_PER_PAGE;
  const found: Item[] = [];
  let more = true;
  const started = Date.now();
  for (let read = 0; read < OAI_PAGES_PER_PAGE && more && found.length < ENOUGH; read += 1) {
    // A further page only in the time the call has left; one that doesn't come in time leaves
    // the page with what was found (the next page starts there).
    const left = WAIT_MS - (Date.now() - started);
    if (read > 0 && left < FURTHER_PAGE_MS) break;
    let xml: string;
    try {
      xml = await get(oaiPath(set, cursor), read === 0 ? WAIT_MS : left);
    } catch (error) {
      if (read > 0 && found.length > 0) break;
      throw error;
    }
    const error = oaiError(xml);
    if (error) {
      if (error.code === 'noRecordsMatch') break;
      throw new Error(`${NAME} couldn't list this collection (${error.text || error.code})`);
    }
    const answer = oaiPage(xml);
    for (const item of answer.items) {
      if (refusal(item) === null) {
        remember(item);
        found.push(item);
      }
    }
    cursor = answer.next ?? cursor + answer.items.length;
    more = answer.more && answer.items.length > 0;
  }
  starts[page] = cursor;
  store().starts[set] = starts.slice(0, 200);
  return { items: found.map(card), hasNextPage: more && found.length > 0 };
};

// ---- Search: the Atom feed's Lucene search ----

/** What was typed, as Lucene terms: its special characters taken as spaces. */
const terms = (query: string) =>
  query
    .replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, ' ')
    .split(/\s+/)
    .filter((word) => word && !/^(?:and|or|not)$/i.test(word))
    .join(' ');

const searchPage = async (query: string, from: string): Promise<MangaPage> => {
  const words = terms(query);
  const parts = [words ? `(${words})` : '', from !== 'any' ? `date:${from.slice(0, 3)}*` : ''];
  const value = parts.filter(Boolean).join(' AND ');
  if (!value) return { items: [], hasNextPage: false };
  const xml = await get(`/feeds/atom/?search=${encodeURIComponent(value)}`);
  const found = atomItems(xml).filter((item) => refusal(item) === null);
  found.forEach(remember);
  // The feed gives its 25 best results and no more pages.
  return { items: found.map(card), hasNextPage: false };
};

// ---- A title ----

/** A title's record, read once (OAI GetRecord), else as a list or search gave it. */
const itemOf = async (id: string): Promise<Item> => {
  if (!/^\d+$/.test(id)) throw new Error(`${NAME} has no item ${id}`);
  let item: Item | null;
  try {
    const xml = await get(
      `/feeds/oai/?verb=GetRecord&metadataPrefix=oai_oi&identifier=oai:openimages.eu:${id}`,
    );
    const error = oaiError(xml);
    if (error?.code === 'idDoesNotExist') throw new Error(`This item is no longer on ${NAME}`);
    if (error) throw new Error(`${NAME} couldn't give this item (${error.text || error.code})`);
    const record = xml.split('<record>')[1]?.split('</record>')[0];
    item = record ? oaiItem(record) : null;
  } catch (error) {
    item = items.get(id) ?? null;
    if (!item) throw error;
  }
  if (!item) throw new Error(`${NAME}'s record of this item couldn't be read`);
  remember(item);
  const refused = refusal(item);
  if (refused) throw new Error(`Raygun doesn't offer this item from ${NAME}: ${refused}`);
  return item;
};

const describe = (item: Item) => {
  const licence = licenceOf(item.licence)!;
  const year = yearOf(item.date);
  const credit = item.attribution ?? item.creator;
  return [
    item.abstract || item.description,
    item.abstract && item.description && !item.abstract.includes(item.description)
      ? item.description
      : '',
    [item.date ? `Published ${item.date}` : '', item.places.join(', ')].filter(Boolean).join(' · '),
    credit ? `Made by: ${credit}` : '',
    item.contributors.length > 0 ? `With: ${item.contributors.join('; ')}` : '',
    licence.publicDomain
      ? `Licence: ${licence.name} (${item.licence}), published ${year}, so in the public domain in the United States as well.`
      : `Licence: ${licence.name} (${item.licence}). Credit: ${credit ?? NAME}, via ${NAME}.`,
  ]
    .filter(Boolean)
    .join('\n\n');
};

const FORMAT_LABELS: Record<string, string> = { hd: 'HD', sd: 'SD', 'mobile-sd': 'Mobile' };

const videosOf = (item: Item): Video[] =>
  item.files.map((file) => ({
    url: file.url,
    label: [
      file.height ? `${file.height}p` : (FORMAT_LABELS[file.format] ?? ''),
      file.container === 'mp4' ? 'MP4' : 'WebM',
    ]
      .filter(Boolean)
      .join(' '),
    ...(file.height ? { quality: file.height } : {}),
  }));

registerProvider(
  defineProvider({
    kind: 'video.source',
    id: 'videos',
    name: NAME,

    // Sound and Vision's own uploads, newest first: Haghefilm's and Polygoon's films.
    popular: ({ page }) => kept(`popular:${page}`, () => collectionPage('beeldengeluid', page)),

    latest: ({ page }) => kept(`latest:${page}`, () => collectionPage('all', page)),

    async search({ query, page, filters }) {
      const set = selectValue(filters, collection);
      const from = selectValue(filters, decade);
      if (query.trim() || from !== 'any') {
        if (page > 1) return { items: [], hasNextPage: false };
        const key = `search:${terms(query).toLowerCase()}:${from}`;
        return kept(key, () => searchPage(query, from));
      }
      return kept(`list:${set}:${page}`, () => collectionPage(set, page));
    },

    filters: async () => [collection, decade],

    async details({ id }) {
      const item = await itemOf(id);
      return {
        id,
        title: item.title,
        coverUrl: item.thumbnail,
        description: describe(item),
        type: 'other',
        year: yearOf(item.date),
        status: 'completed',
        url: `${BASE}/media/${id}`,
      };
    },

    async episodes({ id }) {
      const item = await itemOf(id);
      const date = item.date ? Date.parse(`${item.date.slice(0, 10)}T00:00:00Z`) : NaN;
      return {
        episodes: [
          {
            id,
            name: 'Film',
            dateUpload: Number.isFinite(date) ? date : null,
          },
        ],
      };
    },

    // One server, resolved at once: the platform serves every file itself.
    servers: async ({ episodeId }) => ({
      servers: [{ id: episodeId, name: NAME, videos: videosOf(await itemOf(episodeId)) }],
    }),

    videos: async ({ serverId }) => ({ videos: videosOf(await itemOf(serverId)) }),
  }),
);
