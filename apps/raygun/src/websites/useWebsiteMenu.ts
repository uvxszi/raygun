import type { Website } from '@raygun/bindings';
import { Bookmark, Eraser, Pencil, RotateCcw, ShieldCheck, ShieldOff, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { MenuItem } from '../shell/contextMenuStore';
import { usePinMenuItem } from '../shell/usePinMenuItem';
import { useResetWebsite, useSetWebsiteBlocking } from './useWebsites';
import { websitePin } from './websitePin';

export type WebsiteMenuItem = Extract<MenuItem, { onSelect: () => void }>;
export type WebsiteMenuAction = {
  site: Website;
  action: 'bookmarks' | 'edit' | 'clear' | 'remove';
};

const isItem = (item: MenuItem): item is WebsiteMenuItem => 'onSelect' in item;

/**
 * A saved site's menu in Browse, Websites and Library → All. Each list opens the same
 * WebsiteMenuSheet for actions that need another step.
 */
export const useWebsiteMenuItems = () => {
  const { t } = useTranslation();
  const reset = useResetWebsite();
  const blocking = useSetWebsiteBlocking();
  const pinItems = usePinMenuItem();
  const items = (site: Website, show: (choice: WebsiteMenuAction) => void): WebsiteMenuItem[] => [
    {
      label: t('websites.bookmarks'),
      icon: Bookmark,
      onSelect: () => show({ site, action: 'bookmarks' }),
    },
    { label: t('websites.edit'), icon: Pencil, onSelect: () => show({ site, action: 'edit' }) },
    ...pinItems(websitePin(site)).filter(isItem),
    site.blockAds
      ? {
          label: t('websites.allowHere'),
          icon: ShieldOff,
          onSelect: () => blocking.mutate({ id: site.id, on: false }),
        }
      : {
          label: t('websites.blockHere'),
          icon: ShieldCheck,
          onSelect: () => blocking.mutate({ id: site.id, on: true }),
        },
    ...(site.lastUrl
      ? [{ label: t('websites.startOver'), icon: RotateCcw, onSelect: () => reset.mutate(site.id) }]
      : []),
    {
      label: t('websites.clearSiteData'),
      icon: Eraser,
      onSelect: () => show({ site, action: 'clear' }),
    },
    { label: t('websites.remove'), icon: Trash2, onSelect: () => show({ site, action: 'remove' }) },
  ];
  return { items, reset, blocking };
};
