import type { Website } from '@raygun/bindings';
import { useState } from 'react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { LetterAvatar } from '../shell/LetterAvatar';
import { OverflowMenu } from '../shell/OverflowMenu';
import { SourceIssue } from '../shell/SourceIssue';
import { useWebsiteMenuItems } from './useWebsiteMenu';
import type { WebsiteMenuAction } from './useWebsiteMenu';
import { WebsiteMenuSheet } from './WebsiteSheets';
import { useOpenWebsite } from './useWebsites';

/**
 * Saved websites as rows (M46.3): a tap opens one in the built-in browser; its ⋮ menu (or a
 * right-click) offers actions for just that site, including clearing selected data or removing it.
 */
export const WebsiteList: FC<{ sites: Website[]; large?: boolean }> = ({ sites, large }) => {
  const { t } = useTranslation();
  const open = useOpenWebsite();
  const { items, reset, blocking } = useWebsiteMenuItems();
  const [sheet, setSheet] = useState<WebsiteMenuAction | null>(null);
  const opened = sites.find((site) => site.id === open.variables);

  return (
    <>
      <ul className="flex flex-col">
        {sites.map((site) => (
          <li key={site.id} data-testid="website-row" className="flex items-center gap-1">
            <button
              type="button"
              aria-label={t('websites.open', { name: site.name })}
              onClick={() => open.mutate(site.id)}
              className={`hover:bg-surface flex min-w-0 flex-1 items-center gap-4 rounded-xl px-1 text-left ${large ? 'py-3' : 'py-2.5'}`}
            >
              <LetterAvatar name={site.name} logo={site.icon} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-medium">{site.name}</span>
                <span className="text-muted truncate text-xs">
                  {[
                    site.host,
                    site.blockAds ? null : t('websites.adsAllowed'),
                    // Site scripts that run here (`site.scripts` extensions).
                    site.scripts?.length ? site.scripts.join(', ') : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
            </button>
            <OverflowMenu
              label={t('websites.menu', { name: site.name })}
              items={items(site, setSheet)}
            />
          </li>
        ))}
      </ul>
      {open.error && (
        <SourceIssue
          compact
          title={t('websites.openFailed', { name: opened?.name ?? t('websites.title') })}
        >
          {open.error.message}
        </SourceIssue>
      )}
      {(reset.error ?? blocking.error) && (
        <SourceIssue compact title={t('websites.saveFailed')}>
          {(reset.error ?? blocking.error)?.message}
        </SourceIssue>
      )}
      {sheet && <WebsiteMenuSheet {...sheet} onClose={() => setSheet(null)} />}
    </>
  );
};
