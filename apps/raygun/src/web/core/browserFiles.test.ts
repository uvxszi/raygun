import { commands, events } from '@raygun/bindings';
import type { EngineCommand, LibraryTrack } from '@raygun/bindings';
import { openCore } from '../test/webCore';
import type { TestCore } from '../test/webCore';
import { setRemoteFinder, setRemoteHandler } from './index';
import { BrowserFiles } from './browserFiles';
import { createContext } from './context';
import { Store, memoryBackend } from './store';

let open: TestCore;
afterEach(() => {
  open?.ipc.uninstall();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setRemoteFinder(null);
  setRemoteHandler(null);
});

describe('browser files', () => {
  it('keeps an imported track in the library, searches and plays it here, and releases the object URL', async () => {
    open = await openCore();
    const create = vi.fn(() => 'blob:https://page.test/file');
    const revoke = vi.fn();
    const Native = URL;
    vi.stubGlobal(
      'URL',
      class extends Native {
        static override createObjectURL = create;
        static override revokeObjectURL = revoke;
      },
    );
    const local = new File(['test'], 'Reader - Sample.wav', {
      type: 'audio/wav',
      lastModified: 1234,
    });
    const remote = vi.fn(() => null);
    setRemoteHandler(remote);
    const request = () =>
      open.core.invoke('web_local_import', {
        selected: [
          local,
          new File(['x'], 'Read.txt', { lastModified: 1234 }),
          new File(['x'], 'bad.exe'),
        ],
      });
    expect(await request()).toMatchObject({ songs: 1, books: 1, failed: [{ name: 'bad.exe' }] });
    await request();
    expect(remote).not.toHaveBeenCalled();
    expect(await commands.libraryStatus()).toMatchObject({ data: { trackCount: 1 } });
    const tracks = (await open.core.invoke('library_tracks', {
      offset: 0,
      limit: 10,
    })) as LibraryTrack[];
    const id = tracks[0]!.id;
    expect(tracks).toMatchObject([{ title: 'Sample', artist: 'Reader' }]);
    expect(await open.core.invoke('online_search', { query: 'sam' })).toMatchObject({
      library: [{ id }],
    });
    const saved = await open.saved();
    open.ipc.uninstall();
    open = await openCore(saved);
    const finder = vi.fn(async () => null);
    setRemoteFinder(finder);
    const loads: EngineCommand[] = [];
    const stop = await events.engineCommandEvent.listen(({ payload }) => loads.push(payload));
    expect(
      await commands.libraryPlay({
        selection: { kind: 'artist', artist: 'Reader' },
        startTrackId: id,
        shuffle: false,
      }),
    ).toMatchObject({ status: 'ok' });
    await vi.waitFor(() =>
      expect(loads).toContainEqual(
        expect.objectContaining({ type: 'load', url: 'blob:https://page.test/file' }),
      ),
    );
    expect(finder).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalled();
    await open.core.invoke('playback_control', { control: { type: 'clear' } });
    open.core.playback.stop();
    expect(revoke).toHaveBeenCalledWith('blob:https://page.test/file');
    await open.core.invoke('web_local_forget', { id });
    expect(await commands.libraryStatus()).toMatchObject({ data: { trackCount: 0 } });
    expect(await commands.localFolders()).toMatchObject({ data: [{ counts: { books: 1 } }] });
    stop();
  });

  it('walks read-only folders, retaining the old scan if access lapses and never touching originals', async () => {
    open = await openCore();
    const audio = {
      kind: 'file',
      name: 'Sample.flac',
      getFile: async () => new File(['test'], 'Sample.flac'),
    };
    let allowed = true,
      present = true;
    const handle = {
      name: 'Music',
      kind: 'directory',
      requestPermission: async () => (allowed ? 'granted' : 'denied'),
      isSameEntry: async () => true,
      async *values() {
        if (present) yield audio;
      },
    };
    vi.stubGlobal(
      'showDirectoryPicker',
      vi.fn(async () => handle),
    );
    const files = new BrowserFiles(open.core.context, vi.fn());
    await files.addFolder();
    const id = files.folders()[0]!.id;
    await files.addFolder();
    expect(files.folders()).toHaveLength(1);
    expect(files.tracks()).toHaveLength(1);
    allowed = false;
    await expect(files.rescan(id)).rejects.toBeTruthy();
    expect(files.tracks()).toHaveLength(1);
    allowed = true;
    present = false;
    await files.rescan(id);
    expect(files.tracks()).toHaveLength(0);
    await files.remove(id);
    expect(files.folders()).toHaveLength(0);
  });

  it('does not publish a partial import when browser storage is full', async () => {
    const backend = memoryBackend();
    const store = await Store.open(backend);
    const files = new BrowserFiles(createContext(store), vi.fn());
    await store.flush();
    backend.write = vi.fn(async () => {
      throw new DOMException('Quota', 'QuotaExceededError');
    });
    await expect(files.importFiles([new File(['test'], 'Movie.mp4')])).rejects.toBeTruthy();
    expect(files.list().files).toEqual([]);
    expect(files.folders()).toEqual([]);
  });
});
