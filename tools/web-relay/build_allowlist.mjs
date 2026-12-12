#!/usr/bin/env node
// Writes src/allowlist.json: the hosts the web relay may fetch, read from the `net` permissions of
// Raygun's first-party extensions (extensions/*/raygun-extension.json). A source asking for any
// host (`*`) adds nothing: the relay is never an open proxy. POST is allowed only on the hosts of
// sources whose own code sends POST requests. `--check` fails when the committed file is stale.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const extensionsDir = join(root, 'extensions');
const output = join(here, 'src', 'allowlist.json');

/** A host pattern the relay understands: a lowercase name, or `*.` and a name. */
const HOST = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const POSTS = /method:\s*['"`]POST['"`]/i;

const sourceFiles = (dir) => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|js|mjs)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
};

export const buildAllowlist = (dir = extensionsDir) => {
  const hosts = new Map();
  const post = new Set();
  for (const name of readdirSync(dir).sort()) {
    const manifestPath = join(dir, name, 'raygun-extension.json');
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const net = (manifest.permissions?.net ?? []).map((pattern) => String(pattern).toLowerCase());
    const named = net.filter((pattern) => pattern !== '*');
    for (const pattern of named) {
      if (!HOST.test(pattern)) throw new Error(`${manifest.id}: "${pattern}" isn't a host pattern`);
      const sources = hosts.get(pattern) ?? new Set();
      sources.add(manifest.id);
      hosts.set(pattern, sources);
    }
    const posts = sourceFiles(join(dir, name, 'src')).some((file) =>
      POSTS.test(readFileSync(file, 'utf8')),
    );
    if (posts) for (const pattern of named) post.add(pattern);
  }
  const sorted = [...hosts.keys()].sort();
  return {
    comment:
      'Written by tools/web-relay/build_allowlist.mjs from the first-party extensions; do not edit.',
    hosts: sorted,
    post: sorted.filter((pattern) => post.has(pattern)),
    sources: Object.fromEntries(sorted.map((pattern) => [pattern, [...hosts.get(pattern)].sort()])),
  };
};

const text = (allowlist) => `${JSON.stringify(allowlist, null, 2)}\n`;

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const wanted = text(buildAllowlist());
  if (process.argv.includes('--check')) {
    const kept = existsSync(output) ? readFileSync(output, 'utf8') : '';
    if (kept.replace(/\r\n/g, '\n') !== wanted) {
      console.error(
        'tools/web-relay/src/allowlist.json is stale: run node tools/web-relay/build_allowlist.mjs',
      );
      process.exit(1);
    }
    console.log('allowlist.json is current');
  } else {
    writeFileSync(output, wanted);
    console.log(`wrote ${output}`);
  }
}
