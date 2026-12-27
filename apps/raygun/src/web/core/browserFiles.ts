//! Local media in the browser. Directory handles are read-only. The fallback stores a
//! snapshot of explicitly selected files, never a path the linked app could open.
import type {
  LibraryTrack,
  LocalCounts,
  LocalFilesAdded,
  LocalFolder,
  PlayRequest,
  QueueItemInput,
} from '@raygun/bindings';

import { stableId } from './catalog';
import { fail, uuidV7Of } from './context';
import type { CoreContext } from './context';
import type { Found } from './playback';

type Directory = FileSystemDirectoryHandle & {
  values(): AsyncIterable<FileSystemFileHandle | Directory>;
  requestPermission?: (options: { mode: 'read' }) => Promise<PermissionState>;
};
type Picker = { showDirectoryPicker?: (options: { mode: 'read' }) => Promise<Directory> };
export type FileKind = 'songs' | 'videos' | 'books' | 'comics';
type Folder = {
  type: 'folder';
  id: string;
  name: string;
  scannedAt: number;
  directory?: Directory;
};
export type BrowserFile = {
  type: 'file';
  id: string;
  folder: string;
  name: string;
  relative: string;
  kind: FileKind;
  bytes: number;
};
type StoredFile = BrowserFile & { file?: File; handle?: FileSystemFileHandle };
type Row = Folder | StoredFile;
type Change = [string, Row | undefined];
type Input = { file: File; relative: string; handle?: FileSystemFileHandle };
const PREFIX = 'browser-file:';
const ADDED = 'browser-added';
const AUDIO = /\.(?:mp[23]|wav|m4[ab]|aac|flac|opus|ogg|oga|weba|aiff?)$/i;
const VIDEO = /\.(?:mp4|m4v|mkv|webm|ogv|mov|avi)$/i;
const BOOK = /\.(?:epub|pdf|txt|md)$/i;
const COMIC = /\.(?:cbz|png|jpe?g|webp|avif|gif)$/i;
export const fileKind = (name: string): FileKind | null =>
  AUDIO.test(name)
    ? 'songs'
    : VIDEO.test(name)
      ? 'videos'
      : BOOK.test(name)
        ? 'books'
        : COMIC.test(name)
          ? 'comics'
          : null;
export const isBrowserFile = (id: string) => id.startsWith(PREFIX);
const counts = (): LocalCounts => ({
  songs: 0,
  videos: 0,
  comics: 0,
  books: 0,
  failed: 0,
  unplayable: 0,
});

function pick(folder: boolean) {
  return new Promise<File[]>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.hidden = true;
    if (folder) input.setAttribute('webkitdirectory', '');
    else
      input.accept =
        'audio/*,video/*,image/png,image/jpeg,image/webp,image/gif,image/avif,.pdf,.txt,.md,.epub,.cbz,.m4b,.opus,.flac,.mkv';
    const done = () => {
      input.remove();
      resolve(Array.from(input.files ?? []));
    };
    input.onchange = done;
    input.oncancel = done;
    document.body.append(input);
    input.click();
  });
}

/** Do not commit a partial rescan if an unplugged device or denied permission interrupts it. */
async function scan(dir: Directory, prefix = '', out: Input[] = []): Promise<Input[]> {
  for await (const handle of dir.values()) {
    if (handle.name.startsWith('.')) continue;
    if (handle.kind === 'directory') await scan(handle, prefix + handle.name + '/', out);
    else if (fileKind(handle.name))
      out.push({ handle, file: await handle.getFile(), relative: prefix + handle.name });
  }
  return out;
}

function asTrack(row: BrowserFile): LibraryTrack {
  const path = row.relative.split('/');
  const stem = row.name.replace(/\.[^.]+$/, '');
  const split = stem.indexOf(' - ');
  const artist = split > 0 ? stem.slice(0, split) : (path.at(-3) ?? '');
  return {
    id: row.id,
    artist,
    albumArtist: artist,
    title: split > 0 ? stem.slice(split + 3) : stem,
    album: path.at(-2) ?? '',
    trackNo: null,
    discNo: null,
    year: null,
    durationMs: null,
    artworkUrl: null,
  };
}

export class BrowserFiles {
  constructor(
    private readonly context: CoreContext,
    private readonly play: (
      items: QueueItemInput[],
      start: number | null,
      shuffle: boolean,
    ) => void,
  ) {}

  private all() {
    return this.context.store.all<Row>('files');
  }
  private roots() {
    return this.all().filter((row) => row.type === 'folder');
  }
  private files() {
    return this.all().filter((row) => row.type === 'file');
  }
  private root(id: string) {
    return this.context.store.get<Folder>('files', id);
  }
  private row(id: string) {
    const row = this.context.store.get<Row>('files', id);
    return row?.type === 'file'
      ? row
      : fail('This file is no longer in Local files. Add it again to play it.');
  }

  folders(): LocalFolder[] {
    const totals = new Map<string, LocalCounts>();
    for (const file of this.files()) {
      const count = totals.get(file.folder) ?? counts();
      count[file.kind]++;
      totals.set(file.folder, count);
    }
    return this.roots().map((folder) => ({
      id: folder.id,
      name: folder.name,
      location: folder.name,
      access: folder.directory ? 'tree' : 'added',
      counts: totals.get(folder.id) ?? counts(),
      scannedAt: folder.scannedAt,
      scanning: false,
      progress: null,
      needsAccess: false,
      missing: false,
    }));
  }

  list() {
    const files = this.files().map(
      ({ type, id, folder, name, relative, kind, bytes }): BrowserFile => ({
        type,
        id,
        folder,
        name,
        relative,
        kind,
        bytes,
      }),
    );
    files.sort((a, b) => a.relative.localeCompare(b.relative, undefined, { numeric: true }));
    return { files, volatile: this.context.store.volatile };
  }

  private async commit(folder: string, changes: Change[]) {
    try {
      await this.context.store.writeFiles(changes);
      this.songs = undefined;
      this.matches.clear();
    } catch (error) {
      if (error instanceof DOMException && error.name === 'QuotaExceededError')
        fail(
          'This browser has no space for these files. Select fewer files or free up site storage.',
        );
      throw error;
    }
    this.context.emit('localFilesEvent', folder);
    const found = this.tracks().length;
    this.context.emit('libraryScanEvent', {
      phase: 'done',
      found,
      toRead: found,
      read: found,
      removed: changes.filter(([, v]) => !v).length,
      failed: 0,
      message: null,
    });
    this.context.emit('quickAccessChangedEvent', 'local-files');
  }

  private async add(folder: Folder, entries: Input[], replace: boolean): Promise<LocalFilesAdded> {
    const total = counts();
    const failed: LocalFilesAdded['failed'] = [];
    const next = new Map<string, StoredFile>();
    for (const { file, handle, relative } of entries) {
      const kind = fileKind(file.name);
      if (!kind) {
        failed.push({ name: file.name, error: 'Unsupported file type' });
        continue;
      }
      const own = folder.id === ADDED ? [file.size, file.lastModified] : [];
      const id = PREFIX + stableId('f', JSON.stringify([folder.id, relative, ...own]));
      next.set(id, {
        type: 'file',
        id,
        name: file.name,
        folder: folder.id,
        relative,
        kind,
        bytes: file.size,
        ...(handle ? { handle } : { file }),
      });
    }
    const changes: Change[] = [];
    for (const row of next.values()) {
      changes.push([row.id, row]);
      total[row.kind]++;
    }
    if (replace)
      for (const row of this.files())
        if (row.folder === folder.id && !next.has(row.id)) changes.push([row.id, undefined]);
    if (changes.length || folder.directory) {
      changes.push([folder.id, folder]);
      await this.commit(folder.id, changes);
    }
    return { ...total, failed, folders: this.folders() };
  }

  async importFiles(files: File[], folder = false) {
    if (!files.length) return null;
    const name = folder ? files[0]!.webkitRelativePath.split('/')[0] || 'Folder' : 'Added files';
    const root: Folder = {
      type: 'folder',
      name,
      id: folder ? uuidV7Of(this.context) : ADDED,
      scannedAt: this.context.now(),
    };
    const selected = files.filter((file) => !folder || fileKind(file.name));
    if (folder && !selected.length) fail('No supported files were found in this folder.');
    return this.add(
      root,
      selected.map((file) => ({ file, relative: folder ? file.webkitRelativePath : file.name })),
      false,
    );
  }

  async addFiles() {
    return this.importFiles(await pick(false));
  }
  async addFolder() {
    if (!(window as Picker).showDirectoryPicker)
      return (await this.importFiles(await pick(true), true))?.folders ?? null;
    try {
      const directory = await (window as Picker).showDirectoryPicker!({ mode: 'read' });
      let id = uuidV7Of(this.context);
      for (const root of this.roots()) {
        if (root.directory && (await directory.isSameEntry(root.directory))) {
          id = root.id;
          break;
        }
      }
      const files = await scan(directory);
      const value = await this.add(
        { type: 'folder', id, name: directory.name, scannedAt: this.context.now(), directory },
        files,
        true,
      );
      return value.folders;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return null;
      throw error;
    }
  }

  async rescan(id: string | null) {
    for (const root of this.roots())
      if (root.directory && (id === null || id === root.id)) {
        if (
          root.directory.requestPermission &&
          (await root.directory.requestPermission({ mode: 'read' })) !== 'granted'
        )
          fail('Choose Allow to read this folder again. The previous list has been kept.');
        const entries = await scan(root.directory);
        if (this.root(root.id))
          await this.add({ ...root, scannedAt: this.context.now() }, entries, true);
      }
    return null;
  }

  async remove(id: string) {
    const root = this.root(id);
    if (root?.type !== 'folder') return this.folders();
    const changes: Change[] = [[id, undefined]];
    for (const row of this.files()) if (row.folder === id) changes.push([row.id, undefined]);
    await this.commit(id, changes);
    return this.folders();
  }

  async forget(id: string) {
    const row = this.row(id);
    const changes: Change[] = [[row.id, undefined]];
    if (
      !this.root(row.folder)?.directory &&
      !this.files().some((x) => x.folder === row.folder && x.id !== id)
    )
      changes.push([row.folder, undefined]);
    await this.commit(row.folder, changes);
    return null;
  }

  async read(id: string): Promise<File> {
    const row = this.row(id);
    if (row.file) return row.file;
    if (row.handle) {
      try {
        return await row.handle.getFile();
      } catch {
        return fail(
          'This file cannot be opened. Rescan the folder in Local files and allow read access.',
        );
      }
    }
    return fail('Add this file again to open it.');
  }

  async find(id: string): Promise<Found> {
    const url = URL.createObjectURL(await this.read(id));
    return { kind: 'url', url, onDevice: true, release: () => URL.revokeObjectURL(url) };
  }

  // Resolving every song (even an online lookup) consults this library. Index it once per
  // change. An ambiguous match must never override the requested online source.
  private songs?: LibraryTrack[];
  private readonly matches = new Map<string, string | null>();

  match(title: string, artist: string | null, album: string | null) {
    if (!this.songs) this.tracks();
    return this.matches.get(JSON.stringify([title, artist ?? '', album || null])) ?? undefined;
  }

  tracks() {
    if (this.songs) return this.songs;
    this.songs = this.files()
      .filter((file) => file.kind === 'songs')
      .map(asTrack)
      .sort(
        (a, b) =>
          a.artist.localeCompare(b.artist) ||
          a.album.localeCompare(b.album) ||
          a.title.localeCompare(b.title, undefined, { numeric: true }),
      );
    for (const song of this.songs) {
      for (const album of song.album ? [song.album, null] : [null]) {
        const key = JSON.stringify([song.title, song.artist, album]);
        this.matches.set(key, this.matches.has(key) ? null : song.id);
      }
    }
    return this.songs;
  }
  status() {
    return {
      roots: this.roots().map((r) => r.name),
      trackCount: this.tracks().length,
      scanning: false,
    };
  }
  albums(artist: string | null) {
    const seen = new Map<
      string,
      { artist: string; title: string; year: null; trackCount: number; artworkUrl: null }
    >();
    for (const track of this.tracks()) {
      if (artist !== null && track.albumArtist !== artist) continue;
      const key = JSON.stringify([track.albumArtist, track.album]);
      const row = seen.get(key) ?? {
        artist: track.albumArtist,
        title: track.album,
        year: null,
        trackCount: 0,
        artworkUrl: null,
      };
      row.trackCount++;
      seen.set(key, row);
    }
    return [...seen.values()];
  }
  artists() {
    const seen = new Map<
      string,
      { name: string; trackCount: number; albumCount: number; artworkUrl: null }
    >();
    for (const album of this.albums(null)) {
      const row = seen.get(album.artist) ?? {
        name: album.artist,
        albumCount: 0,
        trackCount: 0,
        artworkUrl: null,
      };
      row.albumCount++;
      row.trackCount += album.trackCount;
      seen.set(album.artist, row);
    }
    return [...seen.values()];
  }
  start({ selection, startTrackId, shuffle }: PlayRequest) {
    const tracks = this.tracks().filter(
      (t) =>
        selection.kind === 'allTracks' ||
        (selection.artist === t.albumArtist &&
          (selection.kind === 'artist' || t.album === selection.album)),
    );
    const index = startTrackId === null ? null : tracks.findIndex((t) => t.id === startTrackId);
    if (!tracks.length || index === -1) fail('This song is no longer in Local files.');
    this.play(
      tracks.map((track) => ({
        title: track.title,
        artist: track.artist,
        album: track.album,
        durationMs: null,
        artworkUrl: null,
        mediaKind: 'audio',
        source: { kind: 'localFile', path: track.id },
        explicit: false,
      })),
      index,
      shuffle,
    );
    return null;
  }
}
