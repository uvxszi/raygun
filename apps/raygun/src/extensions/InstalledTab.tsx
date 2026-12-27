import { Link } from '@tanstack/react-router';
import { useExtensionMenuItems } from './extensionMenu';
import { ChevronRight } from 'lucide-react';
import { useDeferredValue, useMemo, useState } from 'react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { useSettings } from '../settings/useSettings';
import { SourceBadge } from './SourceStatus';
import { AdultMark } from '../shell/AdultMark';
import { LetterAvatar } from '../shell/LetterAvatar';
import { ListSearchField } from '../shell/ListSearchField';
import { matchesSearch } from '../shell/useListSearch';
import { useContentRating } from './contentRating';
import { RatingHint } from './RatingHint';
import { KindChips } from './BrowseTab';
import { EXTENSION_KINDS, kindsOf } from './catalogFilters';
import type { ExtensionKind } from './catalogFilters';
import { NotForRaygunNote, RemoveUnused } from './NotForRaygun';
import { useExtensions, useUninstallExtension } from './useExtensions';
import { SourceIssue } from '../shell/SourceIssue';
import { OnOffSwitch } from '../shell/OnOffSwitch';
import { BulkSwitchBar, SelectButton, SelectCheck } from '../shell/BulkSwitch';
import { useBulkSelection } from '../shell/useBulkSelection';
import { useSourceSwitches } from '../search/useSourceSwitch';
import { MenuButton } from '../shell/MenuButton';
import { VirtualRows } from '../shell/VirtualRows';
import { originLabel } from './originLabel';

/** Installed extensions before the list gets a search field. */
const SEARCHABLE_FROM = 8;

export const InstalledTab: FC = () => {
  const { t } = useTranslation();
  const extensions = useExtensions();
  const showNsfw = useSettings().data?.showNsfw ?? false;
  const rating = useContentRating();
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<ExtensionKind | null>(null);
  const menu = useExtensionMenuItems();
  const uninstall = useUninstallExtension();
  const error = extensions.error;
  const all = useMemo(() => extensions.data ?? [], [extensions.data]);
  const kinds = useMemo(() => {
    const present = new Set(all.flatMap((extension) => kindsOf(extension)));
    return EXTENSION_KINDS.filter((option) => present.has(option));
  }, [all]);
  // The list follows typing once there's a moment to spare.
  const shownQuery = useDeferredValue(query);
  const shown = useMemo(
    () =>
      all.filter(
        (extension) =>
          (!kind || kindsOf(extension).includes(kind)) &&
          matchesSearch(shownQuery, [extension.name, extension.description]),
      ),
    [all, kind, shownQuery],
  );
  const shownIds = useMemo(() => shown.map((extension) => extension.id), [shown]);
  // An extension's id in `disabledSources` turns off every source it has.
  const switches = useSourceSwitches();
  const selection = useBulkSelection(shownIds);

  return (
    <div data-testid="installed-tab" className="flex flex-col gap-3">
      {error && (
        <SourceIssue>{t('common.coreUnavailable', { message: error.message })}</SourceIssue>
      )}
      {uninstall.error && <SourceIssue compact>{uninstall.error.message}</SourceIssue>}
      {extensions.data?.length === 0 && (
        <p className="text-muted text-sm">{t('extensions.noneInstalled')}</p>
      )}
      {all.length >= SEARCHABLE_FROM && (
        <ListSearchField
          value={query}
          onChange={setQuery}
          label={t('extensions.searchInstalled')}
          className="w-full"
        />
      )}
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <KindChips kinds={kinds} kind={kind} onChange={setKind} beforeButton={shown.length > 0} />
        </div>
        {shown.length > 0 && <SelectButton selection={selection} />}
      </div>
      <BulkSwitchBar selection={selection} busy={switches.busy} onSwitch={switches.setMany} />
      {all.length > 0 && shown.length === 0 && (
        <p className="text-muted text-sm">{t('extensions.noMatches')}</p>
      )}
      <VirtualRows
        items={shown}
        keyOf={(extension) => `${extension.origin}-${extension.id}`}
        rowRem={4}
        className="flex flex-col"
        renderRow={(extension, _index, row) => (
          <li {...row} className="flex items-center gap-1">
            <SelectCheck selection={selection} id={extension.id} name={extension.name} />
            <Link
              to="/extensions/detail"
              search={{ id: extension.id }}
              data-testid="extension-row"
              className={`hover:bg-surface flex min-w-0 flex-1 items-center gap-4 rounded-xl px-1 py-2.5 ${switches.isEnabled(extension.id) ? '' : 'opacity-50'}`}
            >
              <LetterAvatar name={extension.name} logo={extension.icon} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium">{extension.name}</span>
                  <span className="text-muted text-xs">{extension.version}</span>
                  <SourceBadge id={extension.id} provides={extension.provides} />
                  <span className="bg-surface text-muted rounded px-1.5 text-3xs font-semibold tracking-wide uppercase">
                    {originLabel(extension, t)}
                  </span>
                  {extension.adult && <AdultMark />}
                  <RatingHint mark={rating.markOf('extensions', extension.id)} />
                </span>
                {extension.adult && !showNsfw && (
                  <span className="text-muted text-xs">{t('extensions.nsfwHidden')}</span>
                )}
                {extension.notForRaygun ? (
                  <NotForRaygunNote reason={extension.notForRaygun} className="line-clamp-2" />
                ) : !switches.isEnabled(extension.id) ? (
                  <span className="text-muted truncate text-xs">
                    {t('sources.disabledNote', {
                      detail: extension.description ?? extension.version,
                    })}
                  </span>
                ) : extension.status === 'failed' ? (
                  // What went wrong is on its page, under More info.
                  <span className="text-muted truncate text-xs">{t('extensions.notLoaded')}</span>
                ) : (
                  extension.description && (
                    <span className="text-muted truncate text-xs">{extension.description}</span>
                  )
                )}
              </span>
              <ChevronRight aria-hidden size={18} className="text-muted shrink-0" />
            </Link>
            <MenuButton
              label={t('menu.options', { name: extension.name })}
              items={() => menu(extension)}
            />
            {/* Turning one that does nothing on or off means nothing: it's removed instead. */}
            {extension.notForRaygun && extension.origin === 'installed' ? (
              <RemoveUnused
                name={extension.name}
                busy={uninstall.isPending && uninstall.variables === extension.id}
                onRemove={() => uninstall.mutate(extension.id)}
              />
            ) : (
              <OnOffSwitch
                checked={switches.isEnabled(extension.id)}
                label={t('sources.switch', { name: extension.name })}
                disabled={switches.busy}
                onChange={(on) => switches.setMany([extension.id], on)}
              />
            )}
          </li>
        )}
      />
    </div>
  );
};
