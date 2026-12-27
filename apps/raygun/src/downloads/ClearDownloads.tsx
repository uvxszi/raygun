import type { WebsiteDownload } from '@raygun/bindings';
import { ListX } from 'lucide-react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { useDownloadDevice } from '../lib/useDownloadDevice';
import { showToast } from '../shell/toastStore';
import { useFileDownloadActions } from '../websites/useFileDownloads';
import { dismissReceipts, finished } from './recentDownloads';

export const ClearDownloads: FC<{ files: WebsiteDownload[]; receipts?: string[] }> = ({
  files,
  receipts = [],
}) => {
  const { t } = useTranslation();
  const { clear } = useFileDownloadActions();
  const { deviceId } = useDownloadDevice();
  const ids = files.filter((file) => finished(file.state)).map((file) => file.id);
  if (!ids.length && !receipts.length) return null;
  const clearFinished = () => {
    // Closing the popover while the native command runs must still clear the other entries.
    if (ids.length) void clear.mutateAsync(ids).then(done, () => undefined);
    else done();
  };
  const done = () => {
    if (receipts.length) dismissReceipts(receipts, deviceId);
    showToast(t('downloads.files.cleared'));
  };
  return (
    <button
      type="button"
      title={t('downloads.files.clearHint')}
      aria-description={t('downloads.files.clearHint')}
      className="text-primary hover:bg-surface flex min-h-9 shrink-0 items-center gap-1.5 self-end rounded-full px-3 text-sm font-semibold disabled:opacity-60"
      disabled={clear.isPending}
      onClick={clearFinished}
    >
      <ListX aria-hidden size={16} />
      {t('downloads.files.clear')}
    </button>
  );
};
