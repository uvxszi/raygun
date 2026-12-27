import sources from '../../../../crates/raygun-app-media/src/websites/page_sources.js?raw';

type Track = { url: string; mime: string; bytes: number };
type Finder = {
  xhr: (req: Partial<XMLHttpRequest>) => void;
  tracks: (url: string) => Track[];
};

const file = (mime = 'mp4', size = 1024) => {
  const bytes = new Uint8Array(size);
  if (mime === 'mp4') bytes.set([0x66, 0x74, 0x79, 0x70], 4);
  else bytes.set([0x1a, 0x45, 0xdf, 0xa3]);
  return bytes.buffer;
};

// The bridge hooks each document's own browser classes. Leave the test
// environment's real fetch, object URL and media prototypes alone.
function page() {
  const note = vi.fn();
  let id = 0;
  const urls = { createObjectURL: () => 'blob:https://site.example/' + ++id };
  class Buffer {
    appendBuffer(data: ArrayBuffer | Uint8Array) {
      return data;
    }
  }
  class Media extends EventTarget {
    addSourceBuffer(mime: string) {
      if (!mime) throw new Error('missing MIME');
      return new Buffer();
    }
  }
  class Reply {
    url: string;
    status: number;
    body: ArrayBuffer;
    headers: { get: (name: string) => string | null };
    constructor(url: string, bytes: ArrayBuffer, range?: string) {
      this.url = url;
      this.body = bytes;
      this.status = range ? 206 : 200;
      this.headers = { get: (name) => (name === 'content-range' && range ? range : null) };
    }
    text() {
      return Promise.resolve(new TextDecoder().decode(this.body));
    }
    arrayBuffer() {
      return Promise.resolve(this.body);
    }
  }
  const find = new Function(
    'note',
    'Response',
    'URL',
    'MediaSource',
    'SourceBuffer',
    sources + '\nreturn playerSources(note, function() {});',
  )(note, Reply, urls, Media, Buffer) as Finder;
  const open = () => {
    const media = new Media();
    const url = (urls.createObjectURL as (value: Media) => string)(media);
    const end = () => media.dispatchEvent(new Event('sourceended'));
    return { media, end, tracks: () => find.tracks(url) };
  };
  return { open, Reply, note, find };
}

describe('matching files to a scripted player', () => {
  const picture = 'https://cdn.example/movie?clip=1';
  const audio = 'https://cdn.example/movie?clip=2';
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('associates separate audio and video even when the audio buffer opens first', async () => {
    const { open, Reply } = page();
    const a = open();
    const b = open();
    const sound = a.media.addSourceBuffer('audio/webm');
    const video = a.media.addSourceBuffer('video/mp4');
    sound.appendBuffer(await new Reply(audio, file('webm')).arrayBuffer());
    video.appendBuffer(new Uint8Array(await new Reply(picture, file()).arrayBuffer()));
    expect(a.tracks()).toEqual([]);
    a.end();
    expect(a.tracks()).toEqual([
      { url: picture, mime: 'video/mp4', bytes: 1024 },
      { url: audio, mime: 'video/webm', bytes: 1024 },
    ]);
    expect(b.tracks()).toEqual([]);
  });

  it('uses the total size from a byte range and drops the candidate after a source change', async () => {
    const { open, Reply } = page();
    const a = open();
    const video = a.media.addSourceBuffer('video/mp4');
    video.appendBuffer(await new Reply(picture, file(), 'bytes 0-1023/4096').arrayBuffer());
    video.appendBuffer(
      await new Reply(picture, new ArrayBuffer(1024), 'bytes 1024-2047/4096').arrayBuffer(),
    );
    expect(a.tracks()).toEqual([{ url: picture, mime: 'video/mp4', bytes: 4096 }]);
    video.appendBuffer(await new Reply(audio, file(), 'bytes 0-1023/4096').arrayBuffer());
    expect(a.tracks()).toEqual([]);
  });

  it('never offers a chunk, invalid range, unrelated request or cloned buffer as the whole video', async () => {
    const { open, Reply } = page();
    for (const reply of [
      new Reply('https://cdn.example/intro.m4s', file()),
      new Reply(picture + '&range=0-1023', file()),
      new Reply(picture, file(), 'bytes 0-3/2048'),
      new Reply(picture, file(), 'bytes 1024-2047/4096'),
      new Reply(picture, new ArrayBuffer(1024)),
    ]) {
      const a = open();
      a.media.addSourceBuffer('video/mp4').appendBuffer(await reply.arrayBuffer());
      a.end();
      expect(a.tracks()).toEqual([]);
    }
    const b = open();
    const original = await new Reply(picture, file()).arrayBuffer();
    b.media.addSourceBuffer('video/mp4').appendBuffer(original.slice(0));
    b.end();
    expect(b.tracks()).toEqual([]);
  });

  it('recognizes extensionless HLS and DASH the page reads without changing the responses', async () => {
    const { note, Reply, find } = page();
    const text = '#EXTM3U\n#EXTINF:5,\nclip.ts';
    const bytes = new TextEncoder().encode(text);
    const response = new Reply(picture, bytes.buffer);
    expect(await response.text()).toBe(text);
    expect(note).toHaveBeenCalledWith(picture);
    expect(await response.arrayBuffer()).toBe(bytes.buffer);
    find.xhr({
      responseType: 'text',
      responseText: '<?xml version="1.0"?><MPD type="static">',
      responseURL: audio,
    });
    expect(note).toHaveBeenCalledWith(audio);
    note.mockClear();
    find.xhr({ responseType: 'text', responseText: '{"title":"#EXTM3U"}', responseURL: picture });
    expect(note).not.toHaveBeenCalled();
  });
});
