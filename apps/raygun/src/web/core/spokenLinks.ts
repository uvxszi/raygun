import type {
  MediaSource,
  PodcastPicks,
  QueueItemInput,
  SpokenEntry,
  SpokenOptions,
  SpokenRequest,
} from '@raygun/bindings';
import { remoteState } from '../remoteState';
import { fail } from './context';
import type { RemoteHandler } from './index';

export type Origin = Omit<SpokenEntry, 'item'> & { device: string };
type Save = { podcastId: string; episodeId: string; positionMs: number; finished: boolean };
const linked = () => (remoteState().connected ? remoteState().deviceId : null);
const unavailable = () =>
  fail(
    'Reconnect the app that holds this episode. Both devices need a version that supports linked listening.',
  );

/** Ask for portable entries without sending any playback controls to the other player.
 * Queue sources retain their identity, even when two shows use the same enclosure URL. */
export class SpokenLinks {
  private readonly origins = new WeakMap<MediaSource, Origin>();
  private readonly writing = new Set<string>();
  private readonly pending = new Map<string, { device: string; save: Save }>();

  constructor(
    private readonly remote: () => RemoteHandler | null,
    private readonly incognito: () => boolean,
  ) {}

  origin = (source: MediaSource) => this.origins.get(source);
  attach = (source: MediaSource, origin: Origin) => this.origins.set(source, origin);

  async play(
    command: string,
    args: Record<string, unknown>,
    replace: (items: QueueItemInput[], ms: number) => void,
    enqueue: (items: QueueItemInput[], next: boolean) => void,
  ) {
    const device = linked();
    if (!device) return unavailable();
    const request: SpokenRequest =
      command === 'audiobook_play'
        ? {
            kind: 'audiobook',
            id: String(args.id),
            chapterId: typeof args.chapterId === 'string' ? args.chapterId : null,
          }
        : command === 'podcast_queue_picks'
          ? { kind: 'picks', picks: args.picks as PodcastPicks }
          : {
              kind: command === 'spoken_play_from' ? 'bookmark' : 'episode',
              episodeId: String(args.episodeId),
            };
    const answer = (await this.remote()?.('spoken_resolve', { request }, async () =>
      unavailable(),
    )) as SpokenEntry[] | null;
    if (!Array.isArray(answer) || linked() !== device) return unavailable();
    const items = answer.map(({ item, ...entry }) => {
      this.attach(item.source, { ...entry, device });
      return item;
    });
    if (command === 'podcast_queue' || command === 'podcast_queue_picks') {
      if (items.length) enqueue(items, args.next === true);
      return command === 'podcast_queue_picks' ? items.length : null;
    }
    if (!answer.length) return unavailable();
    replace(
      items,
      command === 'spoken_play_from' ? Number(args.positionMs) : (answer[0]!.resumeMs ?? 0),
    );
    return null;
  }

  /** Keep queued chapters in step with a preference changed during listening. */
  update(
    sources: MediaSource[],
    id: string,
    value: { options: SpokenOptions } | { speed: number | null },
  ) {
    for (const source of sources) {
      const origin = this.origin(source);
      if (!origin || origin.device !== linked()) continue;
      if ('options' in value) origin.options.defaultSpeed = value.options.defaultSpeed;
      if (origin.spoken.podcastId === id) Object.assign(origin, value);
    }
  }

  save(origin: Origin, positionMs: number, finished: boolean) {
    if (this.incognito()) return;
    const {
      device,
      spoken: { podcastId, episodeId },
    } = origin;
    this.pending.set(JSON.stringify([device, episodeId]), {
      device,
      save: { podcastId, episodeId, positionMs, finished },
    });
    this.flush();
  }

  /** Serialise writes per episode. A slow position update must never undo a later finish.
   * Disconnected writes stay in memory until the very same app returns. */
  flush = () => {
    if (this.incognito()) return;
    for (const [key, entry] of this.pending) {
      if (linked() !== entry.device || this.writing.has(key)) continue;
      const call = this.remote()?.('spoken_save_position', entry.save, async () => unavailable());
      if (!call) continue;
      this.writing.add(key);
      void call
        .then(
          () => {
            if (this.pending.get(key) === entry) this.pending.delete(key);
          },
          () => {
            /* Retry on the next progress event or reconnection. */
          },
        )
        .finally(() => {
          this.writing.delete(key);
          const next = this.pending.get(key);
          if (next && next !== entry) this.flush();
        });
    }
  };
}
