import { useDownloadDevice } from '../lib/useDownloadDevice';
import { commands } from '@raygun/bindings';
import type { ListeningItem } from '@raygun/bindings';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { BookmarkMinus, CheckCheck, Download, EyeOff, PanelTop, Pin, Play } from 'lucide-react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { ContinuePickBar } from '../home/ContinuePickBar';
import { pickMenuItem, withSelectAll } from '../home/pickActions';
import type { PickAction } from '../home/pickActions';
import { unwrapResult } from '../lib/commandResult';
import { buildMenu } from '../music/mediaMenu';
import { PickTarget } from '../select/PickTarget';
import { usePickList } from '../select/usePickList';
import type { PickState } from '../select/usePickPress';
import { withSelect } from '../select/withSelect';

import { usePlayAudiobook } from '../audiobooks/useAudiobooks';
import { CardMenu } from '../shell/CardMenu';
import { Carousel } from '../shell/Carousel';
import { SourceIssue } from '../shell/SourceIssue';
import { formatLength } from './formatLength';
import { PodcastArt } from './PodcastArt';
import { useContinueListening, usePlayEpisode, usePodcastEvents } from './usePodcasts';
import type { MenuItem } from '../shell/contextMenuStore';
import { MenuButton } from '../shell/MenuButton';

/** Entries shown on Home. */
const SHOWN = 12;

const itemKey = (item: ListeningItem) => `${item.podcastId}:${item.episodeId}`;

const Card: FC<{
  item: ListeningItem;
  pick: PickState;
  menu: (item: ListeningItem, play: () => void) => MenuItem[];
}> = ({ item, pick, menu }) => {
  const { t } = useTranslation();
  const playEpisode = usePlayEpisode();
  const playBook = usePlayAudiobook();
  const book = item.kind === 'audiobook';
  const duration = item.durationMs ?? 0;
  const position = item.positionMs ?? 0;
  const left = duration > 0 ? Math.max(0, duration - position) : 0;
  const play = () =>
    book
      ? playBook.mutate({ id: item.podcastId, chapterId: null })
      : playEpisode.mutate(item.episodeId);
  const error = playEpisode.error ?? playBook.error;
  return (
    <li aria-label={`${item.show}: ${item.title}`} className="relative w-36 shrink-0 sm:w-40">
      <PickTarget
        pick={pick}
        label={t('bulk.pick', { name: `${item.show}: ${item.title}` })}
        testId="listening-pick"
      >
        <Link
          to={book ? '/audiobook' : '/podcast'}
          search={{ id: item.podcastId }}
          data-testid="listening-card"
          className="flex w-full flex-col gap-1.5 text-left"
        >
          <span className="relative overflow-hidden rounded-xl">
            <PodcastArt url={item.artworkUrl} className="w-full" />
            {duration > 0 && (
              <span aria-hidden className="absolute inset-x-0 bottom-0 h-1 bg-black/40">
                <span
                  className="bg-primary block h-full origin-left"
                  style={{ transform: `scaleX(${Math.min(1, position / duration)})` }}
                />
              </span>
            )}
          </span>
          <span className="line-clamp-2 text-sm font-medium">{item.show}</span>
          <span className="text-muted line-clamp-1 text-xs">
            {[
              book && item.chapter && item.chapters
                ? t('audiobooks.chapterOf', { chapter: item.chapter, count: item.chapters })
                : item.title,
              left > 0 ? t('podcasts.left', { time: formatLength(left, t) }) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </Link>
        {!pick.selecting && (
          <span className="pointer-events-none absolute inset-x-0 top-0 grid aspect-square place-items-center">
            <button
              type="button"
              aria-label={t('home.mix.resume', { title: book ? item.show : item.title })}
              onClick={play}
              className="pointer-events-auto grid size-11 place-items-center rounded-full bg-black/55 text-white"
            >
              <Play aria-hidden size={20} fill="currentColor" />
            </button>
          </span>
        )}
      </PickTarget>
      {!pick.selecting && (
        <CardMenu
          label={t('menu.options', { name: `${item.show}: ${item.title}` })}
          items={() => menu(item, play)}
        />
      )}
      {error && <SourceIssue compact>{error.message}</SourceIssue>}
    </li>
  );
};

/**
 * Home's Continue listening (M46.48): podcast episodes and audiobooks started and not finished,
 * the last listened first; nothing when there are none. `menu` puts a ⋯ beside its heading. A
 * card's ⋮ takes it out of the row, its place kept; a hold, its circle or Select picks it.
 */
export const ContinueListening: FC<{ menu?: () => MenuItem[] }> = ({ menu }) => {
  const { t } = useTranslation();
  const device = useDownloadDevice();
  usePodcastEvents();
  const client = useQueryClient();
  const navigate = useNavigate();
  const listening = useContinueListening(SHOWN);
  const items = listening.data ?? [];
  const picks = usePickList(items.map(itemKey));
  if (!items.length) return null;

  const picked = items.filter((item) => picks.has(itemKey(item)));
  const count = picked.length;
  const done = async <T,>(work: Promise<T>) => {
    try {
      return await work;
    } finally {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['podcasts'] }),
        client.invalidateQueries({ queryKey: ['audiobooks'] }),
      ]);
    }
  };
  /** What can be done to these: the picked ones in the bar, one in its own menu. */
  const actionsOf = (chosen: ListeningItem[]) => {
    // A book stands for itself (its chapters); an episode for itself.
    const books = chosen.filter((item) => item.kind === 'audiobook').map((item) => item.podcastId);
    const episodes = chosen
      .filter((item) => item.kind !== 'audiobook')
      .map((item) => item.episodeId);
    const shows = [...new Set(chosen.map((item) => item.podcastId))];
    return {
      remove: {
        label: t('home.continue.remove'),
        icon: EyeOff,
        run: async () => {
          await done(
            unwrapResult(
              commands.continueHide([...books, ...episodes].map((id) => `listening:${id}`)),
            ),
          );
          return t('home.continue.removed', { count: chosen.length });
        },
      },
      markPlayed: {
        label: t('home.continue.markPlayed'),
        icon: CheckCheck,
        run: async () => {
          await done(
            unwrapResult(commands.podcastSetPlayedPicks({ shows: books, episodes }, true)),
          );
          return t('home.continue.markedPlayed', { count: chosen.length });
        },
      },
      download: {
        label: device.remote
          ? t('destination.saveOn', { name: device.name || t('destination.app') })
          : t('library.select.download'),
        icon: Download,
        run: async () => {
          const queued = await done(
            unwrapResult(commands.podcastDownloadPicks({ shows: books, episodes })),
          );
          return queued > 0
            ? t('search.select.queued', { count: queued })
            : t('search.select.nothingQueued');
        },
      },
      pin: {
        label: t('rail.pin'),
        icon: Pin,
        run: async () => {
          await done(unwrapResult(commands.podcastPinMany(shows, true)));
          return t('home.continue.pinned', { count: shows.length });
        },
      },
      removeFromLibrary: {
        label: t('menu.removeFromLibrary'),
        icon: BookmarkMinus,
        confirm: t('home.continue.removeShowsAsk', { count: shows.length }),
        run: async () => {
          await done(unwrapResult(commands.podcastSetSubscribedMany(shows, false)));
          return t('home.continue.removedFromLibrary', { count: shows.length });
        },
      },
    } satisfies Record<string, PickAction>;
  };
  const shared = actionsOf(picked);
  const cardMenu = (item: ListeningItem, play: () => void): MenuItem[] => {
    const own = actionsOf([item]);
    const book = item.kind === 'audiobook';
    return withSelect(
      buildMenu({
        heading: { label: item.show, subtitle: item.title, artworkUrl: item.artworkUrl },
        play: [
          { label: t('podcasts.menu.resume'), icon: Play, onSelect: play },
          {
            label: t('menu.openPage'),
            icon: PanelTop,
            onSelect: () =>
              void navigate({
                to: book ? '/audiobook' : '/podcast',
                search: { id: item.podcastId },
              }),
          },
        ],
        save: [pickMenuItem(own.markPlayed)],
        keep: [device.available && pickMenuItem(own.download), pickMenuItem(own.pin)],
        remove: [pickMenuItem(own.removeFromLibrary), pickMenuItem(own.remove)],
      }),
      t,
      () => picks.toggle(itemKey(item)),
    );
  };
  return (
    <section
      aria-labelledby="continue-listening"
      data-testid="continue-listening"
      className="flex flex-col gap-2"
    >
      <div className="flex min-h-9 items-center gap-3">
        <h2 id="continue-listening" className="text-lg font-semibold">
          {t('podcasts.continueListening')}
        </h2>
        {menu && (
          <MenuButton
            horizontal
            label={t('menu.more', { name: t('podcasts.continueListening') })}
            items={() => withSelectAll(menu(), t, count === items.length ? null : picks.selectAll)}
            className="text-muted hover:text-foreground hover:bg-surface ml-auto grid size-8 place-items-center rounded-full"
          />
        )}
      </div>
      <Carousel className="-mx-4 gap-3 px-4 lg:mx-0 lg:px-0">
        {items.map((item) => (
          <Card key={itemKey(item)} item={item} pick={picks.state(itemKey(item))} menu={cardMenu} />
        ))}
      </Carousel>
      {picks.selecting && (
        <ContinuePickBar
          label={t('home.continue.actions', { name: t('podcasts.continueListening') })}
          count={count}
          allPicked={count === items.length}
          onSelectAll={picks.selectAll}
          onClose={picks.clear}
          actions={[
            shared.remove,
            shared.markPlayed,
            ...(device.available ? [shared.download] : []),
            shared.pin,
            shared.removeFromLibrary,
          ]}
        />
      )}
    </section>
  );
};
