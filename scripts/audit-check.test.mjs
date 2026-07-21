/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAdvisories, ALLOWLIST } from './audit-check.mjs';

const immutableReport = {
  vulnerabilities: {
    immutable: {
      severity: 'high',
      via: [
        { severity: 'high', title: 'List DoS', url: 'https://github.com/advisories/GHSA-v56q-mh7h-f735' },
        { severity: 'high', title: 'Map/Set DoS', url: 'https://github.com/advisories/GHSA-xvcm-6775-5m9r' },
      ],
    },
    'swagger-ui-react': { severity: 'high', via: ['immutable'] }, // chained: string, ignored
  },
};

test('allowlisted immutable advisories are accepted, none blocking', () => {
  const { offending, accepted } = classifyAdvisories(immutableReport);
  assert.equal(offending.length, 0);
  assert.equal(accepted.length, 2);
  assert.ok(accepted.every((a) => ALLOWLIST.has(a.ghsa)));
});

test('a non-allowlisted high advisory blocks', () => {
  const report = {
    vulnerabilities: {
      'evil-pkg': {
        severity: 'critical',
        via: [{ severity: 'critical', title: 'RCE', url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc' }],
      },
    },
  };
  const { offending } = classifyAdvisories(report);
  assert.equal(offending.length, 1);
  assert.equal(offending[0].ghsa, 'GHSA-aaaa-bbbb-cccc');
});

test('moderate/low advisories are ignored by the high/critical gate', () => {
  const report = {
    vulnerabilities: {
      'meh-pkg': {
        severity: 'moderate',
        via: [{ severity: 'moderate', title: 'XSS', url: 'https://github.com/advisories/GHSA-dddd-eeee-ffff' }],
      },
    },
  };
  const { offending, accepted } = classifyAdvisories(report);
  assert.equal(offending.length, 0);
  assert.equal(accepted.length, 0);
});

test('a high advisory with no GHSA url still blocks (never silently accepted)', () => {
  const report = {
    vulnerabilities: {
      'mystery-pkg': { severity: 'high', via: [{ severity: 'high', title: 'unknown', source: 12345 }] },
    },
  };
  const { offending } = classifyAdvisories(report);
  assert.equal(offending.length, 1);
  assert.equal(offending[0].ghsa, null);
});

test('an empty report passes clean', () => {
  const { offending, accepted } = classifyAdvisories({ vulnerabilities: {} });
  assert.equal(offending.length, 0);
  assert.equal(accepted.length, 0);
});
