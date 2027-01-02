import { usePlatform } from '../lib/usePlatform';
import { isWebBuild } from '../lib/webBuild';
import { useSideRail } from './useWideScreen';

/** Whether Raygun runs as a desktop app (Windows, Linux, macOS), once known (M46.9). */
const isDesktop = (platform: string | undefined) =>
  platform !== undefined && platform !== 'android' && platform !== 'ios';

export const useIsDesktop = () => isDesktop(usePlatform());

/** Browser windows can switch navigation on resize without changing platform capabilities. */
export const useDesktopLayout = () => {
  const platform = usePlatform();
  const wide = useSideRail();
  return isWebBuild() || platform === 'web' ? wide : isDesktop(platform);
};

/** Whether Raygun runs on a phone or tablet (Android, iOS): everything but a known desktop. */
export const useIsPhone = () => !useIsDesktop();

/** The one platform a control, setting or menu item belongs to; unset means both. */
export type PlatformOnly = 'desktop' | 'phone';

/** Whether something marked `only` shows on this platform (`desktop` from `useIsDesktop`). */
export const shownOn = (only: PlatformOnly | undefined, desktop: boolean) =>
  only === undefined || (only === 'desktop') === desktop;
