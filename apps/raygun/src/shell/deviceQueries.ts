import type { QueryClient, QueryKey } from '@tanstack/react-query';

import { remoteState, subscribeRemote } from '../web/remoteState';
import { useContextMenuStore } from './contextMenuStore';

const scopes = new Set([
  'storage',
  'websiteDownloads',
  'exports',
  'ytdlp',
  'podcasts',
  'audiobooks',
  'spokenOptions',
  'spokenBookmarks',
  'sourceDiagnostics',
]);

/** These answers belong to one app. Two linked devices can have the same item IDs. */
export const isDeviceQuery = ([scope, part, kind]: QueryKey) =>
  (typeof scope === 'string' && scopes.has(scope)) ||
  part === 'downloads' ||
  part === 'downloaded' ||
  (part === 'library' && kind === 'downloaded');

const currentDevice = () => {
  const { connected, deviceId } = remoteState();
  return connected ? deviceId : null;
};

/** Clear stale rows immediately so actions cannot target the new app with old IDs. */
export const followDownloadDevice = (client: QueryClient) => {
  let device = currentDevice();
  return subscribeRemote(() => {
    const next = currentDevice();
    if (device === next) return;
    device = next;
    useContextMenuStore.getState().close();
    void client.resetQueries({ predicate: (query) => isDeviceQuery(query.queryKey) });
  });
};
