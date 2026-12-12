// Open Beelden's answers read into what the source needs: OAI-PMH records (`oai_oi`, the
// platform's own format with every file and the licence) and Atom search entries. Plain text
// work with no requests.

export const BASE = 'https://www.openbeelden.nl';

/** A file Raygun plays. */
export type MediaFile = {
  url: string;
  /** `mp4` or `webm`. */
  container: 'mp4' | 'webm';
  /** `hd`, `sd` or `mobile-sd` (OAI), empty from Atom (which gives heights instead). */
  format: string;
  /** Its height when the answer says (Atom does). */
  height: number | null;
};

/** One of the platform's items, as an answer describes it. */
export type Item = {
  /** The number in `/media/<number>/`. */
  id: string;
  title: string;
  /** "Polygoon-Profilti (producer) / Netherlands Institute for Sound and Vision (curator)". */
  creator: string | null;
  /** How the platform asks to credit it, when that differs from the creator. */
  attribution: string | null;
  /** The original publication date, `YYYY-MM-DD` (or as much of it as known). */
  date: string | null;
  /** The licence's address (`https://creativecommons.org/licenses/by-sa/3.0/nl/`). */
  licence: string | null;
  /** The short text and the long one. */
  description: string;
  abstract: string;
  contributors: string[];
  places: string[];
  durationMs: number | null;
  /** Moving pictures (not sound or stills). */
  video: boolean;
  files: MediaFile[];
  thumbnail: string | null;
};

/** Text with XML's and HTML's entities written out. */
export const decode = (text: string) =>
  text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();

/** HTML as paragraphs of text. */
const textOf = (html: string) =>
  decode(
    html
      .replace(/<video[\s\S]*?<\/video>/gi, '')
      .replace(/<div id="clientcaps">[\s\S]*?<\/div>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|h\d)>/gi, '\n')
      .replace(/<[^>]*>/g, ''),
  )
    .split('\n')
    .map(tidy)
    .filter(Boolean)
    .join('\n\n');

const absolute = (address: string) =>
  /^https?:\/\//i.test(address)
    ? address.replace(/^http:\/\//i, 'https://')
    : `${BASE}${address.startsWith('/') ? '' : '/'}${address}`;

/** ISO 8601 durations ("PT1M22S") in milliseconds. */
export const durationOf = (text: string | null | undefined): number | null => {
  const found = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i.exec(
    tidy(text ?? ''),
  );
  if (!found) return null;
  const [, days, hours, minutes, seconds] = found;
  const total =
    Number(days ?? 0) * 86400 +
    Number(hours ?? 0) * 3600 +
    Number(minutes ?? 0) * 60 +
    Number(seconds ?? 0);
  return total > 0 ? Math.round(total * 1000) : null;
};

// ---- Licences ----

/** What a licence allows Raygun to offer. */
export type Licence = { name: string; publicDomain: boolean };

/**
 * The licences offered: CC0, CC BY and CC BY-SA in any version or port, and the Public Domain
 * Mark (which `offered` checks against the publication year). Non-commercial and no-derivatives
 * licences, and anything else, aren't.
 */
export const licenceOf = (address: string | null | undefined): Licence | null => {
  const url = (address ?? '').trim().toLowerCase();
  if (!/^https?:\/\/(?:www\.)?creativecommons\.org\//.test(url)) return null;
  if (/\/publicdomain\/zero\//.test(url)) return { name: 'CC0 1.0', publicDomain: false };
  if (/\/publicdomain\/mark\//.test(url)) return { name: 'Public Domain Mark', publicDomain: true };
  const found = /\/licenses\/(by|by-sa)\/(\d+(?:\.\d+)?)\/?([a-z-]+)?\/?/.exec(url);
  if (!found) return null;
  const port =
    found[3] && !/^(?:deed|legalcode)/.test(found[3]) ? ` ${found[3].toUpperCase()}` : '';
  return { name: `CC ${found[1]!.toUpperCase()} ${found[2]}${port}`, publicDomain: false };
};

/** The year a date names (`1929-11-01`, `1929`). */
export const yearOf = (date: string | null | undefined): number | null => {
  const found = /^(\d{4})/.exec(date ?? '');
  return found ? Number(found[1]) : null;
};

/**
 * The newest publication year a Public Domain Mark is taken for: the platform marks items by
 * Dutch law (newsreels of 1941 among them), which the United States may still protect, so marked
 * items count only when published more than 95 years ago (17 U.S.C. § 304: in 2026, 1930 and
 * earlier).
 */
export const markedUpTo = (now = Date.now()) => new Date(now).getUTCFullYear() - 96;

/** Why an item isn't offered, or null when it is. */
export const refusal = (item: Item, now = Date.now()): string | null => {
  const licence = licenceOf(item.licence);
  if (!licence) return 'its licence allows only non-commercial use or no changes';
  if (licence.publicDomain) {
    const year = yearOf(item.date);
    if (year === null || year > markedUpTo(now)) {
      return 'it is marked public domain by Dutch law but was published too recently to be public domain in the United States';
    }
  }
  if (!item.video) return "it isn't a video";
  if (item.files.length === 0) return 'it has no MP4 or WebM file';
  return null;
};

// ---- Files ----

const FORMAT_ORDER = ['hd', 'sd', 'mobile-sd'];
const TRANSCODES = new Set(FORMAT_ORDER);

/** MP4 before WebM, HD before SD; each address once. */
const ordered = (files: MediaFile[]) => {
  const seen = new Set<string>();
  return files
    .filter((file) => !seen.has(file.url) && seen.add(file.url))
    .sort((a, b) => {
      const container = (file: MediaFile) => (file.container === 'mp4' ? 0 : 1);
      const format = (file: MediaFile) => {
        const at = FORMAT_ORDER.indexOf(file.format);
        return at < 0 ? FORMAT_ORDER.length : at;
      };
      return (
        container(a) - container(b) || (b.height ?? 0) - (a.height ?? 0) || format(a) - format(b)
      );
    });
};

const containerOf = (url: string): MediaFile['container'] | null =>
  /\.mp4(?:$|\?)/i.test(url) ? 'mp4' : /\.webm(?:$|\?)/i.test(url) ? 'webm' : null;

// ---- OAI-PMH ----

/** Every `<oi:name lang="…">` value of a record, as text. */
const fields = (record: string, name: string): { lang: string | null; value: string }[] =>
  [
    ...record.matchAll(
      new RegExp(
        `<oi:${name}(?:\\s+[^>]*?)?(?:xml:lang="([^"]*)")?[^>]*>([\\s\\S]*?)</oi:${name}>`,
        'g',
      ),
    ),
    // Some titles are escaped twice (`&amp;quot;`).
  ].map((match) => ({ lang: match[1] ?? null, value: tidy(decode(decode(match[2] ?? ''))) }));

/** A field in English, else Dutch, else as given. */
const pick = (record: string, name: string): string | null => {
  const all = fields(record, name).filter((field) => field.value);
  return (
    all.find((field) => field.lang === 'en')?.value ??
    all.find((field) => field.lang === 'nl')?.value ??
    all[0]?.value ??
    null
  );
};

/** Values of a field in one language (English if any, else Dutch, else all). */
const pickAll = (record: string, name: string): string[] => {
  const all = fields(record, name).filter((field) => field.value);
  const english = all.filter((field) => field.lang === 'en');
  const dutch = all.filter((field) => field.lang === 'nl');
  const chosen = english.length > 0 ? english : dutch.length > 0 ? dutch : all;
  return [...new Set(chosen.map((field) => field.value))];
};

/** An OAI record (`<record>…</record>`) read, or null without an identifier. */
export const oaiItem = (record: string): Item | null => {
  const id = /<identifier>oai:openimages\.eu:(\d+)<\/identifier>/.exec(record)?.[1];
  if (!id) return null;
  const files: MediaFile[] = [];
  let thumbnail: string | null = null;
  for (const match of record.matchAll(
    /<oi:medium(?:\s+format="([^"]*)")?[^>]*>([^<]*)<\/oi:medium>/g,
  )) {
    const format = (match[1] ?? '').toLowerCase();
    const url = tidy(decode(match[2] ?? ''));
    if (!url) continue;
    if (format === 'thumbnail') {
      thumbnail ??= absolute(url);
      continue;
    }
    const container = containerOf(url);
    // Only the platform's transcodes: the uploaded original ("source", "unknown") can be any size
    // or codec.
    if (!container || !TRANSCODES.has(format)) continue;
    files.push({ url: absolute(url), container, format, height: null });
  }
  const creator = pick(record, 'creator');
  const attribution = pick(record, 'attributionName');
  return {
    id,
    title: pick(record, 'title') ?? `Open Beelden ${id}`,
    creator,
    attribution: attribution && attribution !== creator ? attribution : null,
    date: pick(record, 'date'),
    licence: pick(record, 'license'),
    description: pick(record, 'description') ?? '',
    abstract: pick(record, 'abstract') ?? '',
    contributors: pickAll(record, 'contributor'),
    places: pickAll(record, 'spatial'),
    durationMs: durationOf(pick(record, 'extent')),
    video: /moving\s*image|video/i.test(pick(record, 'type') ?? ''),
    files: ordered(files),
    thumbnail,
  };
};

/** An OAI answer: its records, how many the list has, and whether it goes on. */
export type OaiPage = {
  items: Item[];
  total: number | null;
  cursor: number;
  /** Where the next page starts (the resumption token's last number). */
  next: number | null;
  more: boolean;
};

/** OAI's own error ("idDoesNotExist", "noRecordsMatch"…), if the answer is one. */
export const oaiError = (xml: string): { code: string; text: string } | null => {
  const found = /<error\s+code="([^"]*)"[^>]*>([\s\S]*?)<\/error>/.exec(xml);
  return found ? { code: found[1]!, text: tidy(decode(found[2]!)) } : null;
};

export const oaiPage = (xml: string): OaiPage => {
  const items = xml
    .split('<record>')
    .slice(1)
    .map((part) => oaiItem(part.split('</record>')[0] ?? ''))
    .filter((item): item is Item => item !== null);
  const token = /<resumptionToken([^>]*)>([^<]*)<\/resumptionToken>/.exec(xml);
  const total = token ? Number(/completeListSize="(\d+)"/.exec(token[1] ?? '')?.[1] ?? NaN) : NaN;
  const cursor = token ? Number(/cursor="(\d+)"/.exec(token[1] ?? '')?.[1] ?? 0) : 0;
  const next = Number(/!(\d+)\s*$/.exec(token?.[2] ?? '')?.[1] ?? NaN);
  return {
    items,
    total: Number.isFinite(total) ? total : null,
    cursor,
    next: Number.isFinite(next) ? next : null,
    more:
      !!token &&
      tidy(token[2] ?? '') !== '' &&
      (Number.isFinite(total) ? cursor + items.length < total : true),
  };
};

// ---- Atom search ----

/** The items of an Atom feed (`/feeds/atom/?search=`): videos and the rest. */
export const atomItems = (xml: string): Item[] =>
  xml
    .split('<entry')
    .slice(1)
    .flatMap((part) => {
      const entry = part.split('</entry>')[0] ?? '';
      const ref = /<id>[^<]*\/mmbase\/nr\/([a-z]+)\/(\d+)<\/id>/.exec(entry);
      if (!ref) return [];
      const files: MediaFile[] = [];
      const enclosure =
        /<link\s+rel="enclosure"[^>]*?href="([^"]+)"[^>]*\/>\s*(?:<format[^>]*>([\s\S]*?)<\/format>)?/g;
      for (const match of entry.matchAll(enclosure)) {
        const url = decode(match[1]!);
        const container = containerOf(url);
        // The uploaded original's codec is "unknown": the transcodes are what plays.
        if (!container || /<video_codec>\s*unknown\s*</i.test(match[2] ?? '')) continue;
        const height = Number(/<height>(\d+)<\/height>/.exec(match[2] ?? '')?.[1] ?? NaN);
        files.push({
          url: absolute(url),
          container,
          format: '',
          height: Number.isFinite(height) && height > 0 ? height : null,
        });
      }
      const text = (name: string) =>
        decode(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(entry)?.[1] ?? '');
      const content = text('content');
      const poster = /poster="([^"]+)"/.exec(content)?.[1];
      const seconds = Number(/oip_ea_duration_([\d.]+)/.exec(content)?.[1] ?? NaN);
      const author = /<author>\s*<name>([\s\S]*?)<\/name>/.exec(entry)?.[1];
      return [
        {
          id: ref[2]!,
          title: tidy(text('title')) || `Open Beelden ${ref[2]}`,
          creator: author ? tidy(decode(author)) : null,
          attribution: null,
          date: /<published>(\d{4}-\d{2}-\d{2})/.exec(entry)?.[1] ?? null,
          licence:
            /<link[^>]*?href="([^"]+)"[^>]*?rel="license"/.exec(entry)?.[1] ??
            /<link[^>]*?rel="license"[^>]*?href="([^"]+)"/.exec(entry)?.[1] ??
            null,
          description: textOf(text('summary')),
          abstract: textOf(content),
          contributors: [],
          places: [],
          durationMs: Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null,
          video: ref[1] === 'videofragments',
          files: ordered(files),
          thumbnail: poster ? absolute(poster) : null,
        },
      ];
    });

/** How many results the search found in all ("1789 search results for …"). */
export const atomTotal = (xml: string): number | null => {
  const found = /<subtitle>\s*(\d+)\s+search results/.exec(xml);
  return found ? Number(found[1]) : null;
};
