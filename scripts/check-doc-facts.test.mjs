/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOCUMENTATION_RULES, FILE_RULES, RULES, formatSuccessMessage, loadVercelFacts, readOptionalText, scanText, isExempt } from './check-doc-facts.mjs';
const docScan = (text) => scanText(text, DOCUMENTATION_RULES, { honorExemptions: false }); const assertCronClaims = (claims) => { for (const claim of claims) assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim); }; const assertCronTruths = (truths) => { for (const truth of truths) assert.equal(scanText(truth).length, 0, truth); };
test('citation ranges exclude source routes without hiding product-route subjects', () => {
  const truths = [
    'The route (see scripts/foo.mjs?next=/admin) is protected by middleware.',
    'The organizer page is protected by middleware (see docs/routes.md /admin redirects).',
    'The organizer page protected middleware (see docs/routes.md /admin redirects).',
    'Middleware protects /organizer (see docs/routes.md?path=/admin).',
    'The page protected by middleware (notes. Visitors use /admin. See scripts/foo.mjs.',
    'The organizer page is protected by middleware (organizer console. /admin redirects. See README.md.',
    'The page guarded by middleware (notes. /admin redirects. See README.md.',
    'The page is handled by middleware (notes! /admin is public. See foo.md.',
    'Pages are protected by middleware (see notes; /admin redirects. Details: scripts/foo.mjs.',
    'Middleware protects /organizer and /admin, see scripts/foo.mjs, redirects.',
    'Middleware protects /organizer and /admin (see scripts/foo.mjs) redirects.',
    'Middleware protects /organizer; details are at https://example.test/routes?next=/admin.',
    'The page is protected by middleware (see scripts/foo.mjs:42 at /admin.',
  ];
  const claims = [
    'The /admin page is protected by middleware (see docs/routes.md).',
    'Middleware protects /organizer (see scripts/foo.mjs) and /admin.',
    'Middleware protects /organizer (see scripts/foo.mjs and the old console protects /admin.',
    'The /admin page is protected by middleware (see scripts/foo.mjs?next=/organizer).',
    'The /admin page is protected by middleware; see https://example.test/routes?next=/organizer.',
    'Middleware protects /admin (see docs/routes.md /organizer redirects).',
    'The /admin page protected by middleware (see docs/routes.md /admin redirects).',
    'Middleware protects /organizer and /admin (see scripts/foo.mjs redirects.',
  ];

  for (const truth of truths) assert.deepEqual(docScan(truth), [], truth);
  for (const claim of claims) {
    assert.equal(docScan(claim)[0]?.ruleId, 'documentation-middleware-routes', claim);
  }
});
test('citation range analysis has deterministic linear work scaling', () => {
  const measure = (citationCount, identifierLength) => {
    const text = `Middleware protects /organizer (${`${'x'.repeat(identifierLength)} `.repeat(citationCount)}${'see scripts/routes.ts, '.repeat(citationCount)}}) and /admin.`;
    const originalExec = RegExp.prototype.exec;
    let operations = 0;
    RegExp.prototype.exec = function (...args) {
      operations += 1;
      return Reflect.apply(originalExec, this, args);
    };
    try {
      assert.equal(docScan(text)[0]?.ruleId, 'documentation-middleware-routes');
    } finally {
      RegExp.prototype.exec = originalExec;
    }
    return { inputLength: text.length, operations };
  };
  const small = measure(100, 2_000);
  const large = measure(400, 8_000);
  for (const sample of [small, large]) {
    assert.ok(sample.operations <= sample.inputLength * 6 + 100, `production scanner used ${sample.operations} operations for ${sample.inputLength} characters`);
  }
});
test('citation tokens preserve queries, emphasis, and route boundaries', () => {
  const truths = [
    'Middleware protects /organizer (see scripts/foo.mjs?tags=a,b&next=/admin',
    'Middleware protects /organizer (see ./scripts/foo.mjs?next=/admin).',
    'Middleware protects /organizer (see ../scripts/foo.mjs?next=/admin).',
    'Middleware protects /organizer (see scripts/foo.mjs?note=a_b&next=/admin).',
    'Middleware protects /organizer (see https://example.test/routes?note=a_b&next=/admin).',
    'Middleware protects /organizer (see scripts/foo.mjs?note=a_b&next=/admin',
    'Middleware protects /organizer (see https://example.test/routes?note=a_b&next=/admin',
    'Middleware protects /organizer (see _scripts/foo.mjs_ /admin).',
    'Middleware protects /admin_legacy.',
  ];
  const claims = [
    'Middleware protects /organizer (see scripts/foo.mjs?tags=a,b, and /admin.',
    'Middleware protects /organizer (see scripts/foo.mjs?note=a_b) and /admin.',
    'Middleware protects /organizer (see https://example.test/routes?note=a_b) and /admin.',
    'Middleware protects _/admin_.',
  ];
  for (const truth of truths) assert.deepEqual(docScan(truth), [], truth);
  for (const claim of claims) assert.equal(docScan(claim)[0]?.ruleId, 'documentation-middleware-routes', claim);
});
test('generic source names require an explicit citation cue', () => {
  assert.deepEqual(docScan('Middleware protects /organizer (see middleware.ts /admin).'), []);
  assert.equal(docScan('Middleware protects /organizer (under middleware.ts /admin).')[0]?.ruleId, 'documentation-middleware-routes');
});
test('balanced URL citations and real path citations mask only their own routes', () => {
  const truths = [
    'Middleware protects /organizer (see https://example.test/routes /admin).',
    'Middleware protects /organizer (see scripts/routes.ts /admin).',
  ];
  const claims = [
    'Middleware protects /organizer (see https://example.test/routes) and /admin.',
    'Middleware protects /speaker, /admin in Next.js, and /sponsor.',
    'Middleware protects /organizer (and, under Next.js, /admin).',
    'Middleware protects /speaker, /admin in Node.js, and /sponsor.',
    'Middleware protects /organizer (and, under middleware.ts, /admin).',
    'Routes are documented, see routes.ts. Middleware protects /admin, /speaker.',
  ];
  for (const truth of truths) assert.deepEqual(docScan(truth), [], truth);
  for (const claim of claims) assert.equal(docScan(claim)[0]?.ruleId, 'documentation-middleware-routes', claim);
});
test('wrapped citations close across lines without absorbing outside routes', () => {
  const truths = [
    'Middleware protects /organizer (see https://example.test/routes\n/admin).',
    'The organizer page is protected by middleware (see scripts/routes.ts\n/admin).',
    'Middleware protects /organizer, documented at https://example.test/routes. Legacy /admin links are kept.',
  ];
  const claims = [
    'Middleware protects /admin (see https://example.test/routes\nfor details).',
    'The /admin page is protected by middleware (see scripts/routes.ts\nfor details).',
  ];
  for (const truth of truths) assert.deepEqual(docScan(truth), [], truth);
  for (const claim of claims) assert.equal(docScan(claim)[0]?.ruleId, 'documentation-middleware-routes', claim);
});
test('citation-local and unrelated corrections do not clear route claims', () => {
  const claims = [
    'Middleware protects /admin (see scripts/foo.mjs redirects.',
    'Middleware protects /admin (see scripts/foo.mjs is public.',
    'The /admin page is protected by middleware (see scripts/foo.mjs redirects.',
    'The /admin page is protected by middleware (see scripts/foo.mjs is public.',
    'Middleware protects /admin and never redirects it.',
    'Middleware protects /admin while /login redirects.',
    'Middleware protects `/admin` and redirects unauthenticated users to sign-in.',
    'Middleware protects /admin and the landing page is public.',
    'Middleware protects /admin; the organizer page redirects.',
    'Middleware protects /admin; the organizer page is public.',
  ];
  const truths = [
    'Middleware protects /organizer and /admin redirects.',
    'Middleware protects /organizer while /admin is public.',
    'Middleware protects /organizer (see scripts/foo.mjs and /admin redirects.',
  ];
  for (const claim of claims) assert.equal(docScan(claim)[0]?.ruleId, 'documentation-middleware-routes', claim);
  for (const truth of truths) assert.deepEqual(docScan(truth), [], truth);
});
test('balanced citations do not seed comma-delimited citation ranges', () => {
  assert.equal(docScan('Middleware protects /organizer, /admin (see scripts/routes.ts), and /speaker.')[0]?.ruleId, 'documentation-middleware-routes');
  assert.deepEqual(docScan('Middleware protects /organizer, see scripts/routes.ts, and /admin redirects.'), []);
  assert.equal(docScan('Middleware protects /organizer, see scripts/routes.ts, and /admin.')[0]?.ruleId, 'documentation-middleware-routes');
});
test('negation binds to the middleware predicate it governs', () => {
  const truths = [
    "Middleware doesn't protect /admin.",
    "Middleware don't protect /admin.",
    "Middleware isn't protecting /admin.",
    "Middleware aren't protecting /admin.",
    'Middleware does not protect /admin.',
    'Middleware is not protecting /admin.',
    'The /admin page is not protected by middleware.',
    'The /admin page is **not** protected by middleware.',
    "The /admin pages aren't protected by middleware.",
    'Middleware never protects /admin.',
    'Middleware no longer guards /admin.',
    'Middleware stopped protecting /admin.',
  ];
  const claims = [
    'Middleware never logs but protects /admin.',
    'Middleware never caches protects /admin.',
    'Middleware protects /admin.',
    'The /admin page is protected by middleware.',
  ];
  for (const truth of truths) assert.deepEqual(docScan(truth), [], truth);
  for (const claim of claims) assert.equal(docScan(claim)[0]?.ruleId, 'documentation-middleware-routes', claim);
});
test('passive claims require the route subject before the exact predicate', () => {
  const truths = [
    'The organizer page is protected by middleware, while /admin is retired.',
    'The /admin page is protected middleware.',
    'The organizer page protected by middleware before /admin was retired.',
    'The /admin page redirects, but /organizer is protected by middleware.',
    'The /admin page redirects, and /organizer is protected by middleware.',
  ];
  const claims = [
    'The /admin page is protected by middleware.',
    'The /speaker, /sponsor, and /admin pages are protected by middleware.',
  ];
  for (const truth of truths) assert.deepEqual(docScan(truth), [], truth);
  for (const claim of claims) assert.equal(docScan(claim)[0]?.ruleId, 'documentation-middleware-routes', claim);
});
test('joined citation lines attribute claims to their actual start', () => {
  assert.deepEqual(
    docScan('See (scripts/routes.ts\nfor details). Middleware protects /admin.').map(({ line, text }) => [line, text]),
    [[2, 'for details). Middleware protects /admin.']],
  );
  assert.deepEqual(
    docScan('Middleware protects\n/admin (see scripts/routes.ts).').map(({ line, text }) => [line, text]),
    [[1, 'Middleware protects']],
  );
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
test('scanner counts enabled applied rules', () => { assert.deepEqual(FILE_RULES.get('DOCUMENTATION.md')?.rules, [...RULES, ...DOCUMENTATION_RULES]); assert.match(formatSuccessMessage(), new RegExp(`\\b${RULES.filter((rule) => rule.enabled !== false).length} rules\\b`)); });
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
