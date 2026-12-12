// ESO's Music Archive pages (eso.org/public/products/music/) read into what the music source
// needs: the tracks a list shows, and a track's credit, text, facts and files. Plain text work
// with no requests and no host API, so `tools/music-snapshot.mjs` reads pages with it too.

/** A track as a list page shows it. */
export type ListedTrack = { id: string; title: string };

/** What a track's own page says of it. */
export type TrackPage = {
  id: string;
  title: string;
  /** The credit's lines, as the page gives them ("zero-project (zero-project.gr)"). */
  credit: string[];
  /** The text above the credit. */
  about: string;
  /** "19 July 2016, 12:38" as written. */
  released: string | null;
  durationMs: number | null;
  /** The audio files the page offers, as paths on the site (`/public/archives/music/...`). */
  files: string[];
};

/** A track: what the source lists, plays and credits. */
export type MusicTrack = {
  id: string;
  title: string;
  artist: string;
  /** The album the text names ("from the album 'Darklight'"), if any. */
  album: string | null;
  durationMs: number | null;
  /** The release on the archive, `YYYY-MM-DD`. */
  released: string | null;
  /** The file to stream, a path on the site: AAC, else MP3, else WAV. */
  file: string;
};

const ID = /^[a-z0-9][a-z0-9_-]*$/i;

/** Text with the entities pages use written out. */
export const decode = (text: string) =>
  text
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

const tidy = (text: string) => decode(text).replace(/\s+/g, ' ').trim();

/** HTML as lines of text: paragraphs and line breaks kept, tags dropped. */
const lines = (html: string): string[] =>
  decode(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|h\d)>/gi, '\n')
      .replace(/<[^>]*>/g, ''),
  )
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

/** "06 m 13 s", "1 h 02 m 09 s" in milliseconds. */
export const durationOf = (text: string | null | undefined): number | null => {
  const part = (unit: string) =>
    Number(new RegExp(`(\\d+)\\s*${unit}\\b`).exec(text ?? '')?.[1] ?? 0);
  const seconds = part('h') * 3600 + part('m') * 60 + part('s');
  return seconds > 0 ? seconds * 1000 : null;
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "19 July 2016, 12:38" as `2016-07-19`. */
export const dayOf = (text: string | null | undefined): string | null => {
  const found = /(\d{1,2})\s+([a-z]+)\.?\s+(\d{4})/i.exec(text ?? '');
  const month = MONTHS.indexOf((found?.[2] ?? '').slice(0, 3).toLowerCase());
  if (!found || month < 0) return null;
  return `${found[3]}-${String(month + 1).padStart(2, '0')}-${found[1]!.padStart(2, '0')}`;
};

/** The tracks on a list page (`/public/products/music/` and its `list/<n>/` pages). */
export const listedTracks = (html: string): ListedTrack[] => {
  const seen = new Set<string>();
  const found: ListedTrack[] = [];
  const item =
    /<a href="\/public\/products\/music\/([^"/?#]+)\/" class="thumbnail">[\s\S]*?<p[^>]*>([\s\S]*?)<br/g;
  for (const match of html.matchAll(item)) {
    const id = match[1]!;
    const title = tidy(match[2]!.replace(/<[^>]*>/g, ''));
    if (!ID.test(id) || !title || seen.has(id)) continue;
    seen.add(id);
    found.push({ id, title });
  }
  return found;
};

/** The tracks on a "view all" page (`/public/products/music/viewall/`): a table of titles. */
export const viewAllTracks = (html: string): ListedTrack[] => {
  const seen = new Set<string>();
  const found: ListedTrack[] = [];
  const cell =
    /<td class="imagerow"[^>]*><a href="\/public\/products\/music\/([^"/?#]+)\/"><img[^>]*alt="([^"]*)"/g;
  for (const match of html.matchAll(cell)) {
    const id = match[1]!;
    const title = tidy(match[2]!);
    if (!ID.test(id) || !title || seen.has(id)) continue;
    seen.add(id);
    found.push({ id, title });
  }
  return found;
};

/** How many tracks the list has in all ("Showing 1 to 100 of 461"), if it says. */
export const totalOf = (html: string): number | null => {
  const found = /Showing\s+\d+\s+to\s+\d+\s+of\s+(\d+)/i.exec(html);
  return found ? Number(found[1]) : null;
};

/** A track's page read, or null when it isn't one. */
export const trackPage = (html: string, id: string): TrackPage | null => {
  const titleAt = html.indexOf('<h1>');
  const titleEnd = html.indexOf('</h1>', titleAt);
  if (titleAt < 0 || titleEnd < 0) return null;
  const title = tidy(html.slice(titleAt + 4, titleEnd).replace(/<[^>]*>/g, ''));
  if (!title || /^not found$/i.test(title)) return null;
  const creditAt = html.indexOf('<div class="credit">', titleEnd);
  const creditEnd = creditAt < 0 ? -1 : html.indexOf('<div class="copyright">', creditAt);
  const credit =
    creditAt < 0 ? [] : lines(html.slice(creditAt, creditEnd < 0 ? undefined : creditEnd));
  const above = html.slice(titleEnd, creditAt < 0 ? titleEnd : creditAt);
  const about = lines(above)
    .filter((line) => !/^credit:?$/i.test(line))
    .join('\n');
  const fact = (name: string) => {
    const found = new RegExp(`<td class="title">${name}:</td>\\s*<td>([^<]*)</td>`, 'i').exec(html);
    return found ? tidy(found[1]!) : null;
  };
  const files = [
    ...new Set(
      [...html.matchAll(/archive_dl_text"><a href="(\/public\/archives\/music\/[^"]+)"/g)].map(
        (match) => match[1]!,
      ),
    ),
  ];
  return {
    id,
    title,
    credit,
    about,
    released: fact('Release date'),
    durationMs: durationOf(fact('Duration')),
    files,
  };
};

/**
 * Words naming a licence other than CC BY: ESO's terms put its Music Archive under CC BY 4.0,
 * but a track's own page may say otherwise (Stellardrone's: "Creative Commons Attribution Non
 * Commercial No Derivatives"), and that track isn't offered.
 */
const OTHER_LICENCE =
  /©|\(c\)\s*(?:19|20)\d\d|all rights reserved|\bcopyright(?:ed)?\b|\bpermission\b|non[\s-]*commercial|\bno[\s-]*derivatives?\b|\bCC[\s-]*BY[\s-]*(?:NC|ND)\b|creativecommons\.org\/licenses\/by-n[cd]|not (?:be )?(?:used|reproduced|released under)/i;

/** Whether the page names a licence other than CC BY for the track. */
export const otherLicence = (page: TrackPage) =>
  OTHER_LICENCE.test([page.about, ...page.credit].join('\n'));

const MADE_BY =
  /^(?:music\s+)?(?:written|composed|performed)(?:\s+and\s+(?:written|composed|performed))?\s+by\s+/i;

/**
 * Who a track is by, as its credit names them, without the contact details and the words around
 * the name: "Music: Johan B. Monell ( www.johanmonell.com )" is "Johan B. Monell", "Music: Miloš
 * Rábl – milosrabl Contact: …" "Miloš Rábl". "Oleg Pavlov/New Horizons" is Oleg Pavlov of the New
 * Horizons community (`group`). A credit of just "ESO" names the musician in the text ("Music
 * composed and performed by Johan B. Monell.").
 */
export const creditedOf = (
  credit: string[],
  about = '',
): { artist: string | null; group: string | null } => {
  const first = credit.find((line) => /\p{L}/u.test(line)) ?? '';
  let name = first
    .replace(/^music\s*:\s*/i, '')
    .replace(MADE_BY, '')
    .replace(/\s*\([^)]*\)/g, ' ')
    .replace(/\s+(?:contact\s*:|https?:\/\/|www\.).*$/i, '')
    .replace(/\s+[–—-]\s+.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!name || /^ESO$/i.test(name)) {
    // "by Johan B. Monell." up to the sentence's end, initials kept.
    const named =
      /(?:written|composed|performed)(?:\s+and\s+(?:written|composed|performed))?\s+by\s+([^;,\n]+)/i.exec(
        about,
      )?.[1];
    name =
      named
        ?.replace(/(?<!(?:^|\s)\p{Lu})\.\s+\p{Lu}.*$/u, '')
        .replace(/\.\s*$/, '')
        .replace(/\s+/g, ' ')
        .trim() || name;
  }
  const grouped = /^(.+?)\s*\/\s*(\p{L}[^/]*)$/u.exec(name);
  if (grouped) return { artist: grouped[1]!.trim(), group: grouped[2]!.trim() };
  return { artist: name || null, group: null };
};

/** The album the text names: "from his album 'Darklight'", "taken from the album "Biosphere"". */
export const albumOf = (about: string): string | null => {
  const found = /\bfrom\s+(?:the|his|her|their)\s+album\s+["'“‘]([^"'”’]+)["'”’]/i.exec(about);
  return found ? found[1]!.trim() : null;
};

/** Streams before downloads: AAC (a few MB), then MP3, then WAV (tens of MB) when it's all. */
const FILE_ORDER = [/\.aac$/i, /\.m4a$/i, /\.mp3$/i, /\.wav$/i];

export const streamOf = (files: string[]): string | null => {
  for (const kind of FILE_ORDER) {
    const file = files.find((path) => kind.test(path));
    if (file) return file;
  }
  return null;
};

/** The track a page offers, or null when it names another licence or has no file to play. */
export const trackOf = (page: TrackPage): MusicTrack | null => {
  if (otherLicence(page)) return null;
  const file = streamOf(page.files);
  if (!file) return null;
  const { artist, group } = creditedOf(page.credit, page.about);
  return {
    id: page.id,
    title: page.title,
    artist: artist ?? 'ESO',
    album: albumOf(page.about) ?? group,
    durationMs: page.durationMs,
    released: dayOf(page.released),
    file,
  };
};
