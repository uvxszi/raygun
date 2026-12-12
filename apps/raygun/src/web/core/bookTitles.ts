// Audiobook names as listeners read them, ported from raygun-app-music's `podcasts/titles.rs`:
// a book's own title, its author and which recording it is from what sources call it ("Count of
// Monte Cristo, The by Alexandre Dumas (1802 - 1870)"), and chapter titles without the file
// numbering ("01 - Chapter 01" is "Chapter 1").
import { plainLine } from './feed';

export type BookName = { title: string; author: string | null; edition: string | null };

const PUBLISHERS = new Set([
  'librivox',
  'librivox volunteers',
  'loyal books',
  'loyalbooks',
  'project gutenberg',
  'books should be free',
]);

const ARTICLES = [
  'The',
  'A',
  'An',
  'Le',
  'La',
  'Les',
  "L'",
  'L’',
  'El',
  'Los',
  'Las',
  'Lo',
  'Der',
  'Die',
  'Das',
  'Ein',
  'Eine',
  'Il',
  'Gli',
  'Un',
  'Une',
  'Una',
  'De',
  'Het',
  'Een',
  'Os',
  'As',
];

const ROLES = [
  'tr.',
  'trans.',
  'transl',
  'translated',
  'translator',
  'ed.',
  'edited',
  'editor',
  'illustrated',
  'read by',
  'narrated',
  'compiled',
];

const PART_WORDS = new Set([
  'chapter',
  'chapters',
  'ch',
  'chap',
  'bk',
  'book',
  'part',
  'parts',
  'section',
  'sec',
  'vol',
  'volume',
  'canto',
  'act',
  'scene',
  'letter',
  'track',
  'capítulo',
  'capitulo',
  'kapitel',
  'chapitre',
  'hoofdstuk',
  'capitolo',
  'parte',
]);

/** Spaces run together and trimmed, and no space before a comma. */
const squeeze = (text: string) => {
  let out = '';
  for (const word of text.split(/\s+/)) {
    if (!word) continue;
    if (out && !/^[,;]/.test(word)) out += ' ';
    out += word;
  }
  return out;
};

/** Letters and digits only, lower case: how titles are compared. */
export const simple = (text: string) =>
  Array.from(text.toLowerCase())
    .filter((letter) => /[\p{L}\p{N}]/u.test(letter))
    .join('');

const startsWithRole = (text: string) => {
  const lower = text.trim().toLowerCase();
  return ROLES.some((role) => lower.startsWith(role));
};

const withoutParentheses = (text: string, drop: (inner: string) => boolean) => {
  let out = '';
  let rest = text;
  for (;;) {
    const open = rest.indexOf('(');
    if (open < 0) break;
    const close = rest.indexOf(')', open);
    if (close < 0) break;
    out += rest.slice(0, open);
    const inner = rest.slice(open + 1, close);
    if (!drop(inner)) out += rest.slice(open, close + 1);
    rest = rest.slice(close + 1);
  }
  return squeeze(out + rest);
};

const beforeRole = (name: string) => {
  const lower = name.toLowerCase();
  let at = lower.indexOf(', ');
  while (at >= 0) {
    const after = lower.slice(at + 2);
    if (ROLES.some((role) => after.startsWith(role))) return name.slice(0, at);
    at = lower.indexOf(', ', at + 1);
  }
  return name;
};

const PARTICLES = new Set([
  'de',
  'da',
  'di',
  'du',
  'van',
  'von',
  'le',
  'la',
  'del',
  'della',
  'ten',
]);

/** "Austen, Jane" reads "Jane Austen"; "Smith, Jr." and lists of names stay as they are. */
const turnRound = (name: string) => {
  const parts = name.split(',').map((part) => part.trim());
  if (parts.length === 2) {
    const [last = '', first = ''] = parts;
    const suffix = ['jr', 'sr', 'ii', 'iii', 'iv', 'phd', 'md', 'esq'].includes(
      first.toLowerCase().replace(/\.+$/, ''),
    );
    const plain = (part: string) =>
      part !== '' &&
      !/\d/.test(part) &&
      !part.includes('&') &&
      !part.toLowerCase().split(/\s+/).includes('and');
    const words = last.split(/\s+/).filter(Boolean);
    const surname = words.length === 1 || (words.length === 2 && PARTICLES.has(words[0] ?? ''));
    if (!suffix && surname && plain(last) && plain(first) && first.split(/\s+/).length <= 3) {
      return `${first} ${last}`;
    }
  }
  return name;
};

/** A person's name as a byline: dates, translators and editors left out, "Last, First" turned. */
export const person = (name: string): string | null => {
  const people = squeeze(plainLine(name))
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part && !startsWithRole(part))
    .map((part) => {
      const kept = withoutParentheses(part, (inner) => /\d/.test(inner) || startsWithRole(inner));
      return turnRound(
        beforeRole(kept)
          .trim()
          .replace(/[,.]+$/, '')
          .trim(),
      );
    })
    .filter(Boolean);
  const joined = squeeze(people.join(', '));
  return joined || null;
};

const samePerson = (a: string, b: string) => {
  const [left, right] = [simple(person(a) ?? ''), simple(person(b) ?? '')];
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  return short !== '' && (short === long || (short.length >= 6 && long.endsWith(short)));
};

const splitBy = (title: string): [string, string] | null => {
  const lower = title.toLowerCase();
  let at = lower.lastIndexOf(' by ');
  while (at >= 0) {
    const word = lower.slice(0, at).split(' ').pop() ?? '';
    if (!['translated', 'edited', 'read', 'illustrated', 'narrated', 'compiled'].includes(word)) {
      const front = title.slice(0, at).trim().replace(/,+$/, '').trim();
      const back = title.slice(at + 4).trim();
      return front && back && /\p{L}/u.test(back) ? [front, back] : null;
    }
    at = lower.lastIndexOf(' by ', at - 1);
  }
  return null;
};

const unpadAll = (text: string) => {
  let out = '';
  let inNumber = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? '';
    if (/\d/.test(char)) {
      const padding = char === '0' && !inNumber && /\d/.test(text[index + 1] ?? '');
      if (!padding) {
        out += char;
        inNumber = true;
      }
    } else {
      inNumber = false;
      out += char;
    }
  }
  return out;
};

const takeEditions = (title: string): [string, string | null] => {
  const editions: string[] = [];
  const rest = withoutParentheses(title, (inner) => {
    const lower = inner.trim().toLowerCase();
    const edition =
      lower.includes('version') ||
      lower.startsWith('read by') ||
      ['solo', 'dramatic reading', 'dramatized', 'dramatised', 'abridged'].includes(lower);
    if (edition) {
      const label = unpadAll(inner.trim());
      editions.push(label.charAt(0).toUpperCase() + label.slice(1));
    }
    return edition;
  });
  return [squeeze(rest).replace(/,+$/, '').trim(), editions.length ? editions.join(', ') : null];
};

const articleToFront = (title: string) => {
  const trimmed = title.trim();
  const comma = trimmed.lastIndexOf(',');
  if (comma > 0) {
    const front = trimmed.slice(0, comma).trim();
    const last = trimmed.slice(comma + 1).trim();
    const space = last.indexOf(' (');
    const word = space >= 0 ? last.slice(0, space) : last;
    const note = space >= 0 ? last.slice(space) : '';
    if (front && ARTICLES.includes(word)) {
      return `${word}${/['’]$/.test(word) ? '' : ' '}${front}${note}`;
    }
  }
  return trimmed;
};

/** A book's title, author and edition from what a feed or directory calls it. */
export const bookName = (title: string, author: string | null): BookName => {
  const named = squeeze(plainLine(title));
  const given = author ? squeeze(plainLine(author)) || null : null;
  const publisher = given === null || PUBLISHERS.has(given.trim().toLowerCase());
  let book = named;
  let writer: string | null = null;
  const split = splitBy(named);
  if (split && (publisher || (given !== null && samePerson(split[1], given)))) {
    [book, writer] = split;
  }
  const [kept, edition] = takeEditions(book);
  const front = articleToFront(kept);
  const byline =
    writer !== null && given !== null && !publisher
      ? (person(given) ?? person(writer))
      : writer !== null
        ? (person(writer) ?? (given ? person(given) : null))
        : given
          ? person(given)
          : null;
  return { title: front || named, author: byline, edition };
};

const isPartWord = (word: string) => PART_WORDS.has(word.replace(/[.,]+$/, '').toLowerCase());

const afterBook = (text: string, book: string): string | null => {
  const name = book.trim();
  if (!name || text.length <= name.length) return null;
  if (text.slice(0, name.length).toLowerCase() !== name.toLowerCase()) return null;
  const tail = text.slice(name.length);
  const spaced = tail.trimStart();
  const separated = /^[:\-–—,.|]/.test(spaced);
  const rest = spaced.replace(/^[ :\-–—,.|]+/, '').trim();
  const namesPart = isPartWord(rest.split(' ')[0] ?? '');
  const follows = /^[ :,.|\-–—]/.test(tail);
  return follows && (separated || namesPart) && /[\p{L}\p{N}]/u.test(rest) ? rest : null;
};

const afterTrackNumber = (text: string): string | null => {
  const match = /^(\d{1,3})\s*[-–—.):_|](\s.*)$/su.exec(text);
  if (!match) return null;
  const after = (match[2] ?? '').trim();
  return /\p{L}/u.test(after) ? after : null;
};

const withoutReader = (text: string) => {
  const at = text.toLowerCase().lastIndexOf('read by');
  if (at < 0) return text;
  const before = text.slice(0, at).trimEnd();
  if (!/[([\-–—,:|]$/.test(before)) return text;
  const kept = before.replace(/[([\-–—,:|]+$/, '').trimEnd();
  return /[\p{L}\p{N}]/u.test(kept) ? kept : text;
};

const unpadded = (text: string) => {
  const words = text.split(' ');
  const out: string[] = [];
  words.forEach((word, index) => {
    const previous = words[index - 1];
    if (previous !== undefined && isPartWord(previous) && /^\d/.test(word)) {
      const plain = unpadAll(word);
      const range = /^\d+[-–]\d+$/.test(plain.replace(/[:,.]+$/, ''));
      if (previous === 'Chapter' && range && out.length > 0) out[out.length - 1] = 'Chapters';
      out.push(plain);
    } else {
      out.push(word);
    }
  });
  return out.join(' ');
};

const afterPartZero = (text: string): string | null => {
  const space = text.indexOf(' ');
  if (space < 0 || !isPartWord(text.slice(0, space))) return null;
  const rest = text.slice(space + 1);
  if (!rest.startsWith('0')) return null;
  const after = rest.slice(1).trimStart();
  if (!/^[:\-–—.]/.test(after)) return null;
  const words = after.slice(1).trim();
  return /^\p{L}/u.test(words) ? words : null;
};

/** A chapter's title without the file's numbering, and without the book's name before it. */
export const chapterTitle = (title: string, book: string) => {
  const original = squeeze(plainLine(title));
  let text = afterBook(original, book) ?? original;
  text = afterTrackNumber(text) ?? text;
  text = withoutReader(text);
  text = unpadded(text);
  text = afterPartZero(text) ?? text;
  return text || original;
};
