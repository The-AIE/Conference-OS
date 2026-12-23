/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * #819: a transaction that takes the Session row lock bulk publish holds must
 * outlast that hold. Prisma's interactive timeout includes the lock wait, so
 * the 5s default aborts a waiter while publish-all is still running.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';
import {
  BULK_PUBLISH_TX,
  runSessionLockWaiter,
  SESSION_LOCK_ACQUIRED_TX,
  SESSION_LOCK_ATTEMPT_LOCK_TIMEOUT_MS,
  SESSION_LOCK_ATTEMPT_TX,
  SESSION_LOCK_WAITER_TX,
} from '@/lib/session-lock-tx';

const seen = vi.hoisted(() => ({
  options: [] as unknown[],
  failures: [] as unknown[],
  speakerCommFindUnique: vi.fn(),
  sessionFindUnique: vi.fn(),
  sessionSpeakerFindUnique: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>, options?: unknown) => {
      seen.options.push(options);
      const failure = seen.failures.shift();
      if (failure) throw failure;
      const tx = {
        $executeRaw: vi.fn(async () => 0),
        $queryRaw: vi.fn(async () => []),
        session: {
          count: vi.fn(async () => 0),
          update: vi.fn(async () => ({ id: 's' })),
          updateMany: vi.fn(async () => ({ count: 1 })),
          findUnique: vi.fn(async () => null),
        },
        sessionSpeaker: {
          findMany: vi.fn(async () => []),
          updateMany: vi.fn(async () => ({ count: 0 })),
        },
        cfpSubmission: {
          findFirst: vi.fn(async () => null),
          updateMany: vi.fn(async () => ({ count: 0 })),
        },
        cfpSubmissionNote: { create: vi.fn(async () => ({})) },
      };
      return fn(tx);
    }),
    session: { findUnique: seen.sessionFindUnique },
    sessionSpeaker: { findUnique: seen.sessionSpeakerFindUnique },
    speakerComm: { findUnique: seen.speakerCommFindUnique },
  },
}));

import {
  bulkPublishSessionsWithConfirmation,
  PRESENTER_CONFIRMATION_REQUIRED,
  PresenterConfirmationRequiredError,
  toggleSessionPublishedWithConfirmation,
} from '@/lib/session-publish-guard';
import { writeSessionWithSpeakerLinkGuard, unlinkSessionSpeaker } from '@/lib/speaker-account-link';
import { createSessionSpeaker, deleteSessionSpeaker, writeSessionPrimaryWithLineupSync } from '@/lib/session-speaker-service';
import { respondToSpeakerInvitation } from '@/lib/speaker-response';

const BULK = 'BULK_PUBLISH_TX';

const SITES: readonly (readonly [string, string, 'waiter' | 'bulk', number])[] = [
  ['src/lib/session-publish-guard.ts', 'toggleSessionPublishedWithConfirmation', 'waiter', 1],
  ['src/lib/session-publish-guard.ts', 'bulkPublishSessionsWithConfirmation', 'bulk', 1],
  ['src/lib/speaker-response.ts', 'respondToSpeakerInvitation', 'waiter', 1],
  ['src/lib/session-speaker-service.ts', 'createSessionSpeaker', 'waiter', 1],
  ['src/lib/session-speaker-service.ts', 'deleteSessionSpeaker', 'waiter', 1],
  ['src/lib/session-speaker-service.ts', 'writeSessionPrimaryWithLineupSync', 'waiter', 2],
  ['src/lib/speaker-account-link.ts', 'writeSessionWithSpeakerLinkGuard', 'waiter', 1],
  ['src/lib/speaker-account-link.ts', 'linkSessionToAccount', 'waiter', 1],
  ['src/lib/speaker-account-link.ts', 'unlinkSessionSpeaker', 'waiter', 1],
];

function isIdentChar(char: string): boolean {
  return /[A-Za-z0-9_$]/.test(char);
}

function endOfString(source: string, start: number): number {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length) {
    if (source[i] === '\\') {
      i += 2;
      continue;
    }
    if (quote === '`' && source[i] === '$' && source[i + 1] === '{') {
      i = matchingBrace(source, i + 1) + 1;
      continue;
    }
    if (source[i] === quote) return i + 1;
    i += 1;
  }
  return i;
}

/** Next code index, skipping comments and strings. An apostrophe in a comment
 * must not open a string, or a later call site is invisible to the scan. */
function nextCode(source: string, i: number): number {
  while (i < source.length) {
    if (source.startsWith('//', i)) {
      const nl = source.indexOf('\n', i);
      i = nl < 0 ? source.length : nl + 1;
      continue;
    }
    if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2);
      i = end < 0 ? source.length : end + 2;
      continue;
    }
    const quote = source[i];
    if (quote === '"' || quote === "'" || quote === '`') {
      i = endOfString(source, i);
      continue;
    }
    return i;
  }
  return i;
}

function matchingBrace(source: string, open: number): number {
  let depth = 0;
  let i = open;
  while (i < source.length) {
    i = nextCode(source, i);
    if (i >= source.length) break;
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  throw new Error('unbalanced brace');
}

function indexOfToken(source: string, token: string, from: number): number {
  let i = from;
  while (i < source.length) {
    i = nextCode(source, i);
    if (i >= source.length) return -1;
    if (source.startsWith(token, i)) return i;
    i += 1;
  }
  return -1;
}

/** Source from the function declaration through the line before the next
 * top-level function. The parameter type's `{` is not the function body, so
 * brace-matching the first `{` would stop before the transaction. */
function functionSlice(source: string, name: string): string {
  const start = source.search(new RegExp(`^(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\b`, 'm'));
  if (start < 0) throw new Error(`missing function ${name}`);
  const next = source.slice(start + 1).search(/^(?:export\s+)?(?:async\s+)?function\s+/m);
  return next < 0 ? source.slice(start) : source.slice(start, start + 1 + next);
}

/** Options identifier of each callback `$transaction`, or '' when the call
 * passes no options. A removed second argument must come back empty. */
function transactionOptionNames(source: string): string[] {
  const names: string[] = [];
  let i = 0;
  while (i < source.length) {
    i = nextCode(source, i);
    if (i >= source.length) break;
    if (source.startsWith('$transaction', i) && !isIdentChar(source[i - 1] ?? '')) {
      const after = i + '$transaction'.length;
      if (!isIdentChar(source[after] ?? '')) {
        const open = nextCode(source, after);
        if (source[open] === '(') {
          names.push(optionName(source, open));
          i = open + 1;
          continue;
        }
      }
    }
    i += 1;
  }
  return names;
}

function skipSpace(source: string, i: number): number {
  let at = nextCode(source, i);
  while (at < source.length && /\s/.test(source[at])) at = nextCode(source, at + 1);
  return at;
}

function callCount(source: string, name: string): number {
  let count = 0;
  let i = 0;
  while (i < source.length) {
    i = nextCode(source, i);
    if (i >= source.length) break;
    if (
      source.startsWith(name, i) &&
      !isIdentChar(source[i - 1] ?? '') &&
      !isIdentChar(source[i + name.length] ?? '')
    ) {
      const open = nextCode(source, i + name.length);
      if (source[open] === '(') count += 1;
      i = open + 1;
      continue;
    }
    i += 1;
  }
  return count;
}

function optionName(source: string, openParen: number): string {
  const arrow = indexOfToken(source, '=>', openParen);
  if (arrow < 0) return '';
  const bodyOpen = indexOfToken(source, '{', arrow);
  if (bodyOpen < 0) return '';
  const bodyClose = matchingBrace(source, bodyOpen);
  const comma = skipSpace(source, bodyClose + 1);
  if (source[comma] !== ',') return '';
  const identAt = skipSpace(source, comma + 1);
  const match = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*\)/.exec(source.slice(identAt));
  return match?.[1] ?? '';
}

it('keeps the bulk hold at 60s and gives Session-lock waiters a longer budget', () => {
  expect(BULK_PUBLISH_TX.timeout).toBe(60_000);
  expect(BULK_PUBLISH_TX.timeout).toBeGreaterThan(5_000);
  expect(SESSION_LOCK_WAITER_TX.timeout).toBeGreaterThan(BULK_PUBLISH_TX.timeout);
  expect(SESSION_LOCK_WAITER_TX.timeout).toBeGreaterThan(60_000);
  expect(SESSION_LOCK_WAITER_TX.maxWait).toBeGreaterThanOrEqual(15_000);
  expect(SESSION_LOCK_WAITER_TX).not.toBe(BULK_PUBLISH_TX);
  expect(SESSION_LOCK_ATTEMPT_LOCK_TIMEOUT_MS).toBeLessThan(5_000);
  expect(SESSION_LOCK_ATTEMPT_TX.timeout).toBeLessThan(5_000);
  expect(SESSION_LOCK_ATTEMPT_LOCK_TIMEOUT_MS).toBeLessThan(SESSION_LOCK_ATTEMPT_TX.timeout);
  expect(SESSION_LOCK_ATTEMPT_TX.maxWait).toBeGreaterThanOrEqual(5_000);
  expect(SESSION_LOCK_ACQUIRED_TX.timeout).toBeGreaterThan(2_500);
  expect(SESSION_LOCK_ACQUIRED_TX.timeout).toBeGreaterThanOrEqual(BULK_PUBLISH_TX.timeout);
  expect(SESSION_LOCK_ACQUIRED_TX.timeout).toBeGreaterThan(SESSION_LOCK_ATTEMPT_TX.timeout);
  expect(SESSION_LOCK_ACQUIRED_TX).not.toBe(SESSION_LOCK_ATTEMPT_TX);
  expect(SESSION_LOCK_ACQUIRED_TX).not.toBe(BULK_PUBLISH_TX);
  const helper = functionSlice(readFileSync('src/lib/session-lock-tx.ts', 'utf8'), 'runSessionLockWaiter');
  expect(helper).toContain('SESSION_LOCK_WAITER_TX.timeout');
  expect(helper).toContain('SESSION_LOCK_ATTEMPT_TX');
  expect(helper).toContain('SESSION_LOCK_ACQUIRED_TX');
  expect(helper).toContain('lock_timeout');
});

it('fails when a listed call site drops the waiter options', () => {
  const dropped = 'function sample() { await prisma.$transaction(async (tx) => { const note = "submission\'s"; }); }';
  expect(callCount(functionSlice(dropped, 'sample'), 'runSessionLockWaiter')).toBe(0);
  expect(transactionOptionNames(functionSlice(dropped, 'sample'))).toEqual(['']);
  const kept = 'function sample() { await runSessionLockWaiter(async tx => { return 1; }); }';
  expect(callCount(functionSlice(kept, 'sample'), 'runSessionLockWaiter')).toBe(1);
});

it('passes the shared waiter budget from every listed Session-lock transaction', () => {
  for (const [file, name, kind, count] of SITES) {
    const body = functionSlice(readFileSync(file, 'utf8'), name);
    if (kind === 'bulk') {
      expect(transactionOptionNames(body), `${file} ${name}`).toEqual(Array.from({ length: count }, () => BULK));
      continue;
    }
    expect(callCount(body, 'runSessionLockWaiter'), `${file} ${name}`).toBe(count);
    expect(transactionOptionNames(body), `${file} ${name}`).toEqual([]);
  }
});

const actor = {
  id: 'speaker',
  verifiedEmails: ['a@example.org'],
  email: 'a@example.org',
  role: 'attendee' as const,
  firstName: 'A',
  lastName: null,
  imageUrl: null,
};

beforeEach(() => {
  seen.options = [];
  seen.failures = [];
  seen.sessionFindUnique.mockResolvedValue({ id: 's', eventId: 'e', event: { slug: 'slug' } });
  seen.sessionSpeakerFindUnique.mockResolvedValue({ sessionId: 's', session: { eventId: 'e' } });
  seen.speakerCommFindUnique.mockResolvedValue({
    eventId: 'e',
    recipientEmail: actor.email,
    sentAt: new Date(),
    commType: 'CFP_ACCEPTED',
    status: 'SENT',
    cfpSubmission: {
      id: 'talk',
      email: actor.email,
      clerkUserId: actor.id,
      status: 'ACCEPTED',
      eventId: 'e',
      event: { demoMode: false, startDate: new Date('2099-01-01'), name: 'Event', slug: 'slug' },
      updatedAt: new Date(),
      firstName: 'A',
      lastName: 'Speaker',
      coPresentersJson: null,
      session: null,
    },
  });
});

async function lastOptions(run: () => Promise<unknown>) {
  await run().catch(() => undefined);
  return seen.options.at(-1);
}

it('passes the waiter budget into each production transaction the mock can reach', async () => {
  expect(await lastOptions(() => toggleSessionPublishedWithConfirmation('s', false))).toBe(SESSION_LOCK_ACQUIRED_TX);
  expect(await lastOptions(() => bulkPublishSessionsWithConfirmation(['s']))).toBe(BULK_PUBLISH_TX);
  expect(await lastOptions(() => writeSessionWithSpeakerLinkGuard('s', 'Ada', async () => 'ok'))).toBe(SESSION_LOCK_ACQUIRED_TX);
  expect(await lastOptions(() => writeSessionPrimaryWithLineupSync('s', undefined, { isPublished: true }, async () => 'ok'))).toBe(SESSION_LOCK_ACQUIRED_TX);
  expect(await lastOptions(() => writeSessionPrimaryWithLineupSync('s', undefined, { speakerTitle: 'T' }, async () => 'ok'))).toBe(SESSION_LOCK_ACQUIRED_TX);
  expect(await lastOptions(() => createSessionSpeaker({
    eventId: 'e',
    sessionId: 's',
    source: { kind: 'fields', name: 'Ada Lovelace' },
    dryRun: true,
    audit: async () => undefined,
  }))).toBe(SESSION_LOCK_ACQUIRED_TX);
  expect(await lastOptions(() => deleteSessionSpeaker({
    eventId: 'e',
    sessionSpeakerId: 'row',
    dryRun: true,
    audit: async () => undefined,
  }))).toBe(SESSION_LOCK_ACQUIRED_TX);
  expect(await lastOptions(() => unlinkSessionSpeaker('s', { speakerName: 'Ada', clerkUserId: 'user' }))).toBe(SESSION_LOCK_ACQUIRED_TX);
  expect(await lastOptions(() => respondToSpeakerInvitation('talk', actor, 'decline'))).toBe(SESSION_LOCK_ACQUIRED_TX);
});

it('retries a blocked lock attempt and a pool checkout timeout, and does not retry a refusal', async () => {
  seen.failures.push(Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' }));
  await toggleSessionPublishedWithConfirmation('s', false);
  expect(seen.options).toEqual([SESSION_LOCK_ACQUIRED_TX, SESSION_LOCK_ACQUIRED_TX]);

  seen.options = [];
  seen.failures.push(new Error('timeout exceeded when trying to connect'));
  await toggleSessionPublishedWithConfirmation('s', false);
  expect(seen.options).toEqual([SESSION_LOCK_ACQUIRED_TX, SESSION_LOCK_ACQUIRED_TX]);

  seen.options = [];
  seen.failures.push(Object.assign(new Error('Unable to start a transaction in the given time.'), { code: 'P2028' }));
  await toggleSessionPublishedWithConfirmation('s', false);
  expect(seen.options).toEqual([SESSION_LOCK_ACQUIRED_TX, SESSION_LOCK_ACQUIRED_TX]);

  seen.options = [];
  seen.failures.push(new PresenterConfirmationRequiredError());
  await expect(toggleSessionPublishedWithConfirmation('s', false)).resolves.toEqual({
    refused: PRESENTER_CONFIRMATION_REQUIRED,
  });
  expect(seen.options).toEqual([SESSION_LOCK_ACQUIRED_TX]);

  seen.options = [];
  seen.failures.push(new Error('schema mismatch'));
  await expect(toggleSessionPublishedWithConfirmation('s', false)).rejects.toThrow('schema mismatch');
  expect(seen.options).toEqual([SESSION_LOCK_ACQUIRED_TX]);
});

it('invokes a started waiter callback once when it rejects with P2028', async () => {
  let calls = 0;
  const pending = runSessionLockWaiter(async () => {
    calls += 1;
    throw Object.assign(new Error('Transaction already closed'), { code: 'P2028' });
  });
  const settled = pending.then(
    () => ({ status: 'resolved' as const }),
    (error: unknown) => ({ status: 'rejected' as const, error }),
  );
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(calls).toBe(1);
  const outcome = await Promise.race([
    settled,
    new Promise<{ status: 'pending' }>((resolve) => setTimeout(() => resolve({ status: 'pending' }), 1_000)),
  ]);
  expect(outcome.status).toBe('rejected');
  if (outcome.status !== 'rejected') return;
  expect(outcome.error).toMatchObject({ code: 'P2028' });
});
