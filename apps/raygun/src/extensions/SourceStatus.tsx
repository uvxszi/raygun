import { commands } from '@raygun/bindings';
import type { ExtensionInfo, SourceCallStats } from '@raygun/bindings';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { unwrapResult } from '../lib/commandResult';
import { usePlatform } from '../lib/usePlatform';
import { SourceIssue } from '../shell/SourceIssue';
import { relayAddress } from '../web/extensions/relay';
import { webSupport } from './webSupport';
import { useRemoteState } from '../web/remoteState';

type SourceProps = { id: string; provides?: string[]; detail?: boolean; relayed?: boolean };

export function SourceBadge({ id, provides, detail, relayed }: SourceProps) {
  const { t } = useTranslation();
  const platform = usePlatform();
  const remote = useRemoteState();
  if (!platform || (platform !== 'web' && !detail)) return null;
  const label =
    platform !== 'web'
      ? t('sourceStatus.native')
      : remote.connected
        ? t('sourceStatus.linked', { name: remote.device || t('sourceStatus.device') })
        : t(`sourceStatus.${webSupport(id, provides, !!relayAddress(), relayed)}`);
  return (
    <span className="bg-background text-muted max-w-full truncate rounded px-1.5 py-0.5 text-xs font-medium">
      {label}
    </span>
  );
}

function ProviderActivity({ stat, name }: { stat: SourceCallStats; name: string }) {
  const { t } = useTranslation();
  const time = (at: number | null) =>
    at === null ? t('sourceStatus.none') : new Date(at).toLocaleString();
  const fields = [
    [t('sourceStatus.lastResponse'), t('sourceStatus.elapsed', { ms: stat.responseMs })],
    [
      t('sourceStatus.failed'),
      t('sourceStatus.ratio', { failed: stat.failures, count: stat.calls }),
    ],
    [t('sourceStatus.lastSuccess'), time(stat.lastSuccessAt)],
    [t('sourceStatus.lastFailure'), time(stat.lastFailureAt)],
  ];
  return (
    <div className="border-muted/20 border-t pt-2">
      <h3 className="font-medium wrap-anywhere">{name}</h3>
      <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {stat.failureKind && (
        <p className="text-muted mt-1 text-xs">
          {t(`issue.kind.${stat.failureKind}`, {
            source: name,
            defaultValue: t('sourceStatus.other'),
          })}
        </p>
      )}
    </div>
  );
}

/** Only timing and aggregate outcomes from this run. Refreshing never calls the source. */
export function SourceActivity({ info }: { info: ExtensionInfo }) {
  const { t } = useTranslation();
  const remote = useRemoteState();
  const stats = useQuery({
    queryKey: ['sourceDiagnostics', remote.connected ? remote.deviceId : null, info.id],
    queryFn: () => unwrapResult(commands.extensionDiagnostics(info.id)),
    staleTime: 0,
    retry: false,
  });
  return (
    <section
      aria-labelledby="source-activity"
      className="bg-surface flex flex-col gap-2 rounded-xl px-4 py-3 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="source-activity" className="font-semibold">
          {t('sourceStatus.title')}
        </h2>
        <SourceBadge
          id={info.id}
          provides={info.provides}
          detail
          relayed={stats.data?.some((stat) => stat.viaRelay)}
        />
        <button
          type="button"
          aria-label={t('sourceStatus.refresh')}
          disabled={stats.isFetching}
          onClick={() => void stats.refetch()}
          className="hover:bg-background ml-auto grid size-9 place-items-center rounded-full"
        >
          <RefreshCw aria-hidden size={16} className={stats.isFetching ? 'animate-spin' : ''} />
        </button>
      </div>
      {stats.error && <SourceIssue compact>{stats.error.message}</SourceIssue>}
      {stats.data && (
        <p className="text-muted text-xs">
          {t(stats.data.length ? 'sourceStatus.session' : 'sourceStatus.empty')}
        </p>
      )}
      {stats.data?.map((stat) => (
        <ProviderActivity
          key={stat.providerId}
          stat={stat}
          name={
            info.providers.find((provider) => provider.id === stat.providerId)?.name ??
            stat.providerId
          }
        />
      ))}
    </section>
  );
}
