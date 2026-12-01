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
