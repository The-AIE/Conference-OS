/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOCUMENTATION_RULES, FILE_RULES, RULES, formatSuccessMessage, loadVercelFacts, readOptionalText, scanText, isExempt } from './check-doc-facts.mjs';
const docScan = (text) => scanText(text, DOCUMENTATION_RULES, { honorExemptions: false }); const assertCronClaims = (claims) => { for (const claim of claims) assert.equal(scanText(claim)[0]?.ruleId, 'cron-ownership', claim); }; const assertCronTruths = (truths) => { for (const truth of truths) assert.equal(scanText(truth).length, 0, truth); };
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

test('historical framing exempts only the claim it governs', () => {
  const claims = [
    ['Historical note. Meetup sync is a daily Inngest function.', 1],
    ['Historical note about Inngest. Meetup sync is a daily Inngest function.', 1],
    ['**Historical note.** Meetup sync is a daily Inngest function.', 1],
    ['<strong>Historical note.</strong> Meetup sync is a daily Inngest function.', 1],
    ['[Historical note.](./history.md) Meetup sync is a daily Inngest function.', 1],
    ['Historical note, but Meetup sync is a daily Inngest function.', 1],
    ['Historical note but Meetup sync is a daily Inngest function.', 1],
    ['Superseded design. vercel.json has no crons key.', 1],
    ['Superseded design; vercel.json has no crons key.', 1],
    ['Historical note.\nMeetup sync is a daily Inngest function.', 2],
    ['Historical note about Inngest.\nMeetup sync is a daily Inngest function.', 2],
    ['Superseded design.\nvercel.json has no crons key.', 2],
    ['Historical note.\n> Meetup sync is a daily Inngest function.', 2],
    ['Meetup sync is a daily Inngest function.\n> Historical note.', 1],
    ['Historical note.\n```text\nMeetup sync is a daily Inngest function.\n```', 3],
    ['Historical note\n> Meetup sync is a daily Inngest function.', 2],
    ['Meetup sync is a daily Inngest function\n> Historical note.', 1],
    ['Historical note\n```text\nMeetup sync is a daily Inngest function.\n```', 3],
    ['Historical note. Meetup sync is\na daily Inngest function.', 1],
  ];

  for (const [text, line] of claims) {
    assert.deepEqual(
      scanText(text).map((violation) => [violation.ruleId, violation.line]),
      [['cron-ownership', line]],
      text,
    );
  }
});

test('historical framing keeps historical claims clean without hiding current claims', () => {
  assert.equal(
    scanText('Historical: Meetup sync was described as a daily Inngest function.').length,
    0,
  );
  assert.equal(
    scanText('Superseded — vercel.json has no crons key.').length,
    0,
  );
  assert.equal(
    scanText('Historical: Meetup sync was described as\na daily Inngest function.').length,
    0,
  );
  assert.equal(
    scanText('Historical: the old design said\nMeetup sync is a daily Inngest function.').length,
    0,
  );
  assert.equal(
    scanText(
      'Historical migration names were reconciled. Do not pass the raw URL, and do not replace this sequence with `prisma db push`.',
    ).length,
    0,
  );
  assert.deepEqual(
    scanText('Meetup sync is a daily Inngest function.').map((violation) => [
      violation.ruleId,
      violation.line,
    ]),
    [['cron-ownership', 1]],
  );
});

test('historical warnings do not exempt independent prohibited claims', () => {
  assert.deepEqual(
    scanText('Historical note. Do not forget Meetup sync daily Inngest function.').map(({ ruleId, line }) => [ruleId, line]),
    [['cron-ownership', 1]],
  );
  assert.deepEqual(
    scanText('Superseded design. Do not skip prisma db push when shipping.').map(({ ruleId, line }) => [ruleId, line]),
    [['db-push', 1]],
  );
  assert.equal(
    scanText('Historical migration names were reconciled. Do not pass the raw URL, and do not replace this sequence with `prisma db push`.').length,
    0,
  );
  assert.equal(
    scanText('**Historical note.** Do not replace this sequence with prisma db push.').length,
    0,
  );
});

test('rendered emphasis preserves narrowly scoped db push corrections', () => {
  const corrections = [
    'Historical note. Do **not** replace this sequence with `prisma db push`.',
    'Historical note. Do __not__ replace this sequence with `prisma db push`.',
    'Historical note. Do *not* reintroduce `db push` here.',
    'Historical note. Do _not_ replace this sequence with `db push`.',
    'Historical note. Do <strong>not</strong> replace this sequence with `prisma db push`.',
    'Historical note. Do <em>not</em> reintroduce `db push` here.',
  ];

  for (const correction of corrections) assert.deepEqual(scanText(correction), [], correction);
});

test('formatted warnings do not create a broad db push exemption', () => {
  const claims = [
    ['Historical note. Do **not** skip `prisma db push` when shipping.', 1],
    ['Historical note. Do __not__ forget that the build uses `db push`.', 1],
    ['Historical note. Do <em>not</em> replace this sequence with migrate deploy. Use `db push`.', 1],
    ['Historical note. Do *not* reintroduce the retired command. The build uses `db push`.', 1],
  ];

  for (const [text, line] of claims) {
    assert.deepEqual(
      scanText(text).map(({ ruleId, line: sourceLine }) => [ruleId, sourceLine]),
      [['db-push', line]],
      text,
    );
  }
});

test('rendered historical boundaries expose current claims at their source line', () => {
  const claims = [
    ['Historical note, **but** Meetup sync is a daily Inngest function.', 1],
    ['Historical note <em>but</em> Meetup sync is a daily Inngest function.', 1],
    ['Historical note <strong>but</strong> Meetup sync is a daily Inngest function.', 1],
    ['Historical note<br>Meetup sync is a daily Inngest function.', 1],
    ['Historical note&nbsp;but Meetup sync is a daily Inngest function.', 1],
    ['Historical note&#32;but Meetup sync is a daily Inngest function.', 1],
    ['Historical note.[^1] Meetup sync is a daily Inngest function.', 1],
    ['Historical note.[history] Meetup sync is a daily Inngest function.', 1],
    ['Historical note.” Meetup sync is a daily Inngest function.', 1],
    ['Historical note\n>Meetup sync is a daily Inngest function.', 2],
    ['Historical note\n>>Meetup sync is a daily Inngest function.', 2],
    ['Historical note\n---\nMeetup sync is a daily Inngest function.', 3],
    ['Historical note\n***\nMeetup sync is a daily Inngest function.', 3],
    ['Historical note\n    Meetup sync is a daily Inngest function.', 2],
    ['Historical note\n\tMeetup sync is a daily Inngest function.', 2],
    ['<p>Historical note.</p>\n<p>Meetup sync is a daily Inngest function.</p>', 2],
    ['Historical note | Meetup sync is a daily Inngest function |', 1],
  ];

  for (const [text, line] of claims) {
    assert.deepEqual(scanText(text).map(({ ruleId, line: sourceLine }) => [ruleId, sourceLine]), [['cron-ownership', line]], text);
  }

  assert.deepEqual(
    scanText('Note, **but** Meetup sync is a daily Inngest function.').map(({ ruleId, line }) => [ruleId, line]),
    [['cron-ownership', 1]],
  );
});

test('rendered ATX headings end their historical claim at the source newline', () => {
  const claims = [
    ['# Meetup sync daily Inngest function\nHistorical note.', 1],
    ['### Historical note\nMeetup sync daily Inngest function.', 2],
    ['###### Historical note ######\nMeetup sync daily Inngest function.', 2],
  ];

  for (const [text, line] of claims) {
    assert.deepEqual(
      scanText(text).map(({ ruleId, line: sourceLine }) => [ruleId, sourceLine]),
      [['cron-ownership', line]],
      text,
    );
  }

  assert.equal(
    scanText('Historical note about the old design\nMeetup sync daily Inngest function.').length,
    0,
    'an ordinary paragraph soft wrap remains one historical claim',
  );
});

test('historical masking preserves abbreviations, inline code, soft wraps, and opt-out behavior', () => {
  assert.equal(scanText('Historical: old tools, e.g. db push, retired.').length, 0);
  assert.equal(scanText('Historical: old tools, i.e. db push, retired.').length, 0);
  assert.equal(scanText('Historical: old tools vs. db push, retired.').length, 0);
  assert.equal(scanText('Historical: see `a|b` and then db push path.').length, 0);
  assert.equal(scanText(`Historical: see \`${'a'.repeat(50_000)}|b\` and then db push path.`).length, 0);
  assert.equal(scanText('Historical: the old design said\nMeetup sync is a daily Inngest function.').length, 0);
  assert.deepEqual(
    scanText('| Historical note | Meetup sync daily Inngest function |').map(({ ruleId, line }) => [ruleId, line]),
    [['cron-ownership', 1]],
  );
  assert.deepEqual(
    scanText('Historical: Meetup sync is a daily Inngest function.', RULES, { honorExemptions: false }).map(({ ruleId, line }) => [ruleId, line]),
    [['cron-ownership', 1]],
  );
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
