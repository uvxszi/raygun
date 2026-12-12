import { commands } from '@raygun/bindings';
import type { CastControl, CastStatus, QueueItem } from '@raygun/bindings';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { usePlatform } from '../lib/usePlatform';
import {
  isActive,
  pressPlayPause,
  sendControl,
  shownQueue,
  shownState,
} from '../player/usePlayback';
import { useVideoPlayerStore } from '../video/videoPlayerStore';

/** What the session follows in the query cache. */
const FOLLOWED = new Set(['playbackState', 'queue', 'connect']);

/**
 * The system's media controls on desktop (M46.8): the webview's Media Session shows the song in
 * Windows' media overlay and lets the keyboard's media keys play, pause, skip and seek. Android
 * has its own (Media3's session), so this stays off there.
 *
 * It follows the player from the query cache, not through React: it runs in the app shell, and a
 * re-render there for every position report would redraw the whole shell. While a TV plays a video
 * (Play on TV), the controls are the TV's.
 */
export const useMediaSession = () => {
  const platform = usePlatform();
  const client = useQueryClient();
  const session = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
  const enabled =
    !!session && platform !== undefined && platform !== 'android' && platform !== 'ios';

  useEffect(() => {
    if (!enabled || !session) return;
    // A control for the TV while one plays, else nothing (the music player's own goes).
    const onTv = (control: CastControl) => {
      if (!useVideoPlayerStore.getState().cast) return false;
      void commands.castControl(control);
      return true;
    };
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      [
        'play',
        () => {
          if (!onTv({ type: 'play' })) void pressPlayPause(client, { type: 'play' });
        },
      ],
      [
        'pause',
        () => {
          if (!onTv({ type: 'pause' })) void pressPlayPause(client, { type: 'pause' });
        },
      ],
      [
        'nexttrack',
        () => {
          if (!onTv({ type: 'next' })) void sendControl({ type: 'next' });
        },
      ],
      [
        'previoustrack',
        () => {
          if (!onTv({ type: 'previous' })) void sendControl({ type: 'previous' });
        },
      ],
      [
        'seekto',
        (details) => {
          const positionMs = (details.seekTime ?? 0) * 1000;
          if (!onTv({ type: 'seek', positionMs })) void sendControl({ type: 'seek', positionMs });
        },
      ],
    ];
    for (const [action, handler] of handlers) {
      try {
        session.setActionHandler(action, handler);
      } catch {
        // Not every webview knows every action.
      }
    }
    return () => {
      for (const [action] of handlers) {
        try {
          session.setActionHandler(action, null);
        } catch {
          // As above.
        }
      }
    };
  }, [enabled, session, client]);

  useEffect(() => {
    if (!enabled || !session) return;
    let shownItem: QueueItem | CastStatus | undefined | null = null;
    let shownArtist = '';
    const sync = () => {
      const cast = useVideoPlayerStore.getState().cast;
      if (cast) {
        showCast(session, cast, shownItem);
        shownItem = cast;
        return;
      }
      const state = shownState(client);
      const item = shownQueue(client)?.items.find((each) => each.id === state?.currentItemId);
      // A live station shows what it says plays now under its name.
      const artist = state?.live ? (state.streamTitle ?? '') : (item?.artist ?? '');
      if ((item !== shownItem || artist !== shownArtist) && typeof MediaMetadata !== 'undefined') {
        shownItem = item;
        shownArtist = artist;
        session.metadata = item
          ? new MediaMetadata({
              title: item.title,
              artist,
              album: item.album ?? '',
              artwork: item.artworkUrl ? [{ src: item.artworkUrl, sizes: '512x512' }] : [],
            })
          : null;
      }
      session.playbackState = item ? (isActive(state) ? 'playing' : 'paused') : 'none';
      const duration = (state?.durationMs ?? 0) / 1000;
      const position = (state?.positionMs ?? 0) / 1000;
      if (duration > 0 && position <= duration) {
        try {
          // The system moves the position on at this rate between reports.
          session.setPositionState({ duration, position, playbackRate: state?.rate || 1 });
        } catch {
          // A position past the end while a song changes.
        }
      }
    };
    sync();
    const stopVideo = useVideoPlayerStore.subscribe((state, before) => {
      if (state.cast !== before.cast) sync();
    });
    const stopQueries = client.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' && FOLLOWED.has(String(event.query.queryKey[0]))) sync();
    });
    return () => {
      stopVideo();
      stopQueries();
    };
  }, [enabled, session, client]);
};

/** What a TV plays, in the system's media controls. */
const showCast = (
  session: MediaSession,
  cast: CastStatus,
  shown: QueueItem | CastStatus | undefined | null,
) => {
  const before = shown && 'device' in shown ? shown : null;
  if (
    typeof MediaMetadata !== 'undefined' &&
    (before?.key !== cast.key || before.poster !== cast.poster || before.title !== cast.title)
  ) {
    session.metadata = new MediaMetadata({
      title: cast.subtitle ? `${cast.title} · ${cast.subtitle}` : cast.title,
      artist: cast.device.name,
      artwork: cast.poster ? [{ src: cast.poster, sizes: '512x512' }] : [],
    });
  }
  session.playbackState =
    cast.state === 'playing' || cast.state === 'buffering' ? 'playing' : 'paused';
  const duration = (cast.durationMs ?? 0) / 1000;
  const position = (cast.positionMs ?? 0) / 1000;
  if (duration > 0 && position <= duration) {
    try {
      session.setPositionState({
        duration,
        position,
        playbackRate: cast.state === 'playing' ? cast.rate || 1 : 1,
      });
    } catch {
      // A position past the end as the video changes.
    }
  }
};
