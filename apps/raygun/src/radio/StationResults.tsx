import type { RadioList } from '@raygun/bindings';
import { LoaderCircle } from 'lucide-react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { useHasProvider } from '../extensions/useExtensions';
import { NoSources } from '../search/NoSources';
import { LoadMore } from '../shell/LoadMore';
import { NeedsSetupNote } from '../shell/NeedsSetupNote';
import { SourceIssue } from '../shell/SourceIssue';
import { StationList } from './StationList';
import { RADIO_KINDS, stationsOf, useStations } from './useRadio';

/**
 * Every radio directory's stations for `list` (and `value`), as rows, more as you go: a calm
 * note when a directory fails, one line when none is installed.
 */
export const StationResults: FC<{ list: RadioList; value?: string; label: string }> = ({
  list,
  value = '',
  label,
}) => {
  const { t } = useTranslation();
  const hasSource = useHasProvider('radio.directory');
  const results = useStations(list, value, hasSource === true);
  const stations = stationsOf(results.data?.pages);
  const failures = results.data?.pages.flatMap((page) => page.failures) ?? [];
  if (hasSource === false) {
    return (
      <>
        <NoSources label={t('radio.noSources')} />
        <NeedsSetupNote kinds={RADIO_KINDS} />
      </>
    );
  }
  return (
    <section aria-label={label} data-testid="station-results" className="flex flex-col gap-2">
      {results.isPending && results.fetchStatus !== 'idle' && (
        <LoaderCircle aria-label={t('search.searching')} className="text-muted animate-spin" />
      )}
      {results.error && (
        <SourceIssue onRetry={() => void results.refetch()}>{results.error.message}</SourceIssue>
      )}
      {failures.slice(0, 1).map((failure) => (
        <SourceIssue key={failure.source} source={failure.source}>
          {failure.error}
        </SourceIssue>
      ))}
      {results.isSuccess && stations.length === 0 && (
        <p className="text-muted text-sm">{t('radio.noStations')}</p>
      )}
      {stations.length > 0 && <StationList stations={stations} label={label} />}
      <LoadMore
        hasNextPage={results.hasNextPage}
        fetching={results.isFetchingNextPage}
        onLoad={() => void results.fetchNextPage()}
      />
      {!results.isPending && <NeedsSetupNote kinds={RADIO_KINDS} />}
    </section>
  );
};
