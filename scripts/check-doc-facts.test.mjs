/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOCUMENTATION_RULES, FILE_RULES, RULES, formatSuccessMessage, loadVercelFacts, readOptionalText, scanText, isExempt } from './check-doc-facts.mjs';
const docScan = (text) => scanText(text, DOCUMENTATION_RULES, { honorExemptions: false });
const assertCronClaims = (claims) => { for (const claim of claims) assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim); };
const assertCronTruths = (truths) => { for (const truth of truths) assert.equal(scanText(truth).length, 0, truth); };
test('cron ownership rejects exclusive claims while allowing complete mixed-scheduler facts', () => {
  const claims = ['`vercel.json` has no `crons` key.', '`vercel.json` has no\n`crons` key.', 'There are no `vercel.json` crons.', '`vercel.json` has only `buildCommand` (no `crons` key).', 'See `vercel.json` (no `crons` key).', '(`vercel.json`: no `crons` key)', '(no `crons` key)', 'vercel.json # buildCommand only (no crons key — Inngest schedules work)', '`vercel.json` does not have a `crons` key.', 'vercel.json has no "crons" key.', 'Scheduled work runs on Inngest.', 'Scheduled work runs on Inngest. Set CRON_SECRET next.', 'Scheduled work runs on\nInngest. Set CRON_SECRET next.', '> Scheduled work runs on\n> Inngest. set domain.', 'Scheduled work runs through **Inngest.**', 'Scheduled work runs on Inngest.\nA following line.', 'Scheduled work runs on Inngest.\n\nA line after a blank.', '```\nScheduled work runs on Inngest.\n```', 'Scheduled work runs on\nInngest, not Vercel cron.', '> Scheduled work runs on\n> Inngest, not Vercel cron.', 'Scheduled work runs through **Inngest**, not Vercel cron.', 'Scheduled work runs on Inngest; not Vercel Cron.', 'Scheduled work runs on Inngest: rather than Vercel Cron.', 'All crons are Inngest functions.', 'Inngest handles every scheduled job.', 'Inngest does not handle Meetup sync. Inngest handles every scheduled job.', 'Not all email jobs are Inngest. All crons are Inngest functions.']; const truths = ['`vercel.json` does not own all crons.', '`vercel.json` now registers the Meetup crons.', '`vercel.json` registers the known Meetup crons.', 'Scheduled work runs on Inngest for reminders.', 'Vercel Cron triggers the two Meetup sync endpoints,\nand Inngest owns the other scheduled jobs.', 'Scheduled work runs on Inngest. Vercel Cron triggers Meetup endpoints.', 'Inngest does not handle every scheduled job.', 'Not all crons are Inngest functions.', 'Inngest does not own all scheduled work.', 'All crons are not Inngest functions.', 'All scheduled work is not Inngest.', 'Scheduled work runs on Inngest and on Vercel Cron for Meetup sync.', '`vercel.json` registers two Meetup syncs; no other crons are needed.', 'There is no need to edit `vercel.json` crons.'];
  for (const claim of claims) assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim); for (const truth of truths) assert.equal(scanText(truth).length, 0, truth);
  assert.equal(scanText('Historical: Scheduled work runs on Inngest.', RULES, { honorExemptions: false })[0]?.ruleId, 'cron-ownership'); });
test('cron ownership scans every document line while honoring same-line exemptions', () => {
  const middleLineClaims = [
    'Checklist start\nScheduled work runs on Inngest.\nChecklist end',
    'Checklist start\nScheduled work runs through **Inngest**.\nChecklist end',
  ];
  for (const claim of middleLineClaims) {
    assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim);
  }

  assert.equal(scanText('Checklist start\nHistorical: Scheduled work runs on Inngest.\nChecklist end').length, 0);
  assert.equal(scanText('Checklist start\nScheduled work runs on Inngest. (historical)\nChecklist end').length, 0);
  assert.equal(scanText('Scheduled work runs on\nInngest. Superseded').length, 0);
  assert.equal(scanText('Historical context only.\nScheduled work runs on Inngest.')[0]?.line, 2);
  assert.equal(scanText('Scheduled work runs on Inngest.\nHistorical context only.')[0]?.line, 1);
  assert.equal(
    scanText('Historical: Scheduled work runs on Inngest.\nScheduled work runs through **Inngest**.')[0]?.line,
    2
  );
  assert.equal(
    scanText('Checklist start\nScheduled work runs on\nInngest, not Vercel cron.\nChecklist end')[0]?.ruleId,
    'cron-ownership'
  );
  for (const claim of [
    'Scheduled work runs on\nInngest, not Vercel cron. Do not use a second scheduler.',
    'Scheduled work runs on\nInngest, not Vercel cron; the old path no longer applies.',
  ]) {
    assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim);
  }
  for (const historicalTruth of [
    'Historical: Scheduled work runs on Inngest, not Vercel cron.',
    'Scheduled work runs on\nHistorical: Inngest, not Vercel cron.',
  ]) {
    assert.equal(scanText(historicalTruth).length, 0, historicalTruth);
  }
  assert.equal(
    scanText('Checklist start\nVercel Cron triggers the two Meetup sync endpoints; Inngest owns the other scheduled jobs.\nChecklist end').length,
    0
  );
});

test('optional Vercel configuration is fail-safe and diagnostic', () => {
  assert.deepEqual(
    loadVercelFacts('missing', () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); }),
    { cronPaths: [], diagnostic: null }
  );
  assert.match(loadVercelFacts('malformed', () => '{').diagnostic, /malformed.*vercel\.json/i);
  assert.throws(
    () => readOptionalText('unreadable', () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); }),
    /denied/
  );
});

test('parent documentation protections apply to maintained documents', () => {
  for (const claim of [
    'Admin pages live under `src/app/(admin)/admin/`.',
    'Middleware protects `/admin`, `/speaker`, and `/sponsor` routes.',
    'Browser sessions -- Clerk handles sign-in/sign-up. Middleware (`src/middleware.ts`) protects `/admin`, `/speaker`, and `/sponsor` routes.',
    'Middleware protects\nthe `/admin` page path.',
    'The `/admin` page path is protected by middleware.',
    'Middleware protects `/admin` routes. Public pages are not `/admin`.',
    '**Relations**: Event has many `NetworkingProfile` records.',
    '`espTagId` is applied in ESP on purchase.',
    '`recordType` is `registration`.',
    'Scholarship `discountCodeId` is assigned on approval.',
  ]) assert.ok(scanText(claim).length, claim);

  for (const truth of [
    'The organizer lives at `src/app/(admin)/organizer/`.',
    'Documents admin pages under “src/app/(admin)/admin/” — that directory does not exist.',
    'Middleware protects `/organizer`.',
    'Middleware protects `/organizer`, not `/admin`.',
    'Middleware redirects `/admin` to `/organizer`.',
    'Middleware does not protect the `/admin` page path.',
    '`recordType` is `REGISTRATION` or `VIRTUAL_REGISTRATION`.',
  ]) assert.equal(scanText(truth).length, 0, truth);
});

test('link destinations remain visible to retired-fact rules', () => { for (const [markdown, ruleId] of [['[old admin page](../src/app/(admin)/admin/page.tsx)', 'documentation-admin-tree'], ['[development site](http://localhost:3000/setup)', 'localhost-3000']]) assert.equal(scanText(markdown)[0]?.ruleId, ruleId, markdown); for (const markdown of ['[organizer page](../src/app/(admin)/organizer/page.tsx)', '[development site](http://localhost:3111/setup)', '[ordinary guide](../docs/user/organizer-guide.md)']) assert.equal(scanText(markdown).length, 0, markdown); });

test('middleware route facts survive source paths and distinguish the retired admin route', () => {
  for (const claim of [
    'Middleware in src/middleware.ts protects /admin.',
    'Middleware in `src/middleware.ts` protects `/admin`.',
    'Middleware, see src/middleware.ts, protects /admin.',
    'Middleware (`src/middleware.ts`) (`src/lib/middleware/routes.ts`) protects `/admin`.',
    'Middleware (`src/middleware.ts`) protects `/admin`.',
  ]) assert.equal(scanText(claim)[0]?.ruleId, 'documentation-middleware-routes', claim);

  for (const truth of [
    'Middleware protects `/organizer/admin`.',
    'Middleware protects `/api/admin`.',
    'Middleware protects `/organizer`, and `/admin` 308-redirects to it.',
    'Middleware protects `/organizer`.',
  ]) assert.equal(scanText(truth).length, 0, truth);
});

test('middleware route corrections survive parenthesized dotted source paths', () => {
  for (const truth of [
    'Middleware (`src/middleware.ts`) does not protect `/admin`.',
    'Middleware (`src/middleware.ts`) no longer protects `/admin`.',
    'Middleware (`src/middleware.ts`) protects `/organizer`, not `/admin`.',
  ]) assert.equal(scanText(truth).length, 0, truth);

  const positive = 'Middleware (`src/middleware.ts`) protects `/admin`.';
  assert.equal(scanText(positive)[0]?.ruleId, 'documentation-middleware-routes', positive);
});

test('Grok middleware regressions bind protection and negation to the retired path', () => {
  const claims = ['Middleware protects routes in src/middleware.ts including /admin.', 'Middleware protects (`src/middleware.ts`) `/admin`.', 'Middleware protects, see src/middleware.ts, `/admin`.', 'Middleware in src/middleware.ts protects /admin.', 'Middleware in `src/middleware.ts` protects `/admin`.', 'Middleware, see src/middleware.ts, protects /admin.', 'Middleware (`src/middleware.ts`) (`src/lib/middleware/routes.ts`) protects `/admin`.', 'Middleware protects `/admin/.`', 'Middleware protects `/admin/(.*)`.', 'Middleware protects `/admin/(.*)`, `/speaker`, and `/sponsor`.', 'Middleware protects `/admin/*`.', 'Middleware protects `/admin/settings`.', 'Middleware protects `/admin/:path*`.', 'Middleware protects `/admin(.*)`.', 'Middleware protects `/admin`.', 'Middleware protects `/admin` redirects to `/organizer`.', 'Middleware protects the `/admin` page path redirects to `/organizer`.', 'Middleware protects the `/admin` page path redirects guests.', 'Middleware protects `/admin`, which redirects to `/organizer`.', 'Middleware protects\nthe routes in src/middleware.ts including /admin.', 'Middleware protects\n(`src/middleware.ts`) `/admin`.', 'The `/admin` page path is protected by the app middleware.', 'The `/admin` page path is protected by Clerk middleware.', 'Middleware is protecting `/admin`.', 'Protected by middleware: `/admin`.', 'Middleware does not protect `/speaker` and protects `/admin`.', 'Middleware does not protect `/organizer/admin` but protects `/admin`.', 'Middleware never protects `/organizer/admin` but protects `/admin`.', 'Middleware (`src/middleware.ts`) protects `/admin`.'];
  for (const claim of claims) {
    assert.equal(scanText(claim)[0]?.ruleId, 'documentation-middleware-routes', claim);
  }

  const truths = ['Middleware protects `/organizer`. retired `/admin` route was removed.', 'Middleware protects `/organizer`. Documentation no longer lists `/admin`.', 'Middleware protects `/organizer` while `/admin` 308-redirects to `/organizer`.', 'Middleware protects `/organizer` but `/admin` redirects to it.', 'Middleware protects `/organizer` and `/admin` redirects to `/organizer`.', 'Middleware protects `/organizer`, and `/admin` 308-redirects to it.', 'Middleware protects `/organizer/admin`.', 'Middleware protects `/organizer/admin/`.', 'Middleware protects `/api/admin`.', 'Middleware protects `/api/admin/`.', 'The `/admin` page path is not protected by middleware.', 'Middleware doesn’t protect `/admin`.', 'Middleware will not protect `/admin`.', 'Middleware does not (`src/middleware.ts`) protect `/admin`.', 'Middleware does not, see src/middleware.ts, protect `/admin`.', 'Middleware protects `/organizer`, not the `/admin` page.', "Middleware doesn't protect `/admin`.", 'Middleware (`src/middleware.ts`) does not protect `/admin`.', 'Middleware (`src/middleware.ts`) no longer protects `/admin`.', 'Middleware (`src/middleware.ts`) never protects `/admin`.', 'Middleware (`src/middleware.ts`) protects `/organizer`, not `/admin`.'];
  for (const truth of truths) assert.equal(scanText(truth).length, 0, truth);
});

test('durable queue documentation does not restore duplicate Meetup scheduling', () => {
  const docs = readOptionalText(new URL('../docs/design/durable-job-queue.md', import.meta.url));
  const stale = /Meetup sync.{0,30}also (?:a )?daily Inngest function/i;
  assert.doesNotMatch(docs, stale);
  assert.match(`${docs}\nThe Meetup sync is also a daily Inngest function.`, stale);
  assert.match(docs, /Meetup sync uses two Vercel cron paths: `GET \/api\/meetup\/sync`.*`GET \/api\/meetup\/recordings-sync`/);
  assert.match(docs, /Ticklers stub; Meetup event and recordings sync scheduled only by two `vercel\.json` crons/);
  assert.match(docs, /`\/api\/meetup\/sync` at `0 13 \* \* \*`/);
  assert.match(docs, /`\/api\/meetup\/recordings-sync` at `15 13 \* \* \*`/);
});

test('cron ownership joins only claims that start on the current line', () => {
  const standalone = scanText('Intro\nScheduled work runs on Inngest.');
  assert.equal(standalone.length, 1);
  assert.deepEqual(standalone.map(({ line, text }) => ({ line, text })), [
    { line: 2, text: 'Scheduled work runs on Inngest.' },
  ]);

  const continued = scanText('Scheduled work runs on\nInngest.');
  assert.equal(continued.length, 1);
  assert.equal(continued[0].line, 1);
});

test('cron ownership rejects punctuation and explicit-only evasions', () => {
  for (const claim of [
    'Scheduled work runs on Inngest; nothing else schedules jobs.',
    'Scheduled work runs on Inngest: all jobs live there.',
    'Scheduled work runs only on Inngest. Vercel Cron triggers Meetup endpoints.',
    'Scheduled work runs on Inngest only.',
    'Scheduled work runs on Inngest only. Vercel Cron triggers Meetup endpoints.',
  ]) {
    assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim);
    assert.equal(scanText(claim)[0]?.line, 1, claim);
  }

  for (const truth of [
    'Scheduled work runs on Inngest. Vercel Cron triggers Meetup endpoints.',
    'Scheduled work runs on Inngest for reminders.',
  ]) {
    assert.equal(scanText(truth).length, 0, truth);
  }

  const attributed = scanText('Intro\nScheduled work runs on Inngest.');
  assert.deepEqual(attributed.map(({ line, ruleId }) => ({ line, ruleId })), [
    { line: 2, ruleId: 'cron-ownership' },
  ]);
});

test('cron ownership does not mistake negation or prohibition for co-scheduling', () => {
  for (const claim of [
    'Scheduled work runs on Inngest, not Vercel Cron. Vercel Cron triggers Meetup endpoints.',
    'Scheduled work runs on Inngest instead of Vercel Cron. Vercel Cron triggers Meetup endpoints.',
    'Scheduled work runs on Inngest rather than Vercel Cron. Vercel Cron triggers Meetup endpoints.',
    'Scheduled work runs on Inngest without Vercel Cron. Vercel Cron triggers Meetup endpoints.',
    'Scheduled work runs on Inngest. Do not let Vercel Cron trigger Meetup endpoints.',
  ]) {
    assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim);
  }

  assert.equal(
    scanText('Scheduled work runs on Inngest. Vercel Cron triggers Meetup endpoints.').length,
    0
  );
});

test('cron ownership rejects alternate exclusive grammar and negative Vercel mentions', () => {
  for (const claim of [
    'Scheduled jobs run on Inngest.',
    'Scheduled work is run by Inngest.',
    'Scheduled work runs exclusively on Inngest.',
    'Scheduled work runs on `Inngest`.',
    'Scheduled work runs on Inngest, only. Vercel Cron triggers Meetup endpoints.',
    'Scheduled work runs on Inngest — only. Vercel Cron triggers Meetup endpoints.',
    'Scheduled work runs on Inngest, except Vercel Cron. Vercel Cron triggers Meetup endpoints.',
    'Scheduled work runs on Inngest. Vercel Cron must not trigger Meetup endpoints.',
    'Scheduled work runs on Inngest. Vercel Cron is not used for Meetup endpoints.',
  ]) {
    assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim);
  }

  for (const truth of [
    'Scheduled work runs on Inngest for reminders.',
    'Scheduled work runs on Inngest reminders. Do not deploy to Vercel by hand.',
    'Scheduled work runs on Inngest for reminders, not Meetup syncs handled by Vercel.',
    'Inngest runs reminders. Vercel Cron triggers Meetup endpoints.',
    'Scheduled work runs on Inngest and on Vercel Cron for Meetup sync.',
  ]) {
    assert.equal(scanText(truth).length, 0, truth);
  }
});

test('cron ownership scopes scheduler evidence and attributes only the real claim line', () => {
  for (const claim of [
    'Scheduled work runs on Inngest. Vercel runs the Next.js build.',
    'Scheduled work runs on Inngest. Vercel Cron triggers Meetup endpoints. All crons are Inngest functions.',
  ]) assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim);

  assert.deepEqual(
    scanText('Edit vercel.json build settings.\nScheduled work runs on Inngest.')
      .map(({ line, text }) => ({ line, text })),
    [{ line: 2, text: 'Scheduled work runs on Inngest.' }]
  );
  assert.deepEqual(
    scanText('Middleware protects\nthe `/admin` page path.')
      .map(({ line, ruleId }) => ({ line, ruleId })),
    [{ line: 1, ruleId: 'documentation-middleware-routes' }]
  );
});

test('cron ownership keeps parent clause and retired Meetup protections', () => {
  const claims = ['Inngest does not handle Meetup sync, and Inngest handles every scheduled job.', 'Not all email jobs are Inngest — and Inngest handles every scheduled job.', 'Inngest does not handle Meetup sync (and all crons are Inngest functions).', 'The Meetup sync is also daily Inngest function.', 'Inngest does not handle Meetup sync, and scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync — and scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync (and scheduled work runs on Inngest).', "Inngest doesn't handle every scheduled job, but scheduled work runs on Inngest.", 'Scheduled work runs on Inngest and on Vercel Cron for Meetup sync, and scheduled jobs run on Inngest.', 'Inngest does not handle Meetup sync, and vercel.json has no crons key.', 'Inngest does not handle Meetup sync, **and** Inngest handles every scheduled job.', 'Inngest does not handle Meetup sync, and __Inngest__ handles every scheduled job.', 'The Meetup sync is also a daily Inngest function.', 'The Meetup sync is not a daily Inngest function. The Meetup sync is also a daily Inngest function.'];
  const truths = ["Inngest doesn't handle every scheduled job.", 'Inngest doesn’t own every scheduled job.', 'The Meetup sync is not a daily Inngest function.', 'Do not describe the Meetup sync as a daily Inngest function.', '`/api/meetup/sync` is not a daily Inngest function.'];
  for (const claim of claims) assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim);
  for (const truth of truths) assert.equal(scanText(truth).length, 0, truth);
});

test('rendered conjunction syntax scopes cron ownership exemptions', () => {
  for (const claim of [
    'Scheduled work runs only on Inngest `**and**` on Vercel Cron for Meetup sync.',
    'All scheduled work runs on Inngest **`and`** on Vercel Cron for Meetup sync.',
    'Inngest does not handle Meetup sync `**and**` scheduled work runs on Inngest.',
    'Inngest does not handle Meetup sync ~~**but**~~ scheduled work runs on Inngest.',
    'Not all crons are Inngest functions `**and**` on Vercel Cron Inngest handles every scheduled job.',
    'Inngest does not handle Meetup sync <em>and</em> scheduled work runs on Inngest.',
    "Inngest doesn't handle every scheduled job <em>and</em> Inngest handles every scheduled job.",
    'Inngest does not handle Meetup sync <em>and</em> vercel.json has no crons key.',
    'Inngest does not handle Meetup sync [and][1] scheduled work runs on Inngest.',
  ]) assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim);

  for (const truth of [
    'Scheduled work runs on Inngest and on Vercel Cron for Meetup sync.',
    'Scheduled work runs on Inngest **and** on Vercel Cron for Meetup sync.',
  ]) assert.equal(scanText(truth).length, 0, truth);
});

test('rendered Vercel Cron continuations preserve truthful mixed ownership', () => {
  for (const truth of [
    'Scheduled work runs on Inngest and on **`Vercel Cron`** for Meetup sync.',
    'Scheduled work runs on Inngest and on `**Vercel Cron**` for Meetup sync.',
    'Scheduled work runs on Inngest and on [Vercel Cron](./docs/README.md) for Meetup sync.',
    'Scheduled work runs on Inngest and on [Vercel Cron][cron] for Meetup sync.',
    'Scheduled work runs on Inngest (and on Vercel Cron for Meetup sync).',
    'Scheduled work runs on Inngest and, on Vercel Cron for Meetup sync.',
    'Scheduled work runs on Inngest and on Vercel Cron for Meetup sync.',
  ]) assert.equal(scanText(truth).length, 0, truth);

  for (const claim of [
    'Inngest does not handle Meetup sync (and scheduled work runs on Inngest).',
    'Scheduled work runs only on Inngest and on Vercel Cron for Meetup sync.',
  ]) assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim);
});

test('Meetup context is inherited only by subject-less continuations', () => {
  for (const truth of [
    'The Meetup sync is a Vercel cron. Is the email digest a daily Inngest function?',
    "The Meetup sync is a Vercel cron. Isn't the email digest a daily Inngest function?",
    'The Meetup sync is a Vercel cron. Isn’t the email digest a daily Inngest function?',
    'The /api/meetup/sync route is a Vercel cron. Is registration email a daily Inngest function?',
    '| `/api/meetup/sync` | is a Vercel cron | is registration email a daily Inngest function |',
    'Also the email digest is a daily Inngest function.',
  ]) assert.equal(scanText(truth).length, 0, truth);

  for (const claim of [
    'The Meetup sync is a Vercel cron. Is also a daily Inngest function.',
    '| `/api/meetup/sync` | is not a daily Inngest function | *is* a daily Inngest function |',
  ]) assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim);
});

test('scanner configuration preserves read failures and reports the live rule total', () => {
  const failure = (code) => Object.assign(new Error(code), { code }); assert.equal(readOptionalText('missing', () => { throw failure('ENOENT'); }), null); assert.throws(() => readOptionalText('unreadable', () => { throw failure('EACCES'); }), /EACCES/);
  assert.match(formatSuccessMessage(), new RegExp(`\\b${RULES.length} rules\\b`)); });

test('public schema facts reject stale values and allow current descriptions', () => {
  const claims = [
    ['`keyHash` uses SHA-256.', 'schema-key-hash-sha256'],
    ['The `sold` counter is incremented on purchase.', 'schema-sold-counter'],
    ['| `checkout.session.completed` | Confirms registration, sets `stripePaymentId`, increments ticket `sold` count, tracks discount code usage. |', 'schema-sold-counter'],
    ['| `charge.refunded` | Cancels registration, decrements ticket `sold` count. |', 'schema-sold-counter'],
    ['ESP `direction` is `push` or `pull`; `status` is `success` or `failed`.', 'schema-lowercase-esp-values'],
    ['ScholarshipApplication `reviewedBy` stores the Clerk user ID of the reviewer.', 'schema-reviewed-by-clerk'],
  ];
  for (const [claim, ruleId] of claims) assert.equal(scanText(claim)[0]?.ruleId, ruleId, claim);

  for (const truth of [
    '`keyHash` stores a bcrypt hash.',
    'The `sold` field records Eventbrite occupancy.',
    '| `sold` | Int | Default `0`; records imported Eventbrite occupancy |',
    'ESP `direction` is `OUTBOUND` or `INBOUND`; `status` is `SUCCESS` or `FAILED`.',
    'ScholarshipApplication `reviewedBy` is not written by approve or deny and is not a Clerk user ID.',
]) assert.equal(scanText(truth).length, 0, truth);
});

test('sold-counter facts reject retired checkout and refund wording without flagging negation', () => {
  for (const claim of [
    'checkout increments TicketType.sold',
    'a refund decrements TicketType.sold',
    'increments the ticket `sold` counter',
    'Checkout increments ticket `sold` counts.',
    'increments ticket (`sold`) count',
    '| `charge.refunded` | decrements the ticket `sold` counter |',
    '| `checkout.session.completed` | Confirms registration, sets `stripePaymentId`, increments ticket `sold` count, tracks discount code usage. |',
    '| `charge.refunded` | Cancels registration, decrements ticket `sold` count. |',
  ]) assert.equal(scanText(claim)[0]?.ruleId, 'schema-sold-counter', claim);

  for (const truth of [
    'does not increment ticket `sold` count',
    '| `sold` | Int | Default `0`; records imported Eventbrite occupancy |',
    '`sold` is not incremented on purchase',
  ]) assert.equal(scanText(truth).length, 0, truth);
});

test('Grok sold-counter regressions scope mutations and exemptions by clause', () => {
  const claims = ['checkout incremented TicketType.sold', 'a refund decremented the ticket sold count', 'increments the TicketType.sold field', 'increments TicketType["sold"]', "increments TicketType['sold']", 'checkout increments TicketType?.sold', 'checkout increments TicketType . sold', "increments the ticket's sold count", 'a refund decrements the sold counter on the ticket', 'increments a TicketType.sold field', 'Checkout increments the stored TicketType.sold value.', 'checkout increments our TicketType.sold', 'checkout increments each TicketType.sold field', 'a refund decremented that ticket sold count', 'A refund decrements the corresponding ticket sold count.', 'increments TicketType?.["sold"]', 'checkout increments TicketType.sold', 'Checkout increments ticket `sold` counts.', 'increments ticket (`sold`) count', '| `checkout.session.completed` | Confirms registration, sets `stripePaymentId`, increments ticket `sold` count, tracks discount code usage. |', '| `charge.refunded` | Cancels registration, decrements ticket `sold` count. |', 'does not increment ticket sold count, but checkout increments TicketType.sold', 'checkout doesn’t increment ticket sold count, but checkout increments TicketType.sold', 'sold is not incremented on purchase, but checkout increments TicketType.sold', "`sold` isn't incremented on purchase, but checkout increments TicketType.sold", 'The `sold` counter is\nincremented on purchase.', 'checkout increments\nTicketType.sold'];
  for (const claim of claims) {
    assert.equal(scanText(claim)[0]?.ruleId, 'schema-sold-counter', claim);
  }

  const truths = ['never increments TicketType.sold', 'never decrements TicketType.sold', 'never increments the ticket sold count', 'never increments\nTicketType.sold', 'Eventbrite import increments TicketType.sold', 'The Eventbrite importer increments TicketType.sold to record occupancy.', 'The Eventbrite importer increments\nTicketType.sold to record occupancy.', 'checkout doesn’t increment TicketType.sold', "`sold` isn't incremented on purchase", "checkout doesn't increment TicketType.sold", '`sold` is not incremented on purchase', 'does not increment ticket `sold` count', '| `sold` | Int | Default `0`; records imported Eventbrite occupancy |'];
  for (const truth of truths) assert.equal(scanText(truth).length, 0, truth);
});

test('exact-head review regressions share sentence, clause, citation, and continuation analysis', () => {
  const middlewareClaims = ['Middleware protects routes, e.g. `/admin`.', 'Middleware protects old console, i.e. `/admin`.', 'Middleware protects routes (e.g. `/admin` and `/speaker`).', 'Middleware protects `/admin`, e.g. old console.', 'Middleware protects routes in src/middleware.ts including /admin.', 'Middleware protects `/organizer` — and `/admin`.', 'Middleware protects `/organizer`: also protects `/admin`.', 'The `/admin` page path protected by middleware.', 'The `/admin` routes protected by middleware.', 'The `/admin` page path is protected by app middleware.', 'The `/admin` page path protected by Next.js middleware.', 'The `/admin` page path protected by Clerk auth middleware.', 'Middleware is protecting `/admin`.', 'Do not claim `/admin` page path is protected by middleware. Middleware protects `/admin`.', "Middleware won't protect `/speaker` and protects `/admin`."];
  const middlewareTruths = ['Middleware protects `/organizer`. retired `/admin` route removed.', 'Middleware protects `/organizer`: documentation no longer lists `/admin`.', 'Middleware protects `/organizer` — retired `/admin` route removed.', 'Middleware protects `/organizer` – retired `/admin` route removed.', 'Middleware protects `/organizer`; documentation no longer lists `/admin`.', 'Do not claim `/admin` page path protected by middleware.', 'Do not claim `/admin` page path is protected by middleware.', 'The `/admin` page path is not protected by middleware.', 'The `/organizer/admin` page path is protected by middleware.', "Middleware won't protect `/admin`.", 'Middleware won’t protect `/admin`.', "Middleware isn't protecting `/admin`.", 'Middleware isn’t protecting `/admin`.', 'Middleware does not [src/middleware.ts](./src/middleware.ts) protect `/admin`.', 'Middleware does not `src/middleware.ts` protect `/admin`.'];
  const soldClaims = ['checkout will not increment seats, but checkout increments TicketType.sold', 'The Eventbrite importer in src/importer.ts increments TicketType.sold. Checkout increments TicketType.sold.', 'checkout does not (`src/checkout.ts`) increment seats, but checkout increments TicketType.sold', 'checkout increments\nTicketType.sold', 'The `sold` counter is\nincremented on purchase.'];
  const soldTruths = ["checkout won't increment TicketType.sold", 'checkout won’t increment TicketType.sold', 'The Eventbrite importer in src/importer.ts increments TicketType.sold.', 'The Eventbrite importer (src/importer.ts) increments TicketType.sold.', 'The Eventbrite importer, see src/importer.ts, increments TicketType.sold.', 'checkout does not (`src/checkout.ts`) increment TicketType.sold', 'checkout does not, see src/checkout.ts, increment TicketType.sold', 'never\nincrements TicketType.sold', 'checkout does not\nincrement TicketType.sold', 'checkout doesn’t\nincrement TicketType.sold', 'The Eventbrite importer\nincrements TicketType.sold record occupancy.', 'never increments\nTicketType.sold', 'The Eventbrite importer increments\nTicketType.sold record occupancy.'];
  for (const claim of middlewareClaims) assert.equal(scanText(claim)[0]?.ruleId, 'documentation-middleware-routes', claim);
  for (const truth of middlewareTruths) assert.equal(scanText(truth).length, 0, truth);
  for (const claim of soldClaims) assert.equal(scanText(claim)[0]?.ruleId, 'schema-sold-counter', claim);
  for (const truth of soldTruths) assert.equal(scanText(truth).length, 0, truth);
});
test('prohibitions govern passive admin claims without hiding later claims', () => { for (const text of ['Do not claim the `/admin` page path is protected by middleware.', "Don't claim that the `/admin` page path is protected by middleware.", 'Don’t claim the `/admin` page path is protected by middleware.', 'Do not claim this `/admin` page path is protected by middleware.', 'Do not claim, in docs, `/admin` page path is protected by middleware.', 'Do not claim the following: `/admin` page path is protected by middleware.', 'Do not claim middleware protects `/admin`.', "Don't claim middleware protects `/admin`.", 'Don’t claim middleware protects `/admin`.']) assert.equal(scanText(text).length, 0, text); for (const text of ['Do not claim the following: `/admin` page path is protected by middleware. Middleware protects `/admin`.', 'Do not claim middleware protects `/speaker`. Middleware protects `/admin`.']) assert.equal(scanText(text)[0]?.ruleId, 'documentation-middleware-routes', text); });
test('contracted passive negations govern only their admin claim', () => { for (const text of ["The `/admin` page path isn't protected by middleware.", 'The `/admin` page path isn’t protected by middleware.', "The `/admin` page path wasn't protected by middleware.", "The `/admin` routes aren't protected by middleware.", "The `/admin` page path isn't being protected by middleware.", 'The `/admin` page path is not protected by middleware.', 'The `/admin` page path was never protected by middleware.', 'The `/admin` page path is no longer protected by middleware.', "The `/admin` page path hasn't been protected by middleware.", 'The `/admin` page path hasn’t been protected by middleware.', "The `/admin` page path won't be protected by middleware.", 'The `/admin` page path will not be protected by middleware.']) assert.equal(scanText(text).length, 0, text); for (const text of ["The `/admin` page path isn't protected by middleware. Middleware protects `/admin`.", 'The `/admin` page path is no longer protected by middleware. Middleware protects `/admin`.']) assert.equal(scanText(text)[0]?.ruleId, 'documentation-middleware-routes', text); });
test('colon and dash introductions retain protected admin objects', () => { for (const text of ['Middleware protects these routes: `/admin`.', 'Middleware protects these routes: `/admin` and `/organizer`.', 'Middleware protects the old routes — `/admin` and `/speaker`.', 'Middleware protects `/organizer`: including `/admin`.', 'Middleware guards these paths: `/admin`.', 'Middleware protects `/organizer` — and `/admin`.', 'Middleware protects `/organizer`: it also protects `/admin`.', 'Middleware protects routes: `/admin`, not `/speaker`.', 'Middleware protects routes: `/admin` and `/organizer`, not `/public`.', 'Protected middleware: `/admin`, not `/login`.', 'Middleware protects `/organizer` — and `/admin`, which is not public.']) assert.equal(scanText(text)[0]?.ruleId, 'documentation-middleware-routes', text); for (const text of ['Middleware protects `/organizer`: documentation no longer lists `/admin`.', 'Middleware protects `/organizer` — the retired `/admin` route was removed.', 'Middleware protects `/organizer` – the retired `/admin` route was removed.']) assert.equal(scanText(text).length, 0, text); });
test('passive admin claims honor negation and removal boundaries', () => { for (const text of ['Routes are protected by middleware, not `/admin`.', 'The organizer page is protected by middleware — the retired `/admin` route was removed.', 'The organizer page is protected by middleware: documentation no longer lists `/admin`.', 'The page path is not protected by middleware at `/admin`.', 'Do not claim routes are protected by middleware at `/admin`.', 'Middleware protects `/organizer`, not `/admin`.']) assert.equal(scanText(text).length, 0, text); for (const text of ['Protected by middleware: `/admin`.', 'Do not claim routes are protected by middleware, but routes are protected by middleware at `/admin`.']) assert.equal(scanText(text)[0]?.ruleId, 'documentation-middleware-routes', text); });
test('ASCII dash removal clauses match typographic dash behavior', () => { for (const text of ['Middleware protects `/organizer` - the retired `/admin` route was removed.', 'Middleware protects `/organizer` -- the retired `/admin` route was removed.', 'Middleware protects `/organizer` — the retired `/admin` route was removed.']) assert.equal(scanText(text).length, 0, text); assert.equal(scanText('Middleware protects `/organizer` - and `/admin`.')[0]?.ruleId, 'documentation-middleware-routes'); });
test('abbreviation periods remain inside middleware object sentences', () => { for (const text of ['Middleware protects routes, etc. `/admin`.', 'Middleware protects routes (etc. `/admin` and `/speaker`).', 'Middleware protects routes, eg. `/admin`.', 'Middleware protects routes, e.g. `/admin`.', 'Middleware protects routes, incl. `/admin`.', 'Middleware protects routes, cf. `/admin`.', 'Middleware protects the routes in src/middleware.ts including /admin.']) assert.equal(scanText(text)[0]?.ruleId, 'documentation-middleware-routes', text); assert.equal(scanText('Middleware protects `/organizer`. The retired `/admin` route was removed.').length, 0); });
test('Eventbrite occupancy exemption requires an importer subject', () => { for (const text of ["Eventbrite's importer increments TicketType.sold", 'The Eventbrite CSV importer increments TicketType.sold', 'The Eventbrite importer in src/importer.ts increments TicketType.sold.', 'The Eventbrite importer, unlike checkout, increments TicketType.sold', 'The Eventbrite importer (unlike checkout) increments TicketType.sold', "Eventbrite's importer, unlike a refund, increments TicketType.sold"]) assert.equal(scanText(text).length, 0, text); for (const text of ['checkout unlike the Eventbrite importer increments TicketType.sold', 'checkout via the Eventbrite importer increments TicketType.sold', 'A refund via Eventbrite importer increments TicketType.sold', 'The Eventbrite importer in src/importer.ts increments TicketType.sold. Checkout increments TicketType.sold.', 'The Eventbrite importer, unlike checkout, increments TicketType.sold. Checkout increments TicketType.sold.']) assert.equal(scanText(text)[0]?.ruleId, 'schema-sold-counter', text); });
test('same-sentence passive affirmations outlive earlier prohibitions', () => { for (const text of ['Do not claim `/admin` page path protected by middleware, but `/admin` page path protected by middleware.', "Don't claim `/admin` page path is protected by middleware, but `/admin` page path is protected by middleware.", 'Do not claim `/admin` page path is protected by middleware, `/admin` page path is protected by middleware.', 'Do not claim middleware protects `/speaker`, middleware protects `/admin`.']) assert.equal(scanText(text)[0]?.ruleId, 'documentation-middleware-routes', text); assert.equal(scanText('Do not claim `/admin` page path is protected by middleware.').length, 0); });
test('admin-tree soft wraps never cross Markdown block boundaries', () => { const boundaries = ['The retired tree does not exist.\n- `src/app/(admin)/admin/` is live.', '- The retired tree does not exist.\n- `src/app/(admin)/admin/` is live.', '| The retired tree does not exist |\n| `src/app/(admin)/admin/` is live |', '# The retired tree does not exist\n`src/app/(admin)/admin/` is live.', 'The retired tree does not exist.\n\n`src/app/(admin)/admin/` is live.']; for (const text of boundaries) assert.equal(scanText(text)[0]?.ruleId, 'documentation-admin-tree', text); assert.equal(scanText('The retired `src/app/(admin)/admin/` tree\nwas removed.').length, 0); });
test('scanner applies each enabled rule once and skips disabled rules', () => { const enabled = { id: 'enabled', pattern: /claim/, message: 'enabled rule has enough detail to be actionable' }, disabled = { id: 'disabled', enabled: false, pattern: /claim/, message: 'disabled rule has enough detail to be actionable' }; assert.deepEqual(scanText('claim', [enabled, disabled]).map(({ ruleId }) => ruleId), ['enabled']); const ids = FILE_RULES.get('DOCUMENTATION.md').rules.map(({ id }) => id); assert.equal(new Set(ids).size, ids.length); assert.equal(scanText('Middleware protects `/admin`.', FILE_RULES.get('DOCUMENTATION.md').rules, { honorExemptions: false }).filter(({ ruleId }) => ruleId === 'documentation-middleware-routes').length, 1); });
test('scanner normalizes once and bounds memoized cron analysis', () => { const instrumentation = {}; scanText('Scheduled work runs on\nInngest.\n'.repeat(2), RULES, { instrumentation }); assert.equal(instrumentation.normalizedLines, 5); assert.ok(instrumentation.cronAnalyses <= 4, JSON.stringify(instrumentation)); });
test('scanner evaluates each adjacent continuation candidate once', () => { const instrumentation = {}; const rule = { id: 'instrumented', pattern: /candidate/, message: 'instrumented continuation candidate', continues: () => false }; scanText('candidate one\ncandidate two\ncandidate three', [rule], { instrumentation }); assert.equal(instrumentation.continuationEvaluations, 3, JSON.stringify(instrumentation)); assert.equal(instrumentation.continuationCacheHits, 2, JSON.stringify(instrumentation)); });
test('three-line continuation analysis cannot bypass middle or following violations', () => { const cleanThenViolation = scanText('Introductory context.\n`src/app/(admin)/admin/` is live.\nClosing context.'); assert.deepEqual(cleanThenViolation.map(({ line, ruleId }) => ({ line, ruleId })), [{ line: 2, ruleId: 'documentation-admin-tree' }]); const correctedThenViolation = scanText('checkout does not increment TicketType.sold, but\nthat correction stands; checkout increments\nTicketType.sold.'); assert.deepEqual(correctedThenViolation.map(({ line, ruleId }) => ({ line, ruleId })), [{ line: 2, ruleId: 'schema-sold-counter' }]); assert.equal(scanText('The retired `src/app/(admin)/admin/` tree\nwas removed.\nThe organizer tree is current.').length, 0); });
test('possessive middleware descriptors cannot hide retired admin claims', () => { for (const text of ["The `/admin` page path is protected by Clerk's auth middleware.", "The `/admin` page path is protected by the app's middleware.", 'The `/admin` page path is protected by Clerk auth middleware.', 'The `/admin` page path is protected by Next.js middleware.']) assert.equal(scanText(text)[0]?.ruleId, 'documentation-middleware-routes', text); assert.equal(scanText("The `/organizer/admin` page path is protected by Clerk's auth middleware.").length, 0); });

test('second exact-head review regressions preserve clause subjects and block boundaries', () => {
  const middlewareTruths = ['Do not claim, in the docs, the `/admin` page path is protected by middleware.', 'Do not claim, however, that the `/admin` page path is protected by middleware.', 'Do not claim, in the docs, middleware protects `/admin`.', "Don't claim, in the docs, that middleware protects `/admin`.", 'Don’t claim, in the docs, middleware protects `/admin`.', 'The `/admin` page path has not been protected by middleware.', 'The `/admin` page path have not been protected by middleware.', 'The `/admin` page path had not been protected by middleware.', 'The `/admin` page path will never be protected by middleware.']; for (const text of middlewareTruths) assert.equal(scanText(text).length, 0, text);
  const middlewareClaims = ['Do not claim the `/admin` page path is protected by middleware but the `/admin` page path is protected by middleware.', 'Do not claim the `/admin` page path is protected by middleware and the `/admin` page path is protected by middleware.', 'Do not claim the `/admin` page path is protected by middleware while the `/admin` page path is protected by middleware.', 'Do not claim the `/admin` page path is protected by middleware, but the `/admin` page path is protected by middleware.', 'Middleware protects these routes: never `/speaker`, but `/admin`.', 'Middleware protects `/organizer` — documentation no longer mentions the old name, and `/admin`.', 'Middleware protects `/organizer` and `/admin` — the old console was retired.', 'Do not claim, in the docs, the `/admin` page path is protected by middleware. Middleware protects `/admin`.', 'Do not claim, in the docs, middleware protects `/speaker`. Middleware protects `/admin`.', 'The `/admin` page path has not been protected by middleware. Middleware protects `/admin`.']; for (const text of middlewareClaims) assert.equal(scanText(text)[0]?.ruleId, 'documentation-middleware-routes', text);
  for (const text of ['Middleware protects `/organizer`: documentation no longer lists `/admin`.', 'Middleware protects `/organizer` — the retired `/admin` route was removed.', 'Do not claim the `/admin` page path is protected by middleware.']) assert.equal(scanText(text).length, 0, text);
  const importerTruths = ['The Eventbrite importer — unlike checkout — increments TicketType.sold', 'The Eventbrite importer - unlike checkout - increments TicketType.sold', 'Unlike checkout, the Eventbrite importer increments TicketType.sold', 'The Eventbrite importer, which is not checkout, increments TicketType.sold']; for (const text of importerTruths) assert.equal(scanText(text).length, 0, text);
  for (const text of ['A refund — unlike the Eventbrite importer — increments TicketType.sold', 'checkout unlike the Eventbrite importer increments TicketType.sold', 'The Eventbrite importer — unlike checkout — increments TicketType.sold. Checkout increments TicketType.sold.']) assert.equal(scanText(text)[0]?.ruleId, 'schema-sold-counter', text);
  const boundaries = [['- Do not claim middleware protects /speaker\nMiddleware protects `/admin`.', 'documentation-middleware-routes'], ['> Do not claim middleware protects /speaker\nMiddleware protects `/admin`.', 'documentation-middleware-routes'], ['- not the live tree\n`src/app/(admin)/admin/` is live.', 'documentation-admin-tree'], ['> not a live tree\n`src/app/(admin)/admin/` is live.', 'documentation-admin-tree']]; for (const [text, ruleId] of boundaries) assert.equal(scanText(text)[0]?.ruleId, ruleId, text);
  for (const text of ['- Middleware protects\n  `/admin`.', '- Do not claim middleware protects /speaker\n- Middleware protects `/admin`.']) assert.equal(scanText(text)[0]?.ruleId, 'documentation-middleware-routes', text); for (const text of ['- Do not claim middleware protects\n  `/admin`.', '> Do not claim middleware protects\n> `/admin`.', 'The retired `src/app/(admin)/admin/` tree\nwas removed.']) assert.equal(scanText(text).length, 0, text);
  const documentationRules = FILE_RULES.get('DOCUMENTATION.md').rules; for (const text of ['### Webhook deliveries\n| status | success / failed |', 'status is success or failed', 'PUSH/PULL/SUCCESS/FAILED', 'status after a failed pull']) assert.equal(scanText(text, documentationRules, { honorExemptions: false }).length, 0, text); assert.equal(scanText('### EspSync\n| status | success / failed |', documentationRules, { honorExemptions: false })[0]?.ruleId, 'schema-lowercase-esp-values');
});

test('schema direction guard distinguishes CRM and ESP values', () => {
  const staleInventories = [['ESP direction is push or pull.', 'direction'], ['ESP `direction` is `push` or `pull`.', 'direction'], ['ESP `direction` is `pull` or `push`.', 'direction'], ['`direction` is `push` or `pull` for ESP sync.', 'direction'], ['ESP status is success or failed.', 'status'], ['EspSync `status` is "failed" or "success".', 'status'], ["`status` is 'success' or 'failed' for EspSync.", 'status'], ['`direction` is `push` or `pull` (ESP).', 'direction'], ['`status` is `success` or `failed` via ESP.', 'status'], ['`EspSync.direction` is `push` or `pull`.', 'direction'], ['`EspSync.status` is `success` or `failed`.', 'status'], ['### EspSync\n| direction | "push" / "pull" |', 'direction'], ['### EspSync\n\n| direction | "push" / "pull" |', 'direction'], ['| Model | EspSync |\n| status | "success" / "failed" |', 'status']];
  for (const [claim, field] of staleInventories) { const stale = scanText(claim); assert.equal(stale[0]?.ruleId, 'schema-lowercase-esp-values', claim); assert.match(stale[0]?.message ?? '', new RegExp(`EspSync\\.${field}`), claim); assert.doesNotMatch(stale[0]?.message ?? '', new RegExp(`EspSync\\.${field === 'direction' ? 'status' : 'direction'}`), claim); }
  for (const truth of ['CrmSync `direction` is `push` or `pull`.', 'Unlike ESP, CrmSync direction is push or pull.', 'Unlike ESP, CrmSync `direction` is `push` or `pull`.', 'ESP `direction` is `OUTBOUND` or `INBOUND`.', 'ESP `status` is `SUCCESS` or `FAILED`.', '### CrmSync\n| direction | "push" / "pull" |', '| Model | WebhookSync |\n| status | "success" / "failed" |', 'PUSH/PULL/SUCCESS/FAILED', 'status after a failed pull', '### Webhook deliveries\n| status | success / failed |']) assert.equal(scanText(truth).length, 0, truth);
});
test('lowercase ESP inventories require ESP model context', () => { assert.equal(scanText('### EspSync\n| status | success / failed |')[0]?.ruleId, 'schema-lowercase-esp-values'); assert.equal(docScan('EspSync direction is PUSH or PULL; status is SUCCESS or FAILED.').length, 0); assert.ok(docScan('EspSync direction is push or pull; status is success or failed.').length); });

test('shared scanner behavior is supplied by optional rule hooks, not rule ids', () => {
  const hookedRule = { id: 'arbitrary-hooked-rule', pattern: /join target/, message: 'A sufficiently explanatory fallback message for the custom test rule.', exempt: (line) => line.includes('allowed'), continues: (line, nextLine) => line === 'join' && nextLine === 'target', violations: (candidate) => candidate === 'join target' ? ['hooked violation'] : [] };
  assert.deepEqual(scanText('join\ntarget', [hookedRule]), [{ line: 1, ruleId: 'arbitrary-hooked-rule', message: 'hooked violation', text: 'join' }]); assert.equal(scanText('allowed', [hookedRule]).length, 0);
});

test('review follow-up catches qualified exclusive scheduler claims', () => {
  const stale = [
    'Scheduled jobs run on Inngest in production.',
    'Scheduled work runs on Inngest via src/inngest/functions.ts.',
    'Scheduled work runs on Inngest, including reminders.',
    'Scheduled work runs on Inngest (reminders and everything else).',
  ];
  const current = [
    'Scheduled jobs run on Inngest for reminders in production.',
    'Scheduled work runs on Inngest for reminders via src/inngest/functions.ts.',
  ];
  for (const text of stale) {
    assert.equal(scanText(text)[0]?.ruleId, 'cron-ownership', text);
  }
  for (const text of current) assert.equal(scanText(text).length, 0, text);
});

test('review follow-up normalizes emphasis for cron denials and corrections', () => {
  const stale = '`vercel.json` has **no** `crons` key.';
  assert.equal(scanText(stale)[0]?.ruleId, 'cron-ownership', stale);
  for (const text of [
    '`vercel.json` registers **the** Meetup crons.',
    'Meetup sync **is not** a daily Inngest function.',
  ]) assert.equal(scanText(text).length, 0, text);
});

test('review follow-up normalizes raw and rendered exemption markers', () => {
  for (const text of [
    'Do **not** apply `db push` here.',
    'Do __not__ apply `db push` here.',
    'Do not apply `db push` here.',
  ]) assert.equal(scanText(text).length, 0, text);

  const stale = 'Apply `db push` here.';
  assert.equal(scanText(stale)[0]?.ruleId, 'db-push', stale);
});

test('review follow-up catches exact retired schema table forms', () => {
  const stale = [
    '| ScholarshipApplication.discountCodeId | Assigned on approval |',
    '| `espTagId` | Tag applied in ESP on purchase |',
    '| recordType | "registration" |',
    '| `recordType` | String | registration / virtual |',
  ];
  const current = [
    '| ScholarshipApplication.discountCodeId | Not assigned on approval |',
    '| `espTagId` | Stores the ESP segment identifier |',
    '| recordType | "REGISTRATION" |',
    '| `recordType` | String | REGISTRATION / VIRTUAL_REGISTRATION |',
  ];
  for (const text of stale) {
    assert.equal(scanText(text)[0]?.ruleId, 'documentation-schema-facts', text);
  }
  for (const text of current) assert.equal(scanText(text).length, 0, text);
});

test('review follow-up catches exact unprefixed reviewedBy forms', () => {
  const stale = [
    '| `reviewedBy` | Clerk user ID of reviewer |',
    '| `reviewedBy` | String? | Clerk user ID reviewer |',
    'reviewedBy is the Clerk user ID of reviewer',
  ];
  const current = [
    '| `reviewedBy` | Optional legacy field; current writers leave it unset |',
    '| `reviewedBy` | String? | Optional legacy field; current writers leave it unset |',
    'MediaRegistration reviewedBy is the acting organizer Clerk user ID.',
  ];
  for (const text of stale) {
    assert.equal(scanText(text)[0]?.ruleId, 'schema-reviewed-by-clerk', text);
  }
  for (const text of current) assert.equal(scanText(text).length, 0, text);
});

test('review follow-up catches lowercase ESP tables across heading blanks', () => {
  const stale = [
    '### EspSync\n\n| direction | "push" / "pull" |',
    '| direction | "push" / "pull" |',
    '### EspSync\n| status | "success" / "failed" |',
  ];
  const current = [
    '### CrmSync\n\n| direction | "push" / "pull" |',
    '### EspSync\n\n| direction | "OUTBOUND" / "INBOUND" |',
    '### EspSync\n\n| status | "SUCCESS" / "FAILED" |',
  ];
  for (const text of stale) {
    assert.equal(scanText(text)[0]?.ruleId, 'schema-lowercase-esp-values', text);
  }
  for (const text of current) assert.equal(scanText(text).length, 0, text);
});

test('review follow-up scopes migrated fact negations and API-key hashing', () => {
  const stale = '`keyHash` is a SHA-256 digest used to look up the key.';
  assert.equal(scanText(stale)[0]?.ruleId, 'schema-key-hash-sha256', stale);
  for (const text of [
    '`keyHash` is not a SHA-256 digest; it stores a bcrypt hash.',
    'API key requests are signed using HMAC SHA-256.',
  ]) assert.equal(scanText(text).length, 0, text);
});

test('review follow-up scopes lowercase ESP corrections by clause', () => {
  const partlyStale = 'EspSync direction never lowercase push; status values success and failed.';
  const violations = scanText(partlyStale);
  assert.equal(violations[0]?.ruleId, 'schema-lowercase-esp-values', partlyStale);
  assert.match(violations[0]?.message ?? '', /EspSync\.status/, partlyStale);

  const corrected = 'EspSync direction is never push or pull; status is never success or failed.';
  assert.equal(scanText(corrected).length, 0, corrected);
  for (const text of [
    'EspSync direction is push or pull; status is never success or failed.',
    'EspSync direction is never push or pull; status is success or failed.',
  ]) assert.equal(scanText(text).length, 1, text);
});

test('review follow-up scopes scheduler negation to Vercel as its object', () => {
  for (const current of [
    'Scheduled work runs on Inngest except Meetup sync, uses Vercel Cron.',
    'Scheduled work runs on Inngest and Vercel Cron.',
  ]) assert.equal(scanText(current).length, 0, current);
  for (const text of [
    'Scheduled work runs on Inngest except Vercel Cron.',
    'Scheduled work runs on Inngest, but not on Vercel Cron.',
  ]) assert.equal(scanText(text)[0]?.ruleId, 'cron-ownership', text);
});

test('review follow-up accepts a wrapped Vercel Meetup clarification', () => {
  for (const current of [
    'Scheduled jobs run on Inngest.\nVercel Cron triggers Meetup sync endpoints.',
    'Scheduled work runs on Inngest; Vercel Cron triggers Meetup endpoints.',
    'Scheduled work runs on Inngest. Vercel Cron triggers Meetup endpoints.',
    'Scheduled work runs on Inngest.\nVercel Cron triggers Meetup endpoints. Do not edit it by hand.',
  ]) assert.equal(scanText(current).length, 0, current);
  for (const text of [
    'Scheduled jobs run on Inngest.\nVercel builds the application.',
    'Scheduled jobs run on Inngest.\nMeetup sync endpoints are documented here.',
    'Scheduled jobs run on Inngest.\nVercel Cron does not trigger Meetup endpoints.',
    'Scheduled jobs run on Inngest.\nVercel Cron triggers Meetup endpoints. All crons are Inngest functions.',
  ]) assert.equal(scanText(text)[0]?.ruleId, 'cron-ownership', text);
});

test('review round restores the maintained root reference to production scanning', () => {
  const scanner = readOptionalText(new URL('./check-doc-facts.mjs', import.meta.url));
  assert.match(scanner, /const SCAN_ROOT_FILES = \[[^\]]*'DOCUMENTATION\.md'/s);
  assert.doesNotMatch(scanner, /SCAN_ROOT_FILES = \[[^\]]*'FEATURES\.md'/s);

  const staleCells = [
    ['| `sold` | Int | Default `0`, incremented on purchase |', 'schema-sold-counter'],
    ['| `reviewedBy` | String? | Clerk user ID of reviewer |', 'schema-reviewed-by-clerk'],
    ['### EspSync\n| `direction` | String | `"push"` or `"pull"` |', 'schema-lowercase-esp-values'],
    ['### EspSync\n| `status` | String | `"success"` or `"failed"` |', 'schema-lowercase-esp-values'],
    ['| `keyHash` | String | SHA-256 hash (unique) |', 'schema-key-hash-sha256'],
  ];
  for (const [text, ruleId] of staleCells) {
    assert.equal(scanText(text)[0]?.ruleId, ruleId, text);
  }

  for (const truth of [
    'Documents admin pages under “src/app/(admin)/admin/” — that directory does not exist.',
    'Documents a `NetworkingProfile` model with zero matches in `prisma/schema.prisma`.',
    'Other scheduled work uses Inngest, while `vercel.json` schedules authenticated Meetup jobs.',
    '#### MondaySync\n| Field | Type | Notes |\n|---|---|---|\n| `direction` | String | `"push"`, `"pull"`, `"bidirectional"` |',
  ]) assert.equal(scanText(truth).length, 0, truth);
});

test('DOCUMENTATION names protected API prefixes instead of excluding every API route', () => {
  const documentation = readOptionalText(new URL('../DOCUMENTATION.md', import.meta.url));
  const authenticationFact = 'Vercel Cron invokes `/api/meetup/sync` and `/api/meetup/recordings-sync`; both authenticate with `CRON_SECRET`. Inngest invokes the remaining scheduled and background functions.';
  assert.match(documentation, new RegExp(authenticationFact.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(documentation, /Public routes and API routes are explicitly excluded from Clerk protection\./);
  assert.equal(scanText(authenticationFact).length, 0);
});

test('review round attributes ESP table rows to the nearest real model heading', () => {
  for (const truth of [
    '#### CrmSync\nTracks CRM state.\n\n| Field | Type | Notes |\n|---|---|---|\n| `direction` | String | `"push"` / `"pull"` |\n| `status` | String | `"success"` / `"failed"` |',
    '#### MondaySync\nTracks Monday state.\n\n| Field | Type | Notes |\n|---|---|---|\n| `direction` | String | `"push"`, `"pull"`, `"bidirectional"` |',
    'Unlike ESP, CrmSync direction push or pull.',
  ]) assert.equal(scanText(truth).length, 0, truth);

  const stale = scanText('### EspSync\n\n| Field | Type | Notes |\n|---|---|---|\n| direction | "push" / "pull" |');
  assert.equal(stale.length, 1);
  assert.match(stale[0]?.message ?? '', /EspSync\.direction/);
  assert.doesNotMatch(stale[0]?.message ?? '', /EspSync\.status/);
});

test('review round catches quoted typed recordType and scholarship cells', () => {
  for (const stale of [
    '| `recordType` | String | `registration` / `virtual` |',
    '| `recordType` | String | "registration" / "virtual" |',
    '| `recordType` | String | registration / virtual |',
  ]) assert.equal(scanText(stale)[0]?.ruleId, 'documentation-schema-facts', stale);
  assert.equal(scanText('| `recordType` | String | REGISTRATION / VIRTUAL_REGISTRATION |').length, 0);

  for (const stale of [
    "| `reviewedBy` | String? | the reviewer's Clerk user ID |",
    "| `reviewedBy` | String? | stores the reviewer's Clerk user ID |",
  ]) assert.equal(scanText(stale)[0]?.ruleId, 'schema-reviewed-by-clerk', stale);
  for (const truth of [
    'ScholarshipApplication `reviewedBy` not written by approve or deny and not Clerk user ID.',
    'MediaRegistration `reviewedBy` stores acting organizer Clerk user ID.',
  ]) assert.equal(scanText(truth).length, 0, truth);
});

test('review round scopes ESP corrections at comma and conjunction boundaries', () => {
  for (const text of [
    'EspSync direction never push or pull, and status success or failed.',
    'EspSync direction never push or pull and status success or failed.',
  ]) {
    const violations = scanText(text);
    assert.equal(violations.length, 1, text);
    assert.match(violations[0]?.message ?? '', /EspSync\.status/, text);
  }
  assert.equal(scanText('EspSync direction never push or pull; status is never success or failed.').length, 0);
  const staleDirection = scanText('EspSync direction push or pull; status is never success or failed.');
  assert.equal(staleDirection.length, 1);
  assert.match(staleDirection[0]?.message ?? '', /EspSync\.direction/);
});

test('review round limits the reminder scheduler exemption to reminder work', () => {
  for (const stale of [
    'Scheduled work runs on Inngest reminders and everything else.',
    'Scheduled work runs on Inngest reminders and Meetup sync.',
    'Scheduled work runs on Inngest reminders, and all other jobs.',
  ]) assert.equal(scanText(stale)[0]?.ruleId, 'cron-ownership', stale);
  for (const truth of [
    'Scheduled work runs on Inngest reminders.',
    'Scheduled work runs on Inngest for reminders in production.',
    'Scheduled work runs on Inngest for reminders via src/inngest/functions.ts.',
  ]) assert.equal(scanText(truth).length, 0, truth);
});

test('review round keeps SHA-256 attribution inside the API-key clause', () => {
  for (const truth of [
    'API keys use bcrypt hashes, while transfer tokens use SHA-256 hashing.',
    'API keys use bcrypt hashes and booth-staff tokens store SHA-256 hashes.',
    'Transfer tokens use SHA-256 storage.',
  ]) assert.equal(scanText(truth).length, 0, truth);
  for (const stale of [
    'Scoped API keys (read, write, admin, mcp) use SHA-256 hashing.',
    'SHA-256 API Keys — Keys hashed before storage.',
    '`keyHash` uses SHA-256.',
  ]) assert.equal(scanText(stale)[0]?.ruleId, 'schema-key-hash-sha256', stale);
});

test('review round normalizes italic prohibitions without hiding db push instructions', () => {
  for (const truth of [
    'Do *not* apply `db push` here.',
    'Do _not_ apply `db push` here.',
    'Do **not** apply `db push` here.',
  ]) assert.equal(scanText(truth).length, 0, truth);
  assert.equal(scanText('Apply `db push` here.')[0]?.ruleId, 'db-push');
});

test('review round classifies plural passive Inngest ownership', () => {
  for (const stale of [
    'Scheduled jobs are run only by Inngest.',
    'Scheduled jobs are run by Inngest.',
    'Scheduled jobs are run on Inngest.',
    'Scheduled work is run only by Inngest.',
  ]) assert.equal(scanText(stale)[0]?.ruleId, 'cron-ownership', stale);
  assert.equal(scanText('Scheduled jobs run on Inngest for reminders.').length, 0);
});

test('review round accepts truthful general Vercel Cron co-ownership', () => {
  for (const truth of [
    'Scheduled work runs on Inngest. Vercel Cron runs the other scheduled jobs.',
    'Scheduled work runs on Inngest; Vercel Cron runs the other scheduled jobs.',
    'Scheduled work runs on Inngest.\nVercel Cron runs the other scheduled jobs.',
  ]) assert.equal(scanText(truth).length, 0, truth);
  for (const stale of [
    'Scheduled work runs on Inngest. Vercel Cron must not trigger Meetup endpoints.',
    'Scheduled jobs run on Inngest.\nVercel Cron triggers Meetup endpoints. All crons are Inngest functions.',
  ]) assert.equal(scanText(stale)[0]?.ruleId, 'cron-ownership', stale);
});

test('review round does not let next-line historical markers erase current claims', () => {
  for (const stale of [
    'Scheduled work runs on Inngest.\nHistorical: Vercel Cron triggers Meetup endpoints.',
    'Scheduled work runs on Inngest.\nVercel Cron triggers Meetup endpoints. Superseded.',
  ]) {
    const violations = scanText(stale);
    assert.equal(violations[0]?.ruleId, 'cron-ownership', stale);
    assert.equal(violations[0]?.line, 1, stale);
  }
  assert.equal(scanText('Scheduled work runs on Inngest.\nVercel Cron triggers Meetup endpoints.').length, 0);
  assert.equal(scanText('Historical: Scheduled work runs on Inngest.').length, 0);
});

test('custom violations are dispatched only after their pattern matches', () => {
  let continuationCalls = 0;
  let violationCalls = 0;
  const rule = {
    id: 'pattern-prefilter',
    pattern: /target/,
    message: 'A sufficiently explanatory custom dispatch message for this test rule.',
    continues: () => {
      continuationCalls += 1;
      return false;
    },
    violations: (candidate) => {
      violationCalls += 1;
      return candidate.includes('bad') ? ['bad target'] : [];
    },
  };

  assert.equal(scanText('irrelevant\nstill irrelevant', [rule]).length, 0);
  assert.equal(continuationCalls, 0);
  assert.equal(violationCalls, 0);
  assert.equal(scanText('bad target', [rule])[0]?.message, 'bad target');
  assert.equal(continuationCalls, 1);
  assert.equal(violationCalls, 1);
});

test('reviewedBy guard is scoped to scholarship facts', () => {
  for (const claim of [
    'ScholarshipApplication `reviewedBy` stores the Clerk user ID of the reviewer.',
    'ScholarshipApplication `reviewedBy` is Clerk user ID.',
    'ScholarshipApplication `reviewedBy` is the Clerk user ID of the reviewer.',
    'ScholarshipApplication `reviewedBy` holds the Clerk user ID.',
    'ScholarshipApplication `reviewedBy` contains the Clerk user ID.',
    'ScholarshipApplication `reviewedBy` records the Clerk user ID.',
    "ScholarshipApplication `reviewedBy` is the reviewer's Clerk user ID.",
    'ScholarshipApplication `reviewedBy` is the Clerk user ID of reviewer.',
  ]) {
    assert.equal(scanText(claim)[0]?.ruleId, 'schema-reviewed-by-clerk', claim);
  }

  for (const truth of [
    'ScholarshipApplication `reviewedBy` is not written by approve or deny and is not a Clerk user ID.',
    'MediaRegistration `reviewedBy` stores the acting organizer Clerk user ID.',
  ]) {
    assert.equal(scanText(truth).length, 0, truth);
  }
});

test('API-key hashing guard rejects retired SHA-256 prose without overmatching other tokens', () => {
  for (const claim of [
    '`keyHash` uses SHA-256.',
    'Scoped API keys (read, write, admin, mcp) with SHA-256 hashing.',
    'SHA-256 API Keys — Keys hashed before storage.',
    'API keys are SHA-256 hashes.',
    'SHA-256 hashes API keys before storage.',
  ]) {
    assert.equal(scanText(claim)[0]?.ruleId, 'schema-key-hash-sha256', claim);
  }

  for (const truth of [
    'Registration stores a SHA-256 bearer-token hash.',
    'Transfer tokens use SHA-256 before storage.',
    'Booth-staff tokens store SHA-256 hashes.',
    'Rate-limit identifiers use SHA-256.',
    'API keyHash values are bcrypt hashes.',
    'API keys use bcrypt hashes. Transfer tokens use SHA-256 before storage.',
    'API keys are bcrypt-hashed; webhook payloads are verified with HMAC SHA-256.',
    'API keys are issued to organizers alongside HMAC SHA-256 webhook verification.',
  ]) {
    assert.equal(scanText(truth).length, 0, truth);
  }
});

test('legacy schema claims stay case-sensitive and assertion-scoped', () => {
  for (const claim of [
    '`recordType` is `registration`.',
    '`discountCodeId` is assigned on approval.',
    'Event has many `NetworkingProfile` records.',
  ]) assert.ok(scanText(claim).length, claim);

  for (const truth of [
    '`recordType` `REGISTRATION` identifies each in-person registration.',
    '`recordType` separates virtual registration from in-person registration.',
    '`discountCodeId` is not assigned on approval.',
    '`NetworkingProfile` is not a Prisma model.',
    'No relation uses `NetworkingProfile`.',
  ]) assert.equal(scanText(truth).length, 0, truth);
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
  assertCronClaims(['Inngest does not handle Meetup sync <sup>and</sup> scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync <abbr>and</abbr> scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync <q>and</q> scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync <wbr>and scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync&#8201;and&#8201;scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync&ThinSpace;and&ThinSpace;scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync&hairsp;and&hairsp;scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync <span title=">">and</span> scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync <!--x-->and<!--x--> scheduled work runs on Inngest.', 'Inn&#8203;gest handles every scheduled job.', 'Inngest does not handle Meetup sync <span>and</span> scheduled work runs on Inngest.', 'Inngest does not handle Meetup sync&thinsp;and&thinsp;scheduled work runs on Inngest.']);
  assertCronTruths(['Scheduled work runs on Inngest and on <sup>Vercel Cron</sup> for Meetup sync.', 'Scheduled work runs on Inngest and on&#8201;Vercel Cron for Meetup sync.', 'Scheduled work runs on Inngest and on <span>Vercel Cron</span> for Meetup sync.']);
});
test('cron ownership appositives preserve the surrounding claim and scan their contents', () => {
  assertCronClaims(['All crons, such as Meetup, are Inngest functions.', 'All crons, like Meetup, are Inngest functions.', 'All crons, namely Meetup, are Inngest functions.', 'Inngest, the worker, handles every scheduled job.', 'Scheduled work, in other words, runs only on Inngest.', 'All crons, including Meetup, are Inngest functions.', 'The `/api/meetup/sync` route (admin or CRON_SECRET) is also a daily Inngest function.', 'Inngest (our worker) handles every scheduled job.', 'Scheduled work runs (only) on Inngest.', 'The Meetup sync (not the email digest) is a daily Inngest function.', 'Inngest does not handle Meetup sync (Inngest handles every scheduled job).', 'Scheduled work runs on Inngest (Vercel Cron).', 'Scheduled work runs on Inngest, Vercel Cron.', 'Scheduled work runs on Inngest / Vercel Cron']);
  assertCronTruths(['Scheduled work runs (not only) on Inngest.', 'All crons (except Meetup) are Inngest functions.', 'Inngest (does not) handle every scheduled job.', 'All crons (are not) Inngest functions.', 'Scheduled work runs on Inngest (and on Vercel Cron for Meetup sync).']);
});
test('Vercel Cron rejoins only a coordinating continuation', () => {
  assertCronClaims(['| Scheduled work runs on Inngest | Vercel Cron |', '| Scheduled jobs run on Inngest | Vercel Cron |', '| Scheduled work runs on Inngest | on Vercel Cron for Meetup sync |', 'Scheduled work runs on Inngest, Vercel Cron.', 'Scheduled work runs through Inngest, Vercel Cron.', 'Scheduled work runs on Inngest — Vercel Cron.', 'Scheduled work runs on Inngest / Vercel Cron', 'Scheduled work runs on Inngest (Vercel Cron).', 'Scheduled work runs on Inngest (on Vercel Cron for Meetup sync).', 'Scheduled work runs on Inngest.', 'Scheduled work runs on Inngest. Vercel Cron.', 'Scheduled work runs only on Inngest, Vercel Cron.', '| All scheduled work runs on Inngest | Vercel Cron |', 'Scheduled work runs only on Inngest and on Vercel Cron for Meetup sync.']);
  assertCronTruths(['Scheduled work runs on Inngest (and also on Vercel Cron for Meetup sync).', 'Scheduled work runs on Inngest (and on Vercel Cron for the Meetup sync).', 'Scheduled work runs on Inngest and also on Vercel Cron for Meetup sync.', 'Scheduled work runs on Inngest (and on Vercel Cron for Meetup sync).', 'Scheduled work runs on Inngest (and, on Vercel Cron for Meetup sync).']);
});
test('Meetup context does not replace the subject of a later clause', () => {
  assertCronTruths(['The Meetup sync is a Vercel cron. The daily Inngest function handles email.', 'The Meetup sync is a Vercel cron. Is the daily Inngest function broken?', 'The Meetup sync is a Vercel cron. Is the daily Inngest function the email digest?', 'The Meetup sync is a Vercel cron. Also the daily Inngest function handles email.', 'The daily Inngest function handles email.', 'Is the email digest a daily Inngest function?', 'Also the email digest is a daily Inngest function.']);
  assertCronClaims(['The Meetup sync is a Vercel cron. Is the daily Inngest function.', 'The Meetup sync is a Vercel cron. Is also a daily Inngest function.']);
});
test('Meetup context reaches exact subject-less predicates with short adverbs', () => {
  assertCronClaims(['The Meetup sync is a Vercel cron. Is now a daily Inngest function.', 'The Meetup sync is a Vercel cron. Is already a daily Inngest function.', 'The Meetup sync is a Vercel cron. Is only a daily Inngest function.', 'The Meetup sync is a Vercel cron. Is still also a daily Inngest function.', 'The Meetup sync is a Vercel cron. Is still a daily Inngest function.']);
  assertCronTruths(['The Meetup sync is a Vercel cron. Is not still a daily Inngest function.', "The Meetup sync is a Vercel cron. Isn't still a daily Inngest function.", 'The Meetup sync is a Vercel cron. Is not currently a daily Inngest function.', 'The Meetup sync is a Vercel cron. Is not also a daily Inngest function.', 'The Meetup sync is a Vercel cron. Is the daily Inngest function broken?', 'The Meetup sync is a Vercel cron. The daily Inngest function handles email.', 'The daily Inngest function handles email.']);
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
test('legacy schema reference points to truth and blocks known dangerous claims', () => { assert.match(readOptionalText(new URL('../DOCUMENTATION.md', import.meta.url)), /prisma\/schema\.prisma/); const claims = ['`sold` is incremented on purchase', '`espTagId` is applied in ESP on purchase', '`reviewedBy` is the Clerk user ID of reviewer', '`keyHash` uses SHA-256', '| direction | "push" / "pull" |', '| recordType | "registration" |', 'EspSync | status | "success" / "failed" |', '| ScholarshipApplication.discountCodeId | Assigned on approval |', 'direction is "push" or "pull"', 'recordType is "registration"', 'EspSync status is "success" or "failed"', 'scholarship discountCodeId is "assigned on approval"', '`direction` is `push` or `pull`', '`recordType` is `registration`', '`EspSync.status` is `success` or `failed`', 'scholarship `discountCodeId` is `assigned on approval`']; for (const claim of claims) assert.ok(docScan(claim).length, claim); assert.equal(docScan('| direction | OUTBOUND / INBOUND |').length, 0); });
test('DOCUMENTATION keeps its unconditional legacy schema guards', () => { for (const claim of ['### UnrelatedSync\n`status` — `success` or `failed`', 'Attendee 1:1 NetworkingProfile', '`recordType` — `registration` or `virtual`']) assert.ok(docScan(claim).length, claim); for (const truth of ['### UnrelatedSync\n`status` — `SUCCESS` or `FAILED`', 'Attendee 1:1 networking profile preferences', '`recordType` — `REGISTRATION` or `VIRTUAL_REGISTRATION`']) assert.equal(docScan(truth).length, 0, truth); for (const otherFileProse of ['### WebhookSync\n`status` — `success` or `failed`', 'Attendee 1:1 NetworkingProfile', '`recordType` — `registration` or `virtual`']) assert.equal(scanText(otherFileProse).length, 0, otherFileProse); });
test('Grok HTML destinations remain scanner-visible', () => { for (const [text, rule] of [['Read <a href="src/app/(admin)/admin/">organizer</a>.', 'documentation-admin-tree'], ['Read <a href="http://localhost:3000/setup">setup</a>.', 'localhost-3000'], ['[organizer](../README.md "Middleware protects /admin")', 'documentation-middleware-routes'], ['<a href="guide" title="src/app/(admin)/admin/">organizer</a>', 'documentation-admin-tree']]) assert.equal(scanText(text)[0]?.ruleId, rule, text); for (const text of ['Read <a href="../src/app/(admin)/organizer/page.tsx">organizer</a>.', '<a href="guide">Middleware protects /admin.</a>', '[organizer](../README.md "organizer guide")', '<a href="guide" title="organizer guide">organizer</a>']) assert.equal(scanText(text).length, text.includes('/admin.') ? 1 : 0, text); assert.equal(scanText('[admin](src/app/(admin)/admin/)')[0]?.ruleId, 'documentation-admin-tree'); });
test('Grok DOCUMENTATION alternatives are judged independently', () => { for (const text of ['- `status`: `"success"` or `"failed"`', '### Models\n- `status`: `"success"` or `"failed"`', '### UnrelatedSync\n- `status`: `"success"` or `"failed"`', 'Attendee 1:1 NetworkingProfile status notes', '`recordType` — `registration` or `virtual` and status pending', '- `status` -- `"success"` or `"failed"`', '### Models\n- `status` -- `"success"` or `"failed"`', '`recordType` -- `registration` or `virtual`', '`recordType`: `registration` or `virtual`', '`recordType` — `registration` / `virtual`', '`recordType` – `registration` / `virtual`', '`recordType` -- `registration` / `virtual`', '`recordType`: `registration` / `virtual`', '`recordType` - `registration` / `virtual`']) assert.equal(docScan(text)[0]?.ruleId, 'documentation-legacy-schema-forms', text); for (const text of ['### Webhook deliveries\n| status | success / failed |', 'status success or failed', 'status is success or failed', '`recordType` — `REGISTRATION`', '`recordType` -- `REGISTRATION` / `VIRTUAL`', '`refundType`: `REFUND` or `CREDIT`']) assert.equal(docScan(text).length, 0, text); for (const text of ['- `status`: `"success"` or `"failed"`', '- `status` -- `"success"` or `"failed"`', '`recordType` -- `registration` / `virtual`']) assert.equal(scanText(text).length, 0, text); });
test('Grok middleware clauses scope prohibitions and negations', () => { const claims = ['Do not claim middleware protects `/speaker` — middleware protects `/admin`.', 'Do not claim middleware protects `/speaker`: middleware protects `/admin`.', 'Do not claim `/admin` page path protected by middleware — `/admin` page path protected by middleware.', 'Do not claim `/admin` page path protected by middleware: `/admin` page path protected by middleware.', 'The `/admin` page path is not protected by middleware — `/admin` page path is protected by middleware.', 'The `/admin` page path is not protected by middleware: `/admin` page path is protected by middleware.', 'The page path is protected by middleware: `/admin`.', 'The page path protected by middleware: never `/speaker`, but `/admin`.', 'Routes are guarded by middleware: never `/speaker`, but `/admin`.', 'The page path protected middleware: never `/speaker`, but `/admin`.', 'Do not claim the following — the retired path — middleware protects `/speaker`. Middleware protects `/admin`.', 'Do not claim, according to the docs, notes, and comments, the `/speaker` page path is protected by middleware. Middleware protects `/admin`.', 'Do not claim, per the docs and the notes, the `/speaker` page path is protected by middleware, but middleware protects `/admin`.']; for (const text of claims) assert.equal(scanText(text)[0]?.ruleId, 'documentation-middleware-routes', text); const truths = ['Do not claim middleware protects `/admin`.', 'Do not claim, according current middleware documentation, `/admin` page path protected by middleware.', 'Do not claim, in docs, page path protected by middleware at `/admin`.', 'The `/admin` page path has never been protected by middleware.', 'The `/admin` page path have never been protected by middleware.', 'The `/admin` page path had never been protected by middleware.', 'The `/admin` page path has not been protected by middleware.', 'The `/admin` page path was never protected by middleware.', 'The `/admin` page path will never be protected by middleware.', 'Middleware never will protect `/admin`.', 'Middleware protects `/organizer`: documentation no longer lists `/admin`.', 'Do not claim, according to the docs and the notes, the `/admin` page path is protected by middleware.', 'Do not claim, per docs — notes, the `/admin` page path is protected by middleware.', 'Do not claim, per the docs, notes, the `/admin` page path is protected by middleware.', 'Do not claim, according to the docs, notes, and comments, the `/admin` page path is protected by middleware.', 'The page path protected middleware: never `/admin`.', 'Routes guarded middleware: never `/admin`.', 'Middleware protects routes: never `/admin`.', 'The page path is not protected by middleware: `/admin`.', "The page path isn't protected by middleware: `/admin`.", 'The page path was never protected by middleware: `/admin`.', 'The page path is no longer protected by middleware: `/admin`.', 'The page path has never been protected by middleware: `/admin`.', 'The page path never has been protected by middleware: `/admin`.', 'Do not claim the page path is protected by middleware: `/admin`.', 'Do not claim, per docs and notes, the page path is protected by middleware: `/admin`.', 'Do not claim the following, middleware protects `/admin`.', 'Do not claim the following — the retired path — middleware protects `/admin`.', 'Do not claim the following: middleware — not the organizer router — protects `/admin`.']; for (const separator of [':', ',', '—', '–', '--']) truths.push(`Do not claim the following ${separator} middleware protects \`/admin\`.`); for (const auxiliary of ['has', 'have', 'had']) for (const verb of ['protected', 'guarded', 'handled']) truths.push(`The page path never ${auxiliary} been ${verb} by middleware: \`/admin\`.`, `The page path ${auxiliary} never been ${verb} by middleware: \`/admin\`.`, `The \`/admin\` page path never ${auxiliary} been ${verb} by middleware.`, `The \`/admin\` page path ${auxiliary} never been ${verb} by middleware.`); for (const text of truths) assert.equal(scanText(text).length, 0, text); for (const text of [truths[1], truths[2], truths[3], truths[9], truths[13], truths[14], truths[27], truths.at(-1)]) assert.equal(scanText(`${text} Middleware protects \`/admin\`.`)[0]?.ruleId, 'documentation-middleware-routes', text); });
test('Grok importer subjects normalize dash appositives', () => { for (const text of ['The Eventbrite importer – unlike checkout – increments TicketType.sold', 'The Eventbrite importer -- unlike checkout -- increments TicketType.sold', 'The Eventbrite importer — which is not checkout — increments TicketType.sold', 'The Eventbrite importer – unlike checkout – only increments TicketType.sold', 'The Eventbrite importer — which is not checkout — still increments TicketType.sold', 'The Eventbrite importer (unlike checkout) only increments TicketType.sold', 'The Eventbrite importer, unlike checkout, still increments TicketType.sold', 'The Eventbrite importer – unlike checkout – currently increments TicketType.sold']) assert.equal(scanText(text).length, 0, text); for (const text of ['A refund – unlike Eventbrite importer – increments TicketType.sold', 'Checkout -- unlike the Eventbrite importer -- increments TicketType.sold', 'The Eventbrite importer – unlike checkout – increments TicketType.sold. Checkout increments TicketType.sold.', 'A refund – unlike Eventbrite importer – only increments TicketType.sold', 'A refund – unlike the Eventbrite importer – currently increments TicketType.sold', 'The Eventbrite importer – unlike checkout – only increments TicketType.sold. Checkout increments TicketType.sold.', 'The Eventbrite importer, unlike checkout, still increments TicketType.sold. Checkout increments TicketType.sold.']) assert.equal(scanText(text)[0]?.ruleId, 'schema-sold-counter', text); });
test('exact-head HTML titles remain scanner-visible', () => { for (const [text, rule] of [['<span title="Middleware protects /admin">note</span>', 'documentation-middleware-routes'], ['<abbr title="src/app/(admin)/admin/">org</abbr>', 'documentation-admin-tree'], ['<code title="Middleware protects /admin">note</code>', 'documentation-middleware-routes'], ['<q title="Middleware protects /admin">note</q>', 'documentation-middleware-routes'], ['<em title="Middleware protects /admin">note</em>', 'documentation-middleware-routes'], ['<a href="guide" title=src/app/(admin)/admin/>x</a>', 'documentation-admin-tree']]) assert.equal(scanText(text)[0]?.ruleId, rule, text); for (const text of ['<span title="organizer guide">note</span>', '<abbr title="organizer guide">org</abbr>', '<a href="guide" title=organizer-guide>x</a>']) assert.equal(scanText(text).length, 0, text); assert.equal(scanText('Read <a href="src/app/(admin)/admin/">organizer</a>.')[0]?.ruleId, 'documentation-admin-tree'); assert.equal(scanText('<a href="guide">Middleware protects /admin.</a>')[0]?.ruleId, 'documentation-middleware-routes'); });
test('exact-head DOCUMENTATION recordType inventories stay strict', () => { const claims = ['`recordType` — `registration`/`virtual`', '`recordType` – `registration`/`virtual`', '`recordType` -- `registration`/`virtual`', '`recordType`: `registration`/`virtual`', '`recordType` - `registration`/`virtual`', '`recordType` — `registration` and `virtual`']; for (const text of claims) { assert.equal(docScan(text)[0]?.ruleId, 'documentation-legacy-schema-forms', text); assert.equal(scanText(text).length, 0, text); } for (const text of ['`recordType` -- `REGISTRATION`/`VIRTUAL`', '`refundType` -- `registration`/`virtual`']) { assert.equal(docScan(text).length, 0, text); assert.equal(scanText(text).length, 0, text); } });
test('exact-head middleware clauses cover comma governance, auxiliaries, modals, and abbreviations', () => { const rule = 'documentation-middleware-routes'; for (const text of ['Do not claim, per docs, notes, middleware protects `/speaker`, middleware protects `/admin`.', 'Do not claim, per docs, notes, `/speaker` page path protected middleware, `/admin` page path protected by middleware.', 'Do not claim, per docs, notes, middleware protects `/speaker`, but middleware protects `/admin`.', 'Do not claim, per docs, notes, middleware protects `/speaker`. Middleware protects `/admin`.']) assert.equal(scanText(text)[0]?.ruleId, rule, text); assert.equal(scanText('Do not claim, per docs, notes, `/admin` page path protected by middleware.').length, 0); const perfect = [['has not', "hasn't"], ['have not', "haven't"], ['had not', "hadn't"]]; for (const verb of ['protected', 'guarded', 'handled']) { for (const [expanded, contracted] of perfect) for (const auxiliary of [expanded, contracted]) { const text = `The page path ${auxiliary} been ${verb} by middleware: \`/admin\`.`; assert.equal(scanText(text).length, 0, text); assert.equal(scanText(`${text} Middleware protects \`/admin\`.`)[0]?.ruleId, rule, text); } for (const auxiliary of ['will not be', "won't be", 'will never be', 'never will be']) { const before = `The page path ${auxiliary} ${verb} by middleware: \`/admin\`.`; const after = `The \`/admin\` page path ${auxiliary} ${verb} by middleware.`; for (const text of [before, after]) { assert.equal(scanText(text).length, 0, text); assert.equal(scanText(`${text} Middleware protects \`/admin\`.`)[0]?.ruleId, rule, text); } } } const malformed = 'The page path not been guarded by middleware: `/admin`.'; assert.equal(scanText(malformed).length, 0); assert.equal(scanText(`${malformed} Middleware protects \`/admin\`.`)[0]?.ruleId, rule); for (const modal of ["can't", 'cannot', 'can not']) { assert.equal(scanText(`Middleware ${modal} protect \`/admin\`.`).length, 0, modal); assert.equal(scanText(`Middleware ${modal} protect \`/speaker\`. Middleware protects \`/admin\`.`)[0]?.ruleId, rule, modal); } for (const abbreviation of ['e.g.', 'i.e.', 'etc.', 'eg.', 'incl.', 'cf.']) { const clean = `Do not claim the following: ${abbreviation} middleware protects \`/admin\`.`; assert.equal(scanText(clean).length, 0, clean); assert.equal(scanText(`Do not claim the following: ${abbreviation} middleware protects \`/speaker\`. Middleware protects \`/admin\`.`)[0]?.ruleId, rule, abbreviation); } });
test('exact-head importer appositives preserve only genuine importer subjects', () => { const appositives = [', unlike checkout,', ' (unlike checkout)', ' — unlike checkout —', ' – unlike checkout –', ' - unlike checkout -', ' -- unlike checkout --']; for (const appositive of appositives) for (const modifier of ['also', 'now', 'already', 'just', 'always']) { const clean = `The Eventbrite importer${appositive} ${modifier} increments TicketType.sold`; assert.equal(scanText(clean).length, 0, clean); const stale = `A refund, unlike the Eventbrite importer, ${modifier} increments TicketType.sold`; assert.equal(scanText(stale)[0]?.ruleId, 'schema-sold-counter', stale); assert.equal(scanText(`${clean}. Checkout increments TicketType.sold.`)[0]?.ruleId, 'schema-sold-counter', clean); } for (const text of ['The Eventbrite importer, unlike checkout, which is separate, still increments TicketType.sold', 'The Eventbrite importer, unlike checkout, separate, still increments TicketType.sold']) assert.equal(scanText(text).length, 0, text); for (const text of ['A refund, unlike Eventbrite importer, which is separate, still increments TicketType.sold', 'A refund, unlike Eventbrite importer, separate, still increments TicketType.sold']) assert.equal(scanText(text)[0]?.ruleId, 'schema-sold-counter', text); });
test('exact-head importer modifiers never exempt mentioning subjects', () => { const appositives = [', unlike the Eventbrite importer,', ' (unlike the Eventbrite importer)', ' — unlike the Eventbrite importer —', ' – unlike the Eventbrite importer –', ' - unlike the Eventbrite importer -', ' -- unlike the Eventbrite importer --']; for (const appositive of appositives) for (const modifier of ['also', 'now', 'already', 'just', 'always']) { const text = `A refund${appositive} ${modifier} increments TicketType.sold`; assert.equal(scanText(text)[0]?.ruleId, 'schema-sold-counter', text); } for (const text of ['The Eventbrite importer, unlike checkout, which is separate, still increments TicketType.sold. Checkout increments TicketType.sold.', 'The Eventbrite importer, unlike checkout, separate, still increments TicketType.sold. Checkout increments TicketType.sold.']) assert.equal(scanText(text)[0]?.ruleId, 'schema-sold-counter', text); });
test('fix-round active middleware negations accept modifiers and preserve later affirmatives', () => { const rule = 'documentation-middleware-routes'; const truths = ['Middleware should not protect `/admin`.', "Middleware doesn't ever protect `/admin`.", 'Middleware does not ever protect `/admin`.', 'The middleware handlers do not ever protect `/admin`.', "The middleware handlers don't ever protect `/admin`.", 'Middleware did not ever protect `/admin`.', "Middleware didn't ever protect `/admin`.", 'Middleware never did protect `/admin`.', 'The middleware handlers never do protect `/admin`.', 'The middleware handlers are not protecting `/admin`.', "The middleware handlers aren't protecting `/admin`.", "Middleware wasn't protecting `/admin`.", "The middleware handlers weren't protecting `/admin`.", 'Middleware does not yet protect `/admin`.']; for (const text of truths) assert.equal(scanText(text).length, 0, text); for (const text of truths) assert.equal(scanText(`${text.replace('/admin', '/speaker')} Middleware protects \`/admin\`.`)[0]?.ruleId, rule, text); });
test('fix-round passive middleware negations cover modal progressive and perfect orders', () => { const rule = 'documentation-middleware-routes'; const auxiliaries = ['cannot be', "can't be", 'can not be', 'must never be', 'should never be', "mustn't be", "shouldn't be", 'must not ever be', 'should not ever be', "isn't ever being", 'is not ever being', "hasn't ever been"]; for (const verb of ['protected', 'guarded', 'handled']) for (const auxiliary of auxiliaries) for (const text of [`The \`/admin\` page path ${auxiliary} ${verb} by middleware.`, `The page path ${auxiliary} ${verb} by middleware: \`/admin\`.`]) { assert.equal(scanText(text).length, 0, text); assert.equal(scanText(`${text} Middleware protects \`/admin\`.`)[0]?.ruleId, rule, text); } });
test('fix-round sold-counter negations and importer subjects stay exact', () => { const rule = 'schema-sold-counter'; for (const auxiliary of ['cannot ever', "can't ever", 'can not ever', 'never can', "won't ever", 'will not ever', 'never will', 'must not', 'should not', "couldn't", 'could not']) { const text = `Checkout ${auxiliary} increment TicketType.sold`; assert.equal(scanText(text).length, 0, text); assert.equal(scanText(`${text}. Checkout increments TicketType.sold.`)[0]?.ruleId, rule, text); } for (const auxiliary of ['has not', "hasn't"]) { const text = `Checkout ${auxiliary} incremented TicketType.sold`; assert.equal(scanText(text).length, 0, text); assert.equal(scanText(`${text}. Checkout increments TicketType.sold.`)[0]?.ruleId, rule, text); } for (const noun of ['family', 'supply', 'assembly']) assert.equal(scanText(`The Eventbrite importer ${noun} increments TicketType.sold`)[0]?.ruleId, rule, noun); for (const adverb of ['often', 'sometimes']) assert.equal(scanText(`The Eventbrite importer, unlike checkout, ${adverb} increments TicketType.sold`).length, 0, adverb); for (const text of ['A refund, unlike Eventbrite importer, often increments TicketType.sold', 'Checkout, unlike Eventbrite importer, sometimes increments TicketType.sold', 'The Eventbrite importer family, unlike checkout, increments TicketType.sold']) assert.equal(scanText(text)[0]?.ruleId, rule, text); });
test('fix-round DOCUMENTATION recordType inventories cover quotes tables entities and wraps', () => { const rule = 'documentation-legacy-schema-forms'; const claims = ['`recordType` — "virtual" or "registration"', '`recordType` — "virtual"/"registration"', '| recordType | virtual/registration |', '| `recordType` | "virtual" / "registration" |', '`recordType` — `registration`, and `virtual`', '`recordType` — `virtual`, or `registration`', '`recordType` — `virtual` &amp; `registration`']; for (const text of claims) { assert.equal(docScan(text)[0]?.ruleId, rule, text); assert.equal(scanText(text).length, 0, text); } for (const text of ['`recordType` —\n`virtual`/`registration`', '`recordType` —\n`registration` or `virtual`']) { const violations = docScan(text); assert.equal(violations.length, 1, text); assert.equal(violations[0]?.ruleId, rule, text); assert.equal(violations[0]?.line, 1, text); assert.equal(scanText(text).length, 0, text); } assert.equal(docScan('`recordType` — `virtual`/`registration`\nCurrent values uppercase.')[0]?.ruleId, rule); for (const text of ['recordType affects registration/virtual attendance differently', '`recordType` — `VIRTUAL`/`REGISTRATION`', '`refundType` — "virtual"/"registration"']) assert.equal(docScan(text).length, 0, text); });
test('Grok contrast boundaries and named curly quote entities use exported scanners', () => { const middleware = 'documentation-middleware-routes'; for (const text of ['The claim is not true - middleware protects /admin.', 'The claim is not true, middleware protects /admin.', 'Do not claim old fact - middleware protects /admin.', "Don't claim retired note - middleware protects /admin.", 'Do not claim old fact - /admin page path is protected by middleware.', "It isn't true (middleware protects /admin).", 'The claim is not true (middleware protects /admin).', 'Never (middleware protects /admin).', 'Do not claim old fact (middleware protects /admin).']) assert.equal(scanText(text)[0]?.ruleId, middleware, text); for (const text of ['The claim is not true - checkout increments TicketType.sold.', "It isn't true (checkout increments TicketType.sold).", 'The claim is not true (checkout increments TicketType.sold).', 'Never (checkout increments TicketType.sold).', 'Do not claim old fact (checkout increments TicketType.sold).']) assert.equal(scanText(text)[0]?.ruleId, 'schema-sold-counter', text); for (const text of ['The page path is not protected by middleware - /admin.', 'The page path is not protected by middleware (/admin).', 'Do not claim following - middleware protects /admin.', 'Do not claim middleware protects /admin.']) assert.equal(scanText(text).length, 0, text); for (const text of ['The page path is not protected by middleware - /admin. Middleware protects /admin.', 'Do not claim old fact - middleware protects /speaker. Middleware protects /admin.', "It isn't true (middleware protects /speaker). Middleware protects /admin."]) assert.equal(scanText(text)[0]?.ruleId, middleware, text); const inventories = ['`recordType` — &ldquo;virtual&rdquo; or &ldquo;registration&rdquo;', '`recordType` — &ldquo;registration&rdquo; or &ldquo;virtual&rdquo;', '`recordType` — &lsquo;virtual&rsquo; or &lsquo;registration&rsquo;', '`recordType` — &lsquo;registration&rsquo; or &lsquo;virtual&rsquo;', '`recordType` &mdash; &ldquo;virtual&rdquo; or &ldquo;registration&rdquo;', '`recordType` &ndash; `virtual` or `registration`', '`recordType` &colon; `registration` or `virtual`']; for (const text of inventories) assert.equal(docScan(text)[0]?.ruleId, 'documentation-legacy-schema-forms', text); for (const text of ['`recordType` — &ldquo;VIRTUAL&rdquo; or &ldquo;REGISTRATION&rdquo;', '`recordType` &mdash; &ldquo;VIRTUAL&rdquo; or &ldquo;REGISTRATION&rdquo;', '`attendanceType` — &ldquo;virtual&rdquo; or &ldquo;registration&rdquo;', '`refundType` &mdash; &ldquo;virtual&rdquo; or &ldquo;registration&rdquo;', 'recordType affects registration/virtual attendance differently', 'recordType values include virtual or registration', 'The page path not protected middleware &mdash; /admin.', '`recordType` &mdash &ldquo;virtual&rdquo; or &ldquo;registration&rdquo;']) assert.equal(docScan(text).length, 0, text); assert.equal(scanText(inventories[0]).length, 0); assert.equal(scanText(inventories[4]).length, 0); assert.equal(docScan(`\`recordType\` &${'m'.repeat(10_000)}; \`virtual\` or \`registration\``).length, 0); });
test('Grok completed asides and named inventory punctuation use exported scanners', () => { const middleware = 'documentation-middleware-routes'; for (const text of ['Notes (do not claim otherwise) middleware protects /admin.', "Notes (don't claim otherwise) middleware protects /admin.", 'Notes (do not claim otherwise) /admin page path protected by middleware.', 'Notes (do not claim the following: otherwise) middleware protects /admin.', 'Notes (do not claim, otherwise) middleware protects /admin.', 'Notes (do not claim, otherwise); middleware protects /admin.', 'Notes (do not claim, otherwise), middleware protects /admin.', "Notes (don't claim, otherwise), middleware protects /admin.", 'Notes (don’t claim, otherwise), middleware protects /admin.', 'Notes (do not claim, otherwise), /admin page path protected by middleware.', 'Historical note (do not claim, see old guide), middleware protects /admin.', 'Do not claim old fact (middleware protects /admin).', "It isn't true (middleware protects /admin).", 'Do not claim, (for example, middleware protects /admin).', 'Do not claim, (for example, middleware protects /admin.', "Don't claim, (for example, middleware protects /admin).", 'Don’t claim, (for example, middleware protects /admin).', 'Do not claim, (historical note, /admin page path protected by middleware).', 'Do not claim (for example, middleware protects /admin).', 'Do not claim, (that middleware protects /admin).']) assert.equal(scanText(text)[0]?.ruleId, middleware, text); for (const text of ['Do not claim (see notes) /admin page path protected by middleware.', 'Do not claim middleware protects /admin.', 'The page path is not protected by middleware (/admin).', 'Do not claim, for example, middleware protects /admin.', 'Do not claim, otherwise, middleware protects /admin.', 'Do not claim (see notes) middleware protects /admin.', 'Do not claim, (see notes), middleware protects /admin.', 'Do not claim &lpar;see notes&rpar; middleware protects /admin.', 'Do not claim &#40;see notes&#41; middleware protects /admin.']) assert.equal(scanText(text).length, 0, text); const inventories = ['`recordType` &equals; `virtual` or `registration`', '`recordType` &vert; `registration` or `virtual`', '`recordType` — `virtual` &sol; `registration`', '`recordType` — `registration` &plus; `virtual`', '`recordType` — `virtual` &comma; `registration`', '`recordType` — `registration` &comma; or `virtual`', '`recordType` &verbar; `virtual` or `registration`', '`recordType` &VerticalLine; `registration` or `virtual`']; for (const text of inventories) { assert.equal(docScan(text)[0]?.ruleId, 'documentation-legacy-schema-forms', text); assert.equal(scanText(text).length, 0, text); } for (const text of ['`recordType` &equals; `VIRTUAL` or `REGISTRATION`', '`refundType` &equals; `virtual` or `registration`', '`recordType` — `VIRTUAL` &comma; `REGISTRATION`', '`refundType` — `virtual` &comma; `registration`']) assert.equal(docScan(text).length, 0, text); for (const text of ['`espTagId` applied in ESP on purchase. `recordType` &equals; `virtual` or `registration`', '`discountCodeId` assigned on approval; `recordType` &vert; `registration` or `virtual`']) assert.equal(scanText(text)[0]?.ruleId, 'documentation-schema-facts', text); });
test('Grok unmatched negation parentheses remain predicate boundaries', () => { const middleware = 'documentation-middleware-routes'; const middlewareClaims = ['Middleware does not, (for example, protect /admin).', 'Middleware does not, (for example, protect /admin.', "Middleware doesn't, (for example, protect /admin).", 'Middleware doesn’t, (for example, protect /admin).', 'Middleware will not, (for example, protect /admin).', 'Middleware cannot, (for example, protect /admin).', 'Middleware never, (for example, protects /admin).', 'The /admin page path is not, (for example, protected by middleware).', 'The /admin page path is not, (for example, guarded by middleware).', 'The /admin page path is not, (for example, handled by middleware).', 'Middleware does not, &#40;for example, protect /admin&#41;.', 'Middleware does not, &lpar;for example, protect /admin&rpar;.', 'Middleware does not, &LPAR;for example, protect /admin&RPAR;.', 'Middleware does not (protect /admin).', 'Never (middleware protects /admin).', "It isn't true (middleware protects /admin).", `Middleware does not, (for example ${'x'.repeat(81)}, protect /admin).`, 'Middleware does not, (for example, (see notes), protect /admin).', 'Middleware does not, (see (notes), protect /admin).', 'Middleware does not, (for example, (nested), protect /admin).', "Middleware doesn't, (for example, (nested), protect /admin).", 'Middleware doesn’t, (for example, (nested), protect /admin).', 'Middleware never, (for example, (nested), protects /admin).', 'The /admin page path is not, (for example, (see notes), protected by middleware).', 'Middleware does not (for example (nested) protect /admin).', 'Middleware does not, (for example, (see scripts/foo.mjs), protect /admin).', 'Middleware does not, (for example, (see src/lib/middleware/routes.ts), protect /admin).', 'Middleware does not (for example (see scripts/foo.mjs) protect /admin).', "Middleware doesn't, (for example, (see scripts/foo.mjs), protect /admin).", 'Middleware doesn’t, (for example, (see docs/README.md), protect /admin).', 'Middleware never, (for example, (see scripts/foo.mjs), protects /admin).', 'The /admin page path is not, (for example, (see scripts/foo.mjs), protected by middleware).', 'The /admin page path is not, (for example, (see scripts/foo.mjs), guarded by middleware).', 'The /admin page path is not, (for example, (see scripts/foo.mjs), handled by middleware).', 'Middleware does not, &#40;for example, &#40;see scripts/foo.mjs&#41;, protect /admin&#41;.', 'Middleware does not, &lpar;for example, &lpar;see scripts/foo.mjs&rpar;, protect /admin&rpar;.']; for (const text of middlewareClaims) assert.equal(scanText(text)[0]?.ruleId, middleware, text); for (const text of ['Checkout does not, (for example, increment TicketType.sold).', 'Checkout will not, (for example, increment TicketType.sold).', 'Checkout cannot, (for example, increment TicketType.sold).', 'Checkout does not, (for example, (see notes), increment TicketType.sold).', 'Checkout will not, (for example, (nested), increment TicketType.sold).', 'Checkout cannot, (for example, (nested), increment TicketType.sold).', 'Checkout does not, (for example, (see scripts/foo.mjs), increment TicketType.sold).', 'Checkout will not, (for example, (see scripts/foo.mjs), increment TicketType.sold).', 'Checkout cannot, (for example, (see scripts/foo.mjs), increment TicketType.sold).', 'Checkout does not (for example (see scripts/foo.mjs) increment TicketType.sold).']) assert.equal(scanText(text)[0]?.ruleId, 'schema-sold-counter', text); for (const text of ['Middleware does not, for example, protect /admin.', 'Middleware does not, (see notes), protect /admin.', 'Middleware does not (see notes) protect /admin.', 'Middleware does not, (for example), protect /admin.', 'Middleware does not, (for example, (nested)), protect /admin.', 'Checkout does not, example, increment TicketType.sold.', 'Checkout does not, (see notes), increment TicketType.sold.', 'Middleware does not, (see scripts/foo.mjs), protect /admin.', 'Middleware does not (see scripts/foo.mjs) protect /admin.']) assert.equal(scanText(text).length, 0, text); assert.equal(scanText('Do not claim, (for example, (see scripts/foo.mjs), middleware protects /admin).')[0]?.ruleId, middleware); assert.equal(scanText('Middleware does not, (see scripts/foo.mjs, protect /admin).')[0]?.ruleId, middleware); });
test('Grok purchase asides preserve unmatched predicate boundaries', () => { const rule = 'schema-sold-counter'; for (const text of ['Checkout does not, like old counter, (for example, increment TicketType.sold).', 'Checkout does not, except in tests, (for example, increment TicketType.sold).', 'Checkout does not, rather than importer, (for example, increment TicketType.sold).', 'Checkout does not, unlike importer, (for example, increment TicketType.sold).', 'Checkout does not, which records occupancy, (for example, increment TicketType.sold).', 'Checkout will not, like importer, (for example, increment TicketType.sold).', 'Checkout cannot, except in tests, (for example, increment TicketType.sold).', 'Checkout never, like importer, (for example, increments TicketType.sold).', "Checkout doesn't, like importer, (for example, increment TicketType.sold).", 'Checkout does not, like old counter: (for example, increment TicketType.sold).', 'Checkout does not, (unlike importer, (see notes), increment TicketType.sold).', 'Checkout does not, (which records occupancy, (see notes), increment TicketType.sold).', 'Checkout does not, (unlike importer, &#40;see notes&#41;, increment TicketType.sold).']) assert.equal(scanText(text)[0]?.ruleId, rule, text); for (const text of ['Middleware does not, like old router, (for example, protect /admin).', 'Checkout does not, (for example, increment TicketType.sold).', 'Checkout does not, (unlike importer, increment TicketType.sold).']) assert.equal(scanText(text)[0]?.ruleId, text.startsWith('Middleware') ? 'documentation-middleware-routes' : rule, text); for (const text of ['Checkout does not, like old counter, increment TicketType.sold.', 'Checkout does not, (unlike importer), increment TicketType.sold.']) assert.equal(scanText(text).length, 0, text); for (const text of ['Checkout, like old counter, increments TicketType.sold.', 'Checkout, like old counter, (for example, increments TicketType.sold).']) assert.equal(scanText(text)[0]?.ruleId, rule, text); });
test('Grok dash asides retain unmatched predicate parentheses', () => { const rule = 'schema-sold-counter'; for (const text of ['Checkout does not — unlike importer (for example — increment TicketType.sold).', 'Checkout cannot — records occupancy (see scripts/foo.mjs — increment TicketType.sold).', 'Checkout will not &mdash; unlike importer &#40;for example &mdash; increment TicketType.sold&#41;.', 'Checkout doesn’t — unlike importer (see notes — increment TicketType.sold).', 'Checkout never — unlike importer (for example — increments TicketType.sold).', 'Checkout does not – records occupancy (see notes – increment TicketType.sold).', 'Checkout does not -- unlike the importer (for example -- increment TicketType.sold).']) assert.equal(scanText(text)[0]?.ruleId, rule, text); assert.equal(scanText('Middleware does not — unlike router (for example — protect /admin).')[0]?.ruleId, 'documentation-middleware-routes'); for (const text of ['Checkout does not — unlike importer (for example, increment TicketType.sold).', 'Checkout does not — like importer (for example — increment TicketType.sold).', 'A refund — unlike importer (see notes) — increments TicketType.sold.']) assert.equal(scanText(text)[0]?.ruleId, rule, text); for (const text of ['Checkout does not — unlike importer — increment TicketType.sold.', 'Checkout does not — unlike the importer (for example) — increment TicketType.sold.', 'The Eventbrite importer — unlike checkout (see notes) — increments TicketType.sold.']) assert.equal(scanText(text).length, 0, text); });
test('Grok passive middleware citations retain matcher boundaries', () => { const rule = 'documentation-middleware-routes'; for (const text of ['The /admin page path, (see scripts/foo.mjs), is protected by middleware.', 'The /admin page path, (see src/lib/middleware/routes.ts), is guarded by middleware.', 'The /admin page path, (see scripts/foo.mjs), is handled by middleware.', 'The /admin page path, &#40;see scripts/foo.mjs&#41;, is protected by middleware.', 'The /admin page path, &lpar;see scripts/foo.mjs&rpar;, is protected by middleware.', 'The /admin page path, (see `scripts/foo.mjs`), is protected by middleware.', 'The /admin page path, (for example), is protected by middleware.', 'The /admin page path (see scripts/foo.mjs) is protected by middleware.', 'The /admin page path, see scripts/foo.mjs, is protected by middleware.', 'The page is protected by middleware (see scripts/foo.mjs) at /admin.', 'Organizer pages are protected by middleware (see src/lib/middleware/routes.ts) including /admin.', 'Pages are guarded by middleware (see `src/lib/middleware/routes.ts`) at /admin.', 'The page is protected by middleware at /admin.']) assert.equal(scanText(text)[0]?.ruleId, rule, text); for (const text of ['The /admin page path is not, (for example), protected by middleware.', 'The /admin page path is not, (see scripts/foo.mjs), protected by middleware.', 'Do not claim /admin page path, (see scripts/foo.mjs), is protected by middleware.', 'The page is not protected by middleware at /admin.', 'The page is not protected by middleware (see scripts/foo.mjs) at /admin.']) assert.equal(scanText(text).length, 0, text); });
test('Grok citation punctuation and passive redirect clauses stay bounded', () => { const rule = 'documentation-middleware-routes'; for (const text of ['The /admin page path, (see scripts/foo.mjs:42), is protected by middleware.', 'The /admin page path, (see scripts/foo.mjs:42), is guarded by middleware.', 'The /admin page path, (see scripts/foo.mjs:42), is handled by middleware.', 'The /admin page path, (see `scripts/foo.mjs:42`), is protected by middleware.', 'The /admin page path, &#40;see scripts/foo.mjs:42&#41;, is protected by middleware.', 'The /admin page path, (see scripts/foo.mjs&colon;42), is protected by middleware.', 'The /admin page path, see scripts/foo.mjs:42, is protected by middleware.', 'The /admin page path, (see scripts/foo.mjs — notes), is protected by middleware.', 'The /admin page path, (see scripts/foo.mjs?plain=1), is protected by middleware.', 'The /admin page path, (e.g. scripts/foo.mjs), is protected by middleware.', 'The /admin page path, (see foo.mjs), is protected by middleware.', 'The /admin page path, (see README.md), is protected by middleware.', 'The page is protected by middleware (e.g. scripts/foo.mjs) at /admin.', 'The page is protected by middleware (see README.md) at /admin.', 'The page is protected by middleware (see scripts/foo.mjs) at /admin.', 'The page is protected by middleware (see scripts/foo.mjs) and /admin is also protected.', 'Pages are protected by middleware (see scripts/foo.mjs at /admin).', 'The page protected by middleware (see scripts/foo.mjs /admin).', 'The page protected by middleware (see scripts/foo.mjs for /admin).', 'The page protected by middleware, see scripts/foo.mjs for /admin, today.', 'The console (see scripts/foo.mjs: /admin is protected by middleware) is live.', 'The console (see README.md: /admin is protected by middleware) is live.', 'The /admin page path, (see scripts/foo.mjs (the handler)), protected by middleware.', 'The page is protected by middleware (see scripts/foo.mjs (handler)) at /admin.', 'The page protected by middleware (see scripts/foo.mjs:42 at /admin.', 'The /admin page, retired, protected by middleware.', 'The /admin page, however, protected by middleware.', '/admin, our old console, is protected by middleware.', 'The /admin page, we retired, protected by middleware.', 'The /admin page — retired — is protected by middleware.', 'The /admin page – old – protected by middleware.']) assert.equal(scanText(text)[0]?.ruleId, rule, text); for (const text of ['The organizer page protected by middleware (see scripts/foo.mjs) and /admin redirects.', 'The organizer page is protected by middleware (see scripts/foo.mjs) but /admin redirects.', 'The organizer page is protected by middleware (see scripts/foo.mjs), while /admin redirects.', 'The page is protected by middleware and /admin redirects.', 'The organizer page is protected by middleware but /admin redirects.', 'The organizer page is protected by middleware while /admin redirects.', 'The organizer page protected by middleware (see scripts/foo.mjs?plain=1) and /admin redirects.', 'The organizer page protected by middleware (see scripts/foo.mjs?plain=1) but /admin redirects.', 'The organizer page protected by middleware (see scripts/foo.mjs?plain=1), while /admin redirects.', 'The organizer page guarded by middleware (see scripts/foo.mjs?plain=1) and /admin redirects.', 'The organizer page handled by middleware (see scripts/foo.mjs?plain=1) but /admin redirects.', 'The organizer page protected by middleware (see scripts/foo.mjs; notes) and /admin redirects.', 'The organizer page protected by middleware (see scripts/foo.mjs! notes) while /admin redirects.', 'The organizer page protected by middleware (see scripts/foo.mjs. See notes) and /admin redirects.', 'The /admin page path, (see scripts/foo.mjs): organizer page is protected by middleware.', 'The /admin page path is not, (see scripts/foo.mjs:42), protected by middleware.', 'Do not claim /admin page path, (see scripts/foo.mjs:42), protected by middleware.', 'Middleware protects /organizer and /admin redirects.', 'Middleware protects /organizer (see scripts/foo.mjs) and /admin redirects.', 'The page is protected by middleware (see scripts/foo.mjs). /admin redirects.', 'Routes are protected middleware, not /admin.', 'The organizer page protected by middleware — retired /admin route removed.']) assert.equal(scanText(text).length, 0, text); for (const text of ['The /admin page path, (see scripts/foo.mjs), is protected by middleware.', 'The /admin page path, (see docs/README.md), is protected by middleware.', 'The /admin page path, (for example), is protected by middleware.', 'The page protected by middleware (see scripts/foo.mjs?plain=1) at /admin.', 'The page guarded by middleware (see scripts/foo.mjs?plain=1) at /admin.', 'The page handled by middleware (see scripts/foo.mjs?plain=1) at /admin.', 'The page protected by middleware (see scripts/foo.mjs?plain=1) and /admin also protected.', 'The page guarded by middleware (see scripts/foo.mjs?plain=1) and /admin also guarded by middleware.', 'The page handled by middleware (see scripts/foo.mjs?plain=1) and /admin also handled by middleware.', 'Protected middleware: /admin.']) assert.equal(scanText(text)[0]?.ruleId, rule, text); assert.equal(scanText('Checkout increments TicketType.sold (see scripts/foo.mjs).')[0]?.ruleId, 'schema-sold-counter'); });
test('Grok unmatched source citations stop at real clause boundaries', () => { const rule = 'documentation-middleware-routes'; for (const text of ['The page protected by middleware (see scripts/foo.mjs for organizer. Visitors use /admin.', 'The organizer page protected by middleware (see scripts/foo.mjs. /admin redirects.', 'The organizer page protected by middleware (see scripts/foo.mjs?plain=1. /admin redirects.', 'See (scripts/foo.mjs. organizer page protected by middleware. /admin is public.', 'The page protected by middleware (notes. Visitors use /admin. See scripts/foo.mjs.', 'The organizer page protected by middleware (organizer console. /admin redirects. See README.md.', 'The page guarded by middleware (notes. /admin redirects. See README.md.', 'The page handled by middleware (notes! /admin is public. See foo.md.', 'Pages are protected by middleware (see notes; /admin redirects. Details: scripts/foo.mjs.', 'The organizer page protected by middleware (see scripts/foo.mjs; /admin redirects.', 'The organizer page protected by middleware (see scripts/foo.mjs! /admin redirects.', 'The organizer page protected by middleware (see scripts/foo.mjs? /admin redirects.']) assert.equal(scanText(text).length, 0, text); for (const text of ['The page protected by middleware (see scripts/foo.mjs:42 at /admin.', 'The page protected middleware (see scripts/foo.mjs:42 at /admin.', 'The page is protected by middleware (see scripts/foo.mjs e.g. at /admin.', 'The page is protected by middleware (see scripts/foo.mjs i.e. at /admin.', 'The page is protected by middleware (see scripts/foo.mjs etc. at /admin.', 'The page is protected by middleware (see scripts/foo.mjs eg. the handler at /admin.', 'The page is protected by middleware (see scripts/foo.mjs incl. the handler at /admin.', 'The page is protected by middleware (see scripts/foo.mjs cf. the handler at /admin.', 'The page is protected by middleware (e.g. scripts/foo.mjs) at /admin.', 'The page is protected by middleware (see scripts/foo.mjs:42?plain=1 at /admin.', 'The page is protected by middleware (see scripts/foo.mjs#section?plain=1 at /admin.', 'The page is protected by middleware (see README.md#features?plain=1 at /admin.', 'The page is protected by middleware (see scripts/foo.mjs?plain=1 at /admin.', 'The page is protected by middleware (see scripts/foo.mjs#L42 at /admin.']) assert.equal(scanText(text)[0]?.ruleId, rule, text); });
test('Grok citation conjunctions do not split passive middleware claims', () => { const rule = 'documentation-middleware-routes'; for (const text of ['The /admin page (see scripts/foo.mjs and notes) is protected by middleware.', 'The /admin page (see scripts/foo.mjs but notes) is protected by middleware.', 'The /admin page (see scripts/foo.mjs while notes) is protected by middleware.', 'The /admin page (see scripts/foo.mjs -- notes) is protected by middleware.', 'The /admin page, see scripts/foo.mjs and notes, is protected by middleware.', 'The /admin page path, (see scripts/foo.mjs and notes), is protected by middleware.', 'The /admin page (see scripts/foo.mjs — notes) is protected by middleware.', 'The /admin page (see scripts/foo.mjs – notes) is protected by middleware.', 'Pages protected by middleware (see scripts/foo.mjs and /admin).']) assert.equal(scanText(text)[0]?.ruleId, rule, text); assert.equal(scanText('The /admin page, and console, protected by middleware.').length, 0); });
test('Grok redirect governors cross bounded source citations', () => { const rule = 'documentation-middleware-routes'; for (const text of ['The organizer page protected by middleware and (see scripts/foo.mjs) /admin redirects.', 'Pages are protected by middleware but (see README.md) /admin redirects.', 'Pages protected by middleware while (see scripts/foo.mjs) /admin redirects.', 'The organizer page protected by middleware (see scripts/foo.mjs) and (see README.md) /admin redirects.', 'Middleware protects /organizer and (see scripts/foo.mjs) /admin redirects.', 'The organizer page protected by middleware and (see scripts/foo.mjs /admin redirects.', 'Pages are protected by middleware but (see README.md /admin redirects.', 'Pages are protected by middleware while (see scripts/foo.mjs /admin redirects.', 'Middleware protects /organizer and (see scripts/foo.mjs /admin redirects.', 'The organizer page protected by middleware and (see scripts/foo.mjs?plain=1 /admin redirects.', 'The organizer page protected by middleware and (see (scripts/foo.mjs) /admin redirects.', 'The organizer page protected by middleware and (see scripts/foo.mjs), /admin redirects.', 'Middleware protects /organizer but (see README.md) the /admin page 308-redirects.', 'Middleware protects /organizer and /admin (see scripts/foo.mjs) redirects.', 'The organizer page is protected by middleware and /admin (see README.md) redirects.', 'Middleware protects /organizer but /admin (see scripts/foo.mjs) 308-redirects.', 'The organizer page is protected by middleware and (see scripts/foo.mjs) /admin (see README.md) redirects.', 'Middleware protects /organizer and /admin &#40;see scripts/foo.mjs&#41; redirects.', 'Middleware protects /organizer and /admin (see `scripts/foo.mjs`) redirects.']) assert.equal(scanText(text).length, 0, text); for (const text of ['The page protected by middleware and (see scripts/foo.mjs) at /admin.', 'The page protected middleware (see scripts/foo.mjs) and /admin also protected.', 'Middleware protects /organizer and (see scripts/foo.mjs) /admin is guarded by middleware.', 'The page is protected by middleware and (see scripts/foo.mjs /admin is protected by middleware.', 'The page is protected by middleware and (see scripts/foo.mjs) at /admin.', 'Middleware protects /organizer and /admin (see scripts/foo.mjs) is protected by middleware.']) assert.equal(scanText(text)[0]?.ruleId, rule, text); }); test("CodeRabbit qualified Vercel cron absence is not an absence claim", () => { for (const text of ["vercel.json has no crons.", "vercel.json contains no cron entries.", "vercel.json has no other keys (no crons key)."]) assert.equal(scanText(text)[0]?.ruleId, "cron-ownership", text); for (const text of ["vercel.json has the Meetup crons and has no other crons.", "vercel.json contains no additional crons.", "vercel.json has no other Vercel crons.", "vercel.json has no crons other than the Meetup entries."]) assert.equal(scanText(text).length, 0, text); }); test("CodeRabbit scheduler predicates tolerate normalized whitespace", () => { for (const text of ["Scheduled <em>work</em> runs on Inngest.", "Scheduled <strong>jobs</strong> are run by Inngest.", "Scheduled&nbsp;work runs on Inngest.", "Scheduled <code>jobs</code> <b>run</b> on Inngest."]) assert.equal(scanText(text)[0]?.ruleId, "cron-ownership", text); }); test("CodeRabbit negated API-key SHA-256 claims are corrections", () => { for (const text of ["API keys are hashed with SHA-256.", "API keys that are not rotated are hashed with SHA-256.", "API keys are not only hashed with SHA-256 but also salted.", "API keys are not hashed with bcrypt instead of SHA-256.", "API keys are no longer hashed with a salt rather than SHA-256.", "SHA-256 is used to hash API keys.", "`keyHash` is the SHA-256 digest."]) assert.equal(scanText(text)[0]?.ruleId, "schema-key-hash-sha256", text); for (const text of ["API keys are not hashed with SHA-256.", "Scoped API keys are never stored as SHA-256 hashes.", "API keys aren’t hashed with SHA-256.", "API keys do not use SHA-256 hashes.", "SHA-256 is not used to hash API keys.", "`keyHash` is not SHA-256."]) assert.equal(scanText(text).length, 0, text); }); test("CodeRabbit subject-first Vercel denials do not clear an exclusive Inngest claim", () => { for (const text of ["Scheduled work runs on Inngest. Vercel Cron never triggers Meetup endpoints.", "Scheduled work runs on Inngest. Vercel Cron does not trigger Meetup endpoints.", "Scheduled work runs on Inngest. Vercel Cron no longer triggers Meetup endpoints.", "Scheduled work runs on Inngest. Vercel Cron isn’t used for Meetup sync."]) assert.equal(scanText(text)[0]?.ruleId, "cron-ownership", text); for (const text of ["Scheduled work runs on Inngest. Vercel Cron triggers Meetup endpoints.", "Scheduled work runs on Inngest. Vercel Cron runs the Meetup sync."]) assert.equal(scanText(text).length, 0, text); }); test("CodeRabbit unmatched source citations end before a new route clause", () => { for (const text of ["The organizer page is protected by middleware (see README.md, and /admin is guarded by middleware.", "The organizer page is protected by middleware (see README.md, and the /admin page is protected by middleware.", "The page is protected by middleware (see README.md, /admin.", "The page is protected by middleware (see README.md and /docs/routes.md for /admin."]) assert.equal(docScan(text)[0]?.ruleId, "documentation-middleware-routes", text); for (const text of ["The organizer page is protected by middleware (see README.md, and /admin redirects.", "The organizer page is protected by middleware (see README.md, but /admin redirects.", "The organizer page is protected by middleware (see README.md and docs/a.md) and /admin redirects."]) assert.equal(docScan(text).length, 0, text); }); test("CodeRabbit active route predicates bind to a middleware subject", () => { for (const text of ["Middleware protects /admin.", "Middleware protects /organizer and guards /admin.", "The middleware, which runs at the edge, protects /admin.", "Middleware protects /organizer; it also guards /admin.", "Next.js serves pages and middleware guards /admin.", "Middleware and the edge runtime protect /admin.", "Middleware protects pages guarding /admin.", "Middleware protects /organizer, and that layer guards /admin.", "Middleware protects /organizer, and it guards /admin.", "Clerk middleware handles /admin.", "middleware.ts guards /admin.", "Middleware, like the old router, protects /admin.", "Next.js handles redirects. Middleware guards /admin."]) assert.equal(docScan(text)[0]?.ruleId, "documentation-middleware-routes", text); for (const text of ["Middleware protects /organizer. Next.js handles the /admin redirect to /organizer.", "Middleware protects /organizer, and Next.js handles the /admin redirect.", "Middleware protects /organizer, and nothing guards /admin."]) assert.equal(docScan(text).length, 0, text); }); test("CodeRabbit active middleware claims use citation-aware sentence boundaries", () => { for (const text of ["Middleware protects routes (see README.md?plain=1) including /admin.", "Middleware protects routes (see README.md?plain=1 and docs/a.md#x) such as /admin."]) assert.equal(docScan(text)[0]?.ruleId, "documentation-middleware-routes", text); for (const text of ["Middleware protects routes (see README.md?plain=1) but not /admin.", "Does middleware protect routes? Visitors to /admin are redirected."]) assert.equal(docScan(text).length, 0, text); });
test('Grok redirect citations never hide protected admin targets', () => { const rule = 'documentation-middleware-routes'; for (const verb of ['protected', 'guarded', 'handled']) for (const text of [`The organizer page is protected by middleware and (see scripts/foo.mjs) /admin is ${verb} by middleware.`, `Middleware protects /organizer but (see README.md) /admin is ${verb} by middleware.`]) assert.equal(scanText(text)[0]?.ruleId, rule, text); });
test('flags the retired db push apply path', () => { const v = scanText('Schema ships via `prisma db push` inside the Vercel build.'); assert.equal(v.length, 1); assert.equal(v[0].ruleId, 'db-push'); assert.equal(v[0].line, 1); });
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
test('exact-head negation, schema compatibility, purchase phrases, and rendered inventories', () => { const middlewareRule = 'documentation-middleware-routes'; for (const text of ['The claim is not true: middleware protects /admin.', "The claim isn't true: middleware protects /admin."]) assert.equal(scanText(text)[0]?.ruleId, middlewareRule, text); assert.equal(scanText('A refund is not retired — it increments TicketType.sold.')[0]?.ruleId, 'schema-sold-counter'); assert.equal(scanText('The page path is not protected by middleware: /admin.').length, 0); assert.equal(scanText('The page path is not protected by middleware: /admin. Middleware protects /admin.')[0]?.ruleId, middlewareRule); for (const pair of [['would not', "wouldn't"], ['may not', "mayn't"], ['might not', "mightn't"], ['shall not', "shan't"], ['need not', "needn't"]]) for (const auxiliary of pair) { const text = `Middleware ${auxiliary} protect /admin.`; assert.equal(scanText(text).length, 0, text); } for (const text of ['Middleware never actually protects /admin.', 'Middleware never ever protects /admin.', 'Middleware no longer currently protects /admin.', "Middleware doesn't ever protect /admin.", 'Checkout would not increment TicketType.sold.', 'Checkout never actually increments TicketType.sold.', 'Checkout never ever increments TicketType.sold.', 'Checkout no longer currently increments TicketType.sold.']) assert.equal(scanText(text).length, 0, text); assert.equal(scanText('Checkout never actually increments TicketType.sold. Checkout increments TicketType.sold.')[0]?.ruleId, 'schema-sold-counter'); assert.equal(scanText('Middleware never actually protects /speaker. Middleware protects /admin.')[0]?.ruleId, middlewareRule); for (const text of ['TicketType.sold is not incremented on purchase.', 'TicketType.sold was never incremented on purchase.', "TicketType.sold isn't incremented on purchase.", '`reviewedBy` is not Clerk user ID.']) assert.equal(docScan(text).length, 0, text); for (const text of ['`sold` is incremented on purchase.', '`reviewedBy` is Clerk user ID reviewer.']) assert.ok(docScan(text).some(({ ruleId }) => ruleId === 'documentation-schema-compatibility'), text); const corrections = ['TicketType.sold has not been incremented on purchase.', "TicketType.sold hasn't been incremented on purchase.", 'TicketType.sold cannot be incremented on purchase.', 'TicketType.sold is not ever incremented on purchase.', "TicketType.sold isn't ever incremented on purchase.", 'TicketType.sold must not be incremented on purchase.', 'TicketType.sold will not be incremented on purchase.', 'TicketType.sold is no longer incremented on purchase.']; for (const text of corrections) assert.equal(scanText(text).length, 0, text); assert.equal(scanText('TicketType.sold is incremented on purchase.')[0]?.ruleId, 'schema-sold-counter'); assert.equal(scanText(`${corrections[0]} sold is incremented on purchase.`)[0]?.ruleId, 'schema-sold-counter'); const inventoryRule = 'documentation-legacy-schema-forms'; for (const text of ['`recordType` — &quot;virtual&quot; or &quot;registration&quot;', '`recordType` — &quot;virtual&quot;/&quot;registration&quot;', '`recordType` — &apos;virtual&apos; / &apos;registration&apos;', '`recordType` — “virtual” or “registration”', '`recordType` — &#8220;virtual&#8221; or &#8220;registration&#8221;', '`recordType` — &#x201c;registration&#x201d; or &#x201c;virtual&#x201d;']) assert.equal(docScan(text)[0]?.ruleId, inventoryRule, text); for (const text of ['`recordType` — &quot;VIRTUAL&quot; or &quot;REGISTRATION&quot;', '`refundType` — &quot;virtual&quot; or &quot;registration&quot;', 'recordType affects registration/virtual attendance differently']) assert.equal(docScan(text).length, 0, text); assert.equal(scanText('`recordType` — &quot;virtual&quot;/&quot;registration&quot;').length, 0); });
