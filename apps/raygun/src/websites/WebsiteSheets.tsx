import type { Website, WebsiteDataOptions } from '@raygun/bindings';
import { useId, useState } from 'react';
import type { FC, FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Sheet } from '../shell/Sheet';
import { SourceIssue } from '../shell/SourceIssue';
import { SHEET_FIELD, SHEET_INPUT, TextField } from '../shell/TextField';
import { showToast } from '../shell/toastStore';
import type { WebsiteMenuAction } from './useWebsiteMenu';
import { useAddWebsite, useDeleteWebsiteData, useEditWebsite } from './useWebsites';
import { WebsiteBookmarksSheet } from './WebsiteBookmarks';

/** Add a site, or change one: its address and an optional name. */
export const WebsiteSheet: FC<{ site?: Website; onClose: () => void }> = ({ site, onClose }) => {
  const { t } = useTranslation();
  const add = useAddWebsite();
  const edit = useEditWebsite();
  const [url, setUrl] = useState(site?.url ?? '');
  const [name, setName] = useState(site?.name ?? '');
  const saving = add.isPending || edit.isPending;
  const error = add.error ?? edit.error;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (site) {
      edit.mutate({ id: site.id, name: name.trim(), url: url.trim() }, { onSuccess: onClose });
      return;
    }
    add.mutate(
      { name: name.trim() || null, url: url.trim() },
      {
        onSuccess: (added) => {
          // Installed site scripts that run on the new site say so.
          if (added.scripts?.length) {
            showToast(t('websites.scriptsAdded', { names: added.scripts.join(', ') }));
          }
          onClose();
        },
      },
    );
  };

  return (
    <Sheet title={site ? t('websites.edit') : t('websites.add')} onClose={onClose}>
      <form onSubmit={onSubmit} className="flex flex-col gap-3 text-sm">
        <TextField
          type="text"
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          autoFocus
          value={url}
          onChange={setUrl}
          placeholder="example.com"
          aria-label={t('websites.address')}
          className={SHEET_FIELD}
          inputClassName={SHEET_INPUT}
        />
        <TextField
          type="text"
          value={name}
          onChange={setName}
          placeholder={t('websites.namePlaceholder')}
          aria-label={t('websites.name')}
          className={SHEET_FIELD}
          inputClassName={SHEET_INPUT}
        />
        {error && (
          // Rust says what's wrong with the address in plain words.
          <p role="alert" className="text-primary text-xs wrap-anywhere">
            {error.message}
          </p>
        )}
        <button
          type="submit"
          disabled={!url.trim() || saving}
          className="bg-primary text-background flex items-center gap-1.5 self-end rounded-full px-5 py-2.5 font-semibold disabled:opacity-60"
        >
          {site ? t('websites.save') : t('websites.addButton')}
        </button>
      </form>
    </Sheet>
  );
};

export const WebsiteMenuSheet: FC<WebsiteMenuAction & { onClose: () => void }> = ({
  action,
  site,
  onClose,
}) => {
  if (action === 'edit') return <WebsiteSheet site={site} onClose={onClose} />;
  if (action === 'bookmarks') return <WebsiteBookmarksSheet site={site} onClose={onClose} />;
  return <WebsiteDataSheet site={site} removing={action === 'remove'} onClose={onClose} />;
};

/** Removing a site always clears everything. Keeping it requires an explicit choice of data. */
const WebsiteDataSheet: FC<{ site: Website; removing: boolean; onClose: () => void }> = ({
  site,
  removing,
  onClose,
}) => {
  const { t } = useTranslation();
  const prefix = useId();
  const clear = useDeleteWebsiteData();
  const [options, setOptions] = useState<WebsiteDataOptions>({
    browser: false,
    history: false,
    bookmarks: false,
    preferences: false,
  });
  const choice = (key: keyof WebsiteDataOptions, label: string, hint?: string) => (
    <label
      className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-3 py-2 ${options[key] ? 'bg-primary/15' : 'bg-background'}`}
    >
      <input
        type="checkbox"
        aria-label={label}
        aria-describedby={hint ? `${prefix}-${key}` : undefined}
        checked={options[key]}
        onChange={() => {
          clear.reset();
          setOptions({ ...options, [key]: !options[key] });
        }}
        className="accent-primary size-5 shrink-0"
      />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">{label}</span>
        {hint && (
          <span id={`${prefix}-${key}`} className="text-muted text-xs">
            {hint}
          </span>
        )}
      </span>
    </label>
  );
  const confirm = () =>
    clear.mutate(
      removing ? { action: 'remove', id: site.id } : { action: 'clear', id: site.id, options },
      {
        onSuccess: () => {
          if (!removing) showToast(t('websites.siteDataCleared', { name: site.name }));
          onClose();
        },
      },
    );
  return (
    <Sheet
      title={t(removing ? 'websites.removeTitle' : 'websites.clearSiteTitle', { name: site.name })}
      onClose={onClose}
    >
      <div className="flex flex-col gap-3 text-sm">
        <p className="wrap-anywhere">
          {t(removing ? 'websites.removeHint' : 'websites.clearSiteHint', { host: site.host })}{' '}
          <span className="text-muted">{t('websites.downloadsKept')}</span>
        </p>
        {removing ? (
          <p className="text-muted">{t('websites.siteCookiesHint')}</p>
        ) : (
          <fieldset disabled={clear.isPending} className="flex flex-col gap-1.5">
            {choice('browser', t('websites.siteCookies'), t('websites.siteCookiesHint'))}
            {choice('history', t('websites.siteHistory'), t('websites.siteHistoryHint'))}
            {choice('bookmarks', t('websites.bookmarks'))}
            {choice(
              'preferences',
              t('websites.sitePreferences'),
              t('websites.sitePreferencesHint'),
            )}
          </fieldset>
        )}
        {clear.error && (
          <SourceIssue
            compact
            title={t(removing ? 'websites.removeFailed' : 'websites.clearSiteFailed')}
          >
            {clear.error.message}
          </SourceIssue>
        )}
        <div className="bg-surface sticky bottom-0 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={clear.isPending}
            className="hover:bg-background rounded-full px-4 py-2.5 font-medium disabled:opacity-60"
          >
            {t('websites.cancel')}
          </button>
          <button
            type="button"
            disabled={clear.isPending || (!removing && !Object.values(options).some(Boolean))}
            onClick={confirm}
            className="bg-primary text-background rounded-full px-5 py-2.5 font-semibold disabled:opacity-60"
          >
            {clear.isPending
              ? t('websites.clearing')
              : t(removing ? 'websites.removeConfirm' : 'websites.clearSelected')}
          </button>
        </div>
      </div>
    </Sheet>
  );
};
