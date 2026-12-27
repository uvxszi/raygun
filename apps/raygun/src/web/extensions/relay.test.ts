import {
  THROUGH_RELAY,
  builtInRelay,
  netAllows,
  relayAddress,
  relayAddressOf,
  relayChoice,
  relayFetch,
  relayedUrl,
  requestTimeout,
  setRelayChoice,
} from './relay';
import { Sandbox } from './sandbox';
import type { LoadRequest } from './sandbox';
import { NEEDS_APP_PDF, NEEDS_APP_SITE, webRefusal } from './webSources';

const RELAY = 'https://relay.example.dev';

afterEach(() => {
  localStorage.clear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the relay setting', () => {
  it('applies the native request timeout to relayed requests and aborts slow ones', async () => {
    expect([undefined, 0, 28000, 61000].map(requestTimeout)).toEqual([20000, 1000, 28000, 60000]);
    vi.useFakeTimers();
    try {
      const stalled: typeof fetch = (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      const answer = relayFetch(RELAY, 'https://example.com/', { timeoutMs: 28000 }, stalled);
      const result = expect(answer).rejects.toThrow('timed out after 28000 ms');
      await vi.advanceTimersByTimeAsync(28000);
      await result;
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes https addresses (and loopback ones) without queries', () => {
    expect(relayAddressOf(' https://relay.example.dev/ ')).toBe(RELAY);
    expect(relayAddressOf('http://localhost:8787')).toBe('http://localhost:8787');
    expect(relayAddressOf('http://relay.example.dev')).toBeNull();
    expect(relayAddressOf('https://relay.example.dev/?url=x')).toBeNull();
    expect(relayAddressOf('not an address')).toBeNull();
    expect(relayAddressOf('')).toBeNull();
  });

  it('uses the built-in relay unless one is typed or the relay is off', () => {
    expect(relayAddress()).toBeNull();
    vi.stubEnv('VITE_RAYGUN_RELAY', `${RELAY}/`);
    expect(builtInRelay()).toBe(RELAY);
    expect(relayAddress()).toBe(RELAY);
    setRelayChoice({ on: true, address: 'https://mine.example/relay' });
    expect(relayAddress()).toBe('https://mine.example/relay');
    setRelayChoice({ on: false, address: 'https://mine.example/relay' });
    expect(relayAddress()).toBeNull();
    expect(relayChoice()).toEqual({ on: false, address: 'https://mine.example/relay' });
  });

  it('reads a damaged value as the default', () => {
    localStorage.setItem('raygun.web.relay', '{');
    expect(relayChoice()).toEqual({ on: true, address: '' });
  });
});

describe('gating app-only sources', () => {
  it('lets them install with a relay, never PDF books', () => {
    expect(webRefusal('dev.raygun.xkcd', ['manga.source'])).toBe(NEEDS_APP_SITE);
    expect(webRefusal('dev.raygun.xkcd', ['manga.source'], true)).toBeNull();
    expect(webRefusal('dev.raygun.archive-books', ['novel.source'], true)).toBe(NEEDS_APP_PDF);
    expect(THROUGH_RELAY).toMatch(/through the relay/);
  });
});

describe('requests through the relay', () => {
  it('asks the relay for the address and reads its answer', async () => {
    const send = vi.fn<typeof fetch>(
      async () =>
        new Response('{"num":1}', {
          headers: {
            'Content-Type': 'application/json',
            'X-Raygun-Final-Url': 'https://xkcd.com/info.0.json',
          },
        }),
    );
    const raw = await relayFetch(
      RELAY,
      'https://xkcd.com/info.0.json',
      { headers: { Accept: 'application/json', 'User-Agent': 'x' }, userAgent: 'Source/1' },
      send,
    );
    expect(send).toHaveBeenCalledWith(
      relayedUrl(RELAY, 'https://xkcd.com/info.0.json'),
      expect.objectContaining({
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/json', 'X-Raygun-User-Agent': 'Source/1' },
      }),
    );
    expect(raw).toMatchObject({
      status: 200,
      url: 'https://xkcd.com/info.0.json',
      body: '{"num":1}',
    });
    expect(raw.headers['x-raygun-final-url']).toBeUndefined();
  });

  it('keeps bytes for binary answers and redirects as asked', async () => {
    const send = vi.fn<typeof fetch>(
      async () =>
        new Response(null, {
          headers: { 'X-Raygun-Status': '302', 'X-Raygun-Location': 'https://xkcd.com/new' },
        }),
    );
    const raw = await relayFetch(RELAY, 'https://xkcd.com/old', { redirect: 'manual' }, send);
    expect(send.mock.calls[0]?.[0]).toMatch(/&redirect=manual$/);
    expect(raw.status).toBe(302);
    expect(raw.headers.location).toBe('https://xkcd.com/new');
    const picture = await relayFetch(
      RELAY,
      'https://xkcd.com/a.png',
      { binary: true },
      async () =>
        new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'image/png' } }),
    );
    expect(Array.from(picture.bytes ?? [])).toEqual([1, 2]);
  });

  it('says when the relay refuses or can’t be reached', async () => {
    await expect(
      relayFetch(
        RELAY,
        'https://example.com/',
        {},
        async () =>
          new Response('no', {
            status: 403,
            headers: { 'X-Raygun-Relay-Error': "example.com isn't on the list" },
          }),
      ),
    ).rejects.toThrow(/refused: example.com isn't on the list/);
    await expect(
      relayFetch(RELAY, 'https://xkcd.com/', {}, async () => {
        throw new TypeError('Failed to fetch');
      }),
    ).rejects.toThrow(/couldn't be reached/);
  });

  it('checks addresses against the manifest', () => {
    expect(netAllows(['xkcd.com'], 'https://xkcd.com/1/')).toBe(true);
    expect(netAllows(['*.archive.org'], 'https://ia800.us.archive.org/x')).toBe(true);
    expect(netAllows(['xkcd.com'], 'https://example.com/')).toBe(false);
    expect(netAllows(['*'], 'file:///etc/passwd')).toBe(false);
  });
});

describe('a sandbox asking for the relay', () => {
  const request: LoadRequest = {
    id: 'dev.raygun.xkcd',
    source: '',
    net: ['xkcd.com'],
    settings: {},
    storage: {},
    showNsfw: false,
    relay: true,
    viaRelay: true,
    refusedHosts: [],
  };

  const ask = (sandbox: Sandbox, url: string) => {
    const frame = document.querySelector<HTMLIFrameElement>(
      'iframe[title="Raygun source dev.raygun.xkcd"]',
    );
    const target = frame?.contentWindow;
    if (!target) throw new Error('no sandbox frame');
    const answers = vi.spyOn(target, 'postMessage').mockImplementation(() => undefined);
    window.dispatchEvent(
      new MessageEvent('message', {
        source: target,
        data: { raygunSandbox: true, type: 'relay', id: 7, url, init: {} },
      }),
    );
    return { answers, done: () => vi.waitFor(() => expect(answers).toHaveBeenCalled()), sandbox };
  };

  it('sends allowed addresses through the relay and refuses others', async () => {
    setRelayChoice({ on: true, address: RELAY });
    const fetched = vi.fn<typeof fetch>(
      async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }),
    );
    vi.stubGlobal('fetch', fetched);
    const sandbox = new Sandbox(request, () => undefined);
    try {
      const allowed = ask(sandbox, 'https://xkcd.com/1/');
      await allowed.done();
      expect(fetched.mock.calls[0]?.[0]).toBe(relayedUrl(RELAY, 'https://xkcd.com/1/'));
      expect(allowed.answers).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'relayAnswer',
          id: 7,
          raw: expect.objectContaining({ body: 'page' }),
        }),
        '*',
      );
      allowed.answers.mockRestore();
      const refused = ask(sandbox, 'https://example.com/');
      await refused.done();
      expect(refused.answers).toHaveBeenCalledWith(
        expect.objectContaining({ id: 7, error: expect.stringMatching(/its permissions/) }),
        '*',
      );
      expect(fetched).toHaveBeenCalledTimes(1);
    } finally {
      sandbox.dispose();
    }
  });
});
