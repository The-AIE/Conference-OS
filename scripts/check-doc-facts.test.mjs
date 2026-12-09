/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOCUMENTATION_RULES, FILE_RULES, RULES, formatSuccessMessage, loadVercelFacts, readOptionalText, scanText, isExempt } from './check-doc-facts.mjs';
const docScan = (text) => scanText(text, DOCUMENTATION_RULES, { honorExemptions: false }); const assertCronClaims = (claims) => { for (const claim of claims) assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim); }; const assertCronTruths = (truths) => { for (const truth of truths) assert.equal(scanText(truth).length, 0, truth); };
const ruleIds = (text, rules = RULES, options) => scanText(text, rules, options).map(({ ruleId }) => ruleId);
const assertRule = (text, ruleId, rules = RULES, options) => assert.ok(ruleIds(text, rules, options).includes(ruleId), text);

test('issue 605 middleware citations keep truthful redirects separate from retired route claims', () => {
  const truths = [
    'Middleware protects /organizer (see docs/routes.md?path=/admin).',
    'The page protected by middleware (notes. Visitors use /admin. See scripts/foo.mjs.',
    'The organizer page protected by middleware (organizer console. /admin redirects. See README.md.',
    'The page guarded by middleware (notes. /admin redirects. See README.md.',
    'The page handled by middleware (notes! /admin is public. See foo.md.',
    'Pages are protected by middleware (see notes; /admin redirects. Details: scripts/foo.mjs.',
    'Middleware protects /organizer and /admin (see scripts/foo.mjs redirects.',
    'The organizer page protected by middleware and /admin (see README.md redirects.',
    'Middleware protects /organizer but /admin (see scripts/foo.mjs 308-redirects.',
    'Middleware protects /organizer and /admin (see scripts/foo.mjs page redirects.',
    'Middleware protects /organizer and /admin (see scripts/foo.mjs?plain=1 redirects.',
    'Middleware protects /organizer and /admin (see (scripts/foo.mjs) redirects.',
    'Middleware protects /organizer and /admin &#40;see scripts/foo.mjs redirects.',
    'Middleware protects /organizer and /admin (see `scripts/foo.mjs` redirects.',
    'Middleware protects /organizer and /admin, see scripts/foo.mjs, redirects.',
    'Middleware protects /organizer and /admin, see scripts/foo.mjs, page redirects.',
    'Middleware protects /organizer and /admin, see README.md, 308-redirects.',
    'The organizer page is protected by middleware and /admin, see scripts/foo.mjs, redirects.',
    'Middleware protects /organizer and /admin (see scripts/foo.mjs) redirects.',
  ];
  for (const truth of truths) assert.deepEqual(scanText(truth), [], truth);

  for (const claim of [
    'Middleware protects /admin.',
    'Middleware protects /admin (see docs/routes.md:42.',
    'The page is protected by middleware and (see scripts/foo.mjs /admin is protected by middleware.',
    'Middleware protects /organizer and /admin (see scripts/foo.mjs) is protected by middleware.',
    'The /admin page path, see scripts/foo.mjs, is guarded by middleware.',
    'The page is protected by middleware (see scripts/foo.mjs:42 at /admin.',
  ]) assertRule(claim, 'documentation-middleware-routes');

  assert.deepEqual(scanText('The page is protected by middleware (see scripts/foo.mjs:42 at /admin).'), []);
  assertRule('The page is protected by middleware (see scripts/foo.mjs:42) at /admin.', 'documentation-middleware-routes');
});

test('issue 605 middleware predicates require a local middleware subject', () => {
  for (const truth of [
    'Unlike middleware, Next.js handles /admin.',
    'Middleware protects /organizer. Next.js handles pages and guards /admin.',
  ]) assert.deepEqual(scanText(truth), [], truth);
  for (const claim of [
    'Middleware protects /organizer and guards /admin.',
    'Next.js serves pages and middleware guards /admin.',
    'The /admin page is handled by middleware.',
  ]) assertRule(claim, 'documentation-middleware-routes');
});

test('issue 605 SHA-256 corrections are clause bounded and preserve coordinated API-key subjects', () => {
  for (const truth of [
    'API keys are not hashed with SHA-256 and cache keys are hashed with SHA-256.',
    'API keys are not stored as SHA-256.',
    'API keys are stored as bcrypt, not SHA-256.',
    'API keys cannot be hashed SHA-256.',
    'API keys cannot hash SHA-256.',
    'API keys will not be hashed SHA-256.',
    'API keys use bcrypt, and passwords are hashed with SHA-256.',
    'API keys use bcrypt, and webhook secrets are hashed with SHA-256.',
  ]) assert.deepEqual(scanText(truth), [], truth);
  for (const claim of [
    'API keys are stored as SHA-256.',
    'API keys are not hashed with SHA-256 and are hashed with SHA-256.',
    'API keys are hashed SHA-256.',
    'API keys cannot be hashed SHA-256. API keys are hashed SHA-256.',
    'API keys cannot be hashed SHA-256, but are hashed SHA-256.',
    'API keys use bcrypt and are hashed SHA-256.',
    'API keys use bcrypt, and keyHash for scoped keys is SHA-256.',
    'API keys use bcrypt, and are hashed with SHA-256.',
  ]) assertRule(claim, 'schema-key-hash-sha256');
});

test('issue 605 scheduler negation distinguishes corrections from positive Meetup evidence', () => {
  for (const claim of [
    "Scheduled work runs on Inngest. Vercel Cron can't trigger Meetup endpoints.",
    "Scheduled work runs on Inngest. Vercel Cron won't trigger Meetup endpoints.",
    'Scheduled work runs on Inngest. No Vercel Cron triggers Meetup endpoints.',
    'Scheduled work runs on Inngest. Vercel Cron never triggers Meetup endpoints.',
    'The Meetup sync is no longer a daily Inngest function. The Meetup sync is a daily Inngest function.',
  ]) assertRule(claim, 'cron-ownership');
  for (const truth of [
    'Scheduled work runs on Inngest for reminders, not Vercel Cron.',
    'Vercel Cron runs Meetup sync but never handles reminders.',
    'The Meetup sync is no longer a daily Inngest function.',
    'The Meetup sync was never a daily Inngest function.',
    'The Meetup sync was not a daily Inngest function.',
    'The Meetup sync — not a daily Inngest function.',
    'Inngest no longer handles every scheduled job.',
    'Inngest never handles every scheduled job.',
    'Inngest cannot handle every scheduled job.',
  ]) assert.deepEqual(scanText(truth), [], truth);
  assertRule('Inngest handles every scheduled job.', 'cron-ownership');
  assertRule('Scheduled work runs on Inngest, not Vercel Cron.', 'cron-ownership');
  for (const truth of [
    'Not all scheduled work runs on Inngest.',
    'Scheduled work runs on Inngest for reminders, while Meetup does not run on Vercel Cron.',
  ]) assert.deepEqual(scanText(truth), [], truth);
});

test('issue 605 ESP inventory context stops at headings and honors explicit qualifiers', () => {
  const separated = '### EspSync\n| direction | push / pull |\n### Webhook deliveries\n| status | success / failed |';
  assert.deepEqual(scanText(separated).map(({ line, ruleId }) => [line, ruleId]), [[2, 'schema-lowercase-esp-values']]);
  assertRule('### CrmSync\nThe direction is push or pull for EspSync.', 'schema-lowercase-esp-values');
  assert.deepEqual(scanText('### EspSync\nThe direction is push or pull for CrmSync.'), []);
  assertRule('### EspSync\nThe direction is push or pull.', 'schema-lowercase-esp-values');
  assert.deepEqual(scanText('### CrmSync\nThe direction is push or pull.'), []);
  assertRule('The direction is push or pull for CrmSync and EspSync.', 'schema-lowercase-esp-values');
  assert.deepEqual(
    ruleIds('The direction is push or pull for CrmSync and EspSync.', DOCUMENTATION_RULES, { honorExemptions: false }),
    ['schema-lowercase-esp-values', 'documentation-schema-compatibility'],
  );
  assert.deepEqual(ruleIds('### EspSync\nThe direction is push or pull for CrmSync.'), []);
  assert.deepEqual(ruleIds('### EspSync\nThe direction is push or pull for CrmSync.', DOCUMENTATION_RULES, { honorExemptions: false }), []);
});

test('issue 605 scheduler candidates cover one paragraph or list item and preserve its opening line', () => {
  assert.deepEqual(
    scanText('All\nscheduled jobs are Inngest functions.').map(({ line, ruleId }) => [line, ruleId]),
    [[1, 'cron-ownership']],
  );
  assert.deepEqual(
    scanText('All scheduled jobs are Inngest functions.').map(({ line, ruleId }) => [line, ruleId]),
    [[1, 'cron-ownership']],
  );
  assert.deepEqual(scanText('All\n\nscheduled jobs are Inngest functions.'), []);
  assert.deepEqual(scanText('All\n# Scheduler\nscheduled jobs are Inngest functions.'), []);
  assert.deepEqual(
    scanText('- Scheduled work\n  runs on\n  Inngest.').map(({ line, ruleId }) => [line, ruleId]),
    [[1, 'cron-ownership']],
  );
  assert.deepEqual(scanText('- Scheduled work runs on Inngest.\n  Vercel Cron triggers Meetup endpoints.'), []);
  assert.deepEqual(
    scanText('Scheduled work runs on Inngest.\n# Other section\nVercel Cron triggers Meetup endpoints.').map(({ line }) => line),
    [1],
  );
  assert.deepEqual(
    scanText('- Scheduled work runs on Inngest.\n- Vercel Cron triggers Meetup endpoints.').map(({ line }) => line),
    [1],
  );
  assert.deepEqual(
    scanText('Historical note about Inngest.\nAll crons are Inngest functions.').map(({ line, ruleId }) => [line, ruleId]),
    [[2, 'cron-ownership']],
  );
  assert.deepEqual(scanText('Historical claim: all crons are Inngest functions.'), []);
  assert.deepEqual(
    scanText('All\nscheduled\njobs are Inngest functions.').map(({ line, ruleId }) => [line, ruleId]),
    [[1, 'cron-ownership']],
  );
  assert.deepEqual(
    scanText('Deployment details follow.\nThe Meetup sync is a daily Inngest function.').map(({ line, ruleId }) => [line, ruleId]),
    [[2, 'cron-ownership']],
  );
});

test('issue 605 historical scheduler framing exempts only its own claim', () => {
  for (const text of [
    'Historical note.\nMeetup sync is a daily Inngest function.',
    'Historical note about Inngest.\nMeetup sync is a daily Inngest function.',
    'Superseded design.\nvercel.json has no crons key.',
    'Historical note; Meetup sync is a daily Inngest function.',
  ]) {
    assert.deepEqual(
      scanText(text).map(({ line, ruleId }) => [line, ruleId]),
      [[text.includes('\n') ? 2 : 1, 'cron-ownership']],
      text,
    );
  }
});

test('issue 605 DOCUMENTATION guards single-value recordType claims and rendered inventories', () => {
  for (const claim of [
    'recordType: registration',
    'recordType defaults to registration',
    'recordType &equals; &ldquo;registration&rdquo;',
    'recordType -- registration',
    'recordType, registration',
    'recordType &equals; registration &vert; virtual',
    'recordType &equals; registration &sol; virtual',
    'recordType &equals; registration &plus; virtual',
  ]) assertRule(claim, 'documentation-legacy-schema-forms', DOCUMENTATION_RULES, { honorExemptions: false });
  assert.deepEqual(
    ruleIds('recordType &vert; registration &sol; virtual', DOCUMENTATION_RULES, { honorExemptions: false }),
    ['documentation-legacy-schema-forms'],
  );
});

test('issue 605 citation analysis has deterministic linear operation scaling', () => {
  const scan = (size, openerCount) => {
    const instrumentation = {};
    const text = `Middleware protects /admin ${'(see '.repeat(openerCount)}${'x'.repeat(size)} scripts/foo.mjs.`;
    assertRule(text, 'documentation-middleware-routes', RULES, { instrumentation });
    return instrumentation.citationSearchWork;
  };
  const small = scan(4_000, 100);
  const large = scan(16_000, 400);
  assert.ok(Number.isInteger(small) && small > 0);
  assert.ok(large / small <= 4.2, `citation search work scaled ${large / small}x`);
});

test('issue 605 unmatched shortcut references have deterministic linear work', () => {
  const scan = (count) => {
    const instrumentation = {};
    assertRule(`Middleware protects /admin ${'['.repeat(count)}`, 'documentation-middleware-routes', RULES, { instrumentation });
    return instrumentation.shortcutReferenceWork;
  };
  const small = scan(1_000);
  const large = scan(4_000);
  assert.ok(Number.isInteger(small) && small > 0);
  assert.ok(large / small <= 4.2, `shortcut normalization work scaled ${large / small}x`);
});

test('issue 605 route-clause whitespace runs have deterministic linear work', () => {
  const scan = (count, suffix) => {
    const instrumentation = {};
    assertRule(`Middleware protects /admin (see scripts/foo.mjs${'\u00a0'.repeat(count)}${suffix}`, 'documentation-middleware-routes', RULES, { instrumentation });
    return instrumentation.routeClauseSearchWork;
  };
  for (const suffix of ['and /admin.', 'unrelated prose.']) {
    const small = scan(1_000, suffix);
    const large = scan(4_000, suffix);
    assert.ok(large / small <= 4.2, `${JSON.stringify(suffix)} route-clause work scaled ${large / small}x`);
  }
});
test('legacy documentation rules reject retired route claims without false positives', () => {
  const claims = ['Admin pages live under `src/app/(admin)/admin/.`', 'Middleware protects `/admin`, `/speaker`, and `/sponsor` routes.', 'Middleware guards `/sponsor`, `/speaker`, and `/admin` routes.', '`/sponsor`, `/speaker`, and `/admin` are handled by middleware.', 'Middleware protects\nthe `/admin` page path.', 'The `/admin` page path is protected by middleware.', 'Middleware protects `/admin`, `/speaker`, and `/sponsor`. It does not protect public routes.', 'Middleware protects `/admin` routes. Public pages are not `/admin`.'];
  const truths = ['Middleware protects `/organizer`; the `/admin` page redirects.', 'Middleware protects `/api/admin` and `/organizer`.', 'Middleware protects `/organizer`, not `/admin`.', 'Middleware redirects `/admin` to `/organizer`.', 'Middleware never protects `/admin`.', 'Middleware no longer guards the `/admin` path.', 'Middleware only redirects; it stopped protecting `/admin`.', 'Middleware does not protect the `/admin` page path.', 'Middleware protects `/organizer`. The `/admin` page path 308-redirects.'];
  for (const claim of claims) assert.ok(docScan(claim).length, claim); for (const truth of truths) assert.equal(docScan(truth).length, 0, truth); }); test('Meetup exemption cannot mask a later exclusive cron claim', () => { assertCronClaims(['Inngest does not handle Meetup sync, and scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync — and scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync (and scheduled work runs on Inngest).', "Inngest doesn't handle every scheduled job, but scheduled work runs on Inngest.", 'Scheduled work runs on Inngest and on Vercel Cron for Meetup sync, and scheduled jobs run on Inngest.', 'Inngest does not handle Meetup sync, and vercel.json has no crons key.', 'Inngest does not handle Meetup sync, **and** Inngest handles every scheduled job.', 'Inngest does not handle Meetup sync, and __Inngest__ handles every scheduled job.', 'Inngest does not handle Meetup sync and scheduled work runs on Inngest.', "Inngest doesn't handle every scheduled job but scheduled work runs on Inngest.", 'Inngest does not handle Meetup sync and vercel.json has no crons key.', 'Inngest does not handle Meetup sync and Inngest handles every scheduled job.', 'Inngest does not handle Meetup sync: scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync – and scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync - and scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync **and** scheduled work runs on Inngest.', "Inngest doesn't handle every scheduled job **but** scheduled work runs on Inngest.", 'Inngest does not handle Meetup sync __and__ scheduled work runs on Inngest.', "Inngest doesn't handle every scheduled job __but__ vercel.json has no crons key.", 'Inngest does not handle Meetup sync **and** Inngest handles every scheduled job.', 'Inngest does not handle Meetup sync **and** vercel.json has no crons key.', 'Inngest does not handle Meetup sync *and* scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync _and_ scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync `and` scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync—scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync—and scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync–scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync–and scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync and on Vercel scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync and on weekdays scheduled work runs on Inngest.', "Inngest doesn't handle every scheduled job and on the other hand scheduled work runs on Inngest.", 'Inngest does not handle Meetup sync and on Vercel Cron scheduled work runs on Inngest.', "Inngest doesn't handle every scheduled job and on Vercel Cron Inngest handles every scheduled job.", 'Inngest does not handle Meetup sync and on Vercel Cron vercel.json has no crons key.', 'Inngest does not handle Meetup sync and Vercel Cron scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync but on Vercel Cron scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync, and on Vercel Cron scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync — and on Vercel Cron scheduled work runs on Inngest.', 'Not all crons are Inngest functions and on Vercel Cron Inngest handles every scheduled job.', 'Inngest does not handle Meetup sync and on Vercel Cron, scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync ***and*** scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync ***but*** scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync ~~and~~ scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync **and scheduled work runs on Inngest**.', 'Inngest does not handle Meetup sync *and scheduled work runs on Inngest*.', 'Inngest does not handle Meetup sync `and scheduled work runs on Inngest`.']); });
test('rendered conjunction syntax scopes cron ownership exemptions', () => {
  assertCronClaims(['Scheduled work runs only on Inngest `**and**` on Vercel Cron for Meetup sync.', 'All scheduled work runs on Inngest **`and`** on Vercel Cron for Meetup sync.', 'Inngest does not handle Meetup sync `**and**` scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync ~~**but**~~ scheduled work runs on Inngest.', 'Not all crons are Inngest functions `**and**` on Vercel Cron Inngest handles every scheduled job.', 'Inngest does not handle Meetup sync <em>and</em> scheduled work runs on Inngest.', "Inngest doesn't handle every scheduled job <em>and</em> Inngest handles every scheduled job.", 'Inngest does not handle Meetup sync <em>and</em> vercel.json has no crons key.', 'Inngest does not handle Meetup sync [and][1] scheduled work runs on Inngest.']);
  assertCronTruths(['Scheduled work runs on Inngest and on Vercel Cron for Meetup sync.', 'Scheduled work runs on Inngest **and** on Vercel Cron for Meetup sync.']);
});
test('rendered Vercel Cron continuations preserve truthful mixed ownership', () => {
  assertCronTruths(['Scheduled work runs on Inngest and on **`Vercel Cron`** for Meetup sync.', 'Scheduled work runs on Inngest and on `**Vercel Cron**` for Meetup sync.', 'Scheduled work runs on Inngest and on [Vercel Cron](./docs/README.md) for Meetup sync.', 'Scheduled work runs on Inngest and on [Vercel Cron][cron] for Meetup sync.', 'Scheduled work runs on Inngest (and on Vercel Cron for Meetup sync).', 'Scheduled work runs on Inngest and, on Vercel Cron for Meetup sync.', 'Scheduled work runs on Inngest and on Vercel Cron for Meetup sync.']);
  assertCronClaims(['Inngest does not handle Meetup sync (and scheduled work runs on Inngest).', 'Scheduled work runs only on Inngest and on Vercel Cron for Meetup sync.']);
});
test('Meetup context is inherited only by subject-less continuations', () => {
  assertCronTruths(['The Meetup sync is a Vercel cron. Is the email digest a daily Inngest function?', "The Meetup sync is a Vercel cron. Isn't the email digest a daily Inngest function?", 'The Meetup sync is a Vercel cron. Isn’t the email digest a daily Inngest function?', 'The /api/meetup/sync route is a Vercel cron. Is registration email a daily Inngest function?', '| `/api/meetup/sync` | is a Vercel cron | is registration email a daily Inngest function |', 'Also the email digest is a daily Inngest function.']);
  assertCronClaims(['The Meetup sync is a Vercel cron. Is also a daily Inngest function.', '| `/api/meetup/sync` | is not a daily Inngest function | *is* a daily Inngest function |']);
});
test('rendered inline HTML, spaces, and shortcut references are transparent to cron clauses', () => {
  assertCronClaims(['Inngest does not handle Meetup sync <i>and</i> scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync <b>but</b> scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync <a href="./docs/README.md">and</a> scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync <s>and</s> scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync <em><i>and</i></em> scheduled work runs on Inngest.', 'Not all crons are Inngest functions <i>and</i> Inngest handles every scheduled job.', 'Inngest does not handle Meetup sync&nbsp;and&nbsp;scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync<br>and scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync [and] scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync <em>and</em> scheduled work runs on Inngest.', 'The Meetup sync is a Vercel cron. <i>is</i> a daily Inngest function.', 'The Meetup sync is a Vercel cron. <em>is</em> a daily Inngest function.']);
  assertCronTruths(['Scheduled work runs on Inngest and on <i>Vercel Cron</i> for Meetup sync.', 'Scheduled work runs on Inngest and on <a href="./docs/README.md">Vercel Cron</a> for Meetup sync.', 'Scheduled work runs on Inngest (and on <i>Vercel Cron</i> for Meetup sync).', 'Scheduled work runs on Inngest&nbsp;and&nbsp;on Vercel Cron for Meetup sync.', 'Scheduled work runs on Inngest and on <em>Vercel Cron</em> for Meetup sync.']);
});
test('rendered GitHub inline HTML and space entities cannot hide cron ownership claims', () => {
  assertCronClaims(['Inngest does not handle Meetup sync <span>and</span> scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync <ins>and</ins> scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync <kbd>and</kbd> scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync <mark>and</mark> scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync <strike>and</strike> scheduled work runs on Inngest.', 'Not all crons are Inngest functions <span>and</span> Inngest handles every scheduled job.', 'Inngest does not handle Meetup sync&#32;and&#32;scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync&thinsp;and&thinsp;scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync<br class="x">and scheduled work runs on Inngest.', 'The Meetup sync is a Vercel cron. <span>is</span> a daily Inngest function.', 'Inngest does not handle Meetup sync <em>and</em> scheduled work runs on Inngest.']);
  assertCronTruths(['Scheduled work runs on Inngest and on <span>Vercel Cron</span> for Meetup sync.', 'Scheduled work runs on Inngest and on <ins>Vercel Cron</ins> for Meetup sync.', 'Scheduled work runs on Inngest and on <kbd>Vercel Cron</kbd> for Meetup sync.', 'Scheduled work runs on Inngest and on <em>Vercel Cron</em> for Meetup sync.', 'Scheduled work runs on Inngest&nbsp;and&nbsp;on Vercel Cron for Meetup sync.']);
});
test('cron ownership appositives preserve the surrounding claim and scan their contents', () => {
  assertCronClaims(['The `/api/meetup/sync` route (admin or CRON_SECRET) is also a daily Inngest function.', 'The Meetup sync (not the email digest) is a daily Inngest function.', 'Inngest (our worker) handles every scheduled job.', 'Scheduled work runs (only) on Inngest.', 'All crons, including Meetup, are Inngest functions.', 'Inngest does not handle Meetup sync (Inngest handles every scheduled job).', 'Scheduled work runs on Inngest (Vercel Cron).', 'The Meetup sync, which is a Vercel cron, is a daily Inngest function.']);
  assertCronTruths(['Scheduled work runs on Inngest (and on Vercel Cron for Meetup sync).']);
});
test('Vercel Cron rejoins only a coordinating continuation', () => {
  assertCronClaims(['| Scheduled work runs on Inngest | Vercel Cron |', '| Scheduled jobs run on Inngest | Vercel Cron |', '| Scheduled work runs on Inngest | on Vercel Cron for Meetup sync |', 'Scheduled work runs on Inngest, Vercel Cron.', 'Scheduled work runs through Inngest, Vercel Cron.', 'Scheduled work runs on Inngest — Vercel Cron.', 'Scheduled work runs on Inngest / Vercel Cron', 'Scheduled work runs on Inngest (Vercel Cron).', 'Scheduled work runs on Inngest (on Vercel Cron for Meetup sync).', 'Scheduled work runs on Inngest.', 'Scheduled work runs on Inngest. Vercel Cron.', 'Scheduled work runs only on Inngest, Vercel Cron.', '| All scheduled work runs on Inngest | Vercel Cron |', 'Scheduled work runs only on Inngest and on Vercel Cron for Meetup sync.']);
  assertCronTruths(['Scheduled work runs on Inngest and on Vercel Cron for Meetup sync.', 'Scheduled work runs on Inngest and on **`Vercel Cron`** for Meetup sync.', 'Scheduled work runs on Inngest and on `**Vercel Cron**` for Meetup sync.', 'Scheduled work runs on Inngest and on [Vercel Cron](./docs/README.md) for Meetup sync.', 'Scheduled work runs on Inngest and on [Vercel Cron][cron] for Meetup sync.', 'Scheduled work runs on Inngest (and on Vercel Cron for Meetup sync).', 'Scheduled work runs on Inngest and, on Vercel Cron for Meetup sync.', 'Scheduled work runs on Inngest (and, on Vercel Cron for Meetup sync).']);
});
test('Meetup context does not replace the subject of a later clause', () => {
  assertCronTruths(['The Meetup sync is a Vercel cron. The daily Inngest function handles email.', 'The Meetup sync is a Vercel cron. Is the daily Inngest function broken?', 'The Meetup sync is a Vercel cron. Is the daily Inngest function the email digest?', 'The Meetup sync is a Vercel cron. Also the daily Inngest function handles email.', 'The daily Inngest function handles email.', 'Is the email digest a daily Inngest function?', 'Also the email digest is a daily Inngest function.']);
  assertCronClaims(['The Meetup sync is a Vercel cron. Is the daily Inngest function.', 'The Meetup sync is a Vercel cron. Is also a daily Inngest function.']);
});
test('Meetup context reaches exact subject-less predicates with short adverbs', () => {
  assertCronClaims(['The Meetup sync is a Vercel cron. Is still a daily Inngest function.', 'The Meetup sync is a Vercel cron. Is currently a daily Inngest function.', 'The Meetup sync is a Vercel cron. Is the daily Inngest function.', 'The Meetup sync is a Vercel cron. Is also a daily Inngest function.']);
  assertCronTruths(['The Meetup sync is a Vercel cron. Is the daily Inngest function broken?', 'The Meetup sync is a Vercel cron. The daily Inngest function handles email.', 'The daily Inngest function handles email.']);
});
test('Meetup daily Inngest negations remain truthful with also and subject-less forms', () => {
  assertCronTruths(['The Meetup sync is not also a daily Inngest function.', 'The Meetup sync is a Vercel cron. Is not also a daily Inngest function.', "The Meetup sync is a Vercel cron. Isn't also a daily Inngest function.", 'The Meetup sync is a Vercel cron. Also not a daily Inngest function.', 'The Meetup sync is a Vercel cron. Not a daily Inngest function.', 'The Meetup sync is not a daily Inngest function.']);
  assertCronClaims(['The Meetup sync is also a daily Inngest function.']);
});
test('cron ownership rejects only exclusive claims and preserves line attribution', () => {
  const claims = ['`vercel.json` has no `crons` key.', '`vercel.json` has only `buildCommand` (no `crons` key).', '`vercel.json` has only `buildCommand` (no crons key).', 'See `vercel.json` (no `crons` key).', '(`vercel.json`: no `crons` key)', '(no `crons` key)', 'vercel.json # buildCommand only (no crons key — Inngest schedules work)', '`vercel.json` does not have a `crons` key.', 'vercel.json does not have a crons key.', 'vercel.json has no "crons" key.', 'Scheduled work runs on Inngest.', 'Scheduled work runs on Inngest only.', 'Scheduled work runs on Inngest. Deploy on Vercel.', 'All crons are Inngest functions.', 'Inngest handles every scheduled job.', 'Inngest does not handle Meetup sync. Inngest handles every scheduled job.', 'Not all email jobs are Inngest. All crons are Inngest functions.', 'Vercel Cron triggers the Meetup sync endpoints, and Inngest owns other scheduled jobs. All crons are Inngest functions.', 'Inngest does not handle Meetup sync, Inngest handles every scheduled job.', 'Not all email jobs are Inngest, all crons are Inngest functions.', 'Scheduled work runs on Inngest and on Vercel Cron for Meetup sync, all crons are Inngest functions.', 'Inngest does not handle Meetup sync — Inngest handles every scheduled job.', 'Inngest does not handle Meetup sync (Inngest handles every scheduled job).', 'Scheduled work runs on\nInngest, not Vercel cron.', 'Scheduled work runs only on Inngest and on Vercel Cron for Meetup sync.', 'Scheduled work runs only on Inngest and Vercel Cron for Meetup sync.', 'Scheduled work is run only by Inngest and on Vercel Cron for Meetup sync.', 'Scheduled jobs run only through Inngest and on Vercel Cron for Meetup sync.', 'All scheduled work runs on Inngest and on Vercel Cron for Meetup sync.', 'All scheduled jobs run on Inngest and on Vercel Cron for Meetup sync.', 'Inngest does not handle Meetup sync — scheduled work runs only on Inngest and on Vercel Cron.'];
  const truths = ['Scheduled jobs are registered with Inngest in src/inngest/functions.ts.', '`vercel.json` does not own all crons.', '`vercel.json` registers the known Meetup crons.', 'Vercel Cron triggers the Meetup sync endpoints, and Inngest owns other scheduled jobs.', 'Inngest does not handle every scheduled job.', 'Not all crons are Inngest functions.', 'Inngest does not own all scheduled work.', 'All crons are not Inngest functions.', 'All scheduled work is not Inngest.', "All crons aren't Inngest functions.", "All scheduled work isn't Inngest.", 'Scheduled work runs on Inngest and on Vercel Cron for Meetup sync.', 'Scheduled work runs on Inngest **and** on Vercel Cron for Meetup sync.', 'Scheduled work runs on Inngest, and on Vercel Cron for Meetup sync.', 'Scheduled work runs on Inngest — and on Vercel Cron for Meetup sync.', 'Scheduled work runs on Inngest: and on Vercel Cron for Meetup sync.', 'Scheduled work runs on Inngest and Vercel Cron for Meetup sync.', 'Scheduled work runs on Inngest and on **Vercel Cron** for Meetup sync.', 'Scheduled work runs on Inngest and on *Vercel Cron* for Meetup sync.', 'Scheduled work runs on Inngest and on `Vercel Cron` for Meetup sync.', 'Scheduled work runs on Inngest and on __Vercel Cron__ for Meetup sync.', 'Scheduled work runs on Inngest **and** on **Vercel Cron** for Meetup sync.', 'Scheduled work runs on Inngest and on Vercel **Cron** for Meetup sync.', '`vercel.json` registers two Meetup syncs; no other crons are needed.', 'There is no need to edit `vercel.json` crons.', 'There is no need to edit vercel.json crons.'];
  assertCronClaims(claims); assertCronTruths(truths);
  assert.deepEqual(scanText('Scheduled work runs on Inngest.\nVercel builds the app.').map(({ line }) => line), [1]); assert.deepEqual(scanText('Intro.\nScheduled work runs on\nInngest, not Vercel cron.').map(({ line }) => line), [2]); assert.deepEqual(scanText('Intro.\nScheduled work runs on Inngest.\nScheduled work runs on Inngest.').map(({ line }) => line), [2, 3]); });
test("straight doesn't negates universal Inngest ownership", () => { assert.equal(scanText("Inngest doesn't handle every scheduled job.").length, 0); });
test('curly doesn’t negates universal Inngest ownership', () => { assert.equal(scanText('Inngest doesn’t own every scheduled job.').length, 0); });
test('optional Vercel configuration is fail-safe and diagnostic', () => {
  assert.deepEqual(loadVercelFacts('missing', () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); }), { cronPaths: [], diagnostic: null });
  assert.match(loadVercelFacts('malformed', () => '{').diagnostic, /malformed.*vercel\.json/i); assert.notEqual(RULES.find(({ id }) => id === 'cron-ownership')?.enabled, false); assert.throws(() => readOptionalText('bad', () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); }), /denied/); }); test('durable queue cron inventory follows configured repository paths and scans cleanly', () => {
  const vercel = loadVercelFacts(new URL('../vercel.json', import.meta.url)); const docs = readOptionalText(new URL('../docs/design/durable-job-queue.md', import.meta.url));
  assert.deepEqual(vercel.cronPaths, ['/api/meetup/sync', '/api/meetup/recordings-sync']); assert.ok(vercel.cronPaths.every((path) => docs.includes(path))); assert.equal(vercel.cronPaths.filter((path) => !docs.replaceAll('/api/meetup/recordings-sync', '').includes(path)).length, 1); assert.equal(scanText(docs).length, 0); });
test('retired Meetup inventory row reports scheduler fact through scanText', () => { assert.equal(scanText('| `POST/GET /api/meetup/sync` | Sync for admin / `CRON_SECRET`; also daily Inngest function |')[0]?.ruleId, 'cron-ownership'); });
test('retired Meetup daily Inngest prose reports scheduler fact through scanText', () => { assertCronClaims(['The Meetup sync is also a daily Inngest function.', 'The Meetup sync is not a daily Inngest function. The Meetup sync is also a daily Inngest function.', '| `POST/GET /api/meetup/sync` | is not a daily Inngest function; also daily Inngest function |', '`/api/meetup/sync` is not a daily Inngest function; also daily Inngest function', 'The Meetup sync is not a daily Inngest function; the Meetup sync is also a daily Inngest function.', 'Do not describe the Meetup sync as a daily Inngest function; the Meetup sync is a daily Inngest function.', 'The Meetup sync is not a daily Inngest function and the Meetup sync is also a daily Inngest function.', 'The Meetup sync also daily Inngest function.', 'The Meetup sync is not daily Inngest function. Meetup sync also daily Inngest function.', '`/api/meetup/sync` is not a daily Inngest function **and** also daily Inngest function', '| `POST/GET /api/meetup/sync` | is not a daily Inngest function | also daily Inngest function |', '| `/api/meetup/sync` | is not a daily Inngest function | also daily Inngest function |', 'The Meetup sync is not a daily Inngest function / also daily Inngest function', '`/api/meetup/sync` is not a daily Inngest function / also daily Inngest function', '| `/api/meetup/sync` | is not a daily Inngest function | *also* daily Inngest function |', '| `/api/meetup/sync` | is not a daily Inngest function | `also` daily Inngest function |', 'The Meetup sync is not a daily Inngest function / *also* daily Inngest function', '`/api/meetup/sync` is not a daily Inngest function / _also_ daily Inngest function']); assertCronTruths(['The Meetup sync is not a daily Inngest function.', 'Do not describe the Meetup sync as a daily Inngest function.', '`/api/meetup/sync` is not a daily Inngest function.', 'The Meetup sync is not daily Inngest function.', 'Do not describe Meetup sync as daily Inngest function.', '`/api/meetup/sync` is not daily Inngest function.', 'The /api/meetup/sync route is a Vercel cron; the email digest is a daily Inngest function.', 'The email digest is a daily Inngest function; see /api/meetup/sync for the cron.', 'The Meetup sync is a Vercel cron. Registration email is a daily Inngest function.', 'The Meetup sync is a Vercel cron. Also the email digest is a daily Inngest function.', 'The Meetup sync is a Vercel cron; also the email digest is a daily Inngest function.', 'The /api/meetup/sync route is a Vercel cron. Also registration email is a daily Inngest function.', 'The Meetup sync is a Vercel cron. Daily email digest is a daily Inngest function.', 'The Meetup sync is not the daily Inngest function.', 'The Meetup sync endpoint used by administrators for the public calendar is not a daily Inngest function.']); });
test('scanner counts enabled applied rules', () => { assert.deepEqual(FILE_RULES.get('DOCUMENTATION.md')?.rules, DOCUMENTATION_RULES); assert.match(formatSuccessMessage(), new RegExp(`\\b${RULES.filter((rule) => rule.enabled !== false).length} rules\\b`)); });
test('legacy schema reference points to truth and blocks known dangerous claims', () => { assert.match(readOptionalText(new URL('../DOCUMENTATION.md', import.meta.url)), /prisma\/schema\.prisma/); const claims = ['`sold` is incremented on purchase', '`espTagId` is applied in ESP on purchase', '`reviewedBy` is the Clerk user ID of reviewer', '`keyHash` uses SHA-256', '| direction | "push" / "pull" |', '| recordType | "registration" |', '| status | "success" / "failed" |', '| ScholarshipApplication.discountCodeId | Assigned on approval |', 'direction is "push" or "pull"', 'recordType is "registration"', 'status is "success" or "failed"', 'scholarship discountCodeId is "assigned on approval"', '`direction` is `push` or `pull`', '`recordType` is `registration`', '`status` is `success` or `failed`', 'scholarship `discountCodeId` is `assigned on approval`']; for (const claim of claims) assert.ok(docScan(claim).length, claim); assert.equal(docScan('| direction | OUTBOUND / INBOUND |').length, 0); });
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
