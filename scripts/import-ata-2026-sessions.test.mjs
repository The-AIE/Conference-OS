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
 * Deliberately uses node:test / node:assert only — no Prisma, no
 * database, no filesystem — so this proves the mapping logic in
 * isolation from the import side-effects.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EVENT_DAY_TO_DATE,
  mapDayToEventDate,
  mapSessionType,
  normalizeTrack,
  parseSessionTime,
} from './ata-2026-mapping.mjs';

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
