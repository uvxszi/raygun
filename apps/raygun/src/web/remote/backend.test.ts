import type { RemoteHandler } from '../core';
import { remoteControls, remoteState } from '../remoteState';
import { ByteStream, readFrame, writeFrame } from '../sync/channel';
import type { Connection, PeerRecord } from '../sync/engine';
import { Handshake, generateKeyPair } from '../sync/noise';
import type { CipherState, KeyPair } from '../sync/noise';
import { toHex } from '../sync/protocol';
import { RemoteBackend } from './backend';
import { FRAME_PLAIN, KIND_BODY, KIND_LAST } from './channel';

const BASE = 'https://example.org/raygun/';
const PROXY = 'http://127.0.0.1:41234';
const EMPTY = new Uint8Array(0);

type Message = Record<string, unknown>;

/** A linked app's end of the back-end channel (raygun-app web_remote.rs), answering as `answer` says. */
class FakeApp {
  private sending!: CipherState;
  private receiving!: CipherState;
  readonly received: Message[] = [];

  constructor(
    private readonly stream: ByteStream,
    private readonly identity: KeyPair,
    private readonly answer: (message: Message, app: FakeApp) => void,
  ) {}

  async run() {
    const handshake = new Handshake(false, this.identity);
    handshake.read(await readFrame(this.stream));
    writeFrame(this.stream, handshake.write());
    handshake.read(await readFrame(this.stream));
    const transport = handshake.transport();
    this.sending = transport.send;
    this.receiving = transport.receive;
    this.send({ t: 'welcome', deviceId: 'laptop', name: 'Laptop', proxy: PROXY });
    for (;;) {
      const plain = this.receiving.decrypt(EMPTY, await readFrame(this.stream));
      const message = JSON.parse(new TextDecoder().decode(plain.subarray(1))) as Message;
      this.received.push(message);
      this.answer(message, this);
    }
  }

  send(message: Message) {
    const bytes = new TextEncoder().encode(JSON.stringify(message));
    expect(bytes.length).toBeLessThan(FRAME_PLAIN);
    const plain = new Uint8Array(bytes.length + 1);
    plain[0] = KIND_LAST;
    plain.set(bytes, 1);
    writeFrame(this.stream, this.sending.encrypt(EMPTY, plain));
  }

  body(id: number, bytes: Uint8Array) {
    const plain = new Uint8Array(bytes.length + 5);
    plain[0] = KIND_BODY;
    new DataView(plain.buffer).setUint32(1, id);
    plain.set(bytes, 5);
    writeFrame(this.stream, this.sending.encrypt(EMPTY, plain));
  }
}

const appIdentity = generateKeyPair();
const pageIdentity = generateKeyPair();

const peer: PeerRecord = {
  deviceId: 'laptop',
  name: 'Laptop',
  publicKey: toHex(appIdentity.publicKey),
  invite: {
    name: 'Laptop',
    deviceId: 'laptop',
    publicKey: toHex(appIdentity.publicKey),
    code: '',
    ufrag: 'ufrag',
    pwd: 'password-password-pass',
    fingerprint: 'ab'.repeat(32),
    port: 8840,
    hosts: ['192.168.1.20'],
  },
  pairedAt: 1,
  lastSyncAt: 2,
  sentSeq: 0,
  kinds: [],
};

/** An app that answers search commands, refuses its own settings, and serves one cover. */
const answers = (message: Message, app: FakeApp) => {
  const id = message.id as number;
  if (message.t === 'call') {
    if (message.cmd === 'settings_reset') app.send({ t: 'result', id, denied: 'only there' });
    else if (message.cmd === 'broken') app.send({ t: 'result', id, err: 'That source failed' });
    else {
      app.send({
        t: 'result',
        id,
        ok: { cmd: message.cmd, args: message.args, cover: `${PROXY}/cover/abc` },
      });
    }
  } else if (message.t === 'resolve') {
    const item = message.item as { title: string };
    if (item.title === 'Nowhere') app.send({ t: 'result', id, err: 'no stream was found' });
    else
      app.send({
        t: 'result',
        id,
        ok: { kind: 'url', url: `${PROXY}/media/t/https/x/a.m3u8`, hls: true },
      });
  } else if (message.t === 'fetch') {
    app.send({ t: 'head', id, status: 200, headers: { 'content-type': 'image/png' } });
    app.body(id, Uint8Array.of(1, 2, 3));
    app.send({ t: 'end', id });
  }
};

const setup = (answer = answers, identity = appIdentity) => {
  const apps: FakeApp[] = [];
  const closers: Array<() => void> = [];
  const connect = async (): Promise<Connection> => {
    const near: ByteStream = new ByteStream((bytes) => queueMicrotask(() => far.push(bytes)));
    const far: ByteStream = new ByteStream((bytes) => queueMicrotask(() => near.push(bytes)));
    const app = new FakeApp(far, identity, answer);
    apps.push(app);
    void app.run().catch(() => undefined);
    const close = () => {
      near.close();
      far.close();
    };
    closers.push(close);
    return { stream: near, close };
  };
  const emitted: Array<[string, unknown]> = [];
  const local = vi.fn(async (...call: [string, unknown?]) => `local ${call[0]}`);
  const backend = new RemoteBackend({
    core: {
      sync: { peers: () => [peer], identity: pageIdentity } as never,
      invoke: (command, args) => local(command, args as never),
    },
    emit: (event, payload) => emitted.push([event, payload]),
    base: BASE,
    connect,
    storage: null,
  });
  const invoke = backend.wrap(async (command, args) => {
    const remote = handlerOf()?.(command, args, () => local(command, args as never));
    return remote ?? local(command, args as never);
  });
  return { backend, apps, closers, emitted, local, invoke };
};

/** The handler the backend set on the web core. */
const core = vi.hoisted(() => ({ handler: null as RemoteHandler | null }));
const handlerOf = () => core.handler;
vi.mock('../core', () => ({
  setRemoteHandler: (handler: RemoteHandler | null) => {
    core.handler = handler;
  },
  setRemoteFinder: () => undefined,
}));

let stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops) stop();
  stops = [];
});

const started = async (answer = answers) => {
  const test = setup(answer);
  test.backend.start();
  stops.push(() => test.backend.stop());
  await vi.waitFor(() => expect(remoteState().connected).toBe(true));
  return test;
};

describe('a linked app as the back end', () => {
  it('runs commands on the app, with links made the page’s both ways', async () => {
    const { invoke, apps } = await started();
    expect(remoteState()).toMatchObject({ device: 'Laptop', enabled: true, available: true });
    const answer = await invoke('catalog_search', {
      query: 'moon',
      cover: `${BASE}__remote/cover/old`,
    });
    expect(answer).toEqual({
      cmd: 'catalog_search',
      args: { query: 'moon', cover: `${BASE}__remote/cover/old` },
      cover: `${BASE}__remote/cover/abc`,
    });
    // The app got its own form.
    expect(apps[0]?.received.find((message) => message.cmd === 'catalog_search')?.args).toEqual({
      query: 'moon',
      cover: `${PROXY}/cover/old`,
    });
  });

  it('keeps the page’s own commands, and those the app refuses, in the page', async () => {
    const { invoke, local } = await started();
    expect(await invoke('favorites_list', {})).toBe('local favorites_list');
    expect(await invoke('settings_reset', {})).toBe('local settings_reset');
    expect(local).toHaveBeenCalledWith('settings_reset', {});
    await expect(invoke('broken', {})).rejects.toBe('That source failed');
  });

  it('passes the app’s events on, and fetches its pictures', async () => {
    const { backend, apps, emitted } = await started();
    apps[0]?.send({
      t: 'event',
      event: 'search-progress-event',
      payload: { cover: `${PROXY}/cover/z` },
    });
    await vi.waitFor(() =>
      expect(emitted).toContainEqual([
        'search-progress-event',
        { cover: `${BASE}__remote/cover/z` },
      ]),
    );
    const request = { id: 'v', url: `${PROXY}/media/t/https/x/v.m3u8` };
    apps[0]?.send({
      t: 'event',
      event: 'video-player-event',
      payload: { kind: 'open', json: JSON.stringify(request) },
    });
    await vi.waitFor(() =>
      expect(emitted).toContainEqual([
        'video-player-event',
        {
          kind: 'open',
          json: JSON.stringify({ id: 'v', url: `${BASE}__remote/media/t/https/x/v.m3u8` }),
        },
      ]),
    );
    const piece = await backend.fetch('cover/abc', null);
    expect(piece).toEqual({
      status: 200,
      headers: { 'content-type': 'image/png' },
      body: Uint8Array.of(1, 2, 3),
    });
  });

  it('finds songs through the app, played from the page’s paths', async () => {
    const { backend } = await started();
    const item = (title: string, source: unknown) =>
      ({
        id: '1',
        title,
        artist: 'A',
        album: null,
        durationMs: null,
        artworkUrl: null,
        source,
      }) as never;
    const lookup = { kind: 'lookup', title: 'Song', artist: 'A', album: null, durationMs: null };
    expect(await backend.streamFor(item('Song', lookup))).toEqual({
      kind: 'url',
      url: `${BASE}__remote/media/t/https/x/a.m3u8`,
      hls: true,
      label: 'Laptop',
    });
    expect(await backend.streamFor(item('Nowhere', lookup))).toBeNull();
    // Other sites' addresses go through the app (many refuse web pages); the page's own play here.
    expect(
      await backend.streamFor(
        item('Song', { kind: 'url', url: 'https://a.org/s.mp3', headers: {} }),
      ),
    ).not.toBeNull();
    expect(
      await backend.streamFor(
        item('Song', { kind: 'url', url: `${BASE}songs/s.mp3`, headers: {} }),
      ),
    ).toBeNull();
    expect(await backend.streamFor(item('Song', { kind: 'youTube', videoId: 'v' }))).toBeNull();
  });

  it('answers in the page when the app goes away, and connects again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { invoke, closers } = await started();
      closers[0]?.();
      await vi.waitFor(() => expect(remoteState().connected).toBe(false));
      expect(await invoke('catalog_search', {})).toBe('local catalog_search');
      await vi.advanceTimersByTimeAsync(3_000);
      await vi.waitFor(() => expect(remoteState().connected).toBe(true));
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays in the page while switched off', async () => {
    const test = setup();
    test.backend.start();
    stops.push(() => test.backend.stop());
    await vi.waitFor(() => expect(remoteState().connected).toBe(true));
    remoteControls()?.setEnabled(false);
    expect(remoteState()).toMatchObject({ enabled: false, connected: false });
    expect(await test.invoke('catalog_search', {})).toBe('local catalog_search');
  });

  it('discards a late connection after switching between two devices with the same name', async () => {
    const second = { ...peer, deviceId: 'second', invite: { ...peer.invite, deviceId: 'second' } };
    let release!: (connection: Connection) => void;
    const close = vi.fn();
    const calls: string[] = [];
    const backend = new RemoteBackend({
      core: {
        sync: { peers: () => [peer, second], identity: pageIdentity } as never,
        invoke: vi.fn(),
      },
      emit: vi.fn(),
      base: BASE,
      storage: null,
      connect: async (invite) => {
        calls.push(invite.deviceId);
        if (invite.deviceId === second.deviceId) throw new Error('Second device is offline');
        return new Promise<Connection>((resolve) => {
          release = resolve;
        });
      },
    });
    backend.start();
    stops.push(() => backend.stop());
    const opening = backend.tryNow();
    remoteControls()?.choose(second.deviceId);
    await backend.tryNow();
    expect(calls).toEqual([peer.deviceId, second.deviceId]);
    release({ stream: new ByteStream(() => undefined), close });
    await opening;
    expect(close).toHaveBeenCalledTimes(1);
    expect(remoteState()).toMatchObject({
      connected: false,
      deviceId: second.deviceId,
      error: 'Second device is offline',
    });
  });

  it('does not redirect an in-flight write locally after a deliberate disconnect', async () => {
    const { backend, apps } = await started(() => undefined);
    const fallback = vi.fn(async () => null);
    const writing = backend.handle('spoken_set_options', { id: 'example' }, fallback);
    await vi.waitFor(() => expect(apps[0]?.received[0]?.cmd).toBe('spoken_set_options'));
    remoteControls()?.setEnabled(false);
    await expect(writing).rejects.toThrow('linked device changed');
    expect(fallback).not.toHaveBeenCalled();
  });

  it('only repeats safe lookups in the browser when a connection drops during a write', async () => {
    const { backend, apps, closers } = await started(() => undefined);
    const saveHere = vi.fn(async () => null);
    const searchHere = vi.fn(async () => ['local match']);
    const save = backend.handle('podcast_set_speed', { id: 'same-id', speed: 1.75 }, saveHere);
    const search = backend.handle('catalog_search', { query: 'one' }, searchHere);
    await vi.waitFor(() => expect(apps[0]?.received).toHaveLength(2));
    const results = Promise.allSettled([save, search]);
    closers[0]?.();
    const [write, lookup] = await results;
    expect(saveHere).not.toHaveBeenCalled();
    expect(write).toMatchObject({ status: 'rejected', reason: expect.any(Error) });
    expect(lookup).toEqual({ status: 'fulfilled', value: ['local match'] });
    expect(searchHere).toHaveBeenCalledTimes(1);
  });

  it('never uses an app whose key changed', async () => {
    const test = setup(answers, generateKeyPair());
    test.backend.start();
    stops.push(() => test.backend.stop());
    await vi.waitFor(() => expect(remoteState().error).toMatch(/isn't Laptop any more/));
    expect(remoteState().connected).toBe(false);
    expect(await test.invoke('catalog_search', {})).toBe('local catalog_search');
  });
});
