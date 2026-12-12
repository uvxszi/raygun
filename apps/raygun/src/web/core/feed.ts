// Podcast and audiobook feeds read in the page (docs/WEB.md), as raygun-app-music's
// `podcast_feed.rs` reads them: RSS 2.0 with iTunes tags and Atom, episodes with an audio or
// video enclosure, descriptions as plain text. The feed is data: nothing from it is put on the
// page as HTML.

export type FeedShow = {
  title: string;
  author: string | null;
  description: string | null;
  artworkUrl: string | null;
  link: string | null;
};

export type FeedEpisode = {
  guid: string;
  title: string;
  description: string | null;
  audioUrl: string;
  audioType: string | null;
  durationMs: number | null;
  publishedAt: number | null;
  artworkUrl: string | null;
  /** `itunes:episode`, else its place in a serial feed (a book's chapters). */
  number: number | null;
};

/** Longest text kept from a description (the browser keeps every show in memory). */
const MAX_DESCRIPTION = 5_000;

const isHttp = (url: string | null | undefined): url is string =>
  typeof url === 'string' && /^https?:\/\//i.test(url);

/** HTML character references and tags read as text (DOMParser runs no scripts). */
const decode = (html: string): string => {
  if (!/[&<]/.test(html)) return html;
  if (typeof DOMParser === 'undefined') return html.replace(/<[^>]+>/g, '');
  return new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '';
};

/** One line of text: references read, spaces run together. */
export const plainLine = (text: string) => decode(text).replace(/\s+/g, ' ').trim();

const BLOCKS =
  /<\/?(p|div|br|li|ul|ol|h[1-6]|blockquote|pre|tr|table|section|article|header|footer|hr|dd|dt|dl)\b[^>]*>/gi;

/** A description as plain text: tags dropped, paragraphs kept as blank lines. */
export const cleanText = (html: string): string => {
  const marked = /<[a-z!/][^>]*>/i.test(html)
    ? html
        .replace(/<\/li>/gi, '')
        .replace(/<li\b[^>]*>/gi, '\n• ')
        .replace(BLOCKS, '\n')
        .replace(/<[^>]+>/g, ' ')
    : html;
  const text = decode(marked.replace(/</g, '&lt;'))
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > MAX_DESCRIPTION ? `${text.slice(0, MAX_DESCRIPTION)}…` : text;
};

/** `itunes:duration`: seconds, `MM:SS` or `HH:MM:SS`. */
export const durationMs = (text: string | null): number | null => {
  if (!text) return null;
  const parts = text.trim().split(':');
  if (parts.length > 3 || parts.some((part) => !/^\d+(\.\d+)?$/.test(part))) return null;
  const seconds = parts.reduce((total, part) => total * 60 + Number.parseFloat(part), 0);
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null;
};

/** RSS (RFC 2822) and Atom (RFC 3339) dates, as unix ms. */
export const publishedMs = (text: string | null): number | null => {
  if (!text) return null;
  const parsed = Date.parse(text.trim().replace(/\s+(UT|Z)$/i, ' GMT'));
  return Number.isFinite(parsed) ? parsed : null;
};

const nameOf = (element: Element) => element.nodeName.toLowerCase();

const children = (element: Element) => Array.from(element.children);

const childText = (element: Element, names: string[]): string | null => {
  for (const child of children(element)) {
    if (names.includes(nameOf(child))) {
      const value = child.textContent?.trim();
      if (value) return value;
    }
  }
  return null;
};

const attribute = (element: Element, name: string) => {
  const value = element.getAttribute(name)?.trim();
  return value ? value : null;
};

type Read = {
  title: string | null;
  guid: string | null;
  description: string | null;
  summary: string | null;
  duration: string | null;
  number: string | null;
  published: string | null;
  image: string | null;
  link: string | null;
  enclosure: { url: string; type: string | null } | null;
};

const read = (element: Element): Read => {
  const found: Read = {
    title: childText(element, ['title']),
    guid: childText(element, ['guid', 'id']),
    description: null,
    summary: childText(element, ['itunes:summary', 'summary']),
    duration: childText(element, ['itunes:duration']),
    number: childText(element, ['itunes:episode']),
    published: childText(element, ['pubdate', 'published', 'updated', 'dc:date']),
    image: null,
    link: null,
    enclosure: null,
  };
  for (const child of children(element)) {
    const name = nameOf(child);
    const value = child.textContent?.trim() ?? '';
    switch (name) {
      // The longest of the descriptions is usually the full one.
      case 'description':
      case 'content:encoded':
      case 'content':
      case 'subtitle':
        if (value && (!found.description || found.description.length < value.length)) {
          found.description = value;
        }
        break;
      case 'enclosure': {
        const url = attribute(child, 'url');
        const type = attribute(child, 'type');
        const playable = !type || type.startsWith('audio/') || type.startsWith('video/');
        if (url && playable && !found.enclosure) found.enclosure = { url, type };
        break;
      }
      // The iTunes image is the square artwork; it wins.
      case 'itunes:image':
      case 'media:thumbnail': {
        const href = attribute(child, 'href') ?? attribute(child, 'url');
        if (href) found.image = href;
        break;
      }
      case 'image': {
        const url = childText(child, ['url']);
        if (url && !found.image) found.image = url;
        break;
      }
      case 'link': {
        const href = attribute(child, 'href');
        const rel = attribute(child, 'rel');
        if (href && rel === 'enclosure' && !found.enclosure) {
          found.enclosure = { url: href, type: attribute(child, 'type') };
        } else if (href && (!rel || rel === 'alternate')) {
          found.link ??= href;
        } else if (!href && value) {
          found.link ??= value;
        }
        break;
      }
    }
  }
  return found;
};

/**
 * A feed's show and episodes (newest first, as feeds list them). Throws a sentence when the
 * document isn't a feed.
 */
export const parseFeed = (xml: string): { show: FeedShow; episodes: FeedEpisode[] } => {
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  const root = document.documentElement;
  if (!root || document.getElementsByTagName('parsererror').length > 0) {
    throw new Error("This isn't a readable feed");
  }
  const rootName = nameOf(root);
  if (!['rss', 'feed', 'rdf:rdf'].includes(rootName)) {
    throw new Error("This address isn't a podcast feed");
  }
  const channel =
    rootName === 'feed'
      ? root
      : (children(root).find((child) => nameOf(child) === 'channel') ?? root);
  const show = read(channel);
  const title = show.title ? plainLine(show.title) : '';
  if (!title) throw new Error('This feed has no title');
  let author = childText(channel, ['itunes:author', 'managingeditor']);
  if (!author) {
    const atomAuthor = children(channel).find((child) => nameOf(child) === 'author');
    author = atomAuthor
      ? (childText(atomAuthor, ['name']) ?? atomAuthor.textContent?.trim() ?? null)
      : null;
  }
  const serial = childText(channel, ['itunes:type'])?.toLowerCase() === 'serial';
  const items = Array.from(root.getElementsByTagName('*')).filter((element) =>
    ['item', 'entry'].includes(nameOf(element)),
  );
  const episodes: FeedEpisode[] = [];
  items.forEach((item, index) => {
    const found = read(item);
    if (!found.enclosure || !isHttp(found.enclosure.url)) return;
    const number = found.number ? Number.parseInt(found.number, 10) : Number.NaN;
    episodes.push({
      guid: found.guid ?? found.enclosure.url,
      title: (found.title && plainLine(found.title)) || 'Untitled episode',
      description:
        found.description || found.summary
          ? cleanText(found.description ?? found.summary ?? '')
          : null,
      audioUrl: found.enclosure.url,
      audioType: found.enclosure.type,
      durationMs: durationMs(found.duration),
      publishedAt: publishedMs(found.published),
      artworkUrl: isHttp(found.image) ? found.image : null,
      number: Number.isFinite(number) ? number : serial ? index + 1 : null,
    });
  });
  return {
    show: {
      title,
      author: author ? plainLine(author) || null : null,
      description:
        show.description || show.summary ? cleanText(show.description ?? show.summary ?? '') : null,
      artworkUrl: isHttp(show.image) ? show.image : null,
      link: isHttp(show.link) ? show.link : null,
    },
    episodes,
  };
};
