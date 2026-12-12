// Raygun's web relay (docs/WEB.md "Relay"): a Cloudflare Worker that fetches, for Raygun on the
// web, what first-party sources ask of sites that don't let web pages read them (no CORS headers).
// It is not an open proxy: only https, only the hosts in allowlist.json (the first-party
// extensions' `net` permissions), GET and HEAD (POST only on hosts whose sources send it), no
// cookies either way, a size cap, CORS answers only for the configured origins, and a per-address
// rate limit.
//
// Request: GET <relay>/?url=<encoded https address> (or <relay>/https://host/path?query).
// Answer: the site's status, body and headers (cookies and hop-by-hop headers left out), with
// X-Raygun-Final-Url naming the address after redirects. A refusal by the relay itself carries
// X-Raygun-Relay-Error. With &redirect=manual a redirect isn't followed: it comes back as 200 with
// X-Raygun-Status and X-Raygun-Location.
import allowlist from './allowlist.json' with { type: 'json' };

export const DEFAULT_ORIGINS = 'https://uvxszi.github.io,http://localhost:*,http://127.0.0.1:*';
/** Largest answer passed on (bytes); RAYGUN_MAX_BYTES changes it. */
export const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;
/** Largest request body taken (bytes). */
export const MAX_REQUEST_BYTES = 1024 * 1024;
/** Requests one address may make a minute (in-memory fallback; RAYGUN_PER_MINUTE changes it). */
export const DEFAULT_PER_MINUTE = 240;
export const MAX_REDIRECTS = 5;
/** What sites see when the source names no User-Agent, as the apps send (raygun-net). */
export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

/** Request headers never passed to a site. */
const DROPPED_REQUEST = new Set([
  'cookie',
  'cookie2',
  'host',
  'origin',
  'referer',
  'user-agent',
  'connection',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
  'transfer-encoding',
  'content-length',
  // The platform asks for (and undoes) the encodings it reads itself.
  'accept-encoding',
  'forwarded',
  'via',
  'x-real-ip',
  'x-raygun-user-agent',
]);
const DROPPED_REQUEST_PREFIXES = ['cf-', 'x-forwarded-', 'proxy-', 'sec-', 'access-control-'];

/** Answer headers never passed back. */
const DROPPED_RESPONSE = new Set([
  'set-cookie',
  'set-cookie2',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-encoding',
  'content-length',
  'alt-svc',
  'strict-transport-security',
  'nel',
  'report-to',
  'clear-site-data',
  'content-security-policy',
  'content-security-policy-report-only',
]);

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** Whether `host` matches a pattern: a name, or `*.name` (the name itself and any below it). */
export const hostMatches = (host, pattern) => {
  const name = host.toLowerCase().replace(/\.$/, '');
  const rule = pattern.toLowerCase();
  if (rule.startsWith('*.')) return name === rule.slice(2) || name.endsWith(rule.slice(1));
  return name === rule;
};

export const hostAllowed = (host, patterns) => patterns.some((rule) => hostMatches(host, rule));

/** The origins list: comma-separated origins; `:*` as the port allows any port. */
export const parseOrigins = (text) =>
  String(text ?? DEFAULT_ORIGINS)
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, '').toLowerCase())
    .filter(Boolean);

export const originAllowed = (origin, origins) => {
  if (!origin) return false;
  const asked = origin.toLowerCase();
  return origins.some((rule) => {
    if (rule === asked) return true;
    if (rule.endsWith(':*')) {
      const base = rule.slice(0, -2);
      return (
        asked === base ||
        (asked.startsWith(`${base}:`) && /^\d+$/.test(asked.slice(base.length + 1)))
      );
    }
    return false;
  });
};

/** The address asked for, from `?url=` or the path form; null when there's none. */
export const targetOf = (requestUrl) => {
  const url = new URL(requestUrl);
  const asked = url.searchParams.get('url');
  if (asked) return asked;
  const path = url.pathname.slice(1);
  if (/^https?:\/\//i.test(path)) return path + url.search;
  return null;
};

/**
 * Checks an address against the rules; answers the parsed URL, or the reason it's refused.
 * @returns {{ url: URL } | { refused: string }}
 */
export const checkTarget = (address, method, list = allowlist) => {
  let url;
  try {
    url = new URL(address);
  } catch {
    return { refused: 'not an address' };
  }
  if (url.protocol !== 'https:') return { refused: 'only https addresses' };
  if (url.username || url.password) return { refused: 'no user names in addresses' };
  if (url.port && url.port !== '443') return { refused: 'only the usual https port' };
  if (!hostAllowed(url.hostname, list.hosts))
    return { refused: `${url.hostname} isn't on the list` };
  if (method === 'POST' && !hostAllowed(url.hostname, list.post)) {
    return { refused: `POST to ${url.hostname} isn't allowed` };
  }
  return { url };
};

/** Fixed one-minute windows per address, kept in this isolate's memory. */
export class MemoryLimiter {
  constructor(perMinute = DEFAULT_PER_MINUTE, now = () => Date.now()) {
    this.perMinute = perMinute;
    this.now = now;
    this.windows = new Map();
  }

  /** Whether one more request from `key` is allowed now. */
  take(key) {
    const now = this.now();
    if (this.windows.size > 10_000) {
      for (const [kept, window] of this.windows)
        if (now - window.start >= 60_000) this.windows.delete(kept);
    }
    const window = this.windows.get(key);
    if (!window || now - window.start >= 60_000) {
      this.windows.set(key, { start: now, count: 1 });
      return true;
    }
    window.count += 1;
    return window.count <= this.perMinute;
  }
}

const corsHeaders = (origin) =>
  origin
    ? {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Expose-Headers': '*',
        Vary: 'Origin',
      }
    : { Vary: 'Origin' };

/** Headers every answer carries: nothing the relay sends runs as a page on its own origin. */
const SAFE = {
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const refuse = (status, reason, origin, extra = {}) =>
  new Response(`${reason}\n`, {
    status,
    headers: {
      ...SAFE,
      ...corsHeaders(origin),
      ...extra,
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Raygun-Relay-Error': reason,
    },
  });

/** The headers sent to the site: the page's own, less cookies, its origin and proxy headers. */
export const upstreamHeaders = (incoming, userAgent) => {
  const headers = new Headers();
  for (const [name, value] of incoming) {
    const key = name.toLowerCase();
    if (DROPPED_REQUEST.has(key)) continue;
    if (DROPPED_REQUEST_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    headers.set(name, value);
  }
  const asked = incoming.get('x-raygun-user-agent');
  headers.set('User-Agent', asked && /^[\x20-\x7e]{1,512}$/.test(asked) ? asked : userAgent);
  return headers;
};

/** The site's headers as passed back. */
export const downstreamHeaders = (upstream) => {
  const headers = new Headers();
  for (const [name, value] of upstream) {
    const key = name.toLowerCase();
    if (DROPPED_RESPONSE.has(key) || key.startsWith('access-control-')) continue;
    headers.set(name, value);
  }
  return headers;
};

/** A body that errors once more than `max` bytes went through. */
export const capped = (body, max) => {
  if (!body) return body;
  let seen = 0;
  return body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > max) controller.error(new Error('answer too large for the relay'));
        else controller.enqueue(chunk);
      },
    }),
  );
};

const readBody = async (request, max) => {
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > max) return null;
  const bytes = new Uint8Array(await request.arrayBuffer());
  return bytes.byteLength > max ? null : bytes;
};

/**
 * Answers one request.
 * @param {Request} request
 * @param {Record<string, unknown>} env Worker variables and bindings.
 * @param {{ fetch?: typeof fetch, limiter?: MemoryLimiter, allowlist?: typeof allowlist }} deps
 */
export const handle = async (request, env = {}, deps = {}) => {
  const send = deps.fetch ?? fetch;
  const list = deps.allowlist ?? allowlist;
  const origins = parseOrigins(env.RAYGUN_ORIGINS);
  const asked = request.headers.get('Origin');
  const origin = originAllowed(asked, origins) ? asked : null;

  if (request.method === 'OPTIONS') {
    if (!origin) return refuse(403, 'this origin may not use the relay', null);
    const wanted = request.headers.get('Access-Control-Request-Headers') ?? '';
    const allowedHeaders = wanted
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name && !/^(cookie|cookie2|host|origin|referer)$/i.test(name))
      .join(', ');
    return new Response(null, {
      status: 204,
      headers: {
        ...corsHeaders(origin),
        'Access-Control-Allow-Methods': 'GET, HEAD, POST',
        ...(allowedHeaders ? { 'Access-Control-Allow-Headers': allowedHeaders } : {}),
        'Access-Control-Max-Age': '86400',
      },
    });
  }
  // Browsers always name the page's origin on these requests; a request naming no allowed origin
  // isn't Raygun on the web.
  if (!origin) return refuse(403, 'this origin may not use the relay', null);
  const method = request.method.toUpperCase();
  if (!['GET', 'HEAD', 'POST'].includes(method)) {
    return refuse(405, 'only GET, HEAD and POST', origin, { Allow: 'GET, HEAD, POST' });
  }

  const client = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const binding = env.RATE_LIMITER;
  const allowedNow =
    binding && typeof binding.limit === 'function'
      ? (await binding.limit({ key: client })).success
      : (deps.limiter ?? defaultLimiter(env)).take(client);
  if (!allowedNow)
    return refuse(429, 'too many requests; wait a minute', origin, { 'Retry-After': '60' });

  const address = targetOf(request.url);
  if (!address) return refuse(400, 'no address asked for (?url=)', origin);
  const first = checkTarget(address, method, list);
  if ('refused' in first) return refuse(403, first.refused, origin);

  const maxBytes =
    Number(env.RAYGUN_MAX_BYTES) > 0 ? Number(env.RAYGUN_MAX_BYTES) : DEFAULT_MAX_BYTES;
  let body = null;
  if (method === 'POST') {
    body = await readBody(request, MAX_REQUEST_BYTES);
    if (body === null) return refuse(413, 'request body too large', origin);
  }
  const manual = new URL(request.url).searchParams.get('redirect') === 'manual';
  const headers = upstreamHeaders(
    request.headers,
    String(env.RAYGUN_USER_AGENT || DEFAULT_USER_AGENT),
  );

  let url = first.url;
  let currentMethod = method;
  let response;
  for (let hop = 0; ; hop += 1) {
    try {
      response = await send(url.href, {
        method: currentMethod,
        headers,
        body: currentMethod === 'POST' ? body : undefined,
        redirect: 'manual',
      });
    } catch (error) {
      return refuse(502, `couldn't reach ${url.hostname}: ${error?.message ?? error}`, origin);
    }
    if (!REDIRECTS.has(response.status)) break;
    const location = response.headers.get('Location');
    if (!location) break;
    const next = new URL(location, url);
    if (manual) {
      return new Response(null, {
        status: 200,
        headers: {
          ...SAFE,
          ...corsHeaders(origin),
          'Cache-Control': 'no-store',
          'X-Raygun-Status': String(response.status),
          'X-Raygun-Location': next.href,
          'X-Raygun-Final-Url': url.href,
        },
      });
    }
    if (hop >= MAX_REDIRECTS) return refuse(508, 'too many redirects', origin);
    const checked = checkTarget(next.href, 'GET', list);
    if ('refused' in checked) return refuse(403, `redirected: ${checked.refused}`, origin);
    if (
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) && currentMethod === 'POST')
    ) {
      currentMethod = 'GET';
      headers.delete('Content-Type');
    }
    url = checked.url;
  }

  const declared = Number(response.headers.get('Content-Length') ?? 0);
  if (declared > maxBytes) return refuse(413, 'answer too large for the relay', origin);
  const out = downstreamHeaders(response.headers);
  for (const [name, value] of Object.entries({ ...SAFE, ...corsHeaders(origin) }))
    out.set(name, value);
  out.set('X-Raygun-Final-Url', url.href);
  const empty = method === 'HEAD' || response.status === 204 || response.status === 304;
  return new Response(empty ? null : capped(response.body, maxBytes), {
    status: response.status,
    statusText: response.statusText,
    headers: out,
  });
};

let limiter = null;
const defaultLimiter = (env) => {
  if (!limiter) {
    const perMinute =
      Number(env.RAYGUN_PER_MINUTE) > 0 ? Number(env.RAYGUN_PER_MINUTE) : DEFAULT_PER_MINUTE;
    limiter = new MemoryLimiter(perMinute);
  }
  return limiter;
};

export default {
  fetch: (request, env) => handle(request, env),
};
