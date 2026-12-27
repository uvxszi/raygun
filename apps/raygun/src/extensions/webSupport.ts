import { APP_ONLY_SOURCES, WEB_STARTER_SOURCES, webRefusal } from '../web/extensions/webSources';

export function webSupport(
  id: string,
  provides: string[] | undefined,
  relay: boolean,
  relayed = false,
) {
  if (webRefusal(id, provides, true)) return 'appOnly';
  if (APP_ONLY_SOURCES.has(id)) return relay ? 'relay' : 'needsRelay';
  if (relay && relayed) return 'relay';
  return WEB_STARTER_SOURCES.includes(id) ? 'direct' : 'unverified';
}
