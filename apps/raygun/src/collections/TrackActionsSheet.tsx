import type { PlaylistSummary, TrackInput } from '@raygun/bindings';
import { CircleCheck, Heart, ListMinus, ListPlus, LoaderCircle, Plus } from 'lucide-react';
import { useCallback, useState } from 'react';
import type { FC, FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { TrackTagChips } from '../music/TrackTagChips';
import { useTrackMenuItems } from '../music/useTrackMenu';
import { afterLayersClose, useBackLayer } from '../shell/backLayers';
import { HoldToCopy } from '../shell/HoldToCopy';
import { MENU_ROW } from '../shell/menuRow';
import { Popover } from '../shell/Popover';
import { TextField } from '../shell/TextField';
import { useWideScreen } from '../shell/useWideScreen';
import { useSongSaves } from './savedSongs';
import { useTrackActionsStore } from './trackActionsStore';
import {
  useAddToPlaylist,
  useCreatePlaylist,
  usePlaylists,
  useRemovePlaylistItem,
  useSetFavorite,
} from './useCollections';

const ROW_CLASS = `flex w-full items-center gap-3 rounded-lg px-2 text-left text-sm ${MENU_ROW}`;

/**
 * Picks a playlist for `track`, or makes a new one with it. A playlist that holds the song already
 * says so and asks first, like Spotify: Add anyway, or Don't add (M46.48).
 */
const PlaylistPicker: FC<{ track: TrackInput; onDone: () => void }> = ({ track, onDone }) => {
  const { t } = useTranslation();
  const playlists = usePlaylists();
  const saves = useSongSaves(track);
  const add = useAddToPlaylist();
  const create = useCreatePlaylist();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [already, setAlready] = useState<Pick<PlaylistSummary, 'id' | 'name'> | null>(null);

  const addTo = (playlist: Pick<PlaylistSummary, 'id' | 'name'>, duplicates = false) =>
    add.mutate(
      { id: playlist.id, tracks: [track], duplicates },
      {
        // Rust checks too: a song saved meanwhile (another device, another name) still asks.
        onSuccess: (result) =>
          result.added === 0 && result.already > 0 ? setAlready(playlist) : onDone(),
      },
    );
  const pick = (playlist: PlaylistSummary) =>
    saves?.playlistIds.includes(playlist.id) ? setAlready(playlist) : addTo(playlist);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate(name, { onSuccess: (playlist) => addTo(playlist) });
  };

  const error = add.error ?? create.error;
  if (already) {
    return (
      <div
        role="alertdialog"
        aria-labelledby="already-in-playlist"
        className="flex flex-col gap-3 px-2 py-1"
      >
        <p id="already-in-playlist" className="text-sm font-medium">
          {t('collections.alreadyIn', { name: already.name })}
        </p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setAlready(null)}
            className="bg-background rounded-full px-4 py-2 text-sm"
          >
            {t('collections.dontAdd')}
          </button>
          <button
            type="button"
            disabled={add.isPending}
            onClick={() => addTo(already, true)}
            className="bg-primary text-background rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-60"
          >
            {t('collections.addAnyway')}
          </button>
        </div>
        {add.error && (
          <p role="alert" className="text-primary text-sm wrap-anywhere">
            {add.error.message}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-muted px-2 text-xs font-medium tracking-wide uppercase">
        {t('collections.addToPlaylist')}
      </h3>
      {naming ? (
        <form onSubmit={submit} className="flex items-center gap-2 px-2">
          <TextField
            // Tapping "New playlist" asked for this field; focusing it saves a tap.
            autoFocus
            value={name}
            onChange={setName}
            aria-label={t('collections.playlistName')}
            placeholder={t('collections.playlistName')}
            className="bg-background flex-1 rounded-lg pr-0.5 pl-3"
            inputClassName="py-2 text-sm"
          />
          <button
            type="submit"
            disabled={!name.trim() || create.isPending || add.isPending}
            className="bg-primary text-background rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-60"
          >
            {t('collections.create')}
          </button>
        </form>
      ) : (
        <button type="button" onClick={() => setNaming(true)} className={ROW_CLASS}>
          <Plus aria-hidden size={18} className="text-primary" />
          {t('collections.newPlaylist')}
        </button>
      )}
      <ul className="flex max-h-60 flex-col overflow-y-auto">
        {playlists.data?.map((playlist) => {
          const held = saves?.playlistIds.includes(playlist.id) ?? false;
          return (
            <li key={playlist.id}>
              <button
                type="button"
                disabled={add.isPending}
                onClick={() => pick(playlist)}
                className={ROW_CLASS}
              >
                {held ? (
                  <CircleCheck
                    role="img"
                    aria-label={t('collections.savedHere')}
                    size={18}
                    className="text-primary shrink-0"
                  />
                ) : (
                  <ListPlus aria-hidden size={18} className="text-muted shrink-0" />
                )}
                <span className="min-w-0 flex-1 truncate">{playlist.name}</span>
                <span className="text-muted text-xs">
                  {t('library.trackCount', { count: playlist.itemCount })}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {error && (
        <p role="alert" className="text-primary px-2 text-sm wrap-anywhere">
          {error.message}
        </p>
      )}
    </div>
  );
};

/**
 * Favorite, playlist actions for one track. Mounted once; rows open it through the store. On wide
 * windows it pops up beside the button pressed (M46.7); on phones it's a bottom sheet.
 */
export const TrackActionsSheet: FC = () => {
  const track = useTrackActionsStore((state) => state.track);
  const anchor = useTrackActionsStore((state) => state.anchor);
  const close = useTrackActionsStore((state) => state.close);
  const stableClose = useCallback(() => close(), [close]);
  const wide = useWideScreen();
  const popover = anchor !== null && wide && anchor.isConnected;
  // The popover is a back layer of its own; the sheet is one here.
  useBackLayer(track !== null && !popover, stableClose);

  if (!track) {
    return null;
  }
  if (anchor && popover) {
    return (
      <Popover anchor={anchor} label={track.title} onClose={stableClose} width={300}>
        <div className="flex flex-col gap-2 p-1">
          <TrackActions track={track} />
        </div>
      </Popover>
    );
  }
  return (
    <div
      className="motion-fade fixed inset-0 z-[60] flex items-end justify-center bg-black/60 pt-[var(--safe-top)] pr-[var(--safe-right)] pl-[var(--safe-left)] sm:items-center"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="track-actions-title"
        className="bg-surface motion-rise flex max-h-[90dvh] w-full max-w-md flex-col gap-3 rounded-t-2xl px-4 pt-5 sm:rounded-2xl"
      >
        <TrackActions track={track} sheet />
      </div>
    </div>
  );
};

/**
 * The actions themselves: the song's title and artists (each copies when held), then its rows.
 * `sheet` scrolls the rows under the title as one list and adds the bottom sheet's Cancel.
 */
const TrackActions: FC<{ track: TrackInput; sheet?: boolean }> = ({ track, sheet = false }) => {
  const { t } = useTranslation();
  const playlistItemId = useTrackActionsStore((state) => state.playlistItemId);
  const close = useTrackActionsStore((state) => state.close);
  // Under whatever names it was favorited (M46.48).
  const saves = useSongSaves(track);
  const setFavorite = useSetFavorite();
  const remove = useRemovePlaylistItem();
  const isFavorite = saves?.favorite === true;

  const rows = (
    <>
      <button
        type="button"
        // Rust favorites a song once, so a tap before the list loads is safe.
        disabled={setFavorite.isPending}
        onClick={() =>
          setFavorite.mutate({ track, favorite: !isFavorite }, { onSuccess: () => close() })
        }
        className={ROW_CLASS}
      >
        {setFavorite.isPending ? (
          <LoaderCircle aria-hidden size={18} className="animate-spin" />
        ) : (
          <Heart
            aria-hidden
            size={18}
            className="text-primary"
            fill={isFavorite ? 'currentColor' : 'none'}
          />
        )}
        {t(isFavorite ? 'collections.unfavorite' : 'collections.favorite')}
      </button>
      {playlistItemId && (
        <button
          type="button"
          disabled={remove.isPending}
          onClick={() => remove.mutate(playlistItemId, { onSuccess: () => close() })}
          className={ROW_CLASS}
        >
          <ListMinus aria-hidden size={18} className="text-muted" />
          {t('collections.removeFromPlaylist')}
        </button>
      )}
      <PlaylistPicker track={track} onDone={close} />
      <MoreActions track={track} onDone={close} />
      {sheet && (
        <button
          type="button"
          onClick={close}
          className="bg-background min-h-11 self-end rounded-full px-5 py-2 text-sm"
        >
          {t('collections.cancel')}
        </button>
      )}
    </>
  );
  return (
    <>
      <div className="flex shrink-0 flex-col items-start px-2">
        <h2 id="track-actions-title" className="flex max-w-full min-w-0 font-semibold">
          <HoldToCopy text={track.title} />
        </h2>
        <p className="text-muted flex max-w-full min-w-0 items-baseline gap-1 text-sm">
          {track.artist && <HoldToCopy text={track.artist} />}
          {track.album && (
            <span className="min-w-0 truncate">
              {track.artist ? `· ${track.album}` : track.album}
            </span>
          )}
        </p>
        {/* A live station has no song tags. */}
        {track.source?.kind !== 'station' && (
          <TrackTagChips track={track} onOpen={close} className="pt-2" />
        )}
      </div>
      {sheet ? (
        <div
          data-testid="track-actions-rows"
          className="-mx-4 flex min-h-0 touch-pan-y flex-col gap-3 overflow-y-auto overscroll-contain px-4 pb-[calc(1rem+var(--safe-bottom))] [-webkit-overflow-scrolling:touch]"
        >
          {rows}
        </div>
      ) : (
        rows
      )}
    </>
  );
};

/**
 * The rest of a song's menu (M46.36): play next, download, go to the album or artists, edit...,
 * minus what the actions already have above.
 */
const MoreActions: FC<{ track: TrackInput; onDone: () => void }> = ({ track, onDone }) => {
  const { t } = useTranslation();
  const menu = useTrackMenuItems();
  const extras = useTrackActionsStore((state) => state.extras);
  // What the menu opens next to (Go to artists' pictures) sits by the ⋮ pressed.
  const anchor = useTrackActionsStore((state) => state.anchor);
  const box = anchor?.isConnected ? anchor.getBoundingClientRect() : null;
  const at = box
    ? { x: box.left, y: box.bottom }
    : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  // A row that asks first (deleting a download) shows its question; a second tap does it.
  const [asking, setAsking] = useState<number | null>(null);
  const above = new Set([
    t('collections.favorite'),
    t('collections.unfavorite'),
    t('collections.addToPlaylist'),
    t('collections.removeFromPlaylist'),
  ]);
  const items = menu(track, extras, at).filter(
    (item) => item.kind !== 'heading' && !('label' in item && above.has(item.label)),
  );
  return (
    <div
      data-testid="track-more-actions"
      className="-mx-1 flex flex-col border-t border-white/10 pt-1"
    >
      {items.map((item, index) => {
        if (item.kind === 'separator') {
          // A line between groups, never first or doubled.
          return index > 0 && items[index - 1]?.kind !== 'separator' ? (
            <hr key={index} className="my-1 border-white/10" />
          ) : null;
        }
        if (item.kind === 'heading') return null;
        const Icon = item.icon;
        const askingHere = asking === index && Boolean(item.confirm);
        return (
          <button
            key={index}
            type="button"
            disabled={item.disabled}
            onBlur={() => askingHere && setAsking(null)}
            onClick={() => {
              if (item.confirm && !askingHere) {
                setAsking(index);
                return;
              }
              onDone();
              afterLayersClose(item.onSelect);
            }}
            className={`${ROW_CLASS} ${askingHere ? 'text-primary font-semibold' : item.danger ? 'text-red-400' : ''}`}
          >
            {Icon && <Icon aria-hidden size={18} className={askingHere ? '' : 'text-muted'} />}
            <span className="truncate">{askingHere ? item.confirm : item.label}</span>
          </button>
        );
      })}
    </div>
  );
};
