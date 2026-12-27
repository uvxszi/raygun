// The optional web relay (docs/WEB.md "Relay", tools/web-relay): an address a source's request
// can go through when its site doesn't let web pages read it (no CORS). Set at build time
// (`VITE_RAYGUN_RELAY`) or typed in Settings → Browse, kept in this browser only. The page makes
// the relayed requests, not the sandboxes: a sandbox's opaque origin is `null`, and the relay
// answers only Raygun's own origin.

const KEY = 'raygun.web.relay';

/** What the person chose: whether to use a relay, and an address of their own (empty = built in). */
export type RelayChoice = { on: boolean; address: string };

/** How a source that needs the relay is described while one is set. */
export const THROUGH_RELAY = 'Works in the browser through the relay.';

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;

/** A relay address as used (no trailing slash), or null when the text isn't one. */
export const relayAddressOf = (text: string): string | null => {
  const trimmed = text.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const secure =
    url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.test(url.hostname));
  if (!secure || url.search || url.hash || url.username || url.password) return null;
  return trimmed;
};

/** The relay this build was made with, if any. */
export const builtInRelay = (): string | null =>
  relayAddressOf(String(import.meta.env.VITE_RAYGUN_RELAY ?? ''));

const storage = (): Storage | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

export const relayChoice = (): RelayChoice => {
  try {
    const kept = JSON.parse(storage()?.getItem(KEY) ?? 'null') as Partial<RelayChoice> | null;
    if (kept && typeof kept === 'object') {
      return {
        on: kept.on !== false,
        address: typeof kept.address === 'string' ? kept.address : '',
      };
    }
  } catch {
    // A damaged value reads as the default.
  }
  return { on: true, address: '' };
};

export const setRelayChoice = (choice: RelayChoice) => {
  storage()?.setItem(KEY, JSON.stringify(choice));
};

/** The relay in use, or null. */
export const relayAddress = (): string | null => {
  const choice = relayChoice();
  if (!choice.on) return null;
  return relayAddressOf(choice.address) ?? builtInRelay();
};

/** The relay's address for one request. */
export const relayedUrl = (relay: string, target: string, manualRedirect = false) =>
  `${relay}/?url=${encodeURIComponent(target)}${manualRedirect ? '&redirect=manual' : ''}`;

/** Hosts that refused this page's own requests, remembered for the session. */
const refused = new Set<string>();

export const noteRefusedHost = (host: string) => {
  refused.add(host.toLowerCase());
};

export const refusedHosts = (): string[] => [...refused];

/** Whether a manifest's `permissions.net` allows an address (as the sandbox checks it). */
export const netAllows = (net: string[], address: string): boolean => {
  let host: string;
  try {
    const parsed = new URL(address);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    host = parsed.hostname.toLowerCase();
  } catch {
    return false;
  }
  return net.some((pattern) => {
    const rule = String(pattern).toLowerCase();
    if (rule === '*') return true;
    if (rule.startsWith('*.')) return host === rule.slice(2) || host.endsWith(rule.slice(1));
    return host === rule;
  });
};

/** A request a sandbox asks the page to send through the relay. */
export type RelayInit = {
  timeoutMs?: number;
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array | null;
  binary?: boolean;
  redirect?: string;
  /** The source's own User-Agent, which the relay sends for it. */
  userAgent?: string | null;
};

/** An answer as the sandbox builds its responses from it. */
export type RawAnswer = {
  status: number;
  url: string;
  headers: Record<string, string>;
  body: string;
  bytes: Uint8Array | null;
};

export const looksTextual = (type: string) =>
  /^text\/|json|xml|javascript|html|x-www-form-urlencoded/i.test(type);

/** Matches the native SDK's HTTP timeout, separate from the provider call deadline. */
export const requestTimeout = (milliseconds?: number): number =>
  typeof milliseconds === 'number' && Number.isFinite(milliseconds)
    ? Math.max(1000, Math.min(60_000, Math.floor(milliseconds)))
    : 20_000;

/** Sends one request through the relay. */
export const relayFetch = async (
  relay: string,
  address: string,
  init: RelayInit = {},
  send: typeof fetch = fetch,
): Promise<RawAnswer> => {
  const controller = new AbortController();
  const timeout = requestTimeout(init.timeoutMs);
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetchAnswer(relay, address, init, send, controller.signal);
  } catch (error) {
    if (controller.signal.aborted)
      throw new Error(`The relay request timed out after ${timeout} ms`, { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
  }
};

const fetchAnswer = async (
  relay: string,
  address: string,
  init: RelayInit,
  send: typeof fetch,
  signal: AbortSignal,
): Promise<RawAnswer> => {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(init.headers ?? {})) {
    if (name.toLowerCase() !== 'user-agent') headers[name] = String(value);
  }
  if (init.userAgent) headers['X-Raygun-User-Agent'] = init.userAgent;
  const host = new URL(relay).host;
  let response: Response;
  try {
    response = await send(relayedUrl(relay, address, init.redirect === 'manual'), {
      method: init.method ?? 'GET',
      signal,
      headers,
      body: init.body == null ? undefined : (init.body as BodyInit),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'follow',
    });
  } catch {
    throw new Error(`the relay (${host}) couldn't be reached, or doesn't answer this page`);
  }
  const refusal = response.headers.get('x-raygun-relay-error');
  if (refusal) throw new Error(`the relay (${host}) refused: ${refusal}`);
  const answerHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    if (!key.startsWith('x-raygun-')) answerHeaders[key] = value;
  });
  const location = response.headers.get('x-raygun-location');
  if (location) answerHeaders.location = location;
  const status = Number(response.headers.get('x-raygun-status')) || response.status;
  const raw: RawAnswer = {
    status,
    url: response.headers.get('x-raygun-final-url') ?? address,
    headers: answerHeaders,
    body: '',
    bytes: null,
  };
  const type = response.headers.get('content-type') ?? '';
  if (init.binary && !looksTextual(type)) raw.bytes = new Uint8Array(await response.arrayBuffer());
  else raw.body = await response.text();
  return raw;
};
