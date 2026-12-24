import { LoaderCircle } from 'lucide-react';
import { useEffect } from 'react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { usePlatform } from '../lib/usePlatform';
import { useBackLayer } from '../shell/backLayers';
import { onAppActiveChange } from '../shell/deviceState';
import { LetterAvatar } from '../shell/LetterAvatar';
import { useBrowserOpening } from './browserOpening';

/** The browser is up by now, whatever was heard of it, ms (it shows itself within 8 s). */
const LONGEST_MS = 12_000;

/**
 * The loading page from the tap on a website until the browser covers it: the site's icon, its
 * name and a spinner. On Android the browser opens see-through over it and appears with its first
 * page; on desktop the site's window waits the same way. It goes once Raygun is out of sight,
 * once Raygun has the screen back (the browser closed before it showed), or by Back.
 */
export const OpeningPage: FC = () => {
  const { t } = useTranslation();
  const platform = usePlatform();
  const opening = useBrowserOpening((state) => state.opening);
  const close = useBrowserOpening((state) => state.close);
  const run = opening?.run;
  const launched = opening?.launched ?? false;

  useBackLayer(run !== undefined, () => close());
  // Never left over for the next time the shell shows.
  useEffect(() => () => close(), [close]);
  useEffect(() => {
    if (run === undefined) return;
    const done = () => close(run);
    // Android says so when Raygun has the screen back (WebAwake.kt).
    window.addEventListener('raygunfront', done);
    // Desktop: the site's window came up (websites/desktop.rs).
    window.addEventListener('siteshown', done);
    const unfollow = onAppActiveChange((active) => {
      if (!active) done();
    });
    return () => {
      window.removeEventListener('raygunfront', done);
      window.removeEventListener('siteshown', done);
      unfollow();
    };
  }, [run, close]);
  useEffect(() => {
    if (run === undefined || !launched) return;
    const timer = setTimeout(() => close(run), platform === 'web' ? 0 : LONGEST_MS);
    return () => clearTimeout(timer);
  }, [run, launched, platform, close]);

  if (!opening) return null;
  return (
    <div
      role="status"
      data-testid="browser-opening"
      className="bg-background fixed inset-0 z-[90] flex flex-col items-center justify-center gap-5 px-8 text-center"
    >
      <LetterAvatar name={opening.name ?? '?'} logo={opening.icon} size="lg" letterFirst />
      <p className="line-clamp-2 text-lg font-semibold wrap-anywhere">
        {opening.name ? t('websites.opening', { name: opening.name }) : t('websites.openingPage')}
      </p>
      <LoaderCircle aria-hidden size={28} className="text-primary animate-spin" />
    </div>
  );
};
