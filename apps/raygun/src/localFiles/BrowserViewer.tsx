import { invoke } from '@tauri-apps/api/core';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { sendControl } from '../player/usePlayback';
import { useIncognito } from '../privacy/useIncognito';
import { SourceIssue } from '../shell/SourceIssue';
import type { BrowserFile } from '../web/core/browserFiles';
import { localImage, readBook } from './browserReader';

function position(id: string) {
  try {
    return Math.max(0, Number(localStorage.getItem('raygun.read.' + id)) || 0);
  } catch {
    return 0;
  }
}
function remember(id: string, value: number) {
  try {
    localStorage.setItem('raygun.read.' + id, String(value));
  } catch {
    /* Optional in private windows. */
  }
}

/** Keep the object URL alive exactly as long as its viewer node. */
function useObjectSource(file: Blob, pdf = false) {
  return useCallback(
    (node: HTMLVideoElement | HTMLIFrameElement | HTMLImageElement | null) => {
      if (!node) return;
      const blob = pdf ? file.slice(0, file.size, 'application/pdf') : file;
      const value = URL.createObjectURL(blob);
      node.src = value;
      return () => {
        URL.revokeObjectURL(value);
      };
    },
    [file, pdf],
  );
}

function Picture({ file, title }: { file: Blob; title: string }) {
  const source = useObjectSource(file);
  return <img ref={source} alt={title} className="mx-auto max-h-full max-w-full object-contain" />;
}

function Reader({ item, file }: { item: BrowserFile; file: File }) {
  const { t } = useTranslation();
  const privateMode = useIncognito().on;
  const book = useQuery({
    queryKey: ['webBook', item.id],
    queryFn: () => readBook(file),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const [at, setAt] = useState(() => (privateMode ? 0 : Math.floor(position(item.id))));
  const count = book.data?.length ?? 0;
  const index = Math.min(at, Math.max(0, count - 1));
  const page = useQuery({
    queryKey: ['webBook', item.id, index],
    enabled: !!book.data,
    queryFn: () => book.data!.page(index),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const move = (n: number) => {
    setAt(n);
    if (!privateMode) remember(item.id, n);
  };
  const error = book.error ?? page.error;
  return (
    <>
      <div className="min-h-0 flex-1 overflow-auto" key={index}>
        {error && <SourceIssue>{error.message}</SourceIssue>}
        {typeof page.data === 'string' ? (
          <article className="mx-auto max-w-prose px-5 py-4 font-serif text-lg leading-loose whitespace-pre-wrap wrap-anywhere">
            {page.data || t('browserFiles.emptyPage')}
          </article>
        ) : (
          page.data && <Picture file={page.data} title={item.name} />
        )}
      </div>
      {count > 1 && (
        <div className="flex items-center justify-center gap-4 p-2">
          <button
            type="button"
            className="bg-surface rounded-full p-3 disabled:opacity-40"
            disabled={index === 0}
            onClick={() => move(index - 1)}
            aria-label={t('browserFiles.previous')}
          >
            <ChevronLeft size={18} />
          </button>
          <span className="text-sm tabular-nums">
            {index + 1} / {count}
          </span>
          <button
            type="button"
            className="bg-surface rounded-full p-3 disabled:opacity-40"
            disabled={index === count - 1}
            onClick={() => move(index + 1)}
            aria-label={t('browserFiles.next')}
          >
            <ChevronRight size={18} />
          </button>
        </div>
      )}
    </>
  );
}

function Media({ item, file }: { item: BrowserFile; file: File }) {
  const { t } = useTranslation();
  const privateMode = useIncognito().on;
  const [failed, setFailed] = useState(false);
  const video = item.kind === 'videos';
  const pdf = /\.pdf$/i.test(item.name);
  const source = useObjectSource(file, pdf);
  if (video)
    return (
      <>
        <video
          className="min-h-0 flex-1 bg-black"
          controls
          playsInline
          autoPlay
          ref={source}
          onError={() => setFailed(true)}
          onPlay={() => void sendControl({ type: 'pause' })}
          onLoadedMetadata={(e) => {
            if (!privateMode) e.currentTarget.currentTime = position(item.id);
          }}
          onTimeUpdate={(e) => {
            if (!privateMode)
              remember(
                item.id,
                e.currentTarget.ended ? 0 : Math.floor(e.currentTarget.currentTime),
              );
          }}
        >
          <track kind="captions" />
        </video>
        {failed && <SourceIssue>{t('browserFiles.noCodec')}</SourceIssue>}
      </>
    );
  if (pdf) return <iframe title={item.name} ref={source} className="min-h-0 w-full flex-1" />;
  if (/\.(?:avif|jpe?g|png|gif|webp)$/i.test(item.name))
    return (
      <div className="min-h-0 flex-1">
        <Picture file={localImage(file)} title={item.name} />
      </div>
    );
  return <Reader item={item} file={file} />;
}

export function BrowserViewer({ item, close }: { item: BrowserFile; close: () => void }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const file = useQuery({
    queryKey: ['webFile', item.id],
    queryFn: () => invoke<File>('web_local_read', { id: item.id }),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  });
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="bg-background text-foreground fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none p-0"
      onCancel={close}
      aria-label={item.name}
    >
      <div className="flex h-full flex-col">
        <header className="flex items-center justify-between gap-3 px-4 py-2">
          <h2 className="truncate font-semibold">{item.name}</h2>
          <button
            type="button"
            className="hover:bg-surface rounded-full p-2"
            aria-label={t('browserFiles.close')}
            onClick={close}
          >
            <X size={20} />
          </button>
        </header>
        {file.error && <SourceIssue>{file.error.message ?? String(file.error)}</SourceIssue>}
        {file.data && <Media item={item} file={file.data} />}
      </div>
    </dialog>
  );
}
