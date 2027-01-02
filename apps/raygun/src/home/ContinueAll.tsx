import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowUpRight, EyeOff, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Artwork } from '../library/Artwork';
import { CARD_MENU_BESIDE } from '../manga/CardPlayButton';
import { PickTarget } from '../select/PickTarget';
import { usePickList } from '../select/usePickList';
import { withSelect } from '../select/withSelect';
import { CardMenu } from '../shell/CardMenu';
import { SourceIssue } from '../shell/SourceIssue';
import { ContinuePickBar } from './ContinuePickBar';
import { HomeCarousel, HomeSection } from './HomeSection';
import { pickMenuItem, withSelectAll } from './pickActions';
import type { PickAction } from './pickActions';
import { useRemoveChoices } from './useContinueAll';
import type { Choice, Kind } from './useContinueAll';

const cardClass = 'flex w-full flex-col gap-1 rounded-xl p-2 text-left';

function CardBody({ item }: { item: Choice }) {
  const { t } = useTranslation();
  return (
    <>
      <span className="relative block w-full">
        <Artwork url={item.cover} className="w-full rounded-lg" iconSize={36} />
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
      {item.detail && <span className="text-muted w-full truncate text-xs">{item.detail}</span>}
    </>
  );
}

export function ContinueAll({ items }: { items: Choice[] }) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<Kind | 'all'>('all');
  const run = useMutation({ mutationFn: (action: () => Promise<unknown>) => action() });
  const kinds = [...new Set(items.map((item) => item.kind))];
  const filter = kind !== 'all' && kinds.includes(kind) ? kind : 'all';
  const list = items.filter((item) => filter === 'all' || filter === item.kind);
  const picks = usePickList(list.map((item) => item.key));
  // Keep earlier picks when changing format. Select all adds just the currently shown items.
  const picked = items.filter((item) => picks.has(item.key));
  const allPicked = list.every((item) => picks.has(item.key));
  const { selecting, clear } = picks;
  // Progress can update in the background and take the last selected item off Home.
  useEffect(() => {
    if (selecting && picked.length === 0) clear();
  }, [selecting, picked.length, clear]);
  const remove = useRemoveChoices();
  const removal = (chosen: Choice[]): PickAction => ({
    label: t('home.continue.remove'),
    icon: EyeOff,
    run: async () => {
      await remove(chosen);
      return t('home.continue.removed', { count: chosen.length });
    },
  });

  return (
    <HomeSection
      id="continueAll"
      title={t('home.mix.title')}
      testId="continue-all"
      menu={(lines) => withSelectAll(lines, t, allPicked ? null : picks.selectAll)}
    >
      <div
        className="no-scrollbar mb-1 flex gap-1.5 overflow-x-auto overscroll-x-contain"
        role="group"
        aria-label={t('home.mix.filter')}
      >
        {(['all', ...kinds] as const).map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={filter === option}
            onClick={() => setKind(option)}
            className="bg-surface aria-pressed:bg-primary aria-pressed:text-background shrink-0 rounded-full px-3 py-1.5 text-xs font-medium pointer-coarse:min-h-11 pointer-coarse:text-sm"
          >
            {t(`home.mix.${option}`)}
          </button>
        ))}
      </div>
      <HomeCarousel tight>
        {list.map((item) => {
          const { page } = item;
          return (
            <li key={item.key} className="w-[clamp(7.5rem,45%,9rem)] shrink-0 sm:w-40">
              <PickTarget
                pick={picks.state(item.key)}
                label={t('bulk.pick', { name: item.title })}
                testId="continue-all-card"
                className="ring-inset not-data-selected:hover:bg-surface"
                circleClassName="absolute top-3.5 left-3.5"
              >
                {typeof page === 'function' ? (
                  <button
                    type="button"
                    data-pick-main=""
                    className={cardClass}
                    aria-label={item.title}
                    onClick={() => run.mutate(page)}
                    disabled={run.isPending}
                  >
                    <CardBody item={item} />
                  </button>
                ) : (
                  <Link
                    to={page.to}
                    search={page.search as never}
                    className={cardClass}
                    aria-label={item.title}
                  >
                    <CardBody item={item} />
                  </Link>
                )}
                {!selecting && (
                  <>
                    <span className="pointer-events-none absolute inset-x-2 top-2 aspect-square">
                      <button
                        type="button"
                        aria-label={t('home.mix.resume', { title: item.title })}
                        onClick={() => run.mutate(item.resume)}
                        disabled={run.isPending}
                        className="bg-background/90 text-foreground pointer-events-auto absolute right-2 bottom-2 grid size-11 place-items-center rounded-full shadow-md disabled:opacity-50"
                      >
                        {item.kind === 'manga' || item.kind === 'novel' ? (
                          <ArrowUpRight aria-hidden size={20} />
                        ) : (
                          <Play size={17} fill="currentColor" aria-hidden />
                        )}
                      </button>
                    </span>
                    <CardMenu
                      className={CARD_MENU_BESIDE}
                      label={t('menu.options', { name: item.title })}
                      items={() =>
                        withSelect([pickMenuItem(removal([item]))], t, () => picks.toggle(item.key))
                      }
                    />
                  </>
                )}
              </PickTarget>
            </li>
          );
        })}
      </HomeCarousel>
      {/* Keep the held thumbnail in place so the release can't land on a toolbar action. */}
      {selecting && (
        <ContinuePickBar
          label={t('home.continue.actions', { name: t('home.mix.title') })}
          count={picked.length}
          allPicked={allPicked}
          onSelectAll={picks.selectAll}
          onClose={clear}
          actions={[removal(picked)]}
        />
      )}
      {run.error && <SourceIssue compact>{run.error.message}</SourceIssue>}
    </HomeSection>
  );
}
