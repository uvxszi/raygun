/**
 * Puts a stream into the webview's `<video>` (M46.4): plain files directly, HLS through hls.js
 * and DASH through dash.js, each loaded only when needed. Streams come through the proxy's
 * `/media/` route, so playlists and segments carry their headers and CORS.
 */

import type { VideoResolution } from '@raygun/bindings';

import type { LiveAnchor, QualityRange, VariantInfo } from './protocol';
import { pictureHeight } from './autoQuality';
import { pickVariant } from './trackPicking';
import { isWebBuild } from '../lib/webBuild';

export type EngineTrack = {
  id: number;
  label: string;
  language: string | null;
  /** Marked default (HLS `DEFAULT`) or main (DASH's role). */
  original?: boolean;
  /** Only what's said in other languages, and signs. */
  forced?: boolean;
  /** Commentary or audio description. */
  extra?: boolean;
  /** Subtitles for the deaf and hard of hearing, or closed captions. */
  sdh?: boolean;
  commentary?: boolean;
  /** Audio description. */
  description?: boolean;
  /** An audio track's channels as its playlist says them ("2", "6"). */
  channels?: string | null;
};

export type MediaEngine = {
  kind: 'native' | 'hls' | 'dash';
  /** The stream's own tracks are known (its playlist or manifest was read). */
  tracksKnown: () => boolean;
  audioTracks: () => EngineTrack[];
  audioTrack: () => number;
  setAudioTrack: (id: number) => void;
  /** Subtitle tracks inside the stream; their cues show through hidden text tracks. */
  textTracks: () => EngineTrack[];
  setTextTrack: (id: number) => void;
  /** Heights or bit rates to pick from; `-1` is automatic. */
  qualities: () => EngineTrack[];
  quality: () => number;
  setQuality: (id: number) => void;
  /** Holds the variant playing now (adaptive switching stops) without dropping what's buffered;
   * false when there's no variant to hold. */
  keepQuality: () => boolean;
  /** Automatic switching stays at or below `height` (a picture's tier, `pictureHeight`), within
   * the preferred resolution's cap; null lifts it. True while the cap holds something back. */
  capHeight: (height: number | null) => boolean;
  /** Keeps what played buffered behind the playhead (while looping, so the start is there when
   * the stream goes round). */
  keepStart: (keep: boolean) => void;
  /** A live stream: an HLS playlist without an end, a dynamic DASH manifest, an endless file. */
  isLive: () => boolean;
  /** Where the HLS segment at `positionMs` starts on the video's clock, by its media sequence
   * number: Rust places a live stream's sound for AI subtitles by it. */
  liveAnchor: (positionMs: number) => LiveAnchor | null;
  /** Where a live stream plays when at live (behind its edge by what the engine keeps), ms on
   * the video's clock; null when the engine doesn't say. */
  livePoint: () => number | null;
  /** The connection's measured speed, kb/s. */
  bandwidthKbps: () => number | null;
  /** The stream's variants with their own sides (Rust groups them into the Quality menu's
   * tiers), by their `qualities()` ids. */
  variants: () => (VariantInfo & { id: number })[];
  destroy: () => void;
};

/** "HEVC", "H.264", "AV1", "VP9" from a codecs string ("hvc1.2.4.L153"). */
export const codecName = (codecs: string | undefined | null): string | null => {
  const codec = (codecs ?? '')
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .find((part) => part && !part.startsWith('mp4a'));
  if (!codec) return null;
  if (/^(hvc1|hev1|dvh)/.test(codec)) return 'HEVC';
  if (/^(avc|dva)/.test(codec)) return 'H.264';
  if (/^(av01|dav1)/.test(codec)) return 'AV1';
  if (/^vp0?9/.test(codec)) return 'VP9';
  return null;
};

/** A variant's dynamic range from HLS's `VIDEO-RANGE` and its codecs. */
const rangeOf = (videoRange: string | undefined, codecs: string | undefined): QualityRange => {
  if (/(^|,)\s*(dvh|dva|dav1)/i.test(codecs ?? '')) return 'dv';
  return videoRange === 'PQ' || videoRange === 'HLG' ? 'hdr' : 'sdr';
};

/** Why a stream can't play, in the viewer's terms: its format or codec, the network, or its
 * server (refusing it, not having it, failing). */
export type StreamProblem =
  'unsupported' | 'network' | 'refused' | 'busy' | 'gone' | 'server' | 'other';

export type EngineEvents = {
  /** Tracks or qualities became known or changed. */
  onTracks: () => void;
  /** The stream can't play; `message` is the engine's own words. */
  onFatal: (message: string, problem: StreamProblem) => void;
};

/** An HTTP status as a problem. */
const httpProblem = (status: number | undefined): StreamProblem => {
  if (status === 401 || status === 403) return 'refused';
  if (status === 404 || status === 410) return 'gone';
  if (status === 429) return 'busy';
  if (status !== undefined && status >= 500) return 'server';
  return 'network';
};

const extension = (url: string) => {
  const path = url.split(/[?#]/)[0] ?? '';
  return path.slice(path.lastIndexOf('.') + 1).toLowerCase();
};

/** How a stream plays: the request's format when it gives one, else the address's extension. */
export const engineKind = (url: string, format?: string | null): MediaEngine['kind'] => {
  const given = format?.toLowerCase();
  if (given === 'hls' || given === 'm3u8') return 'hls';
  if (given === 'dash' || given === 'mpd') return 'dash';
  const ext = extension(url);
  if (ext === 'm3u8' || ext === 'm3u') return 'hls';
  if (ext === 'mpd') return 'dash';
  return 'native';
};

const NONE = {
  tracksKnown: () => false,
  audioTracks: () => [],
  audioTrack: () => -1,
  setAudioTrack: () => {},
  textTracks: () => [],
  setTextTrack: () => {},
  qualities: () => [],
  quality: () => -1,
  setQuality: () => {},
  keepQuality: () => false,
  capHeight: () => false,
  keepStart: () => {},
  liveAnchor: () => null,
  livePoint: () => null,
  bandwidthKbps: () => null,
  variants: () => [],
};

/** Hidden, so the player draws their cues itself. */
const hideTextTracks = (video: HTMLVideoElement) => {
  for (const track of Array.from(video.textTracks ?? [])) {
    if (track.mode === 'showing') track.mode = 'hidden';
  }
};

/** `MediaError` codes: the network failed, the picture or sound can't be decoded, or the format
 * isn't supported. */
const MEDIA_ERR_NETWORK = 2;
const MEDIA_ERR_DECODE = 3;
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;

/**
 * Whether a failed file may be tried again without asking for CORS: the element asked, the file
 * is another site's, and no Web Audio graph holds the element (it would play it silent). Raygun on
 * the web reaches sites directly, and many serve files without CORS headers; such a file plays
 * then, without picture effects or sound tuning (`data-opaque`).
 */
const mayPlayOpaque = (video: HTMLVideoElement, url: string, code: number) => {
  // The apps link files through their own proxy, which answers with CORS.
  if (!isWebBuild()) return false;
  if (code !== MEDIA_ERR_NETWORK && code !== MEDIA_ERR_SRC_NOT_SUPPORTED) return false;
  if (!video.crossOrigin || video.dataset.opaque || video.dataset.soundGraph) return false;
  try {
    const parsed = new URL(url, location.href);
    return /^https?:$/.test(parsed.protocol) && parsed.host !== location.host;
  } catch {
    return false;
  }
};

const attachNative = (video: HTMLVideoElement, url: string, events: EngineEvents): MediaEngine => {
  delete video.dataset.opaque;
  video.crossOrigin = 'anonymous';
  const onError = () => {
    const error = video.error;
    if (!error) return;
    if (mayPlayOpaque(video, url, error.code)) {
      const at = video.currentTime;
      video.dataset.opaque = '1';
      video.removeAttribute('crossorigin');
      if (at > 0) {
        video.addEventListener('loadedmetadata', () => (video.currentTime = at), { once: true });
      }
      video.src = url;
      return;
    }
    const problem: StreamProblem =
      error.code === MEDIA_ERR_SRC_NOT_SUPPORTED || error.code === MEDIA_ERR_DECODE
        ? 'unsupported'
        : error.code === MEDIA_ERR_NETWORK
          ? 'network'
          : 'other';
    events.onFatal(error.message || `media error ${error.code}`, problem);
  };
  video.addEventListener('error', onError);
  video.src = url;
  return {
    kind: 'native',
    ...NONE,
    // A webview's own HLS, or an endless file: no end to its length.
    isLive: () => video.duration === Infinity,
    destroy: () => {
      video.removeEventListener('error', onError);
      video.removeAttribute('src');
      video.load();
    },
  };
};

const attachHls = async (
  video: HTMLVideoElement,
  url: string,
  events: EngineEvents,
  resolution: VideoResolution,
): Promise<MediaEngine> => {
  const { default: Hls } = await import('hls.js');
  if (!Hls.isSupported()) {
    // A webview with HLS of its own.
    return attachNative(video, url, events);
  }
  // A live stream's length is endless (`video.duration` is Infinity); its seekable range is the
  // DVR window.
  const hls = new Hls({
    enableWorker: true,
    renderTextTracksNatively: true,
    liveDurationInfinity: true,
  });
  let recovered = false;
  let parsed = false;
  /** The preferred resolution's cap (a level index; -1 for none). */
  let preferredCap = -1;
  hls.on(Hls.Events.MANIFEST_PARSED, () => {
    parsed = true;
    // Starts at the preferred resolution, and automatic switching stays at or below it; the
    // Quality menu can still pick any level.
    const pick = pickVariant(
      hls.levels.map((level) => ({
        width: level.width,
        height: level.height,
        bitrate: level.bitrate,
      })),
      resolution,
    );
    if (pick) {
      preferredCap = pick.cap;
      hls.autoLevelCapping = pick.cap;
      hls.startLevel = pick.start;
    }
    events.onTracks();
  });
  hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, events.onTracks);
  hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, events.onTracks);
  hls.on(Hls.Events.LEVEL_SWITCHED, events.onTracks);
  hls.on(Hls.Events.SUBTITLE_TRACK_SWITCH, () => hideTextTracks(video));
  hls.on(Hls.Events.ERROR, (_event, data) => {
    if (!data.fatal) return;
    // One try to get going again, as hls.js advises.
    if (!recovered && data.type === Hls.ErrorTypes.MEDIA_ERROR) {
      recovered = true;
      hls.recoverMediaError();
      return;
    }
    if (
      !recovered &&
      data.type === Hls.ErrorTypes.NETWORK_ERROR &&
      data.details !== 'manifestLoadError'
    ) {
      recovered = true;
      hls.startLoad();
      return;
    }
    const unsupported =
      data.details === Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR ||
      data.details === Hls.ErrorDetails.BUFFER_INCOMPATIBLE_CODECS_ERROR ||
      data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR;
    const status = data.response?.code;
    const problem: StreamProblem = unsupported
      ? 'unsupported'
      : data.type === Hls.ErrorTypes.NETWORK_ERROR
        ? httpProblem(status || undefined)
        : 'other';
    const words = data.error?.message || data.details;
    events.onFatal(status ? `${words} (HTTP ${status})` : words, problem);
  });
  hls.subtitleDisplay = false;
  const backBuffer = hls.config.backBufferLength;
  hls.loadSource(url);
  hls.attachMedia(video);
  const label = (name: string | undefined, language: string | undefined, index: number) =>
    name || language || `#${index + 1}`;
  const describes = (characteristics: string | undefined) =>
    Boolean(characteristics?.includes('describes-video'));
  return {
    kind: 'hls',
    tracksKnown: () => parsed,
    audioTracks: () =>
      hls.audioTracks.map((track, index) => ({
        id: index,
        label: label(track.name, track.lang, index),
        language: track.lang ?? null,
        original: track.default,
        extra: describes(track.characteristics),
        description: describes(track.characteristics),
        channels: track.channels ?? null,
      })),
    audioTrack: () => hls.audioTrack,
    setAudioTrack: (id) => {
      hls.audioTrack = id;
    },
    textTracks: () =>
      hls.subtitleTracks.map((track, index) => ({
        id: index,
        label: label(track.name, track.lang, index),
        language: track.lang ?? null,
        original: track.default,
        forced: track.forced,
        // Apple's `public.accessibility.describes-music-and-sound`: SDH.
        sdh: Boolean(track.characteristics?.includes('describes-music-and-sound')),
      })),
    setTextTrack: (id) => {
      hls.subtitleTrack = id;
      hls.subtitleDisplay = false;
      hideTextTracks(video);
    },
    qualities: () =>
      hls.levels.map((level, index) => ({
        id: index,
        label: level.height ? `${level.height}p` : `${Math.round(level.bitrate / 1000)} kb/s`,
        language: null,
      })),
    quality: () => (hls.autoLevelEnabled ? -1 : hls.currentLevel),
    setQuality: (id) => {
      hls.currentLevel = id;
    },
    // `loadLevel` fixes the level for the next fragments without flushing the buffer
    // (`currentLevel` switches at once, loading again what's buffered).
    keepQuality: () => {
      const playing = hls.currentLevel;
      if (playing < 0 || hls.levels.length < 2) return false;
      hls.loadLevel = playing;
      return true;
    },
    capHeight: (height) => {
      if (height === null) {
        hls.autoLevelCapping = preferredCap;
        return false;
      }
      let cap = -1;
      hls.levels.forEach((level, index) => {
        const fits = pictureHeight(level.width || 0, level.height || 0) <= height;
        if (fits && (preferredCap < 0 || index <= preferredCap)) cap = Math.max(cap, index);
      });
      if (cap < 0) return false;
      const holds = preferredCap < 0 ? cap < hls.levels.length - 1 : cap < preferredCap;
      hls.autoLevelCapping = holds ? cap : preferredCap;
      return holds;
    },
    keepStart: (keep) => {
      hls.config.backBufferLength = keep ? Infinity : backBuffer;
    },
    isLive: () => {
      const level = hls.levels[Math.max(0, hls.currentLevel)] ?? hls.levels[0];
      return Boolean(level?.details?.live);
    },
    liveAnchor: (positionMs) => {
      const level = hls.levels[Math.max(0, hls.currentLevel)] ?? hls.levels[0];
      const details = level?.details;
      if (!details?.live) return null;
      const seconds = positionMs / 1000;
      const fragments = details.fragments.filter((fragment) => typeof fragment.sn === 'number');
      const playing =
        fragments.find(
          (fragment) => fragment.start <= seconds && seconds < fragment.start + fragment.duration,
        ) ?? fragments.at(-1);
      if (!playing || typeof playing.sn !== 'number') return null;
      return { sequence: playing.sn, startMs: Math.round(playing.start * 1000) };
    },
    livePoint: () => {
      const position = hls.liveSyncPosition;
      return position === null || !Number.isFinite(position) ? null : position * 1000;
    },
    bandwidthKbps: () => {
      const estimate = hls.bandwidthEstimate;
      return Number.isFinite(estimate) && estimate > 0 ? Math.round(estimate / 1000) : null;
    },
    variants: () =>
      hls.levels
        .map((level, index) => ({
          id: index,
          width: Math.max(0, level.width || 0),
          height: Math.max(0, level.height || 0),
          range: rangeOf(level.videoRange, level.videoCodec),
          codec: codecName(level.videoCodec),
        }))
        .filter((variant) => variant.height > 0 || variant.width > 0),
    destroy: () => {
      hls.destroy();
      video.removeAttribute('src');
      video.load();
    },
  };
};

/** The parts of dash.js the player uses. */
type DashDescriptor = { value?: string | null } | string;
type DashTrack = {
  index: number | null;
  lang: string | null;
  labels: { text: string }[];
  roles?: DashDescriptor[] | null;
  accessibility?: DashDescriptor[] | null;
};
type DashRepresentation = { width?: number; height?: number; bandwidth?: number };
type DashPlayer = {
  initialize: (view: HTMLVideoElement, url: string, autoPlay: boolean) => void;
  on: (type: string, listener: (event: { error?: { message?: string } }) => void) => void;
  getTracksFor: (type: 'audio' | 'text') => DashTrack[];
  getCurrentTrackFor: (type: 'audio' | 'text') => DashTrack | null;
  setCurrentTrack: (track: DashTrack) => void;
  setTextTrack: (index: number) => void;
  enableText: (enable: boolean) => boolean;
  updateSettings: (settings: {
    streaming: {
      buffer?: { bufferToKeep: number };
      abr?: { maxBitrate?: { video: number }; initialBitrate?: { video: number } };
    };
  }) => void;
  reset: () => void;
  getRepresentationsByType?: (type: 'video') => DashRepresentation[];
  isDynamic?: () => boolean;
  /** kb/s. */
  getAverageThroughput?: (type: 'video') => number;
};

/** dash.js's own back buffer, and one that keeps a whole video. */
const DASH_KEEP_S = 20;
const DASH_KEEP_ALL_S = 24 * 3600;

const attachDash = async (
  video: HTMLVideoElement,
  url: string,
  events: EngineEvents,
  resolution: VideoResolution,
): Promise<MediaEngine> => {
  const dash = (await import('dashjs')) as unknown as {
    MediaPlayer: () => { create: () => DashPlayer };
  };
  const player = dash.MediaPlayer().create();
  let initialized = false;
  player.on('streamInitialized', () => {
    initialized = true;
    // Automatic switching stays at or below the preferred resolution.
    const pick = pickVariant(
      (player.getRepresentationsByType?.('video') ?? []).map((representation) => ({
        width: representation.width,
        height: representation.height,
        bitrate: representation.bandwidth,
      })),
      resolution,
    );
    if (pick?.maxKbps) {
      player.updateSettings({
        streaming: {
          abr: { maxBitrate: { video: pick.maxKbps }, initialBitrate: { video: pick.maxKbps } },
        },
      });
    }
    events.onTracks();
  });
  player.on('error', (event) => events.onFatal(event.error?.message ?? 'DASH error', 'other'));
  player.initialize(video, url, false);
  // Roles and accessibility are `{ value }` descriptors in dash.js 5, plain strings before.
  const values = (list: DashDescriptor[] | null | undefined) =>
    (list ?? []).map((item) =>
      (typeof item === 'string' ? item : (item.value ?? '')).toLowerCase(),
    );
  const tracks = (type: 'audio' | 'text') =>
    player.getTracksFor(type).map((track, index) => {
      const roles = values(track.roles);
      const commentary = roles.includes('commentary');
      const description =
        roles.includes('description') ||
        values(track.accessibility).some((value) => value === 'description' || value === '1');
      return {
        id: index,
        label: track.labels[0]?.text || track.lang || `#${index + 1}`,
        language: track.lang,
        original: roles.includes('main'),
        forced: roles.includes('forced-subtitle'),
        extra: commentary || description,
        commentary,
        description,
        // Captions (DASH's role for subtitles with the sounds too).
        sdh: type === 'text' && roles.includes('caption'),
      };
    });
  return {
    kind: 'dash',
    ...NONE,
    tracksKnown: () => initialized,
    audioTracks: () => tracks('audio'),
    audioTrack: () => {
      const current = player.getCurrentTrackFor('audio');
      return current ? player.getTracksFor('audio').indexOf(current) : -1;
    },
    setAudioTrack: (id) => {
      const track = player.getTracksFor('audio')[id];
      if (track) player.setCurrentTrack(track);
    },
    textTracks: () => tracks('text'),
    setTextTrack: (id) => {
      player.enableText(id >= 0);
      player.setTextTrack(id);
      hideTextTracks(video);
    },
    keepStart: (keep) => {
      // dash.js prunes all but the last 20 s behind the playhead by default.
      player.updateSettings({
        streaming: { buffer: { bufferToKeep: keep ? DASH_KEEP_ALL_S : DASH_KEEP_S } },
      });
    },
    isLive: () => initialized && Boolean(player.isDynamic?.()),
    bandwidthKbps: () => {
      const throughput = player.getAverageThroughput?.('video');
      return throughput && Number.isFinite(throughput) && throughput > 0
        ? Math.round(throughput)
        : null;
    },
    // dash.js picks its representations itself here: none are offered to switch to.
    destroy: () => {
      player.reset();
    },
  };
};

/** Starts `url` in `video`; adaptive streams follow `resolution`. */
export const attachMedia = (
  video: HTMLVideoElement,
  url: string,
  kind: MediaEngine['kind'],
  events: EngineEvents,
  resolution: VideoResolution = '1080p',
): Promise<MediaEngine> => {
  switch (kind) {
    case 'hls':
      return attachHls(video, url, events, resolution);
    case 'dash':
      return attachDash(video, url, events, resolution);
    default:
      return Promise.resolve(attachNative(video, url, events));
  }
};

/** The lines of the stream's own subtitles showing now (hidden text tracks). */
export const embeddedCueLines = (video: HTMLVideoElement): string[] => {
  const lines: string[] = [];
  for (const track of Array.from(video.textTracks ?? [])) {
    if (track.mode !== 'hidden' || !track.activeCues) continue;
    for (const cue of Array.from(track.activeCues)) {
      const text = (cue as VTTCue).text ?? '';
      lines.push(
        ...text
          .replace(/<[^>]*>/g, '')
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
      );
    }
  }
  return lines;
};
