// The relay's rules, run on Node against a stand-in for the sites (nothing is deployed or fetched).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { buildAllowlist } from '../build_allowlist.mjs';
import {
  MemoryLimiter,
  checkTarget,
  handle,
  hostMatches,
  originAllowed,
  parseOrigins,
  targetOf,
} from '../src/worker.mjs';

const PAGE = 'https://uvxszi.github.io';
const LIST = {
  hosts: ['xkcd.com', '*.archive.org', 'id.example.tv'],
  post: ['id.example.tv'],
};

/** A stand-in for the sites: records each request and answers from `answer`. */
const sites = (answer) => {
  const seen = [];
  const fetch = async (url, init) => {
    seen.push({ url, ...init, headers: new Headers(init.headers) });
    return answer(url, init);
  };
  return { seen, fetch };
};

const ask = (address, init = {}, { origin = PAGE, path } = {}) =>
  new Request(path ?? `https://relay.example.dev/?url=${encodeURIComponent(address)}`, {
    ...init,
    headers: {
      ...(origin ? { Origin: origin } : {}),
      'CF-Connecting-IP': '203.0.113.9',
      ...init.headers,
    },
  });

const run = (request, answer = () => new Response('ok'), extra = {}) => {
  const site = sites(answer);
  const limiter = extra.limiter ?? new MemoryLimiter(1000);
  return handle(request, extra.env ?? {}, { fetch: site.fetch, limiter, allowlist: LIST }).then(
    (response) => ({
      response,
      seen: site.seen,
    }),
  );
};

describe('host and origin rules', () => {
  it('matches names and wildcards', () => {
    assert.equal(hostMatches('xkcd.com', 'xkcd.com'), true);
    assert.equal(hostMatches('XKCD.com.', 'xkcd.com'), true);
    assert.equal(hostMatches('evilxkcd.com', 'xkcd.com'), false);
    assert.equal(hostMatches('ia800.us.archive.org', '*.archive.org'), true);
    assert.equal(hostMatches('archive.org', '*.archive.org'), true);
    assert.equal(hostMatches('notarchive.org', '*.archive.org'), false);
  });

  it('allows the configured origins only', () => {
    const origins = parseOrigins(undefined);
    assert.equal(originAllowed(PAGE, origins), true);
    assert.equal(originAllowed('http://localhost:1430', origins), true);
    assert.equal(originAllowed('http://localhost', origins), true);
    assert.equal(originAllowed('http://localhost.evil.com', origins), false);
    assert.equal(originAllowed('http://localhost:1430.evil.com', origins), false);
    assert.equal(originAllowed('https://uvxszi.github.io.evil.com', origins), false);
    assert.equal(originAllowed('null', origins), false);
    assert.equal(originAllowed(null, origins), false);
    assert.equal(originAllowed('https://me.example', parseOrigins('https://me.example/')), true);
  });

  it('reads the address from the query or the path', () => {
    assert.equal(
      targetOf('https://r.dev/?url=https%3A%2F%2Fxkcd.com%2Finfo.0.json'),
      'https://xkcd.com/info.0.json',
    );
    assert.equal(targetOf('https://r.dev/https://xkcd.com/a?b=1'), 'https://xkcd.com/a?b=1');
    assert.equal(targetOf('https://r.dev/'), null);
  });

  it('refuses what is off the list or not plain https', () => {
    assert.ok('url' in checkTarget('https://xkcd.com/1/info.0.json', 'GET', LIST));
    assert.match(checkTarget('http://xkcd.com/', 'GET', LIST).refused, /https/);
    assert.match(checkTarget('https://example.com/', 'GET', LIST).refused, /isn't on the list/);
    assert.match(checkTarget('https://user:pw@xkcd.com/', 'GET', LIST).refused, /user names/);
    assert.match(checkTarget('https://xkcd.com:8443/', 'GET', LIST).refused, /port/);
    assert.match(checkTarget('https://xkcd.com/', 'POST', LIST).refused, /POST/);
    assert.ok('url' in checkTarget('https://id.example.tv/token', 'POST', LIST));
    assert.match(checkTarget('file:///etc/passwd', 'GET', LIST).refused, /https/);
  });
});

describe('the list built from the extensions', () => {
  it('leaves out "*" and keeps POST to the sources that send it', () => {
    const built = buildAllowlist();
    assert.ok(built.hosts.includes('xkcd.com'));
    assert.ok(built.hosts.includes('www.gutenberg.org'));
    assert.ok(!built.hosts.includes('*'));
    assert.ok(built.post.every((host) => built.hosts.includes(host)));
    assert.ok(!built.post.includes('xkcd.com'));
  });

  it('is committed as the build script writes it', () => {
    const kept = JSON.parse(
      readFileSync(new URL('../src/allowlist.json', import.meta.url), 'utf8'),
    );
    assert.deepEqual(kept, buildAllowlist());
  });
});

describe('the relay', () => {
  it('fetches an allowed address and answers the page with CORS', async () => {
    const { response, seen } = await run(ask('https://xkcd.com/info.0.json'), () =>
      Response.json(
        { num: 1 },
        { headers: { 'Set-Cookie': 'a=b', 'Access-Control-Allow-Origin': '*' } },
      ),
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { num: 1 });
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), PAGE);
    assert.equal(response.headers.get('Set-Cookie'), null);
    assert.equal(response.headers.get('X-Raygun-Final-Url'), 'https://xkcd.com/info.0.json');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, 'https://xkcd.com/info.0.json');
  });

  it('sends no cookies, origin or referer, and names a User-Agent', async () => {
    const { seen } = await run(
      ask('https://xkcd.com/', {
        headers: {
          Cookie: 'session=1',
          Referer: `${PAGE}/raygun/`,
          Accept: 'application/json',
          'X-Forwarded-For': '1.2.3.4',
          'Accept-Encoding': 'zstd',
          'X-Raygun-User-Agent': 'Source/1.0',
        },
      }),
    );
    const sent = seen[0].headers;
    assert.equal(sent.get('cookie'), null);
    assert.equal(sent.get('origin'), null);
    assert.equal(sent.get('referer'), null);
    assert.equal(sent.get('x-forwarded-for'), null);
    assert.equal(sent.get('accept-encoding'), null);
    assert.equal(sent.get('cf-connecting-ip'), null);
    assert.equal(sent.get('accept'), 'application/json');
    assert.equal(sent.get('user-agent'), 'Source/1.0');
  });

  it('forwards Range and passes back a partial answer', async () => {
    const { response, seen } = await run(
      ask('https://ia800.us.archive.org/a.mp3', { headers: { Range: 'bytes=0-1' } }),
      () =>
        new Response('ab', {
          status: 206,
          headers: { 'Content-Range': 'bytes 0-1/100', 'Accept-Ranges': 'bytes' },
        }),
    );
    assert.equal(seen[0].headers.get('range'), 'bytes=0-1');
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('Content-Range'), 'bytes 0-1/100');
  });

  it('refuses hosts off the list without fetching', async () => {
    const { response, seen } = await run(ask('https://example.com/'));
    assert.equal(response.status, 403);
    assert.match(response.headers.get('X-Raygun-Relay-Error'), /isn't on the list/);
    assert.equal(seen.length, 0);
  });

  it('refuses other origins and requests naming none', async () => {
    for (const origin of ['https://evil.example', null, 'null']) {
      const { response, seen } = await run(ask('https://xkcd.com/', {}, { origin }));
      assert.equal(response.status, 403);
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
      assert.equal(seen.length, 0);
    }
  });

  it('answers preflights for allowed origins only', async () => {
    const preflight = (origin) =>
      ask(
        'https://xkcd.com/',
        {
          method: 'OPTIONS',
          headers: {
            'Access-Control-Request-Method': 'GET',
            'Access-Control-Request-Headers': 'range, cookie, x-api-key',
          },
        },
        { origin },
      );
    const good = (await run(preflight(PAGE))).response;
    assert.equal(good.status, 204);
    assert.equal(good.headers.get('Access-Control-Allow-Origin'), PAGE);
    assert.equal(good.headers.get('Access-Control-Allow-Headers'), 'range, x-api-key');
    const bad = (await run(preflight('https://evil.example'))).response;
    assert.equal(bad.status, 403);
  });

  it('allows POST only where a source needs it', async () => {
    const refused = await run(ask('https://xkcd.com/', { method: 'POST', body: 'a=1' }));
    assert.equal(refused.response.status, 403);
    assert.equal(refused.seen.length, 0);
    const allowed = await run(
      ask('https://id.example.tv/token', {
        method: 'POST',
        body: 'a=1',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      }),
    );
    assert.equal(allowed.response.status, 200);
    assert.equal(new TextDecoder().decode(allowed.seen[0].body), 'a=1');
    const put = await run(ask('https://id.example.tv/token', { method: 'PUT', body: 'a' }));
    assert.equal(put.response.status, 405);
  });

  it('follows redirects only to allowed hosts', async () => {
    const hops = await run(ask('https://xkcd.com/old'), (url) =>
      url === 'https://xkcd.com/old'
        ? new Response(null, { status: 301, headers: { Location: '/new' } })
        : new Response('new'),
    );
    assert.equal(await hops.response.text(), 'new');
    assert.equal(hops.response.headers.get('X-Raygun-Final-Url'), 'https://xkcd.com/new');
    const away = await run(
      ask('https://xkcd.com/old'),
      () => new Response(null, { status: 302, headers: { Location: 'https://example.com/' } }),
    );
    assert.equal(away.response.status, 403);
    assert.equal(away.seen.length, 1);
    const downgrade = await run(
      ask('https://xkcd.com/old'),
      () => new Response(null, { status: 302, headers: { Location: 'http://xkcd.com/' } }),
    );
    assert.equal(downgrade.response.status, 403);
  });

  it('hands a redirect back unfollowed when asked', async () => {
    const request = ask(
      '',
      {},
      {
        path: `https://relay.example.dev/?url=${encodeURIComponent('https://xkcd.com/old')}&redirect=manual`,
      },
    );
    const { response, seen } = await run(
      request,
      () =>
        new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example/' } }),
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-Raygun-Status'), '302');
    assert.equal(response.headers.get('X-Raygun-Location'), 'https://elsewhere.example/');
    assert.equal(seen.length, 1);
  });

  it('stops answers past the size cap', async () => {
    const env = { RAYGUN_MAX_BYTES: '4' };
    const declared = await run(
      ask('https://xkcd.com/'),
      () => new Response('123456', { headers: { 'Content-Length': '6' } }),
      { env },
    );
    assert.equal(declared.response.status, 413);
    const streamed = await run(
      ask('https://xkcd.com/'),
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('123'));
              controller.enqueue(new TextEncoder().encode('456'));
              controller.close();
            },
          }),
        ),
      { env },
    );
    await assert.rejects(streamed.response.text());
  });

  it('limits requests per address', async () => {
    const limiter = new MemoryLimiter(2, () => 1000);
    const statuses = [];
    for (let index = 0; index < 3; index += 1) {
      statuses.push((await run(ask('https://xkcd.com/'), undefined, { limiter })).response.status);
    }
    assert.deepEqual(statuses, [200, 200, 429]);
  });

  it('uses the platform rate limiter when one is bound', async () => {
    const env = {
      RATE_LIMITER: { limit: async ({ key }) => ({ success: key !== '203.0.113.9' }) },
    };
    const { response, seen } = await run(ask('https://xkcd.com/'), undefined, { env });
    assert.equal(response.status, 429);
    assert.equal(seen.length, 0);
  });

  it('keeps what it sends from running as a page', async () => {
    const { response } = await run(
      ask('https://xkcd.com/'),
      () =>
        new Response('<script>alert(1)</script>', {
          headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': 'default-src *' },
        }),
    );
    assert.match(response.headers.get('Content-Security-Policy'), /sandbox/);
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  });
});
