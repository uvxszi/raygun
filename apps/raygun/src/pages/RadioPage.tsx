import type { RadioFacet, RadioFacetKind, RadioList } from '@raygun/bindings';
import { Link, useSearch } from '@tanstack/react-router';
import { LoaderCircle, Search } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { useHasProvider } from '../extensions/useExtensions';
import { StationResults } from '../radio/StationResults';
import { RADIO_TABS } from '../radio/radioTabs';
import type { RadioSearch, RadioTab } from '../radio/radioTabs';
import { RADIO_KINDS, useRadioFacets } from '../radio/useRadio';
import { NoSources } from '../search/NoSources';
import { searchLink } from '../search/searchTypes';
import { ListSearchField } from '../shell/ListSearchField';
import { NeedsSetupNote } from '../shell/NeedsSetupNote';
import { SourceIssue } from '../shell/SourceIssue';
import { Tabs } from '../shell/Tabs';
import { TopBarAction } from '../shell/TopBar';
import { VirtualRows } from '../shell/VirtualRows';
import { PageHeader } from './PageHeader';

const LISTS: Partial<Record<RadioTab, RadioList>> = {
  top: 'votes',
  popular: 'clicks',
  trending: 'trending',
};

const FACETS: Partial<Record<RadioTab, { kind: RadioFacetKind; list: RadioList }>> = {
  countries: { kind: 'country', list: 'country' },
  languages: { kind: 'language', list: 'language' },
  tags: { kind: 'tag', list: 'tag' },
};

/** "🇩🇪" for "DE": a country's flag from its two letters. */
const flagOf = (code: string) =>
  /^[A-Z]{2}$/.test(code)
    ? String.fromCodePoint(...[...code].map((letter) => 0x1f1e6 + letter.charCodeAt(0) - 65))
    : '';

/** Countries, languages or tags with how many stations each has; a name field narrows them. */
const FacetList: FC<{ tab: RadioTab; kind: RadioFacetKind }> = ({ tab, kind }) => {
  const { t } = useTranslation();
  const facets = useRadioFacets(kind);
  const [filter, setFilter] = useState('');
  const wanted = useDeferredValue(filter.trim().toLowerCase());
  const shown = (facets.data ?? []).filter(
    (facet) => !wanted || facet.name.toLowerCase().includes(wanted),
  );
  const label = t(`radio.tabs.${tab}`);
  return (
    <div className="flex flex-col gap-3">
      <ListSearchField value={filter} onChange={setFilter} label={t(`radio.find.${kind}`)} />
      {facets.isPending && (
        <LoaderCircle aria-label={t('search.searching')} className="text-muted animate-spin" />
      )}
      {facets.error && (
        <SourceIssue onRetry={() => void facets.refetch()}>{facets.error.message}</SourceIssue>
      )}
      {facets.isSuccess && shown.length === 0 && (
        <p className="text-muted text-sm">{t('radio.noneNamed')}</p>
      )}
      <VirtualRows
        items={shown}
        keyOf={(facet: RadioFacet) => facet.id}
        rowRem={3}
        aria-label={label}
        data-testid="radio-facets"
        className="flex flex-col"
        renderRow={(facet, _index, row) => (
          <li {...row}>
            <Link
              to="/radio"
              search={{ tab, value: facet.id, name: facet.name }}
              className="hover:bg-surface flex items-center gap-3 rounded-lg px-3 py-2.5"
            >
              {kind === 'country' && (
                <span aria-hidden className="w-6 text-lg">
                  {flagOf(facet.id)}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{facet.name}</span>
              <span className="text-muted shrink-0 text-xs tabular-nums">
                {t('radio.stationCount', { count: facet.stations })}
              </span>
            </Link>
          </li>
        )}
      />
    </div>
  );
};

/**
 * Radio: the most voted for, most listened to and trending stations of every radio directory,
 * and stations by country, language or tag. A tapped station plays with the list it's in.
 */
export const RadioPage: FC = () => {
  const { t } = useTranslation();
  const search: RadioSearch = useSearch({ from: '/radio' });
  const tab = search.tab ?? 'top';
  const hasSource = useHasProvider('radio.directory');
  const list = LISTS[tab];
  const facet = FACETS[tab];
  const value = search.value?.trim() ?? '';
  const title = facet && value ? (search.name ?? value) : t('radio.title');
  return (
    <section data-testid="radio-page" className="flex flex-col gap-4">
      <PageHeader
        back
        fallback="/browse"
        title={title}
        subtitle={facet && value ? t(`radio.tabs.${tab}`) : null}
        actions={
          <TopBarAction
            label={t('radio.search')}
            icon={Search}
            {...searchLink('music', 'stations')}
          />
        }
      />
      {!(facet && value) && (
        <Tabs
          label={t('radio.title')}
          active={tab}
          items={RADIO_TABS.map((id) => ({
            id,
            label: t(`radio.tabs.${id}`),
            to: '/radio',
            search: id === 'top' ? {} : { tab: id },
            testId: `radio-tab-${id}`,
          }))}
        />
      )}
      {hasSource === false ? (
        <>
          <NoSources label={t('radio.noSources')} />
          <NeedsSetupNote kinds={RADIO_KINDS} />
        </>
      ) : list ? (
        <StationResults list={list} label={t(`radio.tabs.${tab}`)} />
      ) : facet && value ? (
        <StationResults list={facet.list} value={value} label={title} />
      ) : facet ? (
        <FacetList tab={tab} kind={facet.kind} />
      ) : null}
    </section>
  );
};
