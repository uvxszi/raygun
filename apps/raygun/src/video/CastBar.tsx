import { commands } from '@raygun/bindings';
import type { CastStatus } from '@raygun/bindings';
import { Pause, Play, Tv, X } from 'lucide-react';
import { useState } from 'react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { castControlSender, STATE_LABEL, useCastPosition } from './castShared';
import { useVideoPlayerStore } from './videoPlayerStore';

/**
 * While a TV plays a video and the player is closed (Play on TV): a small bar above the player
 * bar with the poster, the title and "Playing on <TV>", Play or Pause and Stop casting. A tap on it
 * opens the player again as the TV's remote.
 */
export const CastBar: FC = () => {
  const cast = useVideoPlayerStore((state) => state.cast);
  const playerOpen = useVideoPlayerStore((state) => state.open);
  if (!cast || playerOpen) return null;
  return <CastBarShown cast={cast} />;
};

const CastBarShown: FC<{ cast: CastStatus }> = ({ cast }) => {
  const { t } = useTranslation();
  const [problem, setProblem] = useState<string | null>(null);
  const control = castControlSender(setProblem);
  const positionMs = useCastPosition(cast);
  const playing = cast.state === 'playing' || cast.state === 'buffering';
  const durationMs = cast.durationMs ?? 0;
  const progress = durationMs > 0 ? Math.min(1, positionMs / durationMs) : 0;
  const open = async () => {
    const result = await commands.castOpenPlayer();
    setProblem(result.status === 'error' ? result.error : null);
  };
  const stop = async () => {
    const result = await commands.castDisconnect(false);
    if (result.status === 'error') setProblem(result.error);
  };
  const line = problem ?? cast.error ?? t('videoPlayer.castPlayingOn', { n: cast.device.name });
  return (
    <section
      aria-label={t('videoPlayer.playOnTv')}
      className="bg-card relative mx-2 mb-1 flex items-center gap-2 overflow-hidden rounded-xl border border-white/10 p-1.5 pr-2 shadow-lg"
    >
      <button
        type="button"
        onClick={() => void open()}
        aria-label={t('videoPlayer.castOpen')}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left"
      >
        <span className="relative grid size-11 shrink-0 place-items-center overflow-hidden rounded-md bg-white/10">
          {cast.poster ? (
            <img src={cast.poster} alt="" className="size-full object-cover" />
          ) : (
            <Tv aria-hidden size={20} />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">
            {cast.subtitle ? `${cast.title} · ${cast.subtitle}` : cast.title}
          </span>
          <span className="text-muted-foreground flex items-center gap-1 truncate text-xs">
            <Tv aria-hidden size={12} className="shrink-0" />
            <span className="truncate">{line}</span>
            <span className="sr-only">{t(STATE_LABEL[cast.state])}</span>
          </span>
        </span>
      </button>
      <button
        type="button"
        aria-label={playing ? t('videoPlayer.pause') : t('videoPlayer.play')}
        onClick={() => void control(playing ? { type: 'pause' } : { type: 'play' })}
        className="grid size-10 shrink-0 place-items-center rounded-full hover:bg-white/10"
      >
        {playing ? (
          <Pause aria-hidden size={20} fill="currentColor" />
        ) : (
          <Play aria-hidden size={20} fill="currentColor" />
        )}
      </button>
      <button
        type="button"
        aria-label={t('videoPlayer.castStopCasting')}
        onClick={() => void stop()}
        className="grid size-10 shrink-0 place-items-center rounded-full hover:bg-white/10"
      >
        <X aria-hidden size={20} />
      </button>
      <span
        aria-hidden
        className="bg-primary absolute bottom-0 left-0 h-0.5"
        style={{ width: `${progress * 100}%` }}
      />
    </section>
  );
};
