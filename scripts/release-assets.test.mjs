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

function assertProductExampleMarks(marks) {
  // The product example has no organizer-specific organization mark choices.
  assert.deepEqual(marks, {});
}

test('site chrome example contains no organization mark domains', () => {
  assertProductExampleMarks(example.marks);
});

test('example mark check rejects each former organization host', () => {
  for (const host of ['advanceautoparts.com', 'amgen.com', 'bandwidth.com', 'basf.com',
    'db.com', 'dukehealth.org', 'epicgames.com', 'fidelity.com', 'fujifilmdiosynth.com',
    'ibm.com', 'iqvia.com', 'labcorp.com', 'lenovo.com', 'martinmarietta.com',
    'metlife.com', 'ncsecu.org', 'redhat.com', 'syngenta.com', 'unchealth.org',
    'wakemed.org', 'wolfspeed.com']) {
    assert.throws(() => assertProductExampleMarks({ [host]: 'wordmark' }), assert.AssertionError, host);
  }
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

function seedSources() {
  return ['prisma/seed.ts', ...globSync(['scripts/seed*.ts', 'scripts/lib/seed*.ts'], { cwd: root })];
}

function unsafeSeedContacts(source, file) {
  // Exact read-only legacy cleanup identity, never a newly written contact.
  if (file === 'scripts/lib/seed-sponsors-inbox.ts') {
    source = source.replace('where: { messageId: { in: [SEED_UNROUTED_MESSAGE_ID, "seed-1798-unrouted-needs-event@conferenceos.demo"] } },', '');
  }
  return [...source.matchAll(/[a-z0-9._%+-]+@(?:[a-z0-9-]+\.)+demo\b/gi)].map((match) => match[0]);
}

test('demo chrome and seed links use reserved example domains', () => {
  assert.deepEqual(unsafeLinks(example), []);
  for (const file of globSync('prisma/seed-data/*.json', { cwd: root })) {
    assert.deepEqual(unsafeLinks(JSON.parse(readFileSync(resolve(root, file), 'utf8'))), [], file);
  }
  for (const file of seedSources()) {
    const source = readFileSync(resolve(root, file), 'utf8');
    assert.deepEqual(unsafeSeedContacts(source, file), [], file);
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


test('demo seed guard rejects .demo email and Message-ID hosts in both seed directories', () => {
  for (const file of ['scripts/seed-example.ts', 'scripts/lib/seed-example.ts']) {
    assert.ok(seedSources().includes('scripts/lib/seed-sponsors-inbox.ts'));
    for (const source of ['contactEmail: "person@fixture.demo"', 'supportEmail: "person@fixture.demo"', 'email: "person@fixture.demo"', 'const INBOUND_MID = "message@fixture.demo"']) {
      assert.deepEqual(unsafeSeedContacts(source, file), ['person@fixture.demo'].map((value) => source.includes('message@') ? 'message@fixture.demo' : value));
    }
  }
  assert.deepEqual(unsafeLinks('https://fixture.demo'), ['https://fixture.demo']);
  assert.deepEqual(unsafeSeedContacts('email: "seed-1798-unrouted-needs-event@conferenceos.demo"', 'scripts/lib/seed-sponsors-inbox.ts'), ['seed-1798-unrouted-needs-event@conferenceos.demo']);
});

test('owned demo venue creation and reuse write neutral state and postal code', () => {
  const source = readFileSync(resolve(root, 'scripts/seed-demo.ts'), 'utf8');
  const venue = source.slice(source.indexOf('async function resolveDemoVenue'), source.indexOf('// ─── Seed body'));
  assert.doesNotMatch(venue, /state: "NC"|zip: "27601"/);
  assert.match(venue, /prisma\.venue\.update/);
  assert.match(venue, /state: "EX"/);
  assert.match(venue, /zip: "00000"/);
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

const boothFloorComment = `/**
 * Fictional Mission Assembly Hall expo floor for AI Space Jam (#1798).
 *
 * Geometry is percentage coords of a notional floor plan ({x,y,w,h}, 0–100).
 * The organizer Booths tab and the sponsor BoothPicker render inventory as a
 * CSS grid of status cards and never paint \`BoothSpace.mapUrl\` or \`geometry\`,
 * so this seed stores \`mapUrl: null\`. The venue maps are illustrative SVGs;
 * this inventory uses its own notional geometry and does not overlay them.
 *
 * Premium / stage-adjacent row sits closer to y:0; standard aisle and back
 * row follow. ASSIGNED/HELD booth numbers match EventSponsor.boothNumber.
 */`;

function assertBoothFloorComment(source) {
  assert.doesNotMatch(source, /Raleigh Convention Center assets/);
  assert.ok(source.includes(boothFloorComment), 'pin the complete fictional booth-floor explanation');
}

test('Space Jam booth-floor comment describes only shipped fictional maps', () => {
  assertBoothFloorComment(readFileSync(resolve(root, 'scripts/seed-ai-space-jam.ts'), 'utf8'));
});

test('booth-floor text check rejects the removed real-venue asset claim', () => {
  const stale = boothFloorComment.replace(
    'The venue maps are illustrative SVGs;\n * this inventory uses its own notional geometry and does not overlay them.',
    'The only real floor-plan images in\n * `public/` are Raleigh Convention Center assets and must not be reused here.',
  );
  assert.throws(() => assertBoothFloorComment(stale), assert.AssertionError);
});

test('orbital fixture rejects real facilities and modules in every owned occurrence', () => {
  const forbidden = /International Space Station|\bISS\b|Destiny(?: Lab)?|US Lab|Harmony Node|Unity Node|Node [123]|Columbus(?: Module)?|Kib[oō](?: Porch)?|JEM EF|Zvezda(?: Galley)?|Service Module|\bQuest(?: Airlock)?\b|Tranquility|Cupola(?: Observation Dome)?|Cygnus Cargo Bay|COLBERT Treadmill Nook/i;
  const source = readFileSync(resolve(root, 'scripts/seed-orbital-summit-2026.ts'), 'utf8');
  for (const name of ['International Space Station', 'ISS', 'Destiny Lab', 'US Lab', 'Harmony Node', 'Unity Node', 'Node 1', 'Node 2', 'Node 3', 'Columbus Module', 'Kibo Porch', 'Kibō Porch', 'JEM EF', 'Zvezda Galley', 'Service Module', 'Quest Airlock', 'Tranquility', 'Cupola Observation Dome', 'cupola', 'Cygnus Cargo Bay', 'COLBERT Treadmill Nook']) assert.match(name, forbidden);
  assert.doesNotMatch(source, forbidden);
});
