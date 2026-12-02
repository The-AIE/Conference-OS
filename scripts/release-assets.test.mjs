/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const root = resolve(import.meta.dirname, '..');
const notice = readFileSync(resolve(root, 'NOTICE'), 'utf8');
const example = JSON.parse(readFileSync(resolve(root, 'config/examples/site-chrome.example.json'), 'utf8'));

function missingNoticePaths(text) {
  const paths = [...text.matchAll(/^Files: (.+)$/gm)].map((match) => match[1]);
  assert.ok(paths.length, 'NOTICE must declare Files: paths');
  const inline = [...text.matchAll(/(?:public|src|scripts|config|\.agents)\/[\w./*-]+/g)]
    .map((match) => match[0].replace(/[.,]+$/, ''));
  return [...new Set([...paths, ...inline])].filter((path) => globSync(path, { cwd: root }).length === 0);
}

function assetPaths(value, key = '') {
  if (Array.isArray(value)) return value.flatMap((item) => assetPaths(item, key));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([name, item]) => assetPaths(item, name));
  }
  // Navigation URLs identify routes, not files. All other file-valued strings
  // (including arrays and probeIcoRelativePath) must resolve under public/.
  if (typeof value !== 'string' || key === 'href' || /^https?:/.test(value)) return [];
  return /\.(?:svg|png|ico|webp|jpe?g|woff2?|ttf|mp4)$/.test(value)
    ? [value.replace(/^\//, '')] : [];
}

function missingAssets(config) {
  return assetPaths(config).filter((path) => !existsSync(resolve(root, 'public', path)));
}

test('NOTICE file declarations resolve in the shipping tree', () => {
  assert.deepEqual(missingNoticePaths(notice), []);
});

test('NOTICE rejects missing literal paths and empty wildcard matches', () => {
  assert.deepEqual(missingNoticePaths('Files: public/absent-example.svg\nFiles: public/absent-example/*.png'),
    ['public/absent-example.svg', 'public/absent-example/*.png']);
  assert.deepEqual(missingNoticePaths('Files: NOTICE\nImage: public/absent-inline.svg.'), ['public/absent-inline.svg']);
});

test('site chrome example references existing assets', () => {
  assert.ok(assetPaths(example).length > 10, 'exercise fonts, marks, backgrounds and icons');
  assert.deepEqual(missingAssets(example), []);
});

test('site chrome asset check rejects missing nested and relative files', () => {
  assert.deepEqual(missingAssets({ logo: { src: '/absent-example.svg' }, icons: {
    recognizePathnames: ['/absent-example.png'], probeIcoRelativePath: 'absent-example.ico',
  }, href: '/events/example' }), ['absent-example.svg', 'absent-example.png', 'absent-example.ico']);
});

test('fictional venue maps are original accessible SVG illustrations', () => {
  for (const floor of ['plaza', 'loft']) {
    const svg = readFileSync(resolve(root, `public/venues/orbital-assembly-hall/${floor}.svg`), 'utf8');
    assert.match(svg, /<title id="title">Orbital Assembly Hall/);
    assert.match(svg, /FICTIONAL DEMO/);
    assert.match(svg, /<rect /);
    assert.doesNotMatch(svg, /<image|href=|<script/);
  }
  assert.deepEqual(globSync('public/venues/**/*', { cwd: root }).filter((path) => /\.(webp|png|jpe?g)$/.test(path)), []);
});

function uncoveredAssets(text, files) {
  const rules = [...text.matchAll(/^Files: (.+)$/gm)].flatMap((m) => globSync(m[1], { cwd: root }));
  return files.filter((file) => !rules.some((rule) => file === rule || file.startsWith(`${rule}/`)));
}

test('NOTICE covers every tracked public file, including non-image files', async () => {
  const { execFileSync } = await import('node:child_process');
  const files = execFileSync('git', ['ls-files', '-z', 'public'], { cwd: root }).toString().split('\0').filter(Boolean);
  assert.deepEqual(uncoveredAssets(notice, files), []);
  assert.deepEqual(uncoveredAssets('Files: public/brand', ['public/brand/new.svg', 'public/brand-new.svg']), ['public/brand-new.svg']);
  assert.deepEqual(uncoveredAssets(notice, ['public/unattributed.svg']), ['public/unattributed.svg']);
});

test('example wordmark and accessible name agree at the declared aspect ratio', () => {
  const logo = example.header.logo;
  const svg = readFileSync(resolve(root, 'public', logo.src.slice(1)), 'utf8');
  assert.match(svg, /<title>ConferenceOS<\/title>/);
  assert.match(svg, />ConferenceOS<\/text>/);
  assert.match(svg, /viewBox="0 0 320 64"/);
  assert.equal(logo.alt, 'ConferenceOS');
  assert.equal(logo.width / logo.height, 5);
  assert.equal(example.footer.logo.src, logo.src);
});

function unsafeLinks(value) {
  if (Array.isArray(value)) return value.flatMap(unsafeLinks);
  if (value && typeof value === 'object') return Object.values(value).flatMap(unsafeLinks);
  if (typeof value !== 'string' || !/^https?:\/\//.test(value)) return [];
  return /(^|\.)(example\.(com|org)|invalid)$/.test(new URL(value).hostname) ? [] : [value];
}

test('demo chrome and seed links use reserved example domains', () => {
  assert.deepEqual(unsafeLinks(example), []);
  for (const file of ['prisma/seed.ts']) {
    const source = readFileSync(resolve(root, file), 'utf8');
    const links = [...source.matchAll(/(?:\w*Url|website|href):\s*["'](https?:\/\/[^"']+)/g)].map((m) => m[1]);
    assert.deepEqual(unsafeLinks(links), [], file);
  }
  assert.deepEqual(unsafeLinks({ href: 'https://real-company.test', nested: [{ href: 'https://example.org' }] }), ['https://real-company.test']);
});

test('footer keeps its original responsive space backgrounds', () => {
  assert.deepEqual(example.footer.backgroundImage, {
    mobileWebp: '/hero-space-bg-mobile.webp', desktopWebp: '/hero-space-bg.webp', fallback: '/hero-space-bg-opt.webp',
  });
});


test('NOTICE locates event marks outside the product brand directory', () => {
  assert.match(notice, /AI Space Jam marks live under public\/sponsors\/space-jam and public\/events\/ai-space-jam/);
  assert.doesNotMatch(notice, /icons, AI Space Jam marks/);
});
test('seed comments acknowledge shipped fictional diagrams and avoid false acronyms', () => {
  const seed = readFileSync(resolve(root, 'scripts/seed-ai-space-jam.ts'), 'utf8');
  assert.doesNotMatch(seed, /floor-plan asset exists under public/);
  for (const file of ['scripts/seed-ai-space-jam.ts', 'scripts/seed-orbital-booths.ts', 'src/lib/orbital-booth-seed.ts'])
    assert.doesNotMatch(readFileSync(resolve(root, file), 'utf8'), /ORBITAL(?: Network| Security|NET|SEC| booth)/);
});
