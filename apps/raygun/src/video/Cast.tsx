import { commands } from '@raygun/bindings';
import type { CastDevice, CastKind, CastStatus } from '@raygun/bindings';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  FastForward,
  Pause,
  Play,
  Rewind,
  SkipBack,
  SkipForward,
  Tv,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { FC, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useLocalNetworkGate } from '../network/useLocalNetworkGate';
import { formatTime } from '../player/formatTime';
import { DelayControls } from './DelayControls';
import { PanelOption, PlayerPanel } from './PlayerPanel';
import { castControlSender, STATE_LABEL, useCastPosition } from './castShared';
import { TimeBar } from './TimeBar';
import { useVideoPlayerStore } from './videoPlayerStore';

const KIND_LABEL: Record<CastKind, string> = {
  googleCast: 'videoPlayer.castGoogleCast',
  dlna: 'videoPlayer.castDlna',
  airplay: 'videoPlayer.castAirplay',
};

type PanelProps = {
  /** Where the video is: the TV starts there. */
  positionMs: number;
  /** The subtitle file on, by its index in the video's subtitles. */
  subtitle: number | null;
  onClose: () => void;
};

/** Play on TV: the TVs and other devices found, and adding one by its address. */
export const CastPanel: FC<PanelProps> = ({ positionMs, subtitle, onClose }) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const devices = useQuery({
    queryKey: ['castDevices'],
    queryFn: () => commands.castDevices(),
    // The search goes on while the panel is open; devices show as they answer.
    refetchInterval: 2_000,
  });
  const [adding, setAdding] = useState(false);
  const [address, setAddress] = useState('');
  const [starting, setStarting] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { guard, sheet } = useLocalNetworkGate('cast');

  const start = (device: CastDevice) =>
    void guard(device.address, async () => {
      setStarting(device.id);
      setProblem(null);
      const result = await commands.castStart(device.id, positionMs, subtitle);
      setStarting(null);
      if (result.status === 'error') setProblem(result.error);
    });
  const add = () =>
    void guard(address.trim(), async () => {
      setProblem(null);
      setStarting('address');
      const result = await commands.castAddDevice(address.trim());
      setStarting(null);
      if (result.status === 'error') {
        setProblem(result.error);
        return;
      }
      setAdding(false);
      setAddress('');
      void queryClient.invalidateQueries({ queryKey: ['castDevices'] });
      start(result.data);
    });

  const list = devices.data?.devices ?? [];
  const searching = devices.data?.searching ?? devices.isPending;
  return (
    <PlayerPanel title={t('videoPlayer.playOnTv')} onClose={onClose}>
      {list.map((device) => (
        <PanelOption
          key={device.id}
          label={device.name}
          hint={[
            t(KIND_LABEL[device.kind]),
            device.model,
            device.added ? t('videoPlayer.castAdded') : null,
          ]
            .filter(Boolean)
            .join(' · ')}
          disabled={starting !== null}
          onSelect={() => start(device)}
        />
      ))}
      {searching ? (
        <p role="status" className="px-3 py-2 text-sm text-white/60">
          {t('videoPlayer.castSearching')}
        </p>
      ) : (
        list.length === 0 && (
          <p className="px-3 py-2 text-sm text-white/60">{t('videoPlayer.castNothingFound')}</p>
        )
      )}
      {adding ? (
        <form
          className="flex items-center gap-2 px-3 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (address.trim()) add();
          }}
        >
          <input
            aria-label={t('videoPlayer.castAddress')}
            placeholder="192.168.1.20"
            value={address}
            autoFocus
            inputMode="url"
            onChange={(event) => setAddress(event.target.value)}
            className="min-w-0 flex-1 rounded-lg bg-white/10 px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-white/40"
          />
          <button
            type="submit"
            disabled={!address.trim() || starting !== null}
            className="rounded-lg bg-white/15 px-3 py-1.5 text-sm font-semibold hover:bg-white/25 disabled:opacity-40"
          >
            {t('videoPlayer.castAdd')}
          </button>
        </form>
      ) : (
        <PanelOption label={t('videoPlayer.castAddByAddress')} onSelect={() => setAdding(true)} />
      )}
      {problem && (
        <p role="alert" className="px-3 py-2 text-sm text-white/80">
          {problem}
        </p>
      )}
      {sheet}
    </PlayerPanel>
  );
};

type StageProps = {
  cast: CastStatus;
  /** Closes the player; the TV plays on. */
  onClose: () => void;
};

/** The speeds offered while a TV that can change speed plays. */
const CAST_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

const speedText = (rate: number) => `${Number(rate.toFixed(2))}×`;

type CastPanelKind = 'subtitles' | 'audio' | 'speed';

/**
 * While a TV plays: the player is its remote. The poster behind, the title and the TV's name,
 * the seek bar with times, previous and next episode, the TV's own volume, and Subtitles, Audio
 * and Speed only where the TV can change them; Play here or Stop casting. The next episode follows
 * on the TV by Rust's word.
 */
export const CastStage: FC<StageProps> = ({ cast, onClose }) => {
  const { t } = useTranslation();
  const seekStepMs = useVideoPlayerStore((state) => state.seekStepMs);
  const loadingText = useVideoPlayerStore((state) => state.loadingText);
  // A session's word when no source played on the TV either.
  const notice = useVideoPlayerStore((state) => state.notice);
  const chapters = useVideoPlayerStore((state) => state.chapters);
  const positionMs = useCastPosition(cast);
  const [problem, setProblem] = useState<string | null>(null);
  const [volume, setVolume] = useState<number | null>(null);
  const [panel, setPanel] = useState<CastPanelKind | null>(null);
  const volumeTimer = useRef<number | undefined>(undefined);
  const control = castControlSender(setProblem);

  const stopCasting = async () => {
    const result = await commands.castDisconnect(false);
    if (result.status === 'error') setProblem(result.error);
  };
  const playHere = async () => {
    const result = await commands.castDisconnect(true);
    if (result.status === 'error') setProblem(result.error);
  };
  const playing = cast.state === 'playing' || cast.state === 'buffering';
  const toggle = () => void control(playing ? { type: 'pause' } : { type: 'play' });
  const durationMs = cast.durationMs ?? 0;
  const seekTo = (target: number) => {
    if (durationMs <= 0) return;
    void control({ type: 'seek', positionMs: Math.max(0, Math.min(target, durationMs)) });
  };
  const level = volume ?? cast.volume ?? null;
  const changeVolume = (next: number) => {
    setVolume(next);
    window.clearTimeout(volumeTimer.current);
    volumeTimer.current = window.setTimeout(() => {
      void control({ type: 'volume', level: next });
      setVolume(null);
    }, 150);
  };
  useEffect(() => () => window.clearTimeout(volumeTimer.current), []);

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.target instanceof HTMLInputElement && event.target.type !== 'range') return;
    if (event.key === 'Escape') {
      if (panel) setPanel(null);
      else onClose();
    } else if (event.key === ' ' || event.key === 'k') toggle();
    else if (event.key === 'ArrowLeft') seekTo(positionMs - seekStepMs);
    else if (event.key === 'ArrowRight') seekTo(positionMs + seekStepMs);
    else if (event.key === 'N' && cast.hasNext) void control({ type: 'next' });
    else if (event.key === 'P' && cast.hasPrevious) void control({ type: 'previous' });
    else return;
    event.preventDefault();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const note = loadingText || notice?.text || problem || cast.error;
  const subtitleTracks = cast.subtitleTracks ?? [];
  const subtitleTrack = cast.subtitleTrack ?? null;
  const audioTracks = cast.audioTracks ?? [];
  const rate = cast.rate ?? 1;
  const subtitleName = subtitleTrack !== null ? (subtitleTracks[subtitleTrack] ?? null) : null;
  const chip =
    'rounded-full bg-white/10 px-3 py-1.5 text-sm font-semibold hover:bg-white/20 aria-expanded:bg-white/25';
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('desktopPlayer.player')}
      className="fixed inset-0 z-[70] flex flex-col overflow-hidden bg-black text-white select-none"
    >
      {cast.poster && (
        <img
          src={cast.poster}
          alt=""
          aria-hidden
          className="absolute inset-0 size-full scale-105 object-cover opacity-50 blur-[2px]"
        />
      )}
      <div
        aria-hidden
        className="absolute inset-0 bg-gradient-to-b from-black/70 via-black/40 to-black/90"
      />
      <div className="relative flex items-center gap-2 px-3 pt-3">
        <RoundButton label={t('desktopPlayer.close')} onClick={onClose}>
          <ArrowLeft aria-hidden size={22} />
        </RoundButton>
        <span className="min-w-0 flex-1 truncate text-sm text-white/80">{cast.subtitle}</span>
      </div>
      <div className="relative flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <h1 className="max-w-3xl text-2xl font-bold [text-wrap:balance]">{cast.title}</h1>
        <p className="flex items-center gap-2 text-base text-white/90">
          <Tv aria-hidden size={18} />
          {t('videoPlayer.castPlayingOn', { n: cast.device.name })}
        </p>
        <p role="status" className="text-sm text-white/70">
          {t(STATE_LABEL[cast.state])}
        </p>
        {note && (
          <p role="alert" className="max-w-md text-sm text-white/80">
            {note}
          </p>
        )}
      </div>
      <div className="relative px-5 pb-4">
        {panel === 'subtitles' && (
          <PlayerPanel title={t('videoPlayer.castSubtitles')} onClose={() => setPanel(null)}>
            <PanelOption
              label={t('videoPlayer.castSubtitlesOff')}
              selected={subtitleTrack === null}
              onSelect={() => void control({ type: 'subtitles', track: null })}
            />
            {subtitleTracks.map((name, index) => (
              <PanelOption
                key={`${index}-${name}`}
                label={name}
                selected={subtitleTrack === index}
                onSelect={() => void control({ type: 'subtitles', track: index })}
              />
            ))}
            {subtitleTrack !== null && (
              <DelayControls
                delayMs={cast.subtitleDelayMs ?? 0}
                label={t('videoPlayer.delaySeconds')}
                onChange={(delayMs) => void control({ type: 'subtitleDelay', delayMs })}
              />
            )}
          </PlayerPanel>
        )}
        {panel === 'audio' && (
          <PlayerPanel title={t('videoPlayer.castAudio')} onClose={() => setPanel(null)}>
            {audioTracks.map((track) => (
              <PanelOption
                key={track.id}
                label={track.label}
                selected={cast.audioTrack === track.id}
                onSelect={() => void control({ type: 'audioTrack', id: track.id })}
              />
            ))}
          </PlayerPanel>
        )}
        {panel === 'speed' && (
          <PlayerPanel title={t('videoPlayer.castSpeed')} onClose={() => setPanel(null)}>
            {CAST_SPEEDS.map((speed) => (
              <PanelOption
                key={speed}
                label={speedText(speed)}
                selected={Math.abs(rate - speed) < 0.01}
                onSelect={() => void control({ type: 'rate', rate: speed })}
              />
            ))}
          </PlayerPanel>
        )}
        <TimeBar
          timeMs={positionMs}
          durationMs={durationMs}
          bufferedMs={0}
          chapters={chapters}
          seekStepMs={seekStepMs}
          onSeek={seekTo}
        />
        <div className="flex justify-between text-xs text-white/80 tabular-nums">
          <span>{formatTime(positionMs)}</span>
          <span>{durationMs > 0 ? formatTime(durationMs) : ''}</span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1">
          {cast.hasPrevious && (
            <RoundButton
              label={t('videoPlayer.castPrevious')}
              onClick={() => void control({ type: 'previous' })}
            >
              <SkipBack aria-hidden size={20} fill="currentColor" />
            </RoundButton>
          )}
          <RoundButton
            label={t('desktopPlayer.seekBack', { n: seekStepMs / 1000 })}
            onClick={() => seekTo(positionMs - seekStepMs)}
          >
            <Rewind aria-hidden size={20} />
          </RoundButton>
          <RoundButton
            label={playing ? t('videoPlayer.pause') : t('videoPlayer.play')}
            onClick={toggle}
          >
            {playing ? (
              <Pause aria-hidden size={24} fill="currentColor" />
            ) : (
              <Play aria-hidden size={24} fill="currentColor" />
            )}
          </RoundButton>
          <RoundButton
            label={t('desktopPlayer.seekForward', { n: seekStepMs / 1000 })}
            onClick={() => seekTo(positionMs + seekStepMs)}
          >
            <FastForward aria-hidden size={20} />
          </RoundButton>
          {cast.hasNext && (
            <RoundButton
              label={t('videoPlayer.castNext')}
              onClick={() => void control({ type: 'next' })}
            >
              <SkipForward aria-hidden size={20} fill="currentColor" />
            </RoundButton>
          )}
          {level !== null && (
            <div className="ml-2 flex items-center">
              <RoundButton
                label={cast.muted ? t('videoPlayer.castUnmute') : t('videoPlayer.castMute')}
                onClick={() => void control({ type: 'mute', muted: !cast.muted })}
              >
                {cast.muted ? <VolumeX aria-hidden size={20} /> : <Volume2 aria-hidden size={20} />}
              </RoundButton>
              <input
                type="range"
                aria-label={t('videoPlayer.castTvVolume')}
                min={0}
                max={1}
                step={0.05}
                value={level}
                onChange={(event) => changeVolume(Number(event.target.value))}
                className="accent-primary w-28"
              />
            </div>
          )}
          <span className="flex-1" />
          {subtitleTracks.length > 0 && (
            <button
              type="button"
              aria-expanded={panel === 'subtitles'}
              onClick={() => setPanel(panel === 'subtitles' ? null : 'subtitles')}
              className={chip}
            >
              {subtitleName
                ? `${t('videoPlayer.castSubtitles')} · ${subtitleName}`
                : t('videoPlayer.castSubtitles')}
            </button>
          )}
          {audioTracks.length > 1 && (
            <button
              type="button"
              aria-expanded={panel === 'audio'}
              onClick={() => setPanel(panel === 'audio' ? null : 'audio')}
              className={chip}
            >
              {t('videoPlayer.castAudio')}
            </button>
          )}
          {cast.canRate && (
            <button
              type="button"
              aria-expanded={panel === 'speed'}
              onClick={() => setPanel(panel === 'speed' ? null : 'speed')}
              className={chip}
            >
              {`${t('videoPlayer.castSpeed')} · ${speedText(rate)}`}
            </button>
          )}
          <button
            type="button"
            onClick={() => void playHere()}
            className="ml-2 rounded-full bg-white/15 px-4 py-2 text-sm font-semibold hover:bg-white/25"
          >
            {t('videoPlayer.castPlayHere')}
          </button>
          <button
            type="button"
            onClick={() => void stopCasting()}
            className="rounded-full bg-white px-4 py-2 text-sm font-semibold text-black hover:bg-white/85"
          >
            {t('videoPlayer.castStopCasting')}
          </button>
        </div>
      </div>
    </div>
  );
};

const RoundButton: FC<{ label: string; onClick: () => void; children: ReactNode }> = ({
  label,
  onClick,
  children,
}) => (
  <button
    type="button"
    aria-label={label}
    title={label}
    onClick={onClick}
    className="grid size-10 shrink-0 place-items-center rounded-full hover:bg-white/10"
  >
    {children}
  </button>
);
