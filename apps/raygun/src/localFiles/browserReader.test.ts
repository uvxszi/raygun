import { zipOf } from '../web/test/zipOf';
import { readBook } from './browserReader';

// Use real stored and deflated entries, including the linking rules of an EPUB.
async function archive(name: string, contents: Record<string, string>) {
  const zip = await zipOf(contents);
  return { name, size: zip.byteLength, arrayBuffer: async () => zip.buffer } as File;
}

const container =
  '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/book.opf"/></rootfiles></container>';

it('follows EPUB spine idrefs and emits local text in reading order', async () => {
  const file = await archive('Sample.epub', {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': container,
    'EPUB/book.opf': `<package xmlns="http://www.idpf.org/2007/opf">
      <manifest>
        <item id="last" href="text/end.xhtml"/>
        <item id="first" href="text/chapter%201.xhtml#begin"/>
        <item id="remote" href="https://example.com/online.xhtml"/>
      </manifest>
      <spine><itemref id="not-the-idref" idref="first"/><itemref idref="remote"/><itemref idref="last"/></spine>
    </package>`,
    'EPUB/text/end.xhtml': '<html><body>Second chapter.</body></html>',
    'EPUB/text/chapter 1.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml"><body>
      <script>ignored()</script><h1>First chapter</h1><p>Two &amp; three.</p>
    </body></html>`,
  });
  const book = await readBook(file);
  expect(book.length).toBe(2);
  await expect(book.page(0)).resolves.toEqual('First chapter\n\nTwo & three.');
  await expect(book.page(1)).resolves.toEqual('Second chapter.');
});

it('reads CBZ pages lazily in numeric order, ignoring hidden Mac metadata', async () => {
  const file = await archive('Small.cbz', {
    '10.jpg': 'ten',
    '__MACOSX/1.jpg': 'ignored',
    '2.png': 'two bytes',
  });
  const comic = await readBook(file);
  expect(comic.length).toBe(2);
  expect(await comic.page(0)).toMatchObject({ size: 9, type: 'image/png' });
  expect(await comic.page(1)).toMatchObject({ size: 3, type: 'image/jpeg' });
});

it('reports a broken book without treating it as an executable document', async () => {
  const file = await archive('Broken.epub', { 'META-INF/container.xml': container });
  await expect(readBook(file)).rejects.toThrow(/missing a chapter/);
});
