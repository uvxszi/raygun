import type {
  MangaDownloadItem,
  MangaLibraryEntry,
  SongDownload,
  VideoDownloadItem,
} from '@raygun/bindings';
import { createContext, useContext } from 'react';
import { createStore, useStore } from 'zustand';
import type { StoreApi } from 'zustand';

import { useDownloadDevice } from '../lib/useDownloadDevice';

// Library downloads are also the records that let the player open offline media.
// Clear only their appearance in the combined feed and the toolbar, per device.
const KEY = 'raygun.downloads.dismissed.v1';
const read = (key: string) => {
  try {
    const keys: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return new Set<string>(
      Array.isArray(keys) ? keys.filter((key): key is string => typeof key === 'string') : [],
    );
  } catch {
    return new Set<string>();
  }
};
const stores = new Map<string, StoreApi<Set<string>>>();
const storageKey = (deviceId: string | null) => (deviceId ? `${KEY}.${deviceId}` : KEY);
const receiptsFor = (key: string) => {
  let store = stores.get(key);
  if (!store) {
    store = createStore<Set<string>>(() => read(key));
    stores.set(key, store);
  }
  return store;
};

export const dismissReceipts = (keys: string[], deviceId: string | null) => {
  const key = storageKey(deviceId);
  const store = receiptsFor(key);
  const next = new Set([...store.getState(), ...keys]);
  store.setState(next, true);
  try {
    localStorage.setItem(key, JSON.stringify([...next]));
  } catch {
    // Still clears for this session if browser storage is unavailable.
  }
};

export const receipt = {
  song: (item: SongDownload) => `s:${item.id}:${item.finishedAt ?? item.queuedAt}:${item.state}`,
  video: (item: VideoDownloadItem) => `v:${item.id}:${item.at}:${item.state}`,
  chapter: (item: MangaDownloadItem) => `c:${item.chapterId}:${item.download.state}`,
  title: (item: MangaLibraryEntry) => `t:${item.titleId}:${item.downloaded}`,
  job: (item: { id: string; state: string }) => `j:${item.id}:${item.state}`,
};

export const finished = (state: string) =>
  ['done', 'failed', 'cancelled', 'partial'].includes(state);
export const useDismissedReceipts = () => {
  const { deviceId } = useDownloadDevice();
  return useStore(receiptsFor(storageKey(deviceId)));
};
export const CombinedDownloads = createContext(false);
const none = new Set<string>();
export const useDownloadFilter = () => {
  const hidden = useDismissedReceipts();
  return useContext(CombinedDownloads) ? hidden : none;
};
