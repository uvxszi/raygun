import { commands } from '@raygun/bindings';
import type { TrackInput } from '@raygun/bindings';
import type { QueryClient } from '@tanstack/react-query';
import {
  Disc3,
  Download,
  Globe,
  Heart,
  HeartOff,
  ImageDown,
  Link2,
  ListEnd,
  ListMinus,
  ListPlus,
  ListStart,
  Pencil,
  Play,
  Scissors,
  Search,
  SearchCheck,
  Trash2,
} from 'lucide-react';
import type { TFunction } from 'i18next';

import { useTrackActionsStore } from '../collections/trackActionsStore';
import { COLLECTIONS } from '../collections/useCollections';
import { asStation } from '../radio/stations';
import { playStations } from '../radio/useRadio';
import { unwrapResult } from '../lib/commandResult';
import type { MenuItem } from '../shell/contextMenuStore';
import { useSongEditStore } from '../sound/songEditStore';
import { creditedArtists } from './artists';
import { coverTitle, useCoverSheetStore } from './coverSheetStore';
import { goToArtistsItem } from './goToArtists';
import { hideArtistItem, notInterestedItem, songTarget } from './hidden';
import type { HiddenFilter, HideActions } from './hidden';
import { buildMenu, copyText } from './mediaMenu';
import { useSourcePickerStore } from './sourcePickerStore';

/** A spot at the pointer for popovers opened from the menu (they need something to sit by). */
export const pointAnchor = (x: number, y: number) => {
  let spot = document.getElementById('raygun-menu-anchor');
  if (!spot) {
    spot = document.createElement('div');
    spot.id = 'raygun-menu-anchor';
    Object.assign(spot.style, {
      position: 'fixed',
      width: '1px',
      height: '1px',
      pointerEvents: 'none',
    });
    document.body.append(spot);
  }
  Object.assign(spot.style, { left: `${x}px`, top: `${y}px` });
  return spot;
};

type TrackMenuOptions = {
  t: TFunction;
  navigate: (to: { to: string; search: Record<string, unknown> }) => void;
  client: QueryClient;
  /** Where the pointer was, for the Add to playlist popover. */
  at: { x: number; y: number };
  onPlay?: () => void;
  /** On a playlist page: the item, so it can be taken out. */
  playlistItemId?: string;
  favorite?: boolean;
  /** The song is downloaded (M46.36): the menu offers to remove it instead. */
  downloaded?: boolean;
  /** What's hidden, and how to hide: Don't show this artist (and Not interested in Home's rows). */
  hidden?: HiddenFilter;
  hideActions?: HideActions;
  /** Shown in one of Home's rows: Not interested takes it out of them. */
  notInterested?: boolean;
  /** The list's own lines, last (Select, Remove from Recently played). */
  listLines?: MenuItem[];
  /** The song is in one of the user's playlists. */
  inPlaylist?: boolean;
  /** One of its artists is followed. */
  artistFollowed?: boolean;
};

/** The song's own page on the web, when its source has one. */
export const songLink = (track: TrackInput): string | null =>
  track.source?.kind === 'youTube'
    ? `https://www.youtube.com/watch?v=${encodeURIComponent(track.source.videoId)}`
    : null;

/**
 * Opens the album a song is on (M46.36): a library album for a file on this device, else the
 * sources' copy of it, else a search for it.
 */
export const goToAlbum = async (
  track: TrackInput,
  navigate: TrackMenuOptions['navigate'],
): Promise<void> => {
  const album = track.album?.trim();
  if (!album) return;
  if (track.source?.kind === 'localFile') {
    navigate({ to: '/library/album', search: { album, artist: track.artist ?? '' } });
    return;
  }
  const found = await commands.musicFindAlbum(album, track.artist).catch(() => null);
  if (found?.status === 'ok' && found.data) {
    navigate({
      to: '/music/album',
      search: { provider: found.data.provider.id, id: found.data.id },
    });
    return;
  }
  const q = [album, track.artist].filter(Boolean).join(' ');
  navigate({ to: '/browse', search: { tab: 'search', type: 'music', view: 'albums', q } });
};

/** Takes a song's download out of the app (M46.36), by finding its download first. */
const removeDownload = async (track: TrackInput, client: QueryClient) => {
  const download = await unwrapResult(commands.songDownloadFor(track));
  if (download) await unwrapResult(commands.songDownloadRemove(download.id));
  void client.invalidateQueries({ queryKey: ['songs'] });
};

/**
 * A song's menu (M46.8), in the order every music menu keeps (`buildMenu`): play it, play it
 * next or last; add it to a playlist or Favorites; go to its album or artists; download it; copy
 * its link; edit it; don't show its artist, or (in Home's rows) say Not interested. Its title and
 * artists, at the top, copy when held.
 */
export const trackMenu = (track: TrackInput, options: TrackMenuOptions): MenuItem[] =>
  track.source?.kind === 'station' ? stationMenu(track, options) : songMenu(track, options);

/**
 * A radio station's menu: play it, queue it, keep it in a playlist or Favorites, and open its
 * website. A live station has no album, artist, download, lyrics, edits or other sources.
 */
const stationMenu = (track: TrackInput, options: TrackMenuOptions): MenuItem[] => {
  const { t, client, at, onPlay, playlistItemId, favorite } = options;
  const refresh = () => void client.invalidateQueries({ queryKey: [COLLECTIONS] });
  const station = asStation(track);
  const homepage = station?.homepage;
  const alternatives = station?.alternates ?? [];
  return buildMenu({
    heading: { label: track.title, subtitle: t('radio.liveRadio'), artworkUrl: track.artworkUrl },
    play: [
      onPlay && { label: t('menu.play'), icon: Play, onSelect: onPlay },
      ...(station
        ? alternatives.map((stream, index) => ({
            label: t('radio.playBackup', { number: index + 1 }),
            icon: Play,
            onSelect: () =>
              void playStations(
                [
                  {
                    ...station,
                    ...stream,
                    alternates: [
                      { url: station.url, hls: station.hls },
                      ...alternatives.filter((other) => other.url !== stream.url),
                    ],
                  },
                ],
                0,
              ),
          }))
        : []),
      {
        label: t('menu.playNext'),
        icon: ListStart,
        onSelect: () => void unwrapResult(commands.playbackQueueTracks([track], true)),
      },
      {
        label: t('menu.addToQueue'),
        icon: ListEnd,
        onSelect: () => void unwrapResult(commands.playbackQueueTracks([track], false)),
      },
    ],
    save: [
      {
        label: t('collections.addToPlaylist'),
        icon: ListPlus,
        onSelect: () =>
          useTrackActionsStore.getState().open(track, { anchor: pointAnchor(at.x, at.y) }),
      },
      {
        label: t(favorite ? 'collections.unfavorite' : 'collections.favorite'),
        icon: favorite ? HeartOff : Heart,
        onSelect: () => void unwrapResult(commands.favoriteSet(track, !favorite)).then(refresh),
      },
      playlistItemId && {
        label: t('collections.removeFromPlaylist'),
        icon: ListMinus,
        danger: true,
        onSelect: () =>
          void unwrapResult(commands.playlistRemoveItem(playlistItemId)).then(refresh),
      },
    ],
    goTo: [
      homepage && {
        label: t('radio.openWebsite'),
        icon: Globe,
        onSelect: () => void unwrapResult(commands.musicOpenInfoPage(homepage)),
      },
    ],
    keep: [],
    share: [],
    edit: [],
    hide: [],
    remove: options.listLines,
  });
};

const songMenu = (track: TrackInput, options: TrackMenuOptions): MenuItem[] => {
  const { t, navigate, client, at, onPlay, playlistItemId, favorite, downloaded } = options;
  // A song the user keeps (in a playlist, a favorite, by a followed artist) never offers hiding
  // its artist; an artist hidden already can still be shown again.
  const kept = Boolean(favorite || playlistItemId || options.inPlaylist || options.artistFollowed);
  const refresh = () => void client.invalidateQueries({ queryKey: [COLLECTIONS] });
  const name = [track.artist, track.title].filter(Boolean).join(' – ');
  const artists = creditedArtists(track.artist);
  const link = songLink(track);
  const query = {
    title: track.title,
    artist: track.artist,
    album: track.album,
    durationMs: track.durationMs,
  };
  const { hidden, hideActions } = options;
  return buildMenu({
    heading: { label: track.title, subtitle: track.artist, artworkUrl: track.artworkUrl },
    play: [
      onPlay && { label: t('menu.play'), icon: Play, onSelect: onPlay },
      {
        label: t('menu.playNext'),
        icon: ListStart,
        onSelect: () => void unwrapResult(commands.playbackQueueTracks([track], true)),
      },
      {
        label: t('menu.addToQueue'),
        icon: ListEnd,
        onSelect: () => void unwrapResult(commands.playbackQueueTracks([track], false)),
      },
    ],
    save: [
      {
        label: t('collections.addToPlaylist'),
        icon: ListPlus,
        onSelect: () =>
          useTrackActionsStore.getState().open(track, { anchor: pointAnchor(at.x, at.y) }),
      },
      favorite
        ? {
            label: t('collections.unfavorite'),
            icon: HeartOff,
            onSelect: () => void unwrapResult(commands.favoriteSet(track, false)).then(refresh),
          }
        : {
            label: t('collections.favorite'),
            icon: Heart,
            onSelect: () => void unwrapResult(commands.favoriteSet(track, true)).then(refresh),
          },
      playlistItemId && {
        label: t('collections.removeFromPlaylist'),
        icon: ListMinus,
        danger: true,
        onSelect: () =>
          void unwrapResult(commands.playlistRemoveItem(playlistItemId)).then(refresh),
      },
    ],
    goTo: [
      Boolean(track.album?.trim()) && {
        label: t('menu.goToAlbum'),
        icon: Disc3,
        onSelect: () => void goToAlbum(track, navigate),
      },
      goToArtistsItem(
        t,
        artists,
        (artist) => navigate({ to: '/artist', search: { name: artist } }),
        () => pointAnchor(at.x, at.y),
      ),
      {
        label: t('menu.findSong'),
        icon: Search,
        onSelect: () =>
          navigate({ to: '/browse', search: { tab: 'search', type: 'music', q: name } }),
      },
    ],
    keep: [
      downloaded
        ? {
            label: t('songs.removeDownload'),
            icon: Trash2,
            confirm: t('songs.removeDownloadQuestion', { title: track.title }),
            onSelect: () => void removeDownload(track, client),
          }
        : {
            label: t('songs.download'),
            icon: Download,
            onSelect: () => void unwrapResult(commands.songsDownload([track])),
          },
    ],
    share: [link && { label: t('menu.copySongLink'), icon: Link2, onSelect: () => copyText(link) }],
    edit: [
      {
        label: t('details.editSong'),
        icon: Pencil,
        onSelect: () => useSongEditStore.getState().open(query, { tab: 'details' }),
      },
      {
        label: t('menu.editSong'),
        icon: Scissors,
        onSelect: () =>
          useSongEditStore.getState().open(query, { anchor: pointAnchor(at.x, at.y) }),
      },
      {
        label: t('sourcePicker.menu'),
        icon: SearchCheck,
        onSelect: () => useSourcePickerStore.getState().open(track),
      },
      // The cover large, to save as an image (M46.26).
      track.artworkUrl && {
        label: t('cover.menu'),
        icon: ImageDown,
        onSelect: () =>
          useCoverSheetStore
            .getState()
            .open({ url: track.artworkUrl as string, title: coverTitle(track) }),
      },
    ],
    hide:
      hidden && hideActions
        ? [
            artists[0] &&
              (!kept || hidden.hidesArtist(artists[0])) &&
              hideArtistItem(artists[0], hidden, hideActions, t),
            options.notInterested && notInterestedItem(songTarget(track), hideActions, t),
          ]
        : [],
    remove: options.listLines,
  });
};
