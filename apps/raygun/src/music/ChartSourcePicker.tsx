import type { MusicChart } from '@raygun/bindings';
import { useTranslation } from 'react-i18next';
import { Sheet } from '../shell/Sheet';
import { chartKey } from './useDiscovery';

export function SourcePicker({
  charts,
  asked,
  include,
  close,
}: {
  charts: MusicChart[];
  asked: MusicChart[];
  include: (id: string, on: boolean) => void;
  close: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Sheet title={t('discover.chooseSources')} onClose={close}>
      <p className="text-muted mb-2 text-sm">{t('discover.chooseHint')}</p>
      {charts.map((chart) => {
        const checked = asked.includes(chart);
        return (
          <label
            key={chartKey(chart)}
            className="hover:bg-background flex cursor-pointer items-center gap-3 rounded-xl p-2 text-sm"
          >
            <input
              type="checkbox"
              className="accent-primary size-4 shrink-0"
              checked={checked}
              disabled={checked && asked.length === 1}
              onChange={(e) => include(chart.provider.id, e.target.checked)}
            />
            <span>
              {chart.provider.name}
              <span className="text-muted block text-xs">{chart.name}</span>
            </span>
          </label>
        );
      })}
      <button
        type="button"
        onClick={close}
        className="bg-primary text-background mt-3 w-full rounded-full py-2 font-semibold"
      >
        {t('discover.done')}
      </button>
    </Sheet>
  );
}
