/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Unit tests for the pure mapping helpers used by
 * import-ata-2026-sessions.mjs. Runnable standalone:
 *
 *   node --test scripts/import-ata-2026-sessions.test.mjs
 *
 * Mapping cases use node:test / node:assert only — no Prisma, no
 * database — so they prove the mapping logic in isolation from the
 * import side-effects. The #1475 guard-contract cases below pin the
 * provenance-guard CONTRACT (the helpers refuse invented identity
 * strings and accept every real archive identity value). They do not
 * import the importer (it constructs Prisma and calls main() at
 * module load). Call-site coupling lives in
 * tests/unit/seed-fixture-guards.test.ts.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EVENT_DAY_TO_DATE,
  mapDayToEventDate,
  mapSessionType,
  normalizeTrack,
  parseSessionTime,
} from './ata-2026-mapping.mjs';
import {
  assertRealArchiveTextAllowed,
  assertRequiredArchiveValue,
} from './lib/seed-fixture-guards.mjs';

const ARCHIVE_2026 = 'prisma/seed-data/sessions-2026.json';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('mapDayToEventDate anchors monday/tuesday to the real event dates', () => {
  assert.equal(mapDayToEventDate('monday'), '2026-03-23');
  assert.equal(mapDayToEventDate('tuesday'), '2026-03-24');
  assert.equal(EVENT_DAY_TO_DATE.monday, '2026-03-23');
  assert.equal(EVENT_DAY_TO_DATE.tuesday, '2026-03-24');
});

test('mapDayToEventDate rejects unknown days', () => {
  assert.throws(() => mapDayToEventDate('wednesday'), /Unrecognized event day/);
  assert.throws(() => mapDayToEventDate(''), /Unrecognized event day/);
  assert.throws(() => mapDayToEventDate(undefined), /Unrecognized event day/);
});

test('mapSessionType covers every SessionType in the source union', () => {
  assert.equal(mapSessionType('workshop'), 'WORKSHOP');
  assert.equal(mapSessionType('keynote'), 'KEYNOTE');
  assert.equal(mapSessionType('session'), 'TALK');
  assert.equal(mapSessionType('deep-thoughts'), 'TALK');
  assert.equal(mapSessionType('demo'), 'TALK');
  assert.equal(mapSessionType('lightning'), 'LIGHTNING');
  assert.equal(mapSessionType('social'), 'NETWORKING');
});

test('mapSessionType throws on unrecognized type instead of defaulting', () => {
  assert.throws(() => mapSessionType('panel'), /Unrecognized session type/);
  assert.throws(() => mapSessionType(''), /Unrecognized session type/);
});

test('normalizeTrack trims and collapses whitespace', () => {
  assert.equal(normalizeTrack('  AI Builders  '), 'AI Builders');
  assert.equal(normalizeTrack('AI  Governance,   Security & Compliance'), 'AI Governance, Security & Compliance');
  assert.equal(normalizeTrack('Case Study/Demo'), 'Case Study/Demo');
});

test('normalizeTrack rejects empty/blank track names', () => {
  assert.throws(() => normalizeTrack(''), /Invalid track name/);
  assert.throws(() => normalizeTrack('   '), /Invalid track name/);
  assert.throws(() => normalizeTrack(undefined), /Invalid track name/);
});

test('parseSessionTime parses a standard en-dash range with no tz suffix', () => {
  const { start, end } = parseSessionTime('monday', '12:15 PM – 1:15 PM');
  assert.equal(start.toISOString(), '2026-03-23T16:15:00.000Z'); // 12:15 EDT = 16:15 UTC
  assert.equal(end.toISOString(), '2026-03-23T17:15:00.000Z');
});

test('parseSessionTime strips a redundant EDT suffix', () => {
  const { start, end } = parseSessionTime('monday', '12:00 PM – 1:00 PM EDT');
  assert.equal(start.toISOString(), '2026-03-23T16:00:00.000Z');
  assert.equal(end.toISOString(), '2026-03-23T17:00:00.000Z');
});

test('parseSessionTime IGNORES a stale/inconsistent date string and anchors off day', () => {
  // Regression test for the building-agents-with-granite session: its
  // source `date` field says "March 18, 2026" (a Wednesday, and
  // inconsistent with the real Mon Mar 23 / Tue Mar 24 event dates)
  // but `day` correctly says "monday". The importer must never read
  // that stale date string — only `day` decides the date.
  const { start } = parseSessionTime('monday', '12:00 PM – 1:00 PM EDT');
  assert.equal(start.toISOString().slice(0, 10), '2026-03-23');
  assert.notEqual(start.toISOString().slice(0, 10), '2026-03-18');
});

test('parseSessionTime tolerates a plain hyphen separator', () => {
  const { start, end } = parseSessionTime('tuesday', '9:00 AM - 10:00 AM');
  assert.equal(start.toISOString(), '2026-03-24T13:00:00.000Z');
  assert.equal(end.toISOString(), '2026-03-24T14:00:00.000Z');
});

test('parseSessionTime tolerates an em dash separator', () => {
  const { start, end } = parseSessionTime('tuesday', '9:00 AM — 10:00 AM');
  assert.equal(start.toISOString(), '2026-03-24T13:00:00.000Z');
  assert.equal(end.toISOString(), '2026-03-24T14:00:00.000Z');
});

test('parseSessionTime handles 12:00 AM (midnight) and 12:00 PM (noon) edge cases', () => {
  const midnight = parseSessionTime('monday', '12:00 AM – 1:00 AM');
  assert.equal(midnight.start.toISOString(), '2026-03-23T04:00:00.000Z'); // 00:00 EDT
  const noon = parseSessionTime('monday', '12:00 PM – 1:00 PM');
  assert.equal(noon.start.toISOString(), '2026-03-23T16:00:00.000Z'); // 12:00 EDT
});

test('parseSessionTime defaults a single time (no end) to a 50-minute session', () => {
  const { start, end } = parseSessionTime('tuesday', '9:00 AM');
  assert.equal(end.getTime() - start.getTime(), 50 * 60 * 1000);
});

test('parseSessionTime rejects an end time at or before the start time', () => {
  assert.throws(() => parseSessionTime('monday', '2:00 PM – 1:00 PM'), /End before/);
  assert.throws(() => parseSessionTime('monday', '2:00 PM – 2:00 PM'), /End before/);
});

test('parseSessionTime rejects malformed time tokens and empty strings', () => {
  assert.throws(() => parseSessionTime('monday', ''), /Empty time string/);
  assert.throws(() => parseSessionTime('monday', '25:00 PM'), /Bad time token/);
  assert.throws(() => parseSessionTime('monday', 'noon'), /Bad time token/);
});

// #1475 — these pin the guard CONTRACT, not the importer call sites.
const text2026 = (value) =>
  assertRealArchiveTextAllowed(value, { sourcePath: ARCHIVE_2026 });

test('#1475 guard contract: fabricated speaker name is refused', () => {
  assert.throws(() => text2026('Invented Person'), /does not occur/);
});

test('#1475 guard contract: fabricated session title is refused', () => {
  assert.throws(() => text2026('Invented Talk Title'), /does not occur/);
});

test('#1475 guard contract: fabricated speakerTitle is refused', () => {
  assert.throws(() => text2026('Chief Fabrication Officer'), /does not occur/);
});

test('#1475 guard contract: null/absent/whitespace-only identity fields return null', () => {
  assert.equal(text2026(null), null);
  assert.equal(text2026(undefined), null);
  assert.equal(text2026(''), null);
  assert.equal(text2026('   '), null);
});

test('#1475 exhaustive walk: every real 2026 identity value is accepted (default path)', () => {
  // Walking a JSON file's strings against itself is tautological for
  // provenance; this proves the default path does not break.
  const sessions = JSON.parse(
    fs.readFileSync(path.join(ROOT, ARCHIVE_2026), 'utf8')
  );
  const titles = sessions.map((s) => s.title);
  const speakerRows = sessions.flatMap((s) => s.speakers ?? []);
  const names = speakerRows.map((sp) => sp.name);
  const speakerTitles = speakerRows.map((sp) => sp.title ?? null);
  const primaryTitles = sessions.map((s) => s.speakers?.[0]?.title ?? null);

  assert.equal(titles.length, 64);
  assert.equal(names.length, 70);
  assert.equal(speakerTitles.length, 70);
  assert.equal(primaryTitles.length, 64);

  for (const title of titles) assert.equal(text2026(title), title);
  for (const name of names) assert.equal(text2026(name), name);
  for (const title of speakerTitles) assert.equal(text2026(title), title);
  for (const title of primaryTitles) assert.equal(text2026(title), title);
});

test('#1475 required-column helper: throws for null/empty and returns a real archive value', () => {
  const opts = {
    field: 'SessionSpeaker.name',
    sourcePath: ARCHIVE_2026,
    label: 'Building Agents with Granite',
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
  const real = 'BJ Hargrave';
  assert.equal(assertRequiredArchiveValue(real, opts), real);
});
