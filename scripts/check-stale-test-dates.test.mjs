/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanSource } from './check-stale-test-dates.mjs';

const REFERENCE_NOW = new Date('2026-08-06T00:00:00.000Z');

test('flags a hardcoded now: new Date(...) field and computes its age', () => {
  const source = `
const issued = issueToken(
  { now: new Date('2026-07-23T12:00:00.000Z') },
  env
);
`;
  const findings = scanSource(source, 'fixture.test.ts', REFERENCE_NOW);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].literal, '2026-07-23T12:00:00.000Z');
  assert.equal(findings[0].ageDays, 13);
  assert.equal(findings[0].line, 3);
});

test('ignores dynamic now values', () => {
  const source = `const issued = issueToken({ now: new Date() }, env);`;
  assert.equal(scanSource(source, 'fixture.test.ts', REFERENCE_NOW).length, 0);
});

test('ignores hardcoded dates that are not a now: field', () => {
  const source = `expiresAt: new Date('2026-07-23T12:00:00.000Z'),`;
  assert.equal(scanSource(source, 'fixture.test.ts', REFERENCE_NOW).length, 0);
});

test('finds multiple occurrences across lines', () => {
  const source = [
    `const a = issueToken({ now: new Date('2026-01-01T00:00:00.000Z') }, env);`,
    `const b = issueToken({ now: new Date('2026-06-01T00:00:00.000Z') }, env);`,
  ].join('\n');
  const findings = scanSource(source, 'fixture.test.ts', REFERENCE_NOW);
  assert.equal(findings.length, 2);
});
