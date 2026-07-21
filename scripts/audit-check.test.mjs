/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAdvisories } from './audit-check.mjs';

test('high advisories are informational, never blocking', () => {
  const report = {
    vulnerabilities: {
      immutable: {
        severity: 'high',
        via: [
          { severity: 'high', title: 'List DoS', url: 'https://github.com/advisories/GHSA-v56q-mh7h-f735' },
          { severity: 'high', title: 'Map/Set DoS', url: 'https://github.com/advisories/GHSA-xvcm-6775-5m9r' },
        ],
      },
      'fast-uri': {
        severity: 'high',
        via: [{ severity: 'high', title: 'host confusion', url: 'https://github.com/advisories/GHSA-v2hh-gcrm-f6hx' }],
      },
      'swagger-ui-react': { severity: 'high', via: ['immutable'] }, // chained string, ignored
    },
  };
  const { blocking, informational } = classifyAdvisories(report);
  assert.equal(blocking.length, 0);
  assert.equal(informational.length, 3);
});

test('a critical advisory blocks', () => {
  const report = {
    vulnerabilities: {
      'evil-pkg': {
        severity: 'critical',
        via: [{ severity: 'critical', title: 'RCE', url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc' }],
      },
    },
  };
  const { blocking } = classifyAdvisories(report);
  assert.equal(blocking.length, 1);
  assert.equal(blocking[0].ghsa, 'GHSA-aaaa-bbbb-cccc');
});

test('an allowlisted critical is accepted, not blocking', () => {
  const allowlist = new Map([['GHSA-crit-1234-5678', 'accepted critical for test']]);
  const report = {
    vulnerabilities: {
      'crit-pkg': {
        severity: 'critical',
        via: [{ severity: 'critical', title: 'x', url: 'https://github.com/advisories/GHSA-crit-1234-5678' }],
      },
    },
  };
  const { blocking, accepted } = classifyAdvisories(report, allowlist);
  assert.equal(blocking.length, 0);
  assert.equal(accepted.length, 1);
});

test('a critical with no GHSA url still blocks', () => {
  const report = {
    vulnerabilities: {
      'mystery-pkg': { severity: 'critical', via: [{ severity: 'critical', title: 'unknown', source: 12345 }] },
    },
  };
  const { blocking } = classifyAdvisories(report);
  assert.equal(blocking.length, 1);
  assert.equal(blocking[0].ghsa, null);
});

test('moderate/low advisories are ignored entirely', () => {
  const report = {
    vulnerabilities: {
      'meh-pkg': {
        severity: 'moderate',
        via: [{ severity: 'moderate', title: 'XSS', url: 'https://github.com/advisories/GHSA-dddd-eeee-ffff' }],
      },
    },
  };
  const { blocking, accepted, informational } = classifyAdvisories(report);
  assert.equal(blocking.length, 0);
  assert.equal(accepted.length, 0);
  assert.equal(informational.length, 0);
});

test('an empty report passes clean', () => {
  const { blocking, informational } = classifyAdvisories({ vulnerabilities: {} });
  assert.equal(blocking.length, 0);
  assert.equal(informational.length, 0);
});
