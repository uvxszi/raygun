import { zipEntries } from '../web/extensions/zip';

const MIB = 1024 * 1024;
const utf8 = new TextDecoder();

export type Book = {
  length: number;
  page: (index: number) => Promise<string | Blob>;
};

const IMAGE = /\.(?:png|jpe?g|webp|gif|avif)$/i;
const imageType = (name: string) =>
  'image/' +
  (name.toLowerCase().split('.').pop() === 'jpg' ? 'jpeg' : name.toLowerCase().split('.').pop());
export const localImage = (file: File) => file.slice(0, file.size, imageType(file.name));

/** Use the EPUB's spine, never execute its document or load websites referenced by it.
 * The plain text reader reads only the selected chapter. */
export async function readBook(file: File): Promise<Book> {
  if (/\.(?:txt|md)$/i.test(file.name)) {
    if (file.size > 16 * MIB)
      throw new Error('This text file is too large for the browser reader.');
    const text = await file.text();
    const pages = text.match(/[\s\S]{1,5000}(?:\s|$)|[\s\S]{1,5000}/gu) ?? [''];
    return { length: pages.length, page: async (index) => pages[index] ?? '' };
  }
  if (file.size > 512 * MIB) throw new Error('Open books larger than 512 MB in the Raygun app.');
  const entries = zipEntries(new Uint8Array(await file.arrayBuffer()));
  if (/\.cbz$/i.test(file.name)) {
    const images = [...entries.keys()]
      .filter((key) => IMAGE.test(key) && !key.startsWith('__MACOSX/'))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (!images.length) throw new Error('No readable pages in this comic.');
    return {
      length: images.length,
      page: async (index) => {
        const key = images[index]!;
        const bytes = await entries.get(key)!(48 * MIB);
        return new Blob([bytes.slice().buffer], { type: imageType(key) });
      },
    };
  }
  const xml = async (path: string) => {
    const read = entries.get(path);
    if (!read) throw new Error('This EPUB is missing a chapter or table of contents.');
    return new DOMParser().parseFromString(utf8.decode(await read(8 * MIB)), 'application/xml');
  };
  const container = await xml('META-INF/container.xml');
  const root = container.querySelector('rootfile')?.getAttribute('full-path');
  if (!root) throw new Error('This EPUB has no table of contents.');
  const book = await xml(root);
  const paths = new Map<string, string>();
  for (const item of book.querySelectorAll('manifest item')) {
    const id = item.getAttribute('id'),
      href = item.getAttribute('href');
    if (!id || !href) continue;
    const url = new URL(href, new URL(root, 'https://local.invalid/'));
    if (url.origin === 'https://local.invalid')
      paths.set(id, decodeURIComponent(url.pathname.slice(1)));
  }
  const refs = [...book.querySelectorAll('spine itemref')];
  const spine = refs.flatMap((ref) => {
    const path = paths.get(ref.getAttribute('idref') ?? '');
    return path ? [path] : [];
  });
  if (!spine.length) throw new Error('No readable chapters in this EPUB.');
  return {
    length: spine.length,
    page: async (index) => {
      const chapter = await xml(spine[index]!);
      if (chapter.querySelector('parsererror')) throw new Error('This chapter could not be read.');
      chapter.querySelectorAll('script,style,noscript').forEach((node) => node.remove());
      const lines = [...chapter.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,pre,blockquote')].filter(
        (node) => !node.querySelector('p,li,blockquote'),
      );
      return lines.length
        ? lines
            .map((node) => node.textContent?.trim())
            .filter(Boolean)
            .join('\n\n')
        : (chapter.querySelector('body')?.textContent?.trim() ?? '');
    },
  };
}
