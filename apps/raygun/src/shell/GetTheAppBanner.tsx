import { Download, X } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { usePlatform } from '../lib/usePlatform';
import { isWebBuild } from '../lib/webBuild';

/** Latest GitHub release: installers for Windows, Linux, macOS and Android. */
const APP_RELEASES_URL = 'https://github.com/uvxszi/raygun/releases/latest';

const DISMISSED = 'raygun.web.getApp.dismissed';

const listeners = new Set<() => void>();

const readDismissed = () => {
  try {
    return localStorage.getItem(DISMISSED) === '1';
  } catch {
    return false;
  }
};

const subscribeDismissed = (onChange: () => void) => {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
};

const dismissBanner = () => {
  try {
    localStorage.setItem(DISMISSED, '1');
  } catch {
    // A per-browser convenience.
  }
  for (const listener of listeners) listener();
};

/** Whether this page is Raygun on the web, from the web entry or from `appInfo`. */
const useOnTheWeb = () => {
  const platform = usePlatform();
  return isWebBuild() || platform === 'web';
};

const useBannerDismissed = () =>
  useSyncExternalStore(subscribeDismissed, readDismissed, () => false);

const GetTheAppLink: FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { t } = useTranslation();
  return (
    <a
      href={APP_RELEASES_URL}
      target="_blank"
      rel="noopener noreferrer"
      data-testid={compact ? 'get-the-app-compact' : undefined}
      className={`bg-primary text-background inline-flex shrink-0 items-center rounded-full font-semibold ${
        compact ? 'px-3 py-1.5 text-sm' : 'px-4 py-2 text-sm'
      }`}
    >
      {t('web.getApp')}
    </a>
  );
};

/**
 * Raygun on the web (docs/WEB.md): a compact bar under the desktop bar, pointing at the latest
 * release. The note says why the app is worth installing; × hides the note in this browser and
 * leaves the Get the app button, so a narrow screen never has to fit it into the desktop bar.
 */
export const GetTheAppBanner: FC = () => {
  const { t } = useTranslation();
  const onTheWeb = useOnTheWeb();
  const dismissed = useBannerDismissed();
  if (!onTheWeb) return null;
  if (dismissed) {
    return (
      <div data-testid="get-the-app-banner" className="mx-3 mb-1 flex justify-end px-1 lg:mx-6">
        <GetTheAppLink compact />
      </div>
    );
  }
  return (
    <div
      role="status"
      data-testid="get-the-app-banner"
      className="bg-primary/15 mx-3 mb-1 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl px-3 py-2 text-sm lg:mx-6"
    >
      <Download aria-hidden size={18} className="text-primary shrink-0" />
      <p className="text-foreground min-w-0 flex-1">{t('web.getAppNote')}</p>
      <GetTheAppLink />
      <button
        type="button"
        aria-label={t('web.getAppDismiss')}
        onClick={dismissBanner}
        className="hover:bg-background grid size-8 shrink-0 place-items-center rounded-full"
      >
        <X aria-hidden size={16} />
      </button>
    </div>
  );
};
