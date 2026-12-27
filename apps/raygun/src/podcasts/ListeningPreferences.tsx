import { commands } from '@raygun/bindings';
import type { SpokenOptions } from '@raygun/bindings';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { unwrapResult } from '../lib/commandResult';
import { useDownloadDevice } from '../lib/useDownloadDevice';
import { Sheet } from '../shell/Sheet';
import { SourceIssue } from '../shell/SourceIssue';
import { SpokenBookmarks } from './SpokenBookmarks';

const field = 'bg-background w-20 rounded-lg px-2 py-1.5 text-end tabular-nums';
type Props = { id: string; followed?: boolean };

function PreferencesForm({ id, followed, close }: Props & { close: () => void }) {
  const { t } = useTranslation();
  const device = useDownloadDevice();
  const client = useQueryClient();
  const prefs = useQuery({
    queryKey: ['spokenOptions', device.deviceId, id],
    queryFn: () => unwrapResult(commands.spokenOptions(id)),
  });
  const save = useMutation({
    mutationFn: (value: SpokenOptions) => unwrapResult(commands.spokenSetOptions(id, value)),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['spokenOptions'] });
      close();
    },
  });
  const value = prefs.data;
  if (prefs.error) return <SourceIssue>{prefs.error.message}</SourceIssue>;
  if (!value) return <div role="status" className="bg-background h-36 animate-pulse rounded-xl" />;
  return (
    <form
      key={JSON.stringify([device.deviceId, id])}
      className="flex flex-col gap-3 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        save.mutate({
          introSeconds: Number(data.get('introSeconds')),
          outroSeconds: Number(data.get('outroSeconds')),
          rewindSeconds: Number(data.get('rewindSeconds')),
          defaultSpeed: Number(data.get('speed')) || null,
          autoDownload: data.has('auto'),
          keepDownloads: Number(data.get('keep')) || value.keepDownloads,
        });
      }}
    >
      {(
        [
          ['rewindSeconds', 'rewind', 120],
          ['introSeconds', 'intro', 600],
          ['outroSeconds', 'outro', 600],
        ] as const
      ).map(([key, label, max]) => (
        <label className="flex items-center justify-between gap-2" key={key}>
          {t(`spoken.${label}`)}
          <input
            className={field}
            name={key}
            type="number"
            inputMode="numeric"
            min={0}
            max={max}
            required
            defaultValue={value[key]}
          />
        </label>
      ))}
      <label className="flex flex-col gap-1.5">
        {t('spoken.speed')}
        <select
          className="bg-background rounded-lg p-2"
          name="speed"
          defaultValue={value.defaultSpeed ?? ''}
        >
          <option value="">{t('spoken.inherit')}</option>
          {[0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2].map((rate) => (
            <option key={rate} value={rate}>
              {rate}×
            </option>
          ))}
        </select>
        <span className="text-muted text-xs">{t('spoken.speedHint')}</span>
      </label>
      {device.available &&
        followed !== undefined &&
        (followed ? (
          <>
            <label className="flex items-center gap-2 font-medium">
              <input
                type="checkbox"
                name="auto"
                defaultChecked={value.autoDownload}
                className="accent-primary size-4 shrink-0"
              />
              {device.name ? t('spoken.autoOn', { device: device.name }) : t('spoken.auto')}
            </label>
            <label className="flex items-center justify-between gap-2">
              {t('spoken.keep')}
              <input
                className={field}
                name="keep"
                type="number"
                inputMode="numeric"
                min={1}
                max={30}
                required
                defaultValue={value.keepDownloads}
              />
            </label>
            <p className="text-muted text-xs">{t('spoken.retention')}</p>
          </>
        ) : (
          <p className="text-muted text-xs">{t('spoken.follow')}</p>
        ))}
      {save.error && <SourceIssue compact>{save.error.message}</SourceIssue>}
      <button
        type="submit"
        disabled={save.isPending}
        className="bg-primary text-background rounded-full py-2 font-semibold disabled:opacity-60"
      >
        {t('spoken.save')}
      </button>
    </form>
  );
}

export function ListeningPreferences(props: Props) {
  const { t } = useTranslation();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={t('spoken.settings')}
        onClick={(event) => setAnchor(event.currentTarget)}
        className="bg-surface flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm"
      >
        <SlidersHorizontal size={16} aria-hidden />
        {t('spoken.options')}
      </button>
      {anchor && (
        <Sheet title={t('spoken.settings')} anchor={anchor} popoverWidth={360} onClose={close}>
          <PreferencesForm {...props} close={close} />
          <SpokenBookmarks id={props.id} />
        </Sheet>
      )}
    </>
  );
}
