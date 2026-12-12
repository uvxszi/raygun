# Raygun web relay

An optional Cloudflare Worker for Raygun on the web (`docs/WEB.md`, "Relay"). A browser lets a page
read another site only when that site says so (CORS headers). Several of Raygun's first-party
sources use sites that don't (xkcd, Pepper&Carrot, incompetech, Project Gutenberg, LibriVox, NASA's
Scientific Visualization Studio, UCSB's cylinder archive, ...), so in a plain browser they work only
through a linked app. With a relay, the page asks the relay and the relay asks the site.

It is not an open proxy:

- Only `https` addresses on the usual port, and only hosts in `src/allowlist.json`. That list is
  generated from the `net` permissions of the first-party extensions
  (`extensions/*/raygun-extension.json`); a source allowed any host (`*`) adds nothing.
- GET and HEAD; POST only on the hosts of sources whose own code sends POST requests (the list's
  `post`).
- No cookies either way (`Cookie` and `Set-Cookie` are dropped), nor the page's origin, referrer or
  proxy headers. Redirects are followed only to allowed `https` hosts, at most 5.
- Answers up to 16 MiB (`RAYGUN_MAX_BYTES`); `Range` is forwarded.
- CORS answers only to the origins in `RAYGUN_ORIGINS` (default `https://uvxszi.github.io`, plus
  `http://localhost:*` and `http://127.0.0.1:*` for development); requests naming no allowed origin
  are refused. An origin is only what browsers say, so the host list and the rate limit are what
  keep other uses out.
- A per-address rate limit: Workers' rate limiting binding (`[[ratelimits]]` in `wrangler.toml`,
  240 a minute), or an in-memory count per isolate when the binding is absent.
- What it sends can't run as a page on the relay's origin (`Content-Security-Policy: sandbox`,
  `nosniff`).

## Privacy

The relay sees the requests sources make through it (what was searched for, which titles were
opened) and the client's IP address, as the sites themselves do. It keeps nothing itself, but
Cloudflare's usual request logs apply to the account it runs on. Raygun sends a request through the
relay only when a site refuses web pages (remembered per host for the session) or the source is
known to need it; everything else, and every picture, song and video, goes straight to the site.

## Deploy

You need a Cloudflare account (the free plan is enough) and Node.

```bash
cd tools/web-relay
npx wrangler login        # opens the browser to sign in
npx wrangler deploy       # prints https://raygun-web-relay.<subdomain>.workers.dev
```

For a fork published elsewhere, set `RAYGUN_ORIGINS` in `wrangler.toml` (or in the Worker's
settings) to your Pages origin first. If your wrangler version refuses the `[[ratelimits]]` block,
delete it: the in-memory limit then applies.

Then give the address to Raygun on the web, either way:

- **For everyone using the published page:** a repository variable `RAYGUN_WEB_RELAY` (Settings →
  Secrets and variables → Actions → Variables) holding the address. `.github/workflows/pages.yml`
  builds it in as `VITE_RAYGUN_RELAY`.
- **For one browser:** Settings → Browse → Relay for sources, in Raygun on the web.

## Development

```bash
node build_allowlist.mjs           # after a first-party extension's net permissions change
node build_allowlist.mjs --check   # fails when src/allowlist.json is stale (part of the tests)
node --test                        # the relay's rules against a stand-in for the sites
npx wrangler dev                   # a local relay at http://localhost:8787
```
