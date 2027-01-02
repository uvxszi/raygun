#!/usr/bin/env node
// Run `node scripts/build-windows-icon.mjs` after changing the transparent logo.
// The Tauri build embeds the checked-in ICO in the Windows application and installers.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { argv } from 'node:process';

const app = resolve(import.meta.dirname, '../apps/raygun');
const icons = join(app, 'src-tauri/icons');
const output = join(icons, 'icon.ico');
const work = resolve(import.meta.dirname, '../target/windows-icon');
const { run } = createRequire(join(app, 'package.json'))('@tauri-apps/cli');
const source = readFileSync(join(icons, 'source/raygun_r_icon_transparent.svg'), 'utf8');

// The mark is centered at (497, 501), with bounds x=220..775, y=214..788.
// Allow 28 units over and under it for antialiasing and a close shadow.
// A thin outline keeps the pale details visible against light taskbars.
const viewBox = 'viewBox="0 0 1024 1024"';
const shadow = 'dy="22" stdDeviation="18"';
assert(source.includes(viewBox) && source.includes(shadow), 'Review the new logo bounds');
const fitted = source
  .replace(viewBox, 'viewBox="182 186 630 630"')
  .replace(shadow, 'dy="3" stdDeviation="8"')
  .replace('flood-opacity="0.58"', 'flood-opacity="0.82"')
  .replace(
    'filter="url(#markShadow)"',
    'filter="url(#markShadow)" stroke="#06172f" stroke-width="8" stroke-opacity="0.34" paint-order="stroke fill"',
  );
mkdirSync(work, { recursive: true });
const svg = join(work, 'windows.svg');
writeFileSync(svg, fitted);

// Render at each DPI step directly from the vector. Include 16 and 32 px
// equivalents at 100–250% scaling and larger frames for Explorer.
const sizes = [16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 80, 96, 128, 256];
await run(['icon', svg, '--output', work, ...sizes.flatMap((n) => ['--png', String(n)])]);

// ICO contains a six-byte header, a 16-byte entry per frame and the PNGs.
const directory = Buffer.alloc(6 + sizes.length * 16);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(sizes.length, 4);
let offset = directory.length;
const frames = sizes.map((size, i) => {
  const png = readFileSync(join(work, `${size}x${size}.png`));
  assert.equal(png.readUInt32BE(16), size);
  assert.equal(png.readUInt32BE(20), size);
  assert.equal(png[25], 6, 'Expected a transparent RGBA frame');
  const entry = 6 + i * 16;
  directory[entry] = directory[entry + 1] = size === 256 ? 0 : size;
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(png.length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += png.length;
  return png;
});

const bytes = Buffer.concat([directory, ...frames]);
if (argv.includes('--check')) {
  assert(
    bytes.equals(readFileSync(output)),
    'Regenerate icon.ico with scripts/build-windows-icon.mjs',
  );
} else {
  writeFileSync(output, bytes);
}
