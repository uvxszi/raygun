import type { Website } from '@raygun/bindings';
import { Trash2 } from 'lucide-react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { LetterAvatar } from '../shell/LetterAvatar';
import { Sheet } from '../shell/Sheet';
import { SourceIssue } from '../shell/SourceIssue';
import {
  useOpenWebsiteBookmark,
  useRemoveWebsiteBookmark,
  useWebsiteBookmarks,
} from './useWebsites';

/**
 * A site's bookmarks (M46.59), added in the built-in browser: a tap opens the site there, the bin
 * removes one.
 */
export const WebsiteBookmarksSheet: FC<{ site: Website; onClose: () => void }> = ({
  site,
  onClose,
}) => {
  const { t } = useTranslation();
  const bookmarks = useWebsiteBookmarks(site.id);
  const open = useOpenWebsiteBookmark();
  const remove = useRemoveWebsiteBookmark();
  const list = bookmarks.data ?? [];
  const error = bookmarks.error ?? open.error ?? remove.error;

  return (
    <Sheet title={t('websites.bookmarksTitle', { name: site.name })} onClose={onClose}>
      <div className="flex flex-col gap-2 text-sm">
        {bookmarks.isSuccess && list.length === 0 && (
          <p className="text-muted">{t('websites.bookmarksEmpty')}</p>
        )}
        <ul className="flex flex-col">
          {list.map((bookmark) => (
            <li key={bookmark.url} className="flex items-center gap-1">
              <button
                type="button"
                aria-label={t('websites.bookmarkOpen', { name: bookmark.title })}
                onClick={() =>
                  open.mutate({ id: site.id, url: bookmark.url }, { onSuccess: onClose })
                }
                className="hover:bg-background flex min-w-0 flex-1 items-center gap-3 rounded-xl px-1 py-2 text-left"
              >
                <LetterAvatar name={bookmark.title} logo={site.icon} />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-medium">{bookmark.title}</span>
                  <span className="text-muted truncate text-xs">
                    {bookmark.url.replace(/^https?:\/\//, '')}
                  </span>
                </span>
              </button>
              <button
                type="button"
                aria-label={t('websites.bookmarkRemove', { name: bookmark.title })}
                disabled={remove.isPending}
                onClick={() => remove.mutate({ id: site.id, url: bookmark.url })}
                className="hover:bg-background text-muted grid size-10 shrink-0 place-items-center rounded-full"
              >
                <Trash2 size={18} />
              </button>
            </li>
          ))}
        </ul>
        {error && (
          <SourceIssue compact title={t('websites.bookmarksFailed')}>
            {error.message}
          </SourceIssue>
        )}
      </div>
    </Sheet>
  );
};
