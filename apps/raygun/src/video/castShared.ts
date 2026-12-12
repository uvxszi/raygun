import { commands } from '@raygun/bindings';
import type { CastControl, CastState, CastStatus } from '@raygun/bindings';
import { useEffect, useState } from 'react';

/** Play on TV's shared parts: the casting screen (`Cast.tsx`) and the app's casting bar. */

export const STATE_LABEL: Record<CastState, string> = {
  connecting: 'videoPlayer.castConnecting',
  loading: 'videoPlayer.castLoading',
  playing: 'videoPlayer.castPlaying',
  paused: 'videoPlayer.castPaused',
  buffering: 'videoPlayer.castBuffering',
  stopped: 'videoPlayer.castStopped',
  finished: 'videoPlayer.castFinished',
  failed: 'videoPlayer.castFailed',
};

/** Where the TV is now: it moves on from its last report while playing. */
export const useCastPosition = (cast: CastStatus) => {
  const playing = cast.state === 'playing';
  // The clock, read twice a second while the TV plays; until its first read nothing moves.
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [playing]);
  const reported = cast.positionMs ?? 0;
  const moved = playing && cast.atMs ? Math.max(0, now - cast.atMs) : 0;
  const position = reported + moved;
  return cast.durationMs ? Math.min(position, cast.durationMs) : position;
};

/** Sends a control to the TV; `onProblem` gets what went wrong, or null once it went. */
export const castControlSender = (onProblem: (problem: string | null) => void) => {
  return async (value: CastControl) => {
    const result = await commands.castControl(value);
    onProblem(result.status === 'error' ? result.error : null);
  };
};
