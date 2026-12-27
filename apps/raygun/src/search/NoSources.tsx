import { Link } from '@tanstack/react-router';
import { MonitorSmartphone, Package } from 'lucide-react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { isWebBuild } from '../lib/webBuild';

/**
 * Search with nothing to ask: what's missing, and the way to the extensions that bring it. On the
 * web, also that the app has sources a browser can't run, and the way to link one.
 */
export const NoSources: FC<{ label: string; browserSupported?: boolean }> = ({
  label,
  browserSupported = false,
}) => {
  const { t } = useTranslation();
  return (
    <div data-testid="no-sources" className="flex flex-col items-start gap-2">
      <p className="text-muted text-sm">{label}</p>
      <Link
        to="/browse"
        search={{ tab: 'extensions', list: 'all' }}
        className="bg-surface flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold"
      >
        <Package aria-hidden size={16} />
        {t('search.findExtensions')}
      </Link>
      {isWebBuild() && !browserSupported && (
        <p className="text-muted flex items-start gap-2 text-sm">
          <MonitorSmartphone aria-hidden size={16} className="mt-0.5 shrink-0" />
          <span>
            {t('web.moreInApp')}{' '}
            <Link to="/settings/devices" className="text-primary font-medium">
              {t('web.linkApp')}
            </Link>
          </span>
        </p>
      )}
    </div>
  );
};
