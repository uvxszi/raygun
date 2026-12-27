import type { EngineCommand, EngineEvent, EngineReport } from '@raygun/bindings';

import { LoudnessMeter } from './loudness';
import { elementSound } from './soundGraph';
import type { DeckAudio, SoundBackend } from './soundGraph';

/** The parts of HTMLMediaElement the engine uses, so tests can supply a fake. */
export type MediaElementLike = Pick<
  HTMLMediaElement,
  | 'src'
  | 'currentTime'
  | 'volume'
  | 'playbackRate'
  | 'defaultPlaybackRate'
  | 'duration'
  | 'error'
  | 'paused'
  | 'play'
  | 'pause'
  | 'load'
  | 'removeAttribute'
  | 'addEventListener'
  | 'removeEventListener'
>;

const PROGRESS_INTERVAL_MS = 250;
/** How often loudness is sampled, ms (one 100 ms step of the meter). */
const METER_STEP_MS = 100;
/** A song measured this long reports its loudness, s ... */
const MEASURED_ENOUGH_S = 45;
/** ... and one that ends sooner does if it played at least this long. */
const MEASURED_AT_LEAST_S = 10;
/** Live levelling starts after this much sound, s, and follows the meter every second. */
const LEVEL_AFTER_S = 3;
/** Live levelling's limits, dB: never boost a quiet song more, nor cut a loud one more. */
const LEVEL_BOOST_DB = 10;
const LEVEL_CUT_DB = 20;
/**
 * A song that starts on a cut fades in over this long once its sound starts, ms, and one cut off
 * while it sounds fades out over it (M46.53): both happen mid-wave, and a jump between silence
 * and full level clicks.
 */
export const DECLICK_MS = 15;

const hostOf = (url: string): string | null => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.host : null;
  } catch {
    return null;
  }
};

const MEDIA_ERROR_MESSAGES: Record<number, string> = {
  1: 'Playback was aborted',
  2: 'A network error interrupted playback',
  3: 'The media could not be decoded',
  4: 'The media format is not supported or the source is unreachable',
};

/** A stream put into a media element by a reader of its own, and how to let it go. */
export type StreamAttachment = { destroy: () => void };

/**
 * Puts an HLS playlist into `media`; `failed` hears why it can't go on. Rust links the playlist
 * through its proxy's `/media/` route, which brings the pieces through the proxy too.
 */
export type AttachHls = (
  media: MediaElementLike,
  url: string,
  failed: (message: string) => void,
) => Promise<StreamAttachment>;

/** HLS through hls.js (loaded when first needed), else the webview's own HLS. */
export const attachHls: AttachHls = async (media, url, failed) => {
  const { default: Hls } = await import('hls.js');
  if (!Hls.isSupported()) {
    media.src = url;
    return { destroy: () => undefined };
  }
  // A song is a few minutes of sound: no worker to start, and little kept behind.
  const hls = new Hls({ enableWorker: false, backBufferLength: 30 });
  let recovered = false;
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
      data.details !== Hls.ErrorDetails.MANIFEST_LOAD_ERROR
    ) {
      recovered = true;
      hls.startLoad();
      return;
    }
    const status = data.response?.code;
    const words = data.error?.message || data.details;
    failed(status ? `${words} (HTTP ${status})` : words);
  });
  hls.loadSource(url);
  hls.attachMedia(media as HTMLMediaElement);
  return { destroy: () => hls.destroy() };
};

/** An element and the sound path it plays through. */
type Pair = { media: MediaElementLike; audio: DeckAudio };

/** One of the two players: a crossfade plays both, the old one fading out. */
type Deck = {
  /** The pair it plays through now: `graph` (Web Audio, CORS asked for) or `plain`. */
  media: MediaElementLike;
  audio: DeckAudio;
  graph: Pair;
  /**
   * An element that doesn't ask for CORS, playing as it is (no equalizer or measuring): for
   * addresses whose site refuses web pages' reads, which a Web Audio element can't play at all.
   */
  plain: Pair | null;
  /** Its load's address, autoplay and whether it moved to `plain` already. */
  url: string | null;
  autoplay: boolean;
  /** The load it plays, or null once it's stopped or fading out. */
  loadId: number | null;
  pendingStartMs: number;
  /** Its song's end trim, ms. */
  endMs: number | null;
  endTimer: ReturnType<typeof setTimeout> | null;
  /** Stops it once its fade-out is over. */
  stopTimer: ReturnType<typeof setTimeout> | null;
  /** Its song's gain from Rust (volume and known loudness), and the live levelling on top. */
  gainDb: number;
  liveDb: number;
  measure: boolean;
  meter: LoudnessMeter;
  /** It reached its end trim: the pause that follows isn't the listener's. */
  finished: boolean;
  /** Its song started on a cut: it fades in over a few ms once its sound starts. */
  rampIn: boolean;
  /** The HLS reader feeding it, while its song comes in pieces. */
  stream: StreamAttachment | null;
  /** A live station: no seeking, no end trim, no length. */
  live: boolean;
};

/**
 * Plays streams in webview media elements on behalf of the Rust playback service
 * (ARCHITECTURE §6.2). It executes engine commands and reports what the current element does,
 * tagging every report with the current load id so the service can drop reports about replaced
 * tracks. Two elements take turns (M46.12): a crossfade starts the new one while the old one
 * fades out. Sound goes through `backend`: Web Audio's graph with the equalizer and effects, or
 * the bare elements.
 */
export class Html5Engine {
  private loadId: number | null = null;
  private lastProgressAt = Number.NEGATIVE_INFINITY;
  private readonly decks: [Deck, Deck];
  /** The deck playing now; loads alternate, so the first song goes to the first deck. */
  private current = 1;
  private normalize = false;
  private target = -14;
  private steps = 0;
  /** Measures loudness while a song plays; stopped otherwise, so an idle engine never wakes. */
  private meterTimer: ReturnType<typeof setInterval> | null = null;
  private readonly cleanups: (() => void)[] = [];

  constructor(
    medias: [MediaElementLike, MediaElementLike],
    private readonly report: (report: EngineReport) => void,
    private readonly now: () => number = () => Date.now(),
    private readonly backend: SoundBackend = elementSound(),
    private readonly hls: AttachHls = attachHls,
    plain: [MediaElementLike, MediaElementLike] | null = null,
  ) {
    const bare = plain ? elementSound() : null;
    this.decks = [
      this.makeDeck(
        medias[0],
        plain && bare ? { media: plain[0], audio: bare.deck(plain[0] as HTMLMediaElement) } : null,
      ),
      this.makeDeck(
        medias[1],
        plain && bare ? { media: plain[1], audio: bare.deck(plain[1] as HTMLMediaElement) } : null,
      ),
    ];
    this.bare = bare;
  }

  /** The plain elements' sound (their volume), when there are plain elements. */
  private readonly bare: SoundBackend | null;
  /** Hosts whose files a CORS-asking element couldn't play this run: they load plain at once. */
  private readonly plainHosts = new Set<string>();

  /** Whether the loudness meter's timer runs (tests). */
  get metering() {
    return this.meterTimer !== null;
  }

  private startMeter() {
    this.meterTimer ??= setInterval(() => this.measure(), METER_STEP_MS);
  }

  private stopMeter() {
    if (this.meterTimer === null) return;
    clearInterval(this.meterTimer);
    this.meterTimer = null;
  }

  private makeDeck(media: MediaElementLike, plain: Pair | null): Deck {
    const graph: Pair = { media, audio: this.backend.deck(media as HTMLMediaElement) };
    const deck: Deck = {
      media,
      audio: graph.audio,
      graph,
      plain,
      url: null,
      autoplay: false,
      loadId: null,
      pendingStartMs: 0,
      endMs: null,
      endTimer: null,
      stopTimer: null,
      gainDb: 0,
      liveDb: 0,
      measure: false,
      meter: new LoudnessMeter(),
      finished: false,
      rampIn: false,
      stream: null,
      live: false,
    };
    const listeners: [string, () => void][] = [
      ['loadedmetadata', () => this.onLoadedMetadata(deck)],
      ['durationchange', () => this.sendProgress(deck, true)],
      [
        'timeupdate',
        () => {
          this.rampIn(deck);
          this.sendProgress(deck, false);
        },
      ],
      ['seeked', () => this.onSeeked(deck)],
      [
        'playing',
        () => {
          // A context still asleep would play it without a sound.
          this.backend.resume();
          this.rampIn(deck);
          this.startMeter();
          this.scheduleEnd(deck);
          this.emitFrom(deck, { type: 'playing' });
        },
      ],
      [
        'pause',
        () => {
          this.clearEnd(deck);
          if (!deck.finished) this.emitFrom(deck, { type: 'paused' });
        },
      ],
      ['waiting', () => this.emitFrom(deck, { type: 'buffering' })],
      ['ended', () => this.finish(deck, false)],
      ['error', () => this.onError(deck)],
    ];
    for (const element of plain ? [media, plain.media] : [media]) {
      for (const [type, listener] of listeners) {
        // Only the element the deck plays through now speaks for it.
        const heard = () => {
          if (deck.media === element) listener();
        };
        element.addEventListener(type, heard);
        this.cleanups.push(() => element.removeEventListener(type, heard));
      }
    }
    return deck;
  }

  private get deck(): Deck {
    return this.decks[this.current] as Deck;
  }

  handle(command: EngineCommand) {
    switch (command.type) {
      case 'load':
        this.load(command);
        break;
      case 'play':
        this.backend.resume();
        this.deck.autoplay = true;
        this.play(this.deck);
        break;
      case 'pause':
        // A song still fading out stops with the one fading in.
        this.retire(this.decks[1 - this.current] as Deck, 0);
        this.deck.autoplay = false;
        this.deck.media.pause();
        break;
      case 'seek':
        if (!this.deck.live) this.deck.media.currentTime = (command.positionMs ?? 0) / 1000;
        break;
      case 'setVolume':
        this.backend.setVolume(command.volume ?? 1);
        this.bare?.setVolume(command.volume ?? 1);
        break;
      case 'setRate':
        // The default survives new sources, which reset the rate to it (M46.8).
        // A tempo: the pitch stays (the pitch shifter in `soundGraph` moves it on its own).
        for (const deck of this.decks) {
          const media = deck.media as MediaElementLike & { preservesPitch?: boolean };
          if ('preservesPitch' in media) media.preservesPitch = true;
          media.defaultPlaybackRate = command.rate ?? 1;
          media.playbackRate = command.rate ?? 1;
        }
        this.scheduleEnd(this.deck);
        break;
      case 'setEffects':
        this.backend.apply(command.sound);
        this.normalize = command.sound.normalize ?? false;
        this.target = command.sound.normalizeTarget ?? -14;
        break;
      case 'setTrackGain':
        this.deck.gainDb = command.gainDb ?? 0;
        this.deck.audio.setGain(this.deck.gainDb + this.deck.liveDb, 300);
        break;
      case 'setEnd':
        this.deck.endMs = this.deck.live ? null : (command.endMs ?? null);
        this.scheduleEnd(this.deck);
        break;
      case 'fadeOut':
        // Another engine (YouTube's embed) takes over; this song fades away under it.
        this.loadId = null;
        this.retire(this.deck, command.fadeMs ?? 0);
        break;
      case 'stop':
        this.loadId = null;
        for (const deck of this.decks) this.retire(deck, 0);
        break;
      // A station's "now playing" title reaches the media session through Rust's state.
      case 'loadYouTube':
      case 'nowPlaying':
        break;
    }
  }

  dispose() {
    this.stopMeter();
    for (const deck of this.decks) {
      this.clearEnd(deck);
      if (deck.stopTimer) clearTimeout(deck.stopTimer);
      deck.loadId = null;
      this.detach(deck);
    }
    for (const cleanup of this.cleanups) cleanup();
  }

  /** Lets a deck's HLS reader go. */
  private detach(deck: Deck) {
    deck.stream?.destroy();
    deck.stream = null;
  }

  private load(command: Extract<EngineCommand, { type: 'load' }>) {
    const previous = this.deck;
    const live = command.live ?? false;
    // A live station never crossfades.
    const fadeMs = live ? 0 : (command.fadeMs ?? 0);
    const fading = fadeMs > 0 && previous.loadId !== null && !previous.media.paused;
    this.retire(previous, fading ? fadeMs : 0);
    this.current = 1 - this.current;
    const deck = this.deck;
    this.clearEnd(deck);
    if (deck.stopTimer) clearTimeout(deck.stopTimer);
    deck.stopTimer = null;
    deck.loadId = command.loadId;
    deck.live = live;
    deck.pendingStartMs = live ? 0 : (command.startMs ?? 0);
    deck.endMs = live ? null : (command.endMs ?? null);
    deck.gainDb = command.gainDb ?? 0;
    deck.liveDb = 0;
    deck.measure = command.measure;
    deck.meter = new LoudnessMeter();
    deck.finished = false;
    deck.audio.setGain(deck.gainDb);
    // From silence either way: over the crossfade, or over a few ms once its sound starts.
    deck.audio.setFade(0);
    deck.rampIn = !fading;
    this.loadId = command.loadId;
    this.lastProgressAt = Number.NEGATIVE_INFINITY;
    this.backend.setVolume(command.volume ?? 1);
    this.bare?.setVolume(command.volume ?? 1);
    deck.url = command.url;
    deck.autoplay = command.autoplay;
    this.use(
      deck,
      !command.hls && this.plainHosts.has(hostOf(command.url) ?? '') ? deck.plain : deck.graph,
    );
    if (!command.hls) {
      deck.media.src = command.url;
      this.emitFrom(deck, { type: 'buffering' });
      if (command.autoplay) this.start(deck);
      if (fading) deck.audio.fadeTo(1, fadeMs);
      return;
    }
    this.emitFrom(deck, { type: 'buffering' });
    if (fading) deck.audio.fadeTo(1, fadeMs);
    // In HLS pieces: its reader takes the element once it's loaded; a newer load meanwhile
    // has it let go at once.
    const loadId = command.loadId;
    const failed = (message: string) => {
      if (deck.loadId === loadId) this.emitFrom(deck, { type: 'error', message });
    };
    this.hls(deck.media, command.url, failed)
      .then((stream) => {
        if (deck.loadId !== loadId) {
          stream.destroy();
          return;
        }
        deck.stream = stream;
        if (command.autoplay) this.start(deck);
      })
      .catch((error: unknown) => failed(String(error)));
  }

  private start(deck: Deck) {
    this.backend.resume();
    this.play(deck);
  }

  /**
   * Lets a deck go: fades it out over `fadeMs` (a cut, over a few ms), then stops it; one that
   * isn't sounding stops at once.
   */
  private retire(deck: Deck, fadeMs: number) {
    deck.loadId = null;
    deck.rampIn = false;
    this.clearEnd(deck);
    if (deck.stopTimer) clearTimeout(deck.stopTimer);
    deck.stopTimer = null;
    const stop = () => {
      deck.stopTimer = null;
      deck.media.pause();
      this.detach(deck);
      deck.media.removeAttribute('src');
      deck.media.load();
    };
    if (!deck.media.paused) {
      const ms = fadeMs > 0 ? fadeMs : DECLICK_MS;
      deck.audio.fadeTo(0, ms);
      deck.stopTimer = setTimeout(stop, ms + 50);
    } else if (deck.media.src || deck.stream) {
      stop();
    }
  }

  /** A song that started on a cut rises from silence, once its sound starts. */
  private rampIn(deck: Deck) {
    if (!deck.rampIn || deck.loadId === null || deck.media.paused) return;
    deck.rampIn = false;
    deck.audio.fadeTo(1, DECLICK_MS);
  }

  private play(deck: Deck) {
    const loadId = deck.loadId;
    const element = deck.media;
    element
      .play()
      .then(() => {
        // Playing already, it says nothing more; the player shows loading after a Play until it
        // hears that it plays.
        if (
          loadId !== null &&
          loadId === deck.loadId &&
          element === deck.media &&
          !element.paused
        ) {
          this.rampIn(deck);
          this.emitFrom(deck, { type: 'playing' });
        }
      })
      .catch((error: unknown) => {
        // A newer load or pause interrupting play() is normal, not a failure.
        if (error instanceof DOMException && error.name === 'AbortError') {
          return;
        }
        if (loadId === null || loadId !== deck.loadId || element !== deck.media) return;
        // The webview wants a tap before it plays: the song is fine, and waits paused, so the
        // player shows Play instead of a Pause that does nothing (and doesn't skip the song).
        if (error instanceof DOMException && error.name === 'NotAllowedError') {
          this.emitFrom(deck, { type: 'paused' });
          return;
        }
        this.emitFrom(deck, { type: 'error', message: String(error) });
      });
  }

  private onLoadedMetadata(deck: Deck) {
    if (deck.pendingStartMs > 0) {
      deck.media.currentTime = deck.pendingStartMs / 1000;
      deck.pendingStartMs = 0;
    }
    this.sendProgress(deck, true);
  }

  private onSeeked(deck: Deck) {
    this.scheduleEnd(deck);
    this.sendProgress(deck, true);
  }

  /** Puts the deck on `pair` (when there is one), the other element let go. */
  private use(deck: Deck, pair: Pair | null) {
    if (!pair || deck.media === pair.media) return;
    const left = deck.media;
    deck.media = pair.media;
    deck.media.defaultPlaybackRate = left.defaultPlaybackRate;
    deck.media.playbackRate = left.playbackRate;
    left.pause();
    if (left.src) {
      left.removeAttribute('src');
      left.load();
    }
    deck.audio = pair.audio;
    deck.audio.setGain(deck.gainDb);
    deck.audio.setFade(deck.rampIn ? 0 : 1);
  }

  /**
   * A file another site serves that a CORS-asking element couldn't load: that site likely refuses
   * web pages' reads (Raygun on the web has no proxy), which an element that doesn't ask can still
   * play. The deck moves to its plain element, from where it was.
   */
  private playPlain(deck: Deck): boolean {
    const host = deck.url && !deck.stream ? hostOf(deck.url) : null;
    if (!host || !deck.plain || deck.media === deck.plain.media || deck.loadId === null)
      return false;
    if (typeof location !== 'undefined' && host === location.host) return false;
    this.plainHosts.add(host);
    const at = deck.media.currentTime;
    this.use(deck, deck.plain);
    if (!deck.live && at > 0) deck.pendingStartMs = at * 1000;
    deck.media.src = deck.url as string;
    if (deck.autoplay) this.start(deck);
    return true;
  }

  private onError(deck: Deck) {
    const code = deck.media.error?.code ?? 0;
    // Network or "unsupported/unreachable": what a CORS refusal looks like to the element.
    if ((code === 2 || code === 4) && this.playPlain(deck)) return;
    this.emitFrom(deck, {
      type: 'error',
      message: MEDIA_ERROR_MESSAGES[code] ?? 'Playback failed',
    });
  }

  /** Waits for the song's end trim, while it plays. */
  private scheduleEnd(deck: Deck) {
    this.clearEnd(deck);
    if (deck.endMs === null || deck.loadId === null || deck.media.paused) return;
    const rate = deck.media.playbackRate || 1;
    const remaining = (deck.endMs - deck.media.currentTime * 1000) / rate;
    if (remaining <= 0) {
      this.finish(deck, true);
      return;
    }
    deck.endTimer = setTimeout(() => this.scheduleEnd(deck), remaining);
  }

  private clearEnd(deck: Deck) {
    if (deck.endTimer) clearTimeout(deck.endTimer);
    deck.endTimer = null;
  }

  /** The song is over, at its end or its end trim: report what was measured, then the end. */
  private finish(deck: Deck, trimmed: boolean) {
    if (deck.loadId === null || deck.finished) return;
    deck.finished = true;
    this.clearEnd(deck);
    if (deck.measure && deck.meter.seconds >= MEASURED_AT_LEAST_S) this.reportLoudness(deck);
    if (trimmed) deck.media.pause();
    this.emitFrom(deck, { type: 'ended' });
  }

  /** Samples the playing deck's loudness, levels it live, and reports it once it's known. */
  private measure() {
    const deck = this.deck;
    if (this.decks.every((each) => each.media.paused)) {
      // Nothing plays: the timer starts again with the next song that does.
      this.stopMeter();
      return;
    }
    if (!deck.measure || deck.loadId === null || deck.media.paused) return;
    const power = deck.audio.power();
    if (power === null) return;
    deck.meter.add(power);
    this.steps += 1;
    if (this.normalize && deck.meter.seconds >= LEVEL_AFTER_S && this.steps % 10 === 0) {
      const lufs = deck.meter.integrated();
      if (lufs !== null) {
        deck.liveDb = Math.max(-LEVEL_CUT_DB, Math.min(LEVEL_BOOST_DB, this.target - lufs));
        deck.audio.setGain(deck.gainDb + deck.liveDb, 1500);
      }
    }
    if (deck.meter.seconds >= MEASURED_ENOUGH_S) this.reportLoudness(deck);
  }

  private reportLoudness(deck: Deck) {
    deck.measure = false;
    const lufs = deck.meter.integrated();
    if (lufs !== null) this.emitFrom(deck, { type: 'loudness', lufs });
  }

  private sendProgress(deck: Deck, force: boolean) {
    if (deck !== this.deck) return;
    const position = deck.media.currentTime * 1000;
    if (deck.endMs !== null && position >= deck.endMs) {
      this.finish(deck, true);
      return;
    }
    const now = this.now();
    if (!force && now - this.lastProgressAt < PROGRESS_INTERVAL_MS) {
      return;
    }
    this.lastProgressAt = now;
    const duration = deck.media.duration;
    this.emitFrom(deck, {
      type: 'progress',
      positionMs: position,
      durationMs: !deck.live && Number.isFinite(duration) ? duration * 1000 : null,
    });
  }

  /** Reports for the current deck's load; a deck fading out says nothing. */
  private emitFrom(deck: Deck, event: EngineEvent) {
    if (deck === this.deck && deck.loadId !== null && deck.loadId === this.loadId) {
      this.report({ loadId: deck.loadId, event });
    }
  }
}
