import { useTranslation } from 'react-i18next';

import { useRemoteState } from '../web/remoteState';
import { isWebBuild } from './webBuild';
import { usePlatform } from './usePlatform';

/** Offline downloads run on the native app, including a connected app serving a browser. */
export function useDownloadDevice() {
  const platform = usePlatform();
  const linked = useRemoteState();
  const web = isWebBuild() || platform === 'web';
  const remote = web && linked.connected;
  return {
    available: !web || remote,
    remote,
    name: remote ? linked.device : null,
    deviceId: remote ? linked.deviceId : null,
  };
}

/** Row labels use the same destination as the page header, including a nameless peer. */
export const useLinkedDownloadLabel = () => {
  const { t } = useTranslation();
  const { connected, device } = useRemoteState();
  return connected ? t('destination.onLinked', { name: device || t('destination.app') }) : null;
};
