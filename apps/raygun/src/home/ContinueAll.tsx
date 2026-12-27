import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ArrowUpRight, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Artwork } from '../library/Artwork';
import { SourceIssue } from '../shell/SourceIssue';
import { HomeCarousel, HomeSection } from './HomeSection';
import type { Choice, Kind } from './useContinueAll';
export function ContinueAll({ items }: { items: Choice[] }) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<Kind | 'all'>('all');
  const run = useMutation({ mutationFn: (item: Choice) => item.run() });
  const kinds = [...new Set(items.map((item) => item.kind))];
  const filter = kind !== 'all' && kinds.includes(kind) ? kind : 'all';
  const list = items.filter((item) => filter === 'all' || filter === item.kind);
  return (
    <HomeSection id="continueAll" title={t('home.mix.title')} testId="continue-all">
      <div
        className="no-scrollbar mb-1 flex gap-1 overflow-x-auto"
        role="group"
        aria-label={t('home.mix.filter')}
      >
        {(['all', ...kinds] as const).map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={filter === option}
            onClick={() => setKind(option)}
            className="bg-surface aria-pressed:bg-primary aria-pressed:text-background shrink-0 rounded-full px-3 py-1.5 text-xs font-medium"
          >
            {t(`home.mix.${option}`)}
          </button>
        ))}
      </div>
      <HomeCarousel tight>
        {list.map((item) => (
          <li key={item.key} className="w-36 shrink-0 sm:w-40">
            <button
              type="button"
              className="hover:bg-surface flex w-full flex-col gap-1 rounded-xl p-2 text-left"
              aria-label={t('home.mix.resume', { title: item.title })}
              onClick={() => run.mutate(item)}
              disabled={run.isPending}
            >
              <span className="relative block w-full">
                <Artwork url={item.cover} className="w-full rounded-lg" iconSize={36} />
                <span className="bg-background/90 text-foreground absolute right-2 bottom-2 grid size-8 place-items-center rounded-full">
                  {item.kind === 'manga' || item.kind === 'novel' ? (
                    <ArrowUpRight aria-hidden size={17} />
                  ) : (
                    <Play size={14} fill="currentColor" aria-hidden />
                  )}
                </span>
                {item.progress !== undefined && (
                  <span className="absolute inset-x-2 bottom-0 h-1 overflow-hidden rounded-full bg-black/40">
                    <span
                      className="bg-primary block h-full"
                      style={{ width: 100 * item.progress + '%' }}
                    />
                  </span>
                )}
              </span>
              <span className="text-muted mt-1 text-xs">{t(`home.mix.${item.kind}`)}</span>
              <span className="w-full truncate text-sm font-semibold">{item.title}</span>
              {item.detail && (
                <span className="text-muted w-full truncate text-xs">{item.detail}</span>
              )}
            </button>
          </li>
        ))}
      </HomeCarousel>
      {run.error && <SourceIssue compact>{run.error.message}</SourceIssue>}
    </HomeSection>
  );
}
