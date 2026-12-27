import { Download, RefreshCw } from 'lucide-react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { useCatalog, useInstallExtension, useRefreshCatalog } from '../extensions/useExtensions';
import { NoSources } from '../search/NoSources';
import { NeedsSetupNote } from '../shell/NeedsSetupNote';
import { RADIO_KINDS } from './useRadio';

/** The directory can reach the index after the browser or app updates. */
export const RadioSetup: FC = () => {
  const { t } = useTranslation();
  const listing = useCatalog();
  const install = useInstallExtension();
  const refresh = useRefreshCatalog();
  const entry = listing.data
    ?.flatMap((repo) => repo.entries)
    .find(
      (item) =>
        item.id === 'dev.raygun.radio-browser' &&
        !item.unsupported &&
        (item.state === 'available' || item.state === 'updateAvailable'),
    );
  const busy = install.isPending || refresh.isPending || listing.isFetching;
  const error = install.error ?? refresh.error ?? listing.error;
  return (
    <section className="flex flex-col items-start gap-2">
      <NoSources label={t('radio.noSources')} browserSupported />
      <div className="flex flex-wrap items-center gap-2">
        {entry && (
          <button
            type="button"
            className="bg-primary text-background flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-60"
            disabled={busy}
            onClick={() => install.mutate({ repoId: entry.repoId, extensionId: entry.id })}
          >
            <Download size={16} aria-hidden />
            {t(install.isPending ? 'radio.installing' : 'radio.install')}
          </button>
        )}
        <button
          type="button"
          className="hover:bg-surface text-primary flex items-center gap-2 rounded-full px-3 py-2 text-sm font-medium"
          disabled={busy}
          onClick={() => refresh.mutate()}
        >
          <RefreshCw size={15} aria-hidden className={busy ? 'animate-spin' : ''} />
          {t('radio.refresh')}
        </button>
      </div>
      {error && (
        <p className="text-muted text-sm" role="alert">
          {error.message}
        </p>
      )}
      <NeedsSetupNote kinds={RADIO_KINDS} />
    </section>
  );
};
