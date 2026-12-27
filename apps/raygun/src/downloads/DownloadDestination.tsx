import { HardDrive } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useDownloadDevice } from '../lib/useDownloadDevice';

/** A linked browser runs downloads on a different device from its player. */
export function DownloadDestination() {
  const { t } = useTranslation();
  const { remote, name } = useDownloadDevice();
  return remote ? (
    <p className="text-muted flex items-center gap-2 px-2 py-1 text-sm wrap-anywhere">
      <HardDrive size={16} aria-hidden className="shrink-0" />
      {t('destination.download', { name: name || t('destination.app') })}
    </p>
  ) : null;
}
