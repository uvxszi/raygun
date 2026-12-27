import { commands } from '@raygun/bindings';
import type { LocalFilesAdded, LocalFolder } from '@raygun/bindings';
import { invoke } from '@tauri-apps/api/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  FilePlus,
  Film,
  Folder,
  FolderPlus,
  Image,
  Music,
  Play,
  RefreshCw,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { unwrapResult } from '../lib/commandResult';
import { formatBytes } from '../lib/formatBytes';
import { rememberPlay } from '../music/playContext';
import { ConfirmSheet } from '../settings/ConfirmSheet';
import { SourceIssue } from '../shell/SourceIssue';
import { TopBar } from '../shell/TopBar';
import { showToast } from '../shell/toastStore';
import type { BrowserFile } from '../web/core/browserFiles';
import { BrowserViewer } from './BrowserViewer';
import { useLocalFolders } from './useLocalFolders';

const icons = { songs: Music, videos: Film, books: BookOpen, comics: Image };
const key = ['browserFiles'];
const button =
  'bg-surface hover:text-primary flex items-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold disabled:opacity-50';
type Remove = { folder: LocalFolder; file?: BrowserFile };

export function BrowserFilesPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const folders = useLocalFolders();
  const scan = useQuery({
    queryKey: key,
    queryFn: () => invoke<{ files: BrowserFile[]; volatile: boolean }>('web_local_list'),
  });
  const [viewer, setViewer] = useState<BrowserFile | null>(null);
  const [confirm, setConfirm] = useState<Remove | null>(null);
  const [filter, setFilter] = useState('');
  const [limit, setLimit] = useState(80);
  const change = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: ['localFolders'] }),
      ]);
    },
  });
  const play = useMutation({
    mutationFn: async (id: string) => {
      await rememberPlay();
      await invoke('web_local_play', { id });
    },
  });
  const imported = (added: LocalFilesAdded | null) => {
    if (added?.failed.length) showToast(t('browserFiles.skipped', { count: added.failed.length }));
  };
  const open = (file: BrowserFile) =>
    file.kind === 'songs' ? play.mutate(file.id) : setViewer(file);
  const remove = () => {
    if (!confirm) return;
    const { file, folder } = confirm;
    change.mutate(async () => {
      if (file) await invoke('web_local_forget', { id: file.id });
      else await unwrapResult(commands.localFolderRemove(folder.id));
      try {
        for (const entry of scan.data?.files ?? []) {
          if (file ? entry.id === file.id : entry.folder === folder.id)
            localStorage.removeItem('raygun.read.' + entry.id);
        }
      } catch {
        /* Optional reader positions. */
      }
    });
  };
  const error = folders.error ?? scan.error ?? change.error ?? play.error;
  const hasPicker = 'showDirectoryPicker' in window;
  const items = (scan.data?.files ?? []).filter((file) =>
    file.relative.toLowerCase().includes(filter.toLowerCase().trim()),
  );
  const shown = items.slice(0, limit);
  return (
    <section
      data-testid="local-files-page"
      className="flex flex-col gap-4"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        const selected = Array.from(event.dataTransfer.files);
        if (selected.length && !change.isPending)
          change.mutate(async () =>
            imported(await invoke<LocalFilesAdded>('web_local_import', { selected })),
          );
      }}
    >
      <TopBar back fallback="/library" title={t('localFiles.title')} />
      <div className="bg-surface flex flex-col gap-2 rounded-2xl p-4">
        <h2 className="font-semibold">{t('browserFiles.here')}</h2>
        <p className="text-muted text-sm">
          {t(
            scan.data?.volatile
              ? 'browserFiles.temporary'
              : hasPicker
                ? 'browserFiles.permission'
                : 'browserFiles.copy',
          )}
        </p>
        <p className="text-muted text-xs">{t('browserFiles.formats')}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={change.isPending}
          className="bg-primary text-background flex items-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold disabled:opacity-50"
          onClick={() =>
            change.mutate(async () => imported(await unwrapResult(commands.localFilesAddFiles())))
          }
        >
          <FilePlus size={17} aria-hidden />
          {t('localFiles.addFiles')}
        </button>
        <button
          type="button"
          disabled={change.isPending}
          className={button}
          onClick={() => change.mutate(() => unwrapResult(commands.localFolderAdd()))}
        >
          <FolderPlus size={17} aria-hidden />
          {t('localFiles.add')}
        </button>
        {change.isPending && (
          <span role="status" className="text-muted self-center text-sm">
            {t('localFiles.addingFiles')}
          </span>
        )}
      </div>
      {error && <SourceIssue>{error.message ?? String(error)}</SourceIssue>}
      {!!scan.data?.files.length && (
        <input
          type="search"
          className="bg-surface rounded-xl px-3 py-2"
          value={filter}
          placeholder={t('browserFiles.search')}
          aria-label={t('browserFiles.search')}
          onChange={(e) => {
            setFilter(e.target.value);
            setLimit(80);
          }}
        />
      )}
      {folders.data?.map((folder) => {
        const files = shown.filter((file) => file.folder === folder.id);
        if (!files.length && (filter || items.some((file) => file.folder === folder.id)))
          return null;
        return (
          <section key={folder.id} className="flex flex-col gap-2">
            <header className="flex items-center gap-2">
              <Folder size={18} aria-hidden />
              <div className="min-w-0 flex-1">
                <h2 className="truncate font-semibold">
                  {folder.id === 'browser-added' ? t('localFiles.addedFolder') : folder.name}
                </h2>
                <p className="text-muted text-xs">
                  {t(folder.access === 'tree' ? 'browserFiles.readOnly' : 'browserFiles.copied')}
                </p>
              </div>
              {folder.access === 'tree' && (
                <button
                  type="button"
                  className="hover:bg-surface rounded-full p-2"
                  disabled={change.isPending}
                  aria-label={t('localFiles.rescanOne', { name: folder.name })}
                  onClick={() =>
                    change.mutate(() => unwrapResult(commands.localFoldersRescan(folder.id)))
                  }
                >
                  <RefreshCw size={17} aria-hidden />
                </button>
              )}
              <button
                type="button"
                className="hover:bg-surface rounded-full p-2"
                disabled={change.isPending}
                aria-label={t('localFiles.remove', { name: folder.name })}
                onClick={() => setConfirm({ folder })}
              >
                <X size={18} aria-hidden />
              </button>
            </header>
            <ul>
              {files.map((file) => {
                const Icon = icons[file.kind];
                return (
                  <li key={file.id} className="hover:bg-surface flex items-center gap-1 rounded-xl">
                    <button
                      type="button"
                      className="flex min-w-0 flex-1 items-center gap-3 p-2 text-left"
                      onClick={() => open(file)}
                    >
                      <Icon className="text-primary shrink-0" size={19} aria-hidden />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-sm font-medium">{file.name}</span>
                        <span className="text-muted truncate text-xs">
                          {formatBytes(file.bytes)}
                          {file.relative === file.name ? '' : ' · ' + file.relative}
                        </span>
                      </span>
                      {(file.kind === 'songs' || file.kind === 'videos') && (
                        <Play size={16} aria-hidden />
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={t('localFiles.remove', { name: file.name })}
                      className="text-muted hover:text-foreground rounded-full p-2"
                      disabled={change.isPending}
                      onClick={() => setConfirm({ folder, file })}
                    >
                      <X size={16} aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {items.length > limit && (
        <button type="button" className={button} onClick={() => setLimit((n) => n + 80)}>
          {t('browserFiles.more')}
        </button>
      )}
      {filter && !items.length && <p className="text-muted">{t('browserFiles.none')}</p>}
      {viewer && <BrowserViewer key={viewer.id} item={viewer} close={() => setViewer(null)} />}
      {confirm && (
        <ConfirmSheet
          title={t('localFiles.remove', { name: confirm.file?.name ?? confirm.folder.name })}
          detail={t(
            confirm.folder.access === 'tree'
              ? 'browserFiles.confirmLink'
              : 'browserFiles.confirmCopy',
          )}
          confirm={t('localFiles.removeConfirm')}
          onConfirm={remove}
          onClose={() => setConfirm(null)}
        />
      )}
    </section>
  );
}
