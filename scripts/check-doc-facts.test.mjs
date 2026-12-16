/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { DOCUMENTATION_RULES, FILE_RULES, RULES, formatSuccessMessage, loadVercelFacts, matchesRule, readOptionalText, scanText, isExempt } from './check-doc-facts.mjs';
const docScan = (text) => scanText(text, DOCUMENTATION_RULES, { honorExemptions: false }); const assertCronClaims = (claims) => { for (const claim of claims) assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim); }; const assertCronTruths = (truths) => { for (const truth of truths) assert.equal(scanText(truth).length, 0, truth); };
test('citation removal preserves sibling route fragments in the governing predicate', () => {
  for (const claim of [
    'Routes are handled by middleware (/admin) (see README.md).',
    'The page protected middleware (the /admin path) (see README.md).',
  ]) assert.deepEqual(docScan(claim).map(({ ruleId }) => ruleId), ['documentation-middleware-routes'], claim);
  assert.deepEqual(docScan('Routes are handled by middleware (/organizer) (see README.md).'), []);
});
test('punctuation-bound predicate continuations inherit only the governing subject', () => {
  assert.deepEqual(docScan('Middleware guards /organizer; protects /admin.').map(({ ruleId }) => ruleId), ['documentation-middleware-routes']);
  assertCronClaims(['Inngest handles reminders; it owns all crons.']);
  assert.deepEqual(docScan('Middleware guards /organizer; router protects /admin.'), []);
});
test('see parentheticals are citations only when they contain a file reference', () => {
  assert.deepEqual(docScan('(see middleware protects /admin)').map(({ ruleId }) => ruleId), ['documentation-middleware-routes']);
  assertCronClaims(['(see scheduled work runs only on Inngest)']);
  assert.deepEqual(docScan('Middleware protects /organizer (see README.md).'), []);
});
test('only is exclusive only when it modifies scheduler ownership', () => {
  assertCronTruths([
    'Scheduled work runs on Inngest, only reminders.',
    'Scheduled work runs on Inngest, only sends reminders.',
    'It is false that scheduled work runs only on Inngest, which sends reminders.',
  ]);
  assertCronClaims(['Scheduled work runs only on Inngest, also sends reminders.']);
});
test('middleware protection complements stop at clause coordinators', () => {
  for (const truth of [
    'The organizer page protected by middleware while /admin redirects.',
    'The organizer page protected by middleware whereas /admin redirects.',
    'The organizer page protected by middleware though /admin redirects.',
    'The organizer page protected by middleware as /admin redirects.',
    'The organizer page protected by middleware after /admin redirects.',
  ]) assert.deepEqual(docScan(truth), [], truth);
  assert.deepEqual(docScan('The /admin page protected by middleware.').map(({ ruleId }) => ruleId), ['documentation-middleware-routes']);
});
test('affirmative Meetup Vercel predicates allow any coordinator shape', () => {
  assertCronTruths([
    'Scheduled work runs on Inngest with Vercel Cron handling Meetup sync.',
    'Scheduled work runs on Inngest alongside Vercel Cron handling Meetup sync.',
    'Scheduled work runs on Inngest plus Vercel Cron handling Meetup sync.',
  ]);
  assertCronClaims(['Scheduled work runs on Inngest plus Vercel handles deployments.']);
});
test('single-sentence span adversaries stay bounded and retain trailing claims', () => {
  for (const [shape, text] of [
    ['commas', `${Array.from({ length: 2_000 }, (_, index) => `note${index}`).join(', ')}, Scheduled work runs on Inngest.`],
    ['parentheses', `${Array.from({ length: 2_000 }, (_, index) => `(note${index})`).join(' ')} Scheduled work runs on Inngest.`],
  ]) {
    const started = performance.now();
    assert.deepEqual(scanText(text).map(({ ruleId }) => ruleId), ['cron-ownership'], shape);
    assert.ok(performance.now() - started < 750, `${shape} scan exceeded 750ms`);
  }
});
test('reminder wording cannot narrow an exclusive global ownership predicate', () => {
  assertCronClaims(['Scheduled work runs only on Inngest because scheduled work for reminders already moved.']);
  assertCronTruths([
    'Scheduled work for reminders runs on Inngest because reminder work already moved.',
    'Scheduled work runs on Inngest for reminders because reminder work already moved.',
  ]);
});
test('Meetup sibling allowance requires an affirmative Vercel predicate', () => {
  assertCronClaims(['Scheduled work runs on Inngest, Vercel Cron for Meetup sync is not used.']);
  assertCronTruths([
    'Scheduled work runs on Inngest, Vercel Cron for Meetup sync is used.',
    'Scheduled work runs on Inngest, Vercel Cron for Meetup sync is used, deployment is not automated.',
  ]);
});
test('coordinated continuations inherit only their grammatical subject', () => {
  assert.deepEqual(docScan('Middleware guards /organizer, and protects /admin.').map(({ ruleId }) => ruleId), ['documentation-middleware-routes']);
  assertCronClaims(['Inngest handles reminders, and owns all crons.']);
  assert.deepEqual(docScan('Middleware guards /organizer, and the legacy router protects /admin.'), []);
  assertCronTruths(['Inngest handles reminders, and Vercel Cron owns all crons.']);
});
test('each bounded parenthetical claim is scanned alongside clean citations', () => {
  assert.deepEqual(docScan('The guide is current (middleware protects /admin) (see README.md).').map(({ ruleId }) => ruleId), ['documentation-middleware-routes']);
  assert.deepEqual(docScan('The guide is current (middleware protects /organizer) (see README.md).'), []);
  assert.deepEqual(docScan('The guide is current (see README.md) (DOCUMENTATION.md).'), []);
});
test('an earlier Vercel Cron Meetup clause bounds a later Inngest clause', () => {
  assertCronTruths(['Vercel Cron handles Meetup sync and scheduled work runs on Inngest.']);
  assertCronClaims(['Vercel Cron handles Meetup sync and scheduled work runs only on Inngest.']);
});
test('balanced parenthetical modifiers preserve the surrounding scheduler predicate', () => {
  assertCronClaims([
    'Scheduled work (backups too) runs on Inngest.',
    'Notes (scheduled work runs on Inngest) remain published.',
  ]);
  assertCronTruths([
    'We audited scheduled work (backups too), then moved reminders to Inngest.',
    'Scheduled work (backups too) runs on Inngest and on Vercel Cron for Meetup sync.',
    'The guide (reminders run on Inngest) says scheduled work spans both providers.',
  ]);
});
test('scheduler negation belongs to the grammatical predicate it negates', () => {
  assertCronClaims([
    'We not surprised all scheduled jobs run on Inngest.',
    'We were not surprised all scheduled jobs run on Inngest.',
    'We were not surprised Meetup sync is a daily Inngest function.',
    "It's not surprising Meetup sync daily Inngest function.",
    "It's not surprising that Meetup sync is a daily Inngest function.",
  ]);
  assertCronTruths([
    'Not all scheduled jobs run on Inngest.',
    'Meetup sync is not a daily Inngest function.',
  ]);
});
test('Meetup negation cannot exempt a sibling global ownership claim', () => {
  assertCronClaims([
    'Meetup sync not daily Inngest function every cron runs on Inngest.',
    'Meetup sync is not a daily Inngest function as every cron runs on Inngest.',
  ]);
  assertCronTruths(['Meetup sync is not a daily Inngest function.']);
});
test('appositive scheduler predicates bind after optional lead-ins', () => {
  assertCronClaims([
    'Per runbook, scheduled work, runs only on Inngest, is documented.',
    'Per the runbook, scheduled work, which runs only on Inngest, is documented.',
    'According to the guide, scheduled work, which runs only on Inngest, is documented.',
    'Scheduled work, which runs only on Inngest, is documented.',
    'Scheduled work, runs only on Inngest, is documented.',
  ]);
  assertCronTruths(['Per the runbook, scheduled work, which runs on Inngest for reminders, is documented.']);
});
test('reminder wording narrows only a genuinely reminder-bounded subject', () => {
  assertCronClaims([
    'Scheduled work runs on Inngest reminders and other jobs.',
    'Scheduled work runs on Inngest for reminders and other jobs.',
  ]);
  assertCronTruths(['Scheduled work for reminders runs on Inngest.', 'Reminder jobs run on Inngest.']);
});
test('only ownership claims honor bounded negation and meta-claim allowances', () => {
  assertCronTruths([
    'It false scheduled work runs only on Inngest.',
    'It is false that scheduled work runs only on Inngest.',
    'The docs should never claim scheduled work runs only on Inngest.',
  ]);
  assertCronClaims(['It is true that scheduled work runs only on Inngest.', 'The docs claim scheduled work runs only on Inngest.']);
});
test('non-clause rules normalize allowance coordinates and evaluate every pattern', () => {
  const rule = {
    id: 'non-clause-clone',
    patterns: [{ pattern: /first claim/i }, { pattern: /second claim/i }],
    allowPattern: /correction/i,
    message: 'test rule',
  };
  for (const truth of ['**Correction:** first claim', '__Correction:__ second claim', 'First claim; correction.', 'Correction; second claim.']) {
    assert.equal(matchesRule(rule, truth, '', false), false, truth);
  }
  for (const claim of ['First claim.', 'Second claim.']) assert.equal(matchesRule(rule, claim, '', false), true, claim);
  const globalRule = { ...rule, patterns: [{ pattern: /first claim/gi }, { pattern: /second claim/gi }], allowPattern: /correction/gi };
  for (let iteration = 0; iteration < 3; iteration += 1) {
    assert.equal(matchesRule(globalRule, 'First claim.', '', false), true);
    assert.equal(matchesRule({ ...globalRule }, '__Correction:__ second claim', '', false), false);
  }
});
test('renamed cron rule clones retain declared scope and allowance semantics', () => {
  const rule = RULES.find(({ id }) => id === 'cron-ownership');
  const clone = { ...rule, id: 'renamed-scheduler-rule' };
  assert.equal(matchesRule(clone, 'Meetup sync is not a daily Inngest function.', '', false), false);
  assert.equal(matchesRule(clone, 'Meetup sync is not a daily Inngest function as every cron runs on Inngest.', '', false), true);
  assert.equal(matchesRule(clone, 'Scheduled work for reminders runs on Inngest.', '', false), false);
});
test('rule declarations keep one executable source of matcher and scope truth', () => {
  const cron = RULES.find(({ id }) => id === 'cron-ownership');
  const middleware = DOCUMENTATION_RULES.find(({ id }) => id === 'documentation-middleware-routes');
  assert.equal(Object.hasOwn(cron, 'pattern'), false);
  assert.equal(Object.hasOwn(middleware, 'allowanceScope'), false);
});
test('scan-wide semantic scope caching evaluates each candidate once', () => {
  const cron = RULES.find(({ id }) => id === 'cron-ownership');
  const calls = new Map();
  const clone = {
    ...cron,
    id: 'instrumented-scheduler-rule',
    scopeBuilder(candidate) {
      calls.set(candidate, (calls.get(candidate) ?? 0) + 1);
      return cron.scopeBuilder(candidate);
    },
  };
  const input = 'Scheduled work runs\non Inngest.\nScheduled work runs on Inngest.';
  scanText(input, [clone], { honorExemptions: false });
  assert.ok(calls.has('Scheduled work runs on Inngest.'));
  assert.ok([...calls.values()].every((count) => count === 1), JSON.stringify([...calls]));
  scanText(input, [clone], { honorExemptions: false });
  assert.ok([...calls.values()].every((count) => count === 2), JSON.stringify([...calls]));
});
test('leading scheduler negation is evaluated with its bounded predicate', () => {
  assertCronTruths(['Not all scheduled jobs run on Inngest.', 'Not every scheduled job runs on Inngest.']);
  assertCronClaims(['All scheduled jobs run on Inngest.', 'Every scheduled job runs on Inngest.']);
});
test('scheduler claims inside relative appositives remain executable text', () => {
  assertCronClaims(['The guide, which says scheduled work runs only on Inngest, is outdated.', 'Our runbook, which states Inngest runs all scheduled jobs, is linked.']);
  assertCronTruths(['The guide, which says not all scheduled work runs on Inngest, is current.', 'Our runbook, which states Inngest does not run all scheduled jobs, is linked.']);
});
test('scheduler wildcards stop at unrelated comma predicates', () => {
  assertCronTruths(['We audited all crons, then moved reminders to Inngest.', 'We audited every cron, then moved reminders to Inngest.']);
  assertCronClaims(['We moved all crons to Inngest.', 'We moved every scheduled job to Inngest.']);
});
test('dash and colon boundaries keep independent schedulers independent', () => {
  assertCronTruths(['Meetup sync runs on Vercel Cron — the reminder job is a daily Inngest function.', 'Meetup sync runs on Vercel Cron: the reminder job is a daily Inngest function.', 'Meetup sync runs on Vercel Cron - the reminder job is a daily Inngest function.']);
  assertCronClaims(['Meetup sync runs on Vercel Cron — Meetup sync is a daily Inngest function.', 'Meetup sync runs on Vercel Cron: Meetup sync is a daily Inngest function.']);
});
test('middleware predicates do not borrow a later admin redirect', () => {
  assert.deepEqual(docScan('The /organizer routes are protected by middleware, and the old /admin path redirects.'), []);
  assert.deepEqual(docScan('The /organizer routes redirect, and the old /admin path is protected by middleware.').map(({ ruleId }) => ruleId), ['documentation-middleware-routes']);
});
test('equivalent Vercel continuations receive the same scheduler verdict', () => {
  assertCronTruths(['Scheduled work runs on Inngest and Vercel Cron handles Meetup sync.', 'Scheduled work runs on Inngest, and Vercel Cron handles Meetup sync.']);
  assertCronClaims(['Scheduled work runs on Inngest and Vercel handles deployments.', 'Scheduled work runs on Inngest, and Vercel handles deployments.']);
});
test('middleware negation is bound to only its own predicate', () => {
  assert.deepEqual(docScan('Middleware does not guard /public, and middleware protects /admin.').map(({ ruleId }) => ruleId), ['documentation-middleware-routes']);
  assert.deepEqual(docScan('Middleware does not guard /admin, and middleware protects /organizer.'), []);
});
test('ordinary predicate negation needs no phrase-specific scheduler exception', () => {
  assertCronTruths(['It is false that all scheduled jobs run on Inngest.', 'The docs should never claim all scheduled jobs run on Inngest.', 'Do not claim Meetup sync is a daily Inngest function.']);
  assertCronClaims(['It is true that all scheduled jobs run on Inngest.', 'The docs claim all scheduled jobs run on Inngest.', 'Meetup sync is a daily Inngest function.']);
});
test('cron executable patterns remain rule-owned when the rule is cloned', () => {
  const rule = RULES.find(({ id }) => id === 'cron-ownership');
  assert.ok(Array.isArray(rule?.patterns));
  assert.equal(matchesRule({ ...rule }, 'Our runbook states Inngest runs all scheduled jobs.', '', false), true);
  assert.equal(matchesRule({ ...rule }, 'Our runbook states Inngest does not run all scheduled jobs.', '', false), false);
});
test('semantic scanner stays bounded across repeated long scheduler input', () => {
  const unrelated = 'We audited all crons, then moved reminders to Inngest. '.repeat(400);
  assert.deepEqual(scanText(unrelated), []);
  const claims = `${'Background context '.repeat(400)}All scheduled jobs run on Inngest.`;
  assert.deepEqual(scanText(claims).map(({ ruleId }) => ruleId), ['cron-ownership']);
});
test('middleware binds admin only to its own protection predicate', () => {
  const truths = [
    'The /organizer routes are protected by middleware, and the old /admin path retired.',
    'The /organizer routes are protected by middleware, and the old /admin path was retired.',
    'The /organizer routes protected by middleware, and old /admin path was retired.',
    'The /organizer routes protected by middleware, and old /admin path is retired.',
    'The /organizer routes are protected by middleware, and the old /admin path redirected.',
    'The /organizer routes are protected by middleware, and the old /admin path redirects.',
    'The /organizer routes are protected by middleware, which replaced /admin.',
    'Middleware protects /organizer, replaced /admin, staff.',
    'The /organizer routes are protected middleware, and the old /admin path redirects.',
  ];
  for (const truth of truths) assert.deepEqual(docScan(truth), [], truth);
  for (const claim of ['The /admin routes, protected by middleware, require session.', 'The old /admin path is protected middleware.']) {
    assert.deepEqual(docScan(claim).map(({ ruleId }) => ruleId), ['documentation-middleware-routes'], claim);
  }
});
test('appositive predicates stay bounded and inherit only their outer subject', () => {
  assertCronTruths(['We audited all crons, including old ones, then used Inngest.', 'We audited all crons, then used Inngest.']);
  assertCronClaims([
    'Scheduled work, runs only on Inngest, covers reminders.',
    'Scheduled work, which runs only on Inngest, covers reminders.',
    'Scheduled jobs, run only on Inngest, cover reminders.',
    'Scheduled jobs, which run only on Inngest, cover reminders.',
    'The guide, which says scheduled work runs only on Inngest, is outdated.',
  ]);
});
test('cron qualifiers are decided from their bounded predicate', () => {
  assertCronTruths([
    'Meetup sync never daily Inngest function.',
    'Meetup sync not ever daily Inngest function.',
    'Meetup sync is not daily Inngest function.',
    'Scheduled work runs on Inngest for reminders today.',
    'Scheduled work runs on Inngest for reminders.',
    'Scheduled work runs on Inngest, which handles reminders.',
    'Scheduled work runs on Inngest, which is our worker, for reminders.',
    'Scheduled work runs only on Inngest for reminders.',
    'Scheduled work runs on Inngest — Vercel Cron handles Meetup sync.',
    'Scheduled work runs on Inngest and Vercel Cron handles Meetup sync.',
  ]);
  assertCronClaims(['All scheduled jobs run on Inngest.', 'Scheduled work runs only on Inngest.', 'Meetup sync is daily Inngest function.']);
});
test('predicate-only continuations inherit a bounded subject across colon and dash', () => {
  assertCronClaims([
    'All scheduled jobs: they run on Inngest.',
    'All crons: run on Inngest.',
    'All scheduled jobs — they run on Inngest.',
    'All crons — run on Inngest.',
    'All scheduled jobs run on Inngest.',
    'All crons run on Inngest.',
    'Inngest owns every scheduled job: confirmed today.',
  ]);
  assertCronTruths(['We audited crons: moved reminders Inngest.', 'We audited crons — moved reminders Inngest.']);
});
test('quantified scheduler subjects inherit only predicate-only colon and dash continuations', () => {
  assertCronTruths([
    'All scheduled jobs: operators moved billing to Inngest last year.',
    'Every cron — finance copied the name Inngest into a slide.',
    'All scheduled jobs — the backup is on Inngest for a different reason.',
    'Not all scheduled jobs run on Inngest.',
  ]);
  assertCronClaims([
    'All scheduled jobs: run on Inngest.',
    'All scheduled jobs — they run on Inngest.',
  ]);
});
test('scheduler quantifiers and ownership verbs must share one bounded predicate', () => {
  assertCronTruths([
    'We audited all crons then moved reminders to Inngest.',
    'We audited all crons, then moved reminders to Inngest.',
  ]);
  assertCronClaims(['We moved all crons to Inngest.']);
});
test('trailing reminder relatives do not replace an earlier exclusive ownership predicate', () => {
  assertCronClaims(['Scheduled work runs only on Inngest, which also sends reminders.']);
  assertCronTruths(['Scheduled work for reminders runs on Inngest, which also sends reminders.']);
});
test('quantified scheduler subjects are not narrowed by trailing reminder adjuncts', () => {
  assertCronClaims([
    'All scheduled work runs on Inngest for reminders.',
    'Every scheduled job runs on Inngest for reminders.',
  ]);
  assertCronTruths([
    'Scheduled work for reminders runs on Inngest.',
    'Reminder jobs run on Inngest.',
  ]);
});
test('ownership negation is local to its bounded scheduler predicate', () => {
  assertCronClaims([
    'We do not need Vercel since every cron runs on Inngest.',
    'We do not use Vercel although every scheduled job runs on Inngest.',
    'It is not false all scheduled jobs run on Inngest.',
    'Scheduled work runs on Inngest, but not all scheduled jobs run on Inngest.',
  ]);
  assertCronTruths(['We do not need Vercel since not every cron runs on Inngest.']);
  assertCronTruths(['Every cron does not run on Inngest.']);
});
test('Meetup ownership negation is local to the Meetup predicate', () => {
  assertCronClaims([
    'We do not use Vercel Cron because Meetup sync is a daily Inngest function.',
    'It is not surprising Meetup sync is a daily Inngest function.',
    'It is not problem Meetup sync daily Inngest function.',
  ]);
  assertCronTruths(['Meetup sync is not a daily Inngest function.', 'Meetup sync not daily Inngest function.']);
});
test('coordinated predicate-only continuations inherit their lexical subject', () => {
  for (const claim of [
    'Middleware guards /organizer and protects /admin.',
    'Middleware guards /organizer and also protects /admin.',
    'Middleware guards /organizer and protects /admin routes.',
  ]) {
    assert.deepEqual(docScan(claim).map(({ ruleId }) => ruleId), ['documentation-middleware-routes'], claim);
  }
  assertCronClaims(['Inngest handles reminders and owns all crons.', 'Inngest handles reminders or also owns every cron.']);
  assert.deepEqual(docScan('Middleware guards /organizer and the router protects /admin.'), []);
  assert.deepEqual(docScan('Middleware guards /organizer and router protects /admin.'), []);
  assertCronTruths(['Inngest handles reminders and operators audited all crons.']);
});
test('review boundary matrix keeps retired claims local to their semantic span', () => {
  const cases = [
    { finding: 1, scan: docScan, claim: 'The page is protected by middleware (`src/proxy.ts:12` at `/admin`.', truth: 'Middleware protects `/organizer`; see `src/proxy.ts:12` at `/admin` for the redirect.' },
    { finding: 2, scan: docScan, claim: 'The page is protected by middleware (see src/proxy.ts:12 at /admin. A later note (is unrelated).', truth: 'The page is protected by middleware (see src/proxy.ts:12). A later note mentions /admin (as a redirect).' },
    { finding: 3, scan: docScan, claim: 'The /admin route is protected by middleware.', truths: ['The /admin route is not protected by middleware.', 'The /admin route is never protected by middleware.'] },
    { finding: 4, scan: docScan, claim: 'The /admin page is protected by middleware; see src/proxy.ts.', truth: 'The page is protected by middleware (see src/proxy.ts:12). Visitors to /admin are redirected.' },
    { finding: 5, scan: scanText, claim: 'All crons use Inngest because scheduled work runs on Inngest for reminders.', truth: 'Scheduled work runs on Inngest for reminders.' },
    { finding: 6, scan: scanText, claim: 'Scheduled work runs on Inngest for reminders, Meetup sync, and billing jobs.', truth: 'Reminder jobs run on Inngest; Meetup sync uses Vercel Cron.' },
    { finding: 7, scan: docScan, claim: 'According to the routing guide, middleware protects the /admin route.', truth: 'The routing guide mentions middleware and the /admin redirect.' },
    { finding: 8, scan: docScan, claims: ['The page is handled by middleware (`docs/routes.mdx:12-20` at `/admin`.', 'The page is handled by middleware (`config/routes.json:12-20`) at `/admin`.', 'The page is handled by middleware (`config/routes.yml:12-20`) at `/admin`.', 'The page is handled by middleware (`prisma/schema.prisma:12-20`) at `/admin`.'], truth: 'The page is handled by middleware (`config/routes.prisma:12-20`). The /admin path redirects.' },
    { finding: 9, scan: docScan, claim: 'Middleware guards `/speaker`, `/sponsor`, and `/admin` routes (DOCUMENTATION.mdx).', truth: 'Middleware guards `/speaker`; `/admin` is never guarded by middleware (DOCUMENTATION.mdx).' },
  ];

  for (const { finding, scan, claim, claims = [claim], truth, truths = [truth] } of cases) {
    for (const retiredClaim of claims) {
      assert.deepEqual(
        scan(`Context.\n${retiredClaim}`).map(({ line, ruleId }) => ({ line, ruleId })),
        [{ line: 2, ruleId: finding >= 5 && finding <= 6 ? 'cron-ownership' : 'documentation-middleware-routes' }],
        `finding ${finding} claim: ${retiredClaim}`,
      );
    }
    for (const control of truths) assert.deepEqual(scan(`Context.\n${control}`), [], `finding ${finding} control: ${control}`);
  }
});
test('unmatched source citations preserve route-claim boundaries', () => {
  const truths = [
    'The /organizer page is handled by middleware (notes! Inspect scripts/foo.mjs:42 at /admin.',
    'The /organizer page is handled by middleware (notes? Inspect scripts/foo.mjs:42 at /admin.',
    'The page protected by middleware (notes. Visitors use /admin. See scripts/foo.mjs.',
    'The organizer page protected by middleware (organizer console. /admin redirects. See README.md.',
    'The page guarded by middleware (notes. /admin redirects. See README.md.',
    'The page handled by middleware (notes! /admin is public. See foo.md.',
    'Pages are protected by middleware (see notes; /admin redirects. Details: scripts/foo.mjs.',
    'The page is protected by middleware (see scripts/foo.mjs:42 at /admin).',
  ];
  const claims = [
    'The page is protected by middleware (see scripts/foo.mjs:42 at /admin.',
    'The page is protected by middleware (see scripts/foo.mjs:42) at /admin.',
    'Middleware protects /admin.',
    'The /admin page is protected by middleware.',
  ];

  for (const truth of truths) assert.deepEqual(docScan(truth), [], truth);
  for (const claim of claims) {
    assert.deepEqual(
      docScan(`Context.\n${claim}`).map(({ line, ruleId }) => ({ line, ruleId })),
      [{ line: 2, ruleId: 'documentation-middleware-routes' }],
      claim,
    );
  }
});
test('reminder-scoped scheduling does not claim exclusive global ownership', () => {
  assert.deepEqual(
    scanText('Scheduled work runs on Inngest for reminders, not Vercel Cron.'),
    [],
  );
  assert.deepEqual(
    scanText('Context.\nScheduled work runs on Inngest, not Vercel Cron.').map(({ line, ruleId }) => ({ line, ruleId })),
    [{ line: 2, ruleId: 'cron-ownership' }],
  );
  assert.deepEqual(
    scanText('Scheduled work runs on Inngest for reminders and for all other scheduled jobs.').map(({ line, ruleId }) => ({ line, ruleId })),
    [{ line: 1, ruleId: 'cron-ownership' }],
  );
});
test('reminder allowance applies only to reminder-owned scheduled work', () => {
  assertCronClaims([
    'Scheduled work runs on Inngest for Meetup sync and for reminders.',
    'Scheduled work runs on Inngest for Meetup sync and reminders.',
  ]);
  assertCronTruths([
    'Scheduled work runs on Inngest for reminders.',
    'Reminder work runs on Inngest; Meetup sync runs on Vercel Cron.',
  ]);
});
test('semantic relative appositives remain attached to scheduler claims', () => {
  assertCronClaims([
    'Scheduled work runs on Inngest, which covers Meetup sync, for reminders.',
    'Scheduled work runs on Inngest, including Meetup sync, for reminders.',
    'Scheduled jobs run on Inngest, which handles Meetup sync, for reminders.',
  ]);
  assertCronTruths([
    'Scheduled work runs on Inngest, which is our worker, for reminders.',
    'Scheduled work runs on Inngest for reminders; Meetup sync runs on Vercel Cron.',
  ]);
});
test('non-citation balanced spans keep cross-boundary retired claims', () => {
  const routeClaims = [
    'The route (`/admin`) protected middleware.',
    'Middleware, protects /admin, documented in routes.ts.',
  ];
  for (const claim of routeClaims) {
    assert.deepEqual(
      docScan(claim).map(({ line, ruleId }) => ({ line, ruleId })),
      [{ line: 1, ruleId: 'documentation-middleware-routes' }],
      claim,
    );
  }
  assertCronClaims(['The docs, say scheduled work runs on Inngest, stale.']);
  for (const truth of [
    'The organizer route (`/organizer`) is protected by middleware.',
    'The page is protected by middleware (see scripts/foo.mjs:42 at /admin).',
    'The organizer routes protected by middleware (old /admin retired).',
    'The organizer console protected by middleware (bookmarks may say /admin).',
    'Middleware protects /organizer (the retired name /admin).',
  ]) assert.deepEqual(docScan(truth), [], truth);
  assert.deepEqual(docScan('The guide is current (middleware protects /admin).').map(({ ruleId }) => ruleId), ['documentation-middleware-routes']);
});
test('quantified subjects inherit only unnegated ownership continuations', () => {
  assertCronTruths([
    'All scheduled jobs: do not run on Inngest.',
    'All crons: not on Inngest.',
    'All scheduled jobs exist and sit on Inngest hardware.',
  ]);
  assertCronClaims(['All scheduled jobs: run on Inngest.', 'All scheduled jobs — they run on Inngest.']);
});
test('admin redirects remain a middleware protection complement', () => {
  assert.deepEqual(docScan('Middleware protects /admin redirects.').map(({ ruleId }) => ruleId), ['documentation-middleware-routes']);
  assert.deepEqual(docScan('The /organizer routes protected middleware, and old /admin path redirects.'), []);
});
test('middleware route matching requires the admin complement of its predicate', () => {
  const truths = [
    'The page protected by middleware, not /admin redirect.',
    'The organizer page protected by middleware and /admin redirects /organizer.',
    'The page protected by middleware, never the /admin redirect.',
    'The page protected by middleware, no longer an /admin redirect.',
  ];
  for (const truth of truths) assert.deepEqual(docScan(truth), [], truth);
  assert.deepEqual(
    docScan('The /admin page protected by middleware.').map(({ line, ruleId }) => ({ line, ruleId })),
    [{ line: 1, ruleId: 'documentation-middleware-routes' }],
  );
});
test('closing quotes and brackets terminate retired-claim sentence windows', () => {
  const truths = [
    'Middleware protects `/organizer`." /admin path redirects.',
    'Middleware protects `/organizer`.) /admin path redirects.',
    'Middleware protects `/organizer`.] /admin path redirects.',
    'Middleware protects `/organizer`; see proxy.ts:12. /admin path redirects.',
  ];
  for (const truth of truths) assert.deepEqual(docScan(truth), [], truth);
  assert.deepEqual(
    docScan('Middleware protects `/admin`.').map(({ line, ruleId }) => ({ line, ruleId })),
    [{ line: 1, ruleId: 'documentation-middleware-routes' }],
  );
});
test('reminder-scoped Inngest ownership stays separate from a complete Meetup Vercel continuation', () => {
  assertCronTruths([
    'Scheduled work runs on Inngest for reminders, but for Meetup sync Vercel Cron is used.',
  ]);
  assertCronClaims([
    'Scheduled work runs on Inngest for reminders and all scheduled jobs, but for Meetup sync Vercel Cron is used.',
    'Scheduled work runs on Inngest, but Vercel Cron is mentioned for Meetup sync.',
  ]);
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
    if (rule.patterns) {
      assert.equal(Object.hasOwn(rule, 'pattern'), false, `${rule.id} must keep only one matcher source`);
      assert.ok(rule.patterns.length > 0 && rule.patterns.every(({ pattern }) => pattern instanceof RegExp), `${rule.id} needs RegExp patterns`);
    } else {
      assert.ok(rule.pattern instanceof RegExp, `${rule.id} needs a RegExp pattern`);
    }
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
