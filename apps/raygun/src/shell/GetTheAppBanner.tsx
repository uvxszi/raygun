import { Download, X } from 'lucide-react';
import { useState } from 'react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { usePlatform } from '../lib/usePlatform';
import { isWebBuild } from '../lib/webBuild';

const releases = {
  href: 'https://github.com/uvxszi/raygun/releases/latest',
  target: '_blank',
  rel: 'noopener noreferrer',
};
const DISMISSED = 'raygun.web.getApp.dismissed';
let dismissedInMemory = false;

const readDismissed = () => {
  try {
    return dismissedInMemory || localStorage.getItem(DISMISSED) === '1';
  } catch {
    return dismissedInMemory;
  }
};

const useOnTheWeb = () => {
  const platform = usePlatform();
  return isWebBuild() || platform === 'web';
};

/** More keeps a download link even after the Home shortcut is dismissed. */
export const GetTheAppLink: FC = () => {
  const { t } = useTranslation();
  if (!useOnTheWeb()) return null;
  return (
    <a {...releases} className="hover:bg-surface flex items-center gap-4 rounded-xl px-4 py-3">
      <Download aria-hidden size={22} className="text-primary shrink-0" />
      <span className="flex flex-col">
        <span>{t('web.getApp')}</span>
        <span className="text-muted text-sm">{t('web.getAppNote')}</span>
      </span>
    </a>
  );
};

const HomeShortcut: FC = () => {
  const { t } = useTranslation();
  const [dismissed, setDismissed] = useState(readDismissed);
  if (dismissed) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISSED, '1');
    } catch {
      // In private windows the choice can still survive navigation within this tab.
      dismissedInMemory = true;
    }
  };
  return (
    <div
      data-testid="get-the-app-banner"
      className="app-shortcut bg-primary/10 @container mr-1 flex w-[9.75rem] min-w-20 items-center rounded-full max-[349px]:w-20"
    >
      <a
        {...releases}
        aria-label={t('web.getApp')}
        title={t('web.getAppNote')}
        className="hover:bg-primary/10 inline-flex h-10 min-w-10 flex-1 items-center justify-center gap-1.5 rounded-full px-1 text-sm font-semibold whitespace-nowrap"
      >
        <Download
          aria-hidden
          size={16}
          className="text-primary shrink-0 @min-[8rem]:hidden @min-[9.5rem]:block"
        />
        <span className="hidden truncate @min-[8rem]:block">{t('web.getApp')}</span>
      </a>
      <button
        type="button"
        aria-label={t('web.getAppDismiss')}
        onClick={dismiss}
        className="hover:bg-primary/10 grid size-10 shrink-0 place-items-center rounded-full"
      >
        <X aria-hidden size={16} />
      </button>
    </div>
  );
};

/** Fits Home's existing toolbar, including when only the download icon and × fit. */
export const GetTheAppBanner: FC = () => (useOnTheWeb() ? <HomeShortcut /> : null);
