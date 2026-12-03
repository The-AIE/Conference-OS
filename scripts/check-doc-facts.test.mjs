/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOCUMENTATION_RULES, FILE_RULES, formatSuccessMessage, readOptionalText, scanText, isExempt, RULES } from './check-doc-facts.mjs';
test('legacy documentation rules reject every retired claim shape', () => { const cases = [['Admin pages live under `src/app/(admin)/admin/`.', 'documentation-admin-tree'], ['Admin pages live under `(admin)/admin/`.', 'documentation-admin-tree'], ['Middleware protects `/admin`, `/speaker`, and `/sponsor` routes.', 'documentation-middleware-routes'], ['Middleware guards `/admin`, `/speaker`, and `/sponsor` routes.', 'documentation-middleware-routes'], ['`/sponsor`, `/speaker`, and `/admin` are handled by middleware.', 'documentation-middleware-routes'], ['Middleware protects\nthe `/admin` page path.', 'documentation-middleware-routes'], ['Middleware protects the `/admin` page path; this note does not protect unrelated text.', 'documentation-middleware-routes'], ['The `/admin` page path is protected by middleware.', 'documentation-middleware-routes'], ['**Relations**: Event has many `NetworkingProfile` records.', 'documentation-networking-profile']]; for (const [claim, ruleId] of cases) assert.equal(scanText(claim, DOCUMENTATION_RULES, { honorExemptions: false })[0]?.ruleId, ruleId, claim); for (const truth of ['The organizer lives at `src/app/(admin)/organizer/`.', 'Middleware protects `/organizer`; the `/admin` page path redirects.', 'Middleware protects `/api/admin` and `/organizer`.', 'Middleware does not protect the `/admin` page path.']) assert.equal(scanText(truth, DOCUMENTATION_RULES, { honorExemptions: false }).length, 0, truth); });
test('cron ownership rejects exclusive claims without matching not, now, or known', () => {
  const claims = ['`vercel.json` has no `crons` key.', '`vercel.json` has no\n`crons` key.', 'There are no `vercel.json` crons.', 'Scheduled work runs on Inngest.', 'Scheduled work runs on Inngest only.', 'Scheduled jobs run on Inngest, not Vercel cron.', 'All crons are Inngest functions.', 'Inngest handles every scheduled job.', 'Scheduled work runs on Inngest.\nA following line.', 'Scheduled work runs on Inngest.\n\nA line after a blank.', '```\nScheduled work runs on Inngest.\n```', 'Scheduled work runs on\nInngest, not Vercel cron.', '> Scheduled work runs on\n> Inngest, not Vercel cron.', 'Scheduled work runs through **Inngest**, not Vercel cron.']; const truths = ['`vercel.json` does not own all crons.', '`vercel.json` now registers the Meetup crons.', '`vercel.json` registers the known Meetup crons.', '`vercel.json` registers two Meetup syncs; no other crons are needed.', 'There is no need to edit `vercel.json` crons.', 'Vercel Cron triggers the two Meetup sync endpoints,\nand Inngest owns the other scheduled jobs.'];
  for (const claim of claims) assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim); for (const truth of truths) assert.equal(scanText(truth).length, 0, truth);
  assert.equal(scanText('Historical: Scheduled work runs on Inngest.', RULES, { honorExemptions: false })[0]?.ruleId, 'cron-ownership'); assert.deepEqual(scanText('Intro.\nScheduled work runs through Inngest, not Vercel cron.').map(({ line }) => line), [2]); assert.equal(scanText('Intro.\nHistorical: scheduled work runs on Inngest, not Vercel cron.').length, 0); });
test('scanner configuration preserves exemptions, read failures, and complete totals', () => { assert.equal(scanText('Deprecated middleware guards `/admin`.', DOCUMENTATION_RULES).length, 0); assert.equal(scanText('Deprecated middleware guards `/admin`.', DOCUMENTATION_RULES, { honorExemptions: false })[0]?.ruleId, 'documentation-middleware-routes'); assert.deepEqual(FILE_RULES.get('DOCUMENTATION.md')?.rules, [...RULES, ...DOCUMENTATION_RULES]);
  const failure = (code) => Object.assign(new Error(code), { code }); assert.equal(readOptionalText('missing', () => { throw failure('ENOENT'); }), null); assert.throws(() => readOptionalText('unreadable', () => { throw failure('EACCES'); }), /EACCES/);
  assert.match(formatSuccessMessage(), new RegExp(`\\b${RULES.length + DOCUMENTATION_RULES.length} rules\\b`)); });
test('legacy schema subset identifies security scope, ownership, and deprecated fields', () => { const docs = readOptionalText(new URL('../DOCUMENTATION.md', import.meta.url));
  for (const fact of [/`webinarApiKey`.*Deprecated.*SiteIntegrationSettings\.webinarApiKey/, /`eventId`.*Optional FK to Event/, /`benefits`.*Legacy free-form.*`benefitItems`/, /`mcpRole`.*MCP permissions/, /`sold`.*denormalized.*Eventbrite.*registrations.*active holds/i, /`espTagId`.*stored setting.*purchase and ESP sync do not read or apply it/i, /`reviewedBy`.*optional stored string.*approve and deny do not write it.*not a Clerk user ID/i, /`discountCodeId`.*denial.*consolation/i, /`direction`.*`OUTBOUND`.*`INBOUND`/, /`recordType`.*`REGISTRATION`.*`VIRTUAL_REGISTRATION`/, /`status`.*`SUCCESS`.*`FAILED`.*`SKIPPED`/, /`keyHash`.*bcrypt/]) assert.match(docs, fact);
  const stale = ['| `sold` | Int | incremented on purchase |', '| `espTagId` | String? | Tag applied in ESP on purchase |', '| `reviewedBy` | String? | Clerk user ID of reviewer |', '| `discountCodeId` | String? | assigned on approval |', '| `direction` | String | `push` or `pull` |', '| `recordType` | String | `registration` |', '| `status` | String | `success` or `failed` |', '| `keyHash` | String | SHA-256 hash |']; for (const claim of stale) assert.ok(scanText(claim, DOCUMENTATION_RULES, { honorExemptions: false }).length, claim);
  const current = ['| `sold` | Int | Denormalized Eventbrite counter; occupancy uses registrations and active holds |', '| `espTagId` | String? | Optional stored setting; purchase and ESP sync do not read or apply it |', '| `reviewedBy` | String? | Optional stored string; approve and deny do not write it; not a Clerk user ID |', '| `discountCodeId` | String? | Optional denial consolation code |', '| `direction` | String | `OUTBOUND` or `INBOUND` |', '| `recordType` | String | `REGISTRATION` or `VIRTUAL_REGISTRATION` |', '| `status` | String | `SUCCESS`, `FAILED`, or `SKIPPED` |', '| `keyHash` | String | bcrypt hash |']; for (const truth of current) assert.equal(scanText(truth, DOCUMENTATION_RULES, { honorExemptions: false }).length, 0, truth); });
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
