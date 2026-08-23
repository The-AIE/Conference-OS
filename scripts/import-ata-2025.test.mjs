/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Unit tests for scripts/ata-2025-mapping.mjs — the pure helpers behind
 * import-ata-2025.mjs. No DB. Run: node --test scripts/import-ata-2025.test.mjs
 *
 * The #1475 guard-contract cases pin the provenance-guard CONTRACT (the
 * helpers refuse invented identity strings and accept every real archive
 * identity value). They do not import the importer (it constructs Prisma
 * and calls main() at module load). Call-site coupling lives in
 * tests/unit/seed-fixture-guards.test.ts.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertRealArchiveCompanyAllowed,
  assertRealArchiveTextAllowed,
  assertRequiredArchiveValue,
} from './lib/seed-fixture-guards.mjs';
import {
  parseWpDay,
  to24Hour,
  parseWpTime,
  parseCat,
  mapSessionType,
  sessionSlugFor,
  stripBoilerplate,
  stripTitlePrefix,
  cleanDescription,
  absoluteAsset,
  nameKey,
  tierMeta,
  TIER_ORDER,
} from './ata-2025-mapping.mjs';

test('parseWpDay maps WP labels and rejects junk', () => {
  assert.equal(parseWpDay('Monday'), 'monday');
  assert.equal(parseWpDay(' tuesday '), 'tuesday');
  assert.throws(() => parseWpDay('Wednesday'));
  assert.throws(() => parseWpDay(''));
});

test('to24Hour handles am/pm edges', () => {
  assert.deepEqual(to24Hour('12:00 am'), { hour: 0, minute: 0 });
  assert.deepEqual(to24Hour('12:15 pm'), { hour: 12, minute: 15 });
  assert.deepEqual(to24Hour('8:00 am'), { hour: 8, minute: 0 });
  assert.deepEqual(to24Hour('5:30 PM'), { hour: 17, minute: 30 });
  assert.throws(() => to24Hour('25:00 pm'));
  assert.throws(() => to24Hour('noon'));
});

test('parseWpTime anchors to fixed 2025 event dates in EDT', () => {
  assert.deepEqual(parseWpTime('monday', '9:00 am', '12:00 pm'), {
    startTime: '2025-03-17T09:00:00-04:00',
    endTime: '2025-03-17T12:00:00-04:00',
  });
  assert.deepEqual(parseWpTime('tuesday', '4:45 pm', '5:30 pm'), {
    startTime: '2025-03-18T16:45:00-04:00',
    endTime: '2025-03-18T17:30:00-04:00',
  });
  // missing end → +50 minutes, with hour rollover
  assert.equal(parseWpTime('monday', '9:20 am', '').endTime, '2025-03-17T10:10:00-04:00');
  assert.throws(() => parseWpTime('wednesday', '9:00 am', '10:00 am'));
});

test('parseCat splits track/room and recognizes utility kinds', () => {
  assert.deepEqual(parseCat('AI Builders - Cinema 2'), {
    track: 'AI Builders',
    room: 'Cinema 2',
    kind: 'session',
  });
  assert.deepEqual(parseCat('Keynotes - Fletcher Hall'), {
    track: 'Keynote',
    room: 'Fletcher Hall',
    kind: 'session',
  });
  assert.deepEqual(parseCat('Guest Lecture - Cinema 1'), {
    track: 'Guest Lectures',
    room: 'Cinema 1',
    kind: 'session',
  });
  assert.deepEqual(parseCat('Break'), { track: null, room: null, kind: 'break' });
  assert.deepEqual(parseCat('Registration'), { track: null, room: null, kind: 'registration' });
  assert.deepEqual(parseCat('Socials'), { track: null, room: null, kind: 'socials' });
});

test('mapSessionType covers every 2025 slot shape', () => {
  assert.equal(mapSessionType(parseCat('Break'), 'Break'), 'BREAK');
  assert.equal(mapSessionType(parseCat('Break'), 'Lunch – Day 1'), 'LUNCH');
  assert.equal(mapSessionType(parseCat('Registration'), 'Check-In Opens'), 'NETWORKING');
  assert.equal(mapSessionType(parseCat('Socials'), 'Send-Off Social'), 'NETWORKING');
  assert.equal(mapSessionType(parseCat('Keynotes - Fletcher Hall'), 'Welcome'), 'KEYNOTE');
  assert.equal(mapSessionType(parseCat('Ignite Talks - Fletcher Hall'), 'X'), 'LIGHTNING');
  assert.equal(mapSessionType(parseCat('Workshop - Cinema 1'), 'GenAI RAG Workshop'), 'WORKSHOP');
  assert.equal(mapSessionType(parseCat('AI Users - Fletcher Hall'), 'A Talk'), 'TALK');
});

test('sessionSlugFor uniquifies only utility slots', () => {
  assert.equal(sessionSlugFor('my-real-talk', 'monday', '2025-03-17T09:00:00-04:00', false), 'my-real-talk');
  assert.equal(
    sessionSlugFor('break', 'monday', '2025-03-17T10:45:00-04:00', true),
    'break-2025-monday-1045'
  );
  // distinct times → distinct slugs, deterministically
  assert.notEqual(
    sessionSlugFor('break', 'tuesday', '2025-03-18T10:45:00-04:00', true),
    sessionSlugFor('break', 'tuesday', '2025-03-18T14:30:00-04:00', true)
  );
});

test('scraped-prose cleanup strips chrome, echo, and boilerplate', () => {
  assert.equal(stripTitlePrefix('Session: My Talk'), 'My Talk');
  assert.equal(
    cleanDescription(
      'About Register Speakers Schedule Sponsors Subscribe News Session: My Talk The real abstract.',
      'Session: My Talk'
    ),
    'The real abstract.'
  );
  assert.equal(
    stripBoilerplate('Real bio. Keep In Touch Join thousands of technologists for stuff'),
    'Real bio.'
  );
  assert.equal(
    stripBoilerplate('Real text. Join thousands of technologists for event and educational resources'),
    'Real text.'
  );
});

test('absoluteAsset rewrites relative archive paths only', () => {
  assert.equal(
    absoluteAsset('/2025/speakers/x.jpg'),
    'https://allthingsai-org.vercel.app/2025/speakers/x.jpg'
  );
  assert.equal(absoluteAsset('https://example.com/a.png'), 'https://example.com/a.png');
  assert.equal(absoluteAsset(''), null);
});

test('nameKey normalizes for matching', () => {
  assert.equal(nameKey('  BJ  Hargrave '), 'bj hargrave');
  assert.equal(nameKey('José Núñez'), nameKey('Jose Nunez'));
});

test('tierMeta orders every known tier and rejects unknowns', () => {
  for (const [i, name] of TIER_ORDER.entries()) {
    assert.equal(tierMeta(name).displayOrder, i + 1);
  }
  assert.equal(tierMeta('Presenting').logoSize, 'large');
  assert.equal(tierMeta('Gold').logoSize, 'medium');
  assert.equal(tierMeta('Community Partner').logoSize, 'small');
  assert.throws(() => tierMeta('Diamond'));
});

// #1475 — these pin the guard CONTRACT, not the importer call sites.
const ARCHIVE_2025 = 'prisma/seed-data/ata-2025-import.json';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const text2025 = (value) =>
  assertRealArchiveTextAllowed(value, { sourcePath: ARCHIVE_2025 });
const company2025 = (value) =>
  assertRealArchiveCompanyAllowed(value, { sourcePath: ARCHIVE_2025 });

test('#1475 guard contract: fabricated speaker name is refused', () => {
  assert.throws(() => text2025('Invented Person'), /does not occur/);
});

test('#1475 guard contract: fabricated session title is refused', () => {
  assert.throws(() => text2025('Invented Talk Title'), /does not occur/);
});

test('#1475 guard contract: fabricated speakerTitle is refused', () => {
  assert.throws(() => text2025('Chief Fabrication Officer'), /does not occur/);
});

test('#1475 guard contract: fabricated sponsor companyName is refused', () => {
  assert.throws(() => company2025('Invented Sponsor LLC'), /does not occur/);
});

test('#1475 guard contract: null/absent/whitespace-only identity fields return null', () => {
  assert.equal(text2025(null), null);
  assert.equal(text2025(undefined), null);
  assert.equal(text2025(''), null);
  assert.equal(text2025('   '), null);
  assert.equal(company2025(null), null);
  assert.equal(company2025(undefined), null);
  assert.equal(company2025(''), null);
  assert.equal(company2025('   '), null);
});

test('#1475 exhaustive walk: every real 2025 identity value is accepted (default path)', () => {
  // Walking a JSON file's strings against itself is tautological for
  // provenance; this proves the default path does not break. Nested
  // session.speakers are walked; sponsor keys are sponsors2025/sponsors2026.
  const source = JSON.parse(
    fs.readFileSync(path.join(ROOT, ARCHIVE_2025), 'utf8')
  );
  const titles = source.sessions.map((s) => s.title);
  const speakerRows = source.sessions.flatMap((s) => s.speakers ?? []);
  const names = speakerRows.map((sp) => sp.name);
  const speakerTitles = speakerRows.map((sp) => sp.title || null);
  const primaryNames = source.sessions.map((s) => s.speakers[0]?.name || null);
  const primaryTitles = source.sessions.map(
    (s) => s.speakers[0]?.title || null
  );
  const emptySpeakerSessions = source.sessions.filter(
    (s) => (s.speakers ?? []).length === 0
  ).length;
  const sponsors2025 = source.sponsors2025.map((sp) => sp.name);
  const sponsors2026 = source.sponsors2026.map((sp) => sp.name);

  assert.equal(titles.length, 64);
  assert.equal(names.length, 52);
  assert.equal(speakerTitles.length, 52);
  assert.equal(primaryNames.length, 64);
  assert.equal(primaryTitles.length, 64);
  assert.equal(emptySpeakerSessions, 20);
  assert.equal(sponsors2025.length, 34);
  assert.equal(sponsors2026.length, 60);

  for (const title of titles) assert.equal(text2025(title), title);
  for (const name of names) assert.equal(text2025(name), name);
  for (const title of speakerTitles) assert.equal(text2025(title), title);
  for (const name of primaryNames) assert.equal(text2025(name), name);
  for (const title of primaryTitles) assert.equal(text2025(title), title);
  for (const name of sponsors2025) assert.equal(company2025(name), name);
  for (const name of sponsors2026) assert.equal(company2025(name), name);
});

test('#1475 required-column helper: throws for null/empty and returns a real archive value', () => {
  const opts = {
    field: 'SessionSpeaker.name',
    sourcePath: ARCHIVE_2025,
    label: 'AIOS AI SuperUser Bootcamp',
  };
  for (const bad of [null, '', '   ']) {
    assert.throws(
      () => assertRequiredArchiveValue(bad, opts),
      (err) => {
        assert.match(err.message, /SessionSpeaker\.name/);
        assert.match(err.message, /#1475/);
        return true;
      }
    );
  }
  const real = 'Mark Hinkle';
  assert.equal(assertRequiredArchiveValue(real, opts), real);
});
