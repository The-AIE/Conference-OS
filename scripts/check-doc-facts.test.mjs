/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  scanDocumentationTruth,
  scanText,
  isExempt,
  RULES,
} from './check-doc-facts.mjs';

test('legacy documentation rejects the nonexistent admin tree', () => {
  const violations = scanDocumentationTruth(
    'Admin pages live under `src/app/(admin)/admin/`.'
  );
  assert.equal(violations[0]?.ruleId, 'documentation-admin-tree');
});

test('legacy documentation rejects the retired middleware route description', () => {
  const violations = scanDocumentationTruth(
    'Middleware protects `/admin`, `/speaker`, and `/sponsor` routes.'
  );
  assert.equal(violations[0]?.ruleId, 'documentation-middleware-routes');
});

test('legacy documentation rejects the retired cron ownership description', () => {
  const violations = scanDocumentationTruth(
    '`vercel.json` has no `crons` key. Scheduled work runs on Inngest.'
  );
  assert.equal(violations[0]?.ruleId, 'documentation-cron-ownership');
});

test('legacy documentation rejects nonexistent NetworkingProfile schema claims', () => {
  const violations = scanDocumentationTruth(
    '**Relations**: Event has many `NetworkingProfile` records.'
  );
  assert.equal(violations[0]?.ruleId, 'documentation-networking-profile');
});

test('flags the retired db push apply path', () => {
  const v = scanText('Schema ships via `prisma db push` inside the Vercel build.');
  assert.equal(v.length, 1);
  assert.equal(v[0].ruleId, 'db-push');
  assert.equal(v[0].line, 1);
});

test('allows db push when marked as historical context', () => {
  assert.equal(scanText('Historical: the build used `db push` before #89.').length, 0);
  assert.equal(scanText('Never reintroduce `db push` here.').length, 0);
  assert.equal(scanText('Superseded — `db push` was the old path.').length, 0);
});

test('flags the invented API_SECRET_KEY', () => {
  const v = scanText('| `API_SECRET_KEY` | Internal API authentication |');
  assert.equal(v.length, 1);
  assert.equal(v[0].ruleId, 'api-secret-key');
});

test('flags Supabase as the database', () => {
  const v = scanText('Create a new project at supabase.com and copy the string.');
  assert.equal(v.length, 1);
  assert.equal(v[0].ruleId, 'supabase');
});

test('flags the wrong dev port', () => {
  const v = scanText('stripe listen --forward-to localhost:3000/api/webhooks/stripe');
  assert.equal(v.length, 1);
  assert.equal(v[0].ruleId, 'localhost-3000');
});

test('does not flag port 3111 or an unrelated 3000', () => {
  assert.equal(scanText('Open http://localhost:3111 to view the app.').length, 0);
  assert.equal(scanText('The event had 3000 attendees.').length, 0);
});

test('flags the read-only MCP claim', () => {
  const v = scanText('The current MCP surface is read-only.');
  assert.equal(v.length, 1);
  assert.equal(v[0].ruleId, 'mcp-read-only');
});

test('flags instructions to claim in the retired active-work ledger', () => {
  const v = scanText('Claim scope in `docs/active-work.md` before mutating.');
  assert.equal(v.length, 1);
  assert.equal(v[0].ruleId, 'active-work-ledger-claim');
});

test('flags instructions that equate a main merge with Production', () => {
  const samples = [
    'After a verified merge, confirm Production, then clean up.',
    'A schema merge applies committed migrations at Production on merge.',
    '| After merge | Verify exact Production commit and behavior. |',
  ];
  for (const sample of samples) {
    const v = scanText(sample);
    assert.equal(v.length, 1, sample);
    assert.equal(v[0].ruleId, 'main-merge-is-production');
  }
});

test('allows the staged main then release deployment model', () => {
  assert.equal(
    scanText(
      'A merge to main deploys the Integration Preview; Production changes after an authorized release promotion.'
    ).length,
    0
  );
});

test('reports every violation on a multi-line input with correct line numbers', () => {
  const v = scanText(['clean line', 'use db push here', 'clean', 'set API_SECRET_KEY'].join('\n'));
  assert.equal(v.length, 2);
  assert.deepEqual(
    v.map((x) => [x.line, x.ruleId]),
    [
      [2, 'db-push'],
      [4, 'api-secret-key'],
    ]
  );
});

test('every rule carries an id, pattern, and actionable message', () => {
  for (const rule of RULES) {
    assert.ok(rule.id, 'rule needs an id');
    assert.ok(rule.pattern instanceof RegExp, `${rule.id} needs a RegExp pattern`);
    assert.ok(rule.message.length > 40, `${rule.id} message should explain the correct fact`);
  }
});

test('isExempt is case-sensitive per marker and does not over-match', () => {
  assert.equal(isExempt('This is historical context.'), true);
  assert.equal(isExempt('A perfectly ordinary sentence.'), false);
});

test('truncates very long offending lines', () => {
  const v = scanText('db push ' + 'x'.repeat(500));
  assert.equal(v.length, 1);
  assert.ok(v[0].text.length <= 120);
});

test('flags the claim that the ignore command is unverifiable', () => {
  const unverified = scanText('Live command text is unverified.');
  assert.equal(unverified.length, 1);
  assert.equal(unverified[0].ruleId, 'ignore-command-unverifiable');
  const api = scanText('The Vercel API does not expose the ignore command.');
  assert.equal(api.length, 1);
  assert.equal(api[0].ruleId, 'ignore-command-unverifiable');
});

test('flags the closed VERCEL_ENV-unset ignore-command concern', () => {
  const v = scanText(
    'without system environment variables exposure, VERCEL_ENV is unset and the rule silently skips Production'
  );
  assert.equal(v.length, 1);
  assert.equal(v[0].ruleId, 'vercel-env-ignore-unexposed');
});

test('does not flag true ignore-command statements about a different subject', () => {
  assert.equal(
    scanText('The ignore command log does not expose VERCEL_TOKEN.').length,
    0,
  );
  assert.equal(
    scanText(
      'Without system environment variables, another Vercel project does not define VERCEL_ENV.',
    ).length,
    0,
  );
});
