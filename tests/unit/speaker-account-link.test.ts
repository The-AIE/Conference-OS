/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;
type Select = Record<string, unknown>;

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  requireAdmin: vi.fn(),
  revalidatePath: vi.fn(),
  findUserIdsWithVerifiedEmail: vi.fn(),
  prisma: {} as Record<string, unknown>,
}));

vi.mock('@/lib/auth', () => ({
  getCurrentUser: mocks.getCurrentUser,
  requireAdmin: mocks.requireAdmin,
}));
vi.mock('@/lib/db', () => ({ prisma: mocks.prisma }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));

import {
  linkSessionSpeakerAccount,
  unlinkSessionSpeakerAccount,
  updateSession,
} from '../../src/app/(admin)/organizer/events/[slug]/schedule/actions';
import { findPublicEventSpeaker } from '@/lib/public-speaker-session';
import {
  selectUserIdsWithVerifiedEmail,
  type ClerkUserLike,
} from '@/lib/identity/clerk';
import { setIdentityProviderForTests } from '@/lib/identity/provider';
import type { IdentityProvider } from '@/lib/identity/types';
import type { McpAuthContext } from '@/lib/mcp-acl';
import {
  accountUnlinkedBySpeakerNameChange,
  linkSpeakerRecordsForCurrentUser,
  normalizeSpeakerPersonName,
  selectSpeakerRowByName,
  speakerNameStillMatches,
  strictSpeakerNameKey,
} from '@/lib/speaker-account-link';

let tables: Record<string, Row[]>;
let clerkUsers: ClerkUserLike[];
/** Ordered log of lock and write calls, to prove the lock comes first. */
let operations: string[];

/**
 * Applies the where shapes these helpers send: equality, `in`, `not`, and a
 * nested relation filter such as `event: { slug }`. Anything else fails loudly.
 */
function matches(row: Row, where: Where = {}): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (condition !== null && typeof condition === 'object') {
      const operator = condition as { in?: unknown[]; not?: unknown };
      if (Array.isArray(operator.in)) return operator.in.includes(row[key]);
      if ('not' in operator) return row[key] !== operator.not;
      const related = row[key];
      if (related === null || typeof related !== 'object') {
        throw new Error(`unsupported where on ${key}`);
      }
      return matches(related as Row, condition as Where);
    }
    return row[key] === condition;
  });
}

function pick(row: Row, select?: Select): Row {
  return select
    ? Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]))
    : { ...row };
}

function delegate(name: string) {
  return {
    findMany: vi.fn(async (args: { where?: Where; select?: Select } = {}) =>
      tables[name]!.filter((row) => matches(row, args.where)).map((row) =>
        pick(row, args.select),
      ),
    ),
    findUnique: vi.fn(async (args: { where: Where; select?: Select }) => {
      const row = tables[name]!.find((candidate) => matches(candidate, args.where));
      return row ? pick(row, args.select) : null;
    }),
    findFirst: vi.fn(async (args: { where: Where; select?: Select }) => {
      const row = tables[name]!.find((candidate) => matches(candidate, args.where));
      return row ? pick(row, args.select) : null;
    }),
    findFirstOrThrow: vi.fn(async (args: { where: Where; select?: Select }) => {
      const row = tables[name]!.find((candidate) => matches(candidate, args.where));
      if (!row) throw new Error(`${name} not found`);
      return pick(row, args.select);
    }),
    update: vi.fn(async (args: { where: Where; data: Row; select?: Select }) => {
      operations.push(`update:${name}`);
      const row = tables[name]!.find((candidate) => matches(candidate, args.where));
      if (!row) throw new Error(`${name} not found`);
      Object.assign(row, args.data);
      return pick(row, args.select);
    }),
    create: vi.fn(async (args: { data: Row }) => {
      tables[name]!.push({ ...args.data });
      return { ...args.data };
    }),
    updateMany: vi.fn(async (args: { where: Where; data: Row }) => {
      operations.push(`update:${name}`);
      const hits = tables[name]!.filter((row) => matches(row, args.where));
      for (const row of hits) Object.assign(row, args.data);
      return { count: hits.length };
    }),
  };
}

const EMAIL_SOURCES: Array<[string, string, string]> = [
  ['"Registration"', 'registration', 'email'],
  ['"CfpSubmission"', 'cfpSubmission', 'email'],
  ['"SpeakerApplicant"', 'speakerApplicant', 'emailNorm'],
];

/**
 * In-memory stand-ins for the two raw queries: the literal email match
 * (`lower(btrim(col, $trim)) = ANY($emails::text[])`) and the Session row lock.
 */
async function queryRaw(query: { sql: string; values: unknown[] }) {
  if (query.sql.includes('FROM "Session"')) {
    expect(query.sql).toMatch(/FOR UPDATE$/);
    const sessionId = query.values[0] as string;
    operations.push(`lock:${sessionId}`);
    return tables.session!
      .filter((row) => row.id === sessionId)
      .map((row) => pick(row, { id: 1, speakerName: 1, speakerClerkUserId: 1 }));
  }
  const source = EMAIL_SOURCES.find(([table]) => query.sql.includes(`FROM ${table}`));
  if (!source) throw new Error(`unexpected raw query: ${query.sql}`);
  const [, name, column] = source;
  expect(query.sql).toContain(`lower(btrim("${column}", ?::text))`);
  const emails = query.values[1] as string[];
  return tables[name]!
    .filter((row) => emails.includes(String(row[column]).trim().toLowerCase()))
    .map((row) => ({ id: row.id }));
}

/**
 * Stand-in for the identity adapter's Clerk call. Clerk's email filter is a
 * loose match, so the adapter's real verification filter decides who counts.
 */
async function lookupVerifiedOwners(email: string) {
  const domain = email.split('@')[1]!;
  const loose = clerkUsers.filter((user) =>
    (user.emailAddresses ?? []).some((address) =>
      address.emailAddress.toLowerCase().includes(domain),
    ),
  );
  return selectUserIdsWithVerifiedEmail(loose, email);
}

/** Organizer lookups reach Clerk only through the identity provider seam. */
const speakerLookupProvider: IdentityProvider = {
  name: 'speaker-link-unit',
  isConfigured: () => true,
  resolveActor: async () => ({ status: 'unauthenticated' }),
  getSubject: async () => null,
  getActor: async () => null,
  findUserIdsWithVerifiedEmail: (email) => mocks.findUserIdsWithVerifiedEmail(email),
};

const verified = (emailAddress: string) => ({
  id: `idn_${emailAddress}`,
  emailAddress,
  verification: { status: 'verified' },
});
const unverified = (emailAddress: string) => ({
  id: `idn_${emailAddress}`,
  emailAddress,
  verification: { status: 'unverified' },
});

const owners = (name: string, column = 'clerkUserId') =>
  tables[name]!.map((row) => row[column]);

afterEach(() => {
  setIdentityProviderForTests(null);
});

beforeEach(() => {
  vi.clearAllMocks();
  operations = [];
  clerkUsers = [];
  tables = {
    registration: [],
    cfpSubmission: [],
    speakerApplicant: [],
    session: [],
    sessionSpeaker: [],
    userProfile: [],
    event: [],
    auditLog: [],
  };
  Object.assign(mocks.prisma, {
    $queryRaw: vi.fn(queryRaw),
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      operations.push('begin');
      const result = await callback(mocks.prisma);
      operations.push('commit');
      return result;
    }),
    ...Object.fromEntries(Object.keys(tables).map((name) => [name, delegate(name)])),
  });
  mocks.findUserIdsWithVerifiedEmail.mockImplementation(lookupVerifiedOwners);
  setIdentityProviderForTests(speakerLookupProvider);
  mocks.requireAdmin.mockResolvedValue('admin-1');
});

describe('speaker name matching', () => {
  const rows = (...names: string[]) => names.map((name, index) => ({ id: `row_${index}`, name }));

  it('strict key trims, collapses whitespace and lowercases; fallback drops one middle initial', () => {
    expect(strictSpeakerNameKey('  Mark   R. Hinkle ')).toBe('mark r. hinkle');
    expect(normalizeSpeakerPersonName('  Mark   R. Hinkle ')).toBe('mark hinkle');
    expect(normalizeSpeakerPersonName('Mark R Hinkle')).toBe('mark hinkle');
    expect(normalizeSpeakerPersonName('Mary A. B. Smith')).toBe('mary a. b. smith');
    expect(normalizeSpeakerPersonName('A. Smith')).toBe('a. smith');
    expect(normalizeSpeakerPersonName(null)).toBe('');
  });

  it('"John A. Smith" and "John B. Smith" are ambiguous for "John Smith": nothing is selected', () => {
    expect(selectSpeakerRowByName(rows('John A. Smith', 'John B. Smith'), 'John Smith')).toEqual({
      kind: 'ambiguous',
    });
  });

  it('an exact match wins over the fallback: "John A. Smith" selects only its own row', () => {
    expect(selectSpeakerRowByName(rows('John A. Smith', 'John B. Smith'), ' john  a. SMITH')).toEqual({
      kind: 'match',
      id: 'row_0',
    });
  });

  it('"Mark R. Hinkle" matches a lone "Mark Hinkle" row through the unique fallback', () => {
    expect(selectSpeakerRowByName(rows('Mark Hinkle', 'Grace Hopper'), 'Mark R. Hinkle')).toEqual({
      kind: 'match',
      id: 'row_0',
    });
  });

  it('two rows with the same strict name are ambiguous; no match is none', () => {
    expect(selectSpeakerRowByName(rows('Ada Smith', 'ada  smith'), 'Ada Smith')).toEqual({ kind: 'ambiguous' });
    expect(selectSpeakerRowByName(rows('Grace Hopper'), 'Ada Smith')).toEqual({ kind: 'none' });
    expect(selectSpeakerRowByName(rows('Ada Smith'), '  ')).toEqual({ kind: 'none' });
  });
});

describe('linkSpeakerRecordsForCurrentUser (/profile)', () => {
  beforeEach(() => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_ada',
      email: 'ada.smith@example.com',
      verifiedEmails: ['ada.smith@example.com'],
    });
    tables.speakerApplicant.push(
      { id: 'app_ada', emailNorm: 'ada.smith@example.com', clerkUserId: null },
      { id: 'app_underscore', emailNorm: 'ada_smith@example.com', clerkUserId: null },
    );
    tables.cfpSubmission.push(
      { id: 'cfp_accepted', email: 'ada.smith@example.com', clerkUserId: 'user_ada', status: 'ACCEPTED', sessionId: 'sess_ada', firstName: 'Ada', lastName: 'Smith' },
      { id: 'cfp_declined', email: 'ada.smith@example.com', clerkUserId: 'user_ada', status: 'DECLINED', sessionId: 'sess_declined', firstName: 'Ada', lastName: 'Smith' },
    );
    tables.session.push(
      { id: 'sess_ada', speakerName: ' Ada  Smith', speakerClerkUserId: null, event: { slug: 'ata-2026' } },
      { id: 'sess_declined', speakerName: 'Ada Smith', speakerClerkUserId: null, event: { slug: 'ata-2026' } },
    );
    tables.sessionSpeaker.push(
      { id: 'sp_ada', sessionId: 'sess_ada', name: '  ada   smith ', clerkUserId: null },
      { id: 'sp_grace', sessionId: 'sess_ada', name: 'Grace Hopper', clerkUserId: null },
    );
  });

  it('links the applicant, the accepted session and its same-name speaker row, under the session lock', async () => {
    await expect(linkSpeakerRecordsForCurrentUser()).resolves.toEqual({
      applicants: 1,
      sessions: 1,
      sessionSpeakers: 1,
    });
    expect(owners('speakerApplicant')).toEqual(['user_ada', null]);
    expect(owners('session', 'speakerClerkUserId')).toEqual(['user_ada', null]);
    expect(owners('sessionSpeaker')).toEqual(['user_ada', null]);
    expect(operations.slice(1)).toEqual([
      'begin',
      'lock:sess_ada',
      'update:session',
      'update:sessionSpeaker',
      'commit',
    ]);
    await expect(linkSpeakerRecordsForCurrentUser()).resolves.toEqual({
      applicants: 0,
      sessions: 0,
      sessionSpeakers: 0,
    });
  });

  it("owning an accepted proposal isn't identity: one submitted under an unverified email links nothing (#2001 round 1b)", async () => {
    // An assistant signed in as themselves submitted "Ada Smith" with Ada's email.
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_ada',
      email: 'assistant@example.com',
      verifiedEmails: ['assistant@example.com'],
    });
    await expect(linkSpeakerRecordsForCurrentUser()).resolves.toEqual({
      applicants: 0,
      sessions: 0,
      sessionSpeakers: 0,
    });
    expect(operations).toEqual([]);
    expect(owners('session', 'speakerClerkUserId')).toEqual([null, null]);
    expect(owners('sessionSpeaker')).toEqual([null, null]);
  });

  it('an owned accepted proposal whose email matches a verified secondary email links (#2001 round 1b)', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_ada',
      email: 'ada@work.example',
      verifiedEmails: ['ada@work.example', 'ada.smith@example.com'],
    });
    tables.cfpSubmission[0]!.email = ' Ada.Smith@Example.com ';
    await expect(linkSpeakerRecordsForCurrentUser()).resolves.toEqual({
      applicants: 1,
      sessions: 1,
      sessionSpeakers: 1,
    });
    expect(owners('session', 'speakerClerkUserId')).toEqual(['user_ada', null]);
    expect(owners('sessionSpeaker')).toEqual(['user_ada', null]);
  });

  it("does not link a session whose primary speaker an organizer changed to Grace", async () => {
    tables.session[0]!.speakerName = 'Grace Hopper';
    await expect(linkSpeakerRecordsForCurrentUser()).resolves.toEqual({
      applicants: 1,
      sessions: 0,
      sessionSpeakers: 0,
    });
    expect(owners('session', 'speakerClerkUserId')).toEqual([null, null]);
    expect(owners('sessionSpeaker')).toEqual([null, null]);
  });

  it('requires an exact primary-speaker name: "Ada R. Smith" is not linked from "Ada Smith"', async () => {
    tables.session[0]!.speakerName = 'Ada R. Smith';
    await expect(linkSpeakerRecordsForCurrentUser()).resolves.toMatchObject({ sessions: 0, sessionSpeakers: 0 });
    expect(owners('session', 'speakerClerkUserId')).toEqual([null, null]);
  });

  it('skips a session whose speaker rows are ambiguous: John A. and John B. Smith', async () => {
    Object.assign(tables.cfpSubmission[0]!, { firstName: 'John', lastName: 'Smith' });
    tables.session[0]!.speakerName = 'John Smith';
    tables.sessionSpeaker.splice(
      0,
      2,
      { id: 'sp_john_a', sessionId: 'sess_ada', name: 'John A. Smith', clerkUserId: null },
      { id: 'sp_john_b', sessionId: 'sess_ada', name: 'John B. Smith', clerkUserId: null },
    );
    await expect(linkSpeakerRecordsForCurrentUser()).resolves.toMatchObject({ sessions: 0, sessionSpeakers: 0 });
    expect(owners('session', 'speakerClerkUserId')).toEqual([null, null]);
    expect(owners('sessionSpeaker')).toEqual([null, null]);
  });

  it('links a lone "Mark R. Hinkle" speaker row for "Mark Hinkle" through the unique fallback', async () => {
    Object.assign(tables.cfpSubmission[0]!, { firstName: 'Mark', lastName: 'Hinkle' });
    tables.session[0]!.speakerName = 'Mark Hinkle';
    tables.sessionSpeaker[0]!.name = 'Mark R. Hinkle';
    await expect(linkSpeakerRecordsForCurrentUser()).resolves.toMatchObject({ sessions: 1, sessionSpeakers: 1 });
    expect(owners('sessionSpeaker')).toEqual(['user_ada', null]);
  });

  it('never overwrites a link to a different account', async () => {
    tables.speakerApplicant[0]!.clerkUserId = 'user_grace';
    tables.session[0]!.speakerClerkUserId = 'user_grace';
    tables.sessionSpeaker[0]!.clerkUserId = 'user_grace';

    await expect(linkSpeakerRecordsForCurrentUser()).resolves.toEqual({
      applicants: 0,
      sessions: 0,
      sessionSpeakers: 0,
    });
    expect(owners('speakerApplicant')).toEqual(['user_grace', null]);
    expect(owners('session', 'speakerClerkUserId')).toEqual(['user_grace', null]);
    expect(owners('sessionSpeaker')).toEqual(['user_grace', null]);
  });

  it('does nothing when signed out', async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    await expect(linkSpeakerRecordsForCurrentUser()).resolves.toEqual({
      applicants: 0,
      sessions: 0,
      sessionSpeakers: 0,
    });
    expect(mocks.prisma.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('organizer speaker account link actions', () => {
  // #2001 round 3: both actions carry what the organizer saw in the modal.
  const link = (email: string, expectedSpeakerName = 'Ada Smith') =>
    linkSessionSpeakerAccount({ sessionId: 'sess_ada', email, expectedSpeakerName });
  const unlink = (expectedClerkUserId = 'user_ada', expectedSpeakerName = 'Ada Smith') =>
    unlinkSessionSpeakerAccount({ sessionId: 'sess_ada', expectedSpeakerName, expectedClerkUserId });

  beforeEach(() => {
    tables.session.push({
      id: 'sess_ada',
      speakerName: 'Ada Smith',
      speakerClerkUserId: null,
      event: { slug: 'ata-2026' },
    });
    tables.sessionSpeaker.push(
      { id: 'sp_ada', sessionId: 'sess_ada', name: 'Ada R. Smith', clerkUserId: null },
      { id: 'sp_grace', sessionId: 'sess_ada', name: 'Grace Hopper', clerkUserId: null },
    );
    clerkUsers.push({ id: 'user_ada', emailAddresses: [verified('Ada.Smith@example.com')] });
  });

  it('requires an organizer before reading or writing anything', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('NEXT_REDIRECT'));
    await expect(link('ada.smith@example.com')).rejects.toThrow('NEXT_REDIRECT');
    await expect(unlink()).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.findUserIdsWithVerifiedEmail).not.toHaveBeenCalled();
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
    expect(owners('session', 'speakerClerkUserId')).toEqual([null]);
  });

  it('asks the identity provider for the normalized email and links the one account that verified it exactly', async () => {
    await expect(link(' Ada.Smith@Example.com ')).resolves.toMatchObject({ ok: true, linked: true });
    expect(mocks.findUserIdsWithVerifiedEmail).toHaveBeenCalledWith('ada.smith@example.com');
    expect(owners('session', 'speakerClerkUserId')).toEqual(['user_ada']);
    expect(owners('sessionSpeaker')).toEqual(['user_ada', null]);
    expect(operations).toEqual(['begin', 'lock:sess_ada', 'update:session', 'update:sessionSpeaker', 'commit']);
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/speakers');
  });

  it('never returns a buyer or CFP submitter who stored that email but verified a different one', async () => {
    tables.registration.push({ id: 'reg_buyer', email: 'speaker@example.com', clerkUserId: 'user_buyer' });
    tables.cfpSubmission.push({ id: 'cfp_typo', email: 'speaker@example.com', clerkUserId: 'user_submitter', status: 'ACCEPTED' });
    tables.userProfile.push({ clerkUserId: 'user_buyer' }, { clerkUserId: 'user_submitter' });
    clerkUsers.push(
      { id: 'user_buyer', emailAddresses: [verified('buyer@example.com')] },
      { id: 'user_submitter', emailAddresses: [verified('submitter@example.com')] },
    );

    await expect(link('speaker@example.com')).resolves.toEqual({
      ok: false,
      error: expect.stringContaining('No account has verified that email yet'),
    });
    expect(owners('session', 'speakerClerkUserId')).toEqual([null]);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('never returns an account whose copy of the address is unverified', async () => {
    clerkUsers.splice(0, 1, {
      id: 'user_ada',
      emailAddresses: [unverified('ada.smith@example.com'), verified('ada@personal.example')],
    });
    await expect(link('ada.smith@example.com')).resolves.toEqual({
      ok: false,
      error: expect.stringContaining('No account has verified that email yet'),
    });
    expect(owners('session', 'speakerClerkUserId')).toEqual([null]);
  });

  it('matches the email exactly: ada_smith@ never finds the ada.smith@ account', async () => {
    await expect(link('ada_smith@example.com')).resolves.toEqual({
      ok: false,
      error: expect.stringContaining('No account has verified that email yet'),
    });
    expect(owners('session', 'speakerClerkUserId')).toEqual([null]);
  });

  it('refuses an email two accounts verified, and fails closed when Clerk errors', async () => {
    clerkUsers.push({ id: 'user_b', emailAddresses: [verified('ada.smith@example.com')] });
    await expect(link('ada.smith@example.com')).resolves.toEqual({
      ok: false,
      error: expect.stringContaining('More than one account'),
    });

    mocks.findUserIdsWithVerifiedEmail.mockRejectedValueOnce(new Error('clerk down'));
    await expect(link('ada.smith@example.com')).resolves.toEqual({
      ok: false,
      error: expect.stringContaining("couldn't be checked"),
    });
    expect(owners('session', 'speakerClerkUserId')).toEqual([null]);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('links nothing and says so when the speaker rows are ambiguous', async () => {
    tables.session[0]!.speakerName = 'John Smith';
    tables.sessionSpeaker.splice(
      0,
      2,
      { id: 'sp_john_a', sessionId: 'sess_ada', name: 'John A. Smith', clerkUserId: null },
      { id: 'sp_john_b', sessionId: 'sess_ada', name: 'John B. Smith', clerkUserId: null },
    );
    await expect(link('ada.smith@example.com', 'John Smith')).resolves.toEqual({
      ok: false,
      error: expect.stringContaining('More than one speaker on this session matches'),
    });
    expect(owners('session', 'speakerClerkUserId')).toEqual([null]);
    expect(owners('sessionSpeaker')).toEqual([null, null]);
  });

  it('links the session and its unique fallback row, then unlinks both under the lock', async () => {
    await expect(link('ada.smith@example.com')).resolves.toMatchObject({ ok: true, linked: true });
    expect(owners('sessionSpeaker')).toEqual(['user_ada', null]);

    operations = [];
    await expect(unlink()).resolves.toMatchObject({
      ok: true,
      linked: false,
    });
    expect(operations).toEqual(['begin', 'lock:sess_ada', 'update:session', 'update:sessionSpeaker', 'commit']);
    expect(owners('session', 'speakerClerkUserId')).toEqual([null]);
    expect(owners('sessionSpeaker')).toEqual([null, null]);
  });

  it('never re-points a speaker linked to a different account', async () => {
    tables.session[0]!.speakerClerkUserId = 'user_grace';
    tables.sessionSpeaker[0]!.clerkUserId = 'user_grace';
    await expect(link('ada.smith@example.com')).resolves.toEqual({
      ok: false,
      error: expect.stringContaining('different account'),
    });
    expect(owners('session', 'speakerClerkUserId')).toEqual(['user_grace']);
    expect(owners('sessionSpeaker')).toEqual(['user_grace', null]);
  });

  it('unlink leaves a speaker row linked to another account alone', async () => {
    tables.session[0]!.speakerClerkUserId = 'user_ada';
    tables.sessionSpeaker[0]!.clerkUserId = 'user_ada';
    tables.sessionSpeaker[1]!.clerkUserId = 'user_grace';
    await unlink();
    expect(owners('sessionSpeaker')).toEqual([null, 'user_grace']);
  });

  describe('stale organizer Link and Unlink (#2001 round 3)', () => {
    const LINK_CHANGED =
      "This session's speaker changed while you were linking. Reopen the session and try again.";
    const UNLINK_CHANGED =
      "This session's speaker or account link changed while you were unlinking. Reopen the session and try again.";

    it('Ada is replaced with Grace while the Clerk lookup runs: nothing is written and the organizer is told', async () => {
      mocks.findUserIdsWithVerifiedEmail.mockImplementation(async (email: string) => {
        // Another organizer's save lands between the lookup and the lock.
        tables.session[0]!.speakerName = 'Grace Hopper';
        return lookupVerifiedOwners(email);
      });
      await expect(link('ada.smith@example.com')).resolves.toEqual({ ok: false, error: LINK_CHANGED });
      expect(owners('session', 'speakerClerkUserId')).toEqual([null]);
      expect(owners('sessionSpeaker')).toEqual([null, null]);
      // The lookup ran before the transaction (no lock held across Clerk), and
      // nothing was written under the lock.
      expect(mocks.findUserIdsWithVerifiedEmail.mock.invocationCallOrder[0]!).toBeLessThan(
        (mocks.prisma.$transaction as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]!,
      );
      expect(operations).toEqual(['begin', 'lock:sess_ada', 'commit']);
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
    });

    it('an expected name with a different strict key writes nothing and returns the message', async () => {
      await expect(link('ada.smith@example.com', 'Grace Hopper')).resolves.toEqual({
        ok: false,
        error: LINK_CHANGED,
      });
      expect(owners('session', 'speakerClerkUserId')).toEqual([null]);
      expect(owners('sessionSpeaker')).toEqual([null, null]);
      expect(operations).toEqual(['begin', 'lock:sess_ada', 'commit']);
    });

    it('an expected name differing only in letter case or spacing links', async () => {
      await expect(link('ada.smith@example.com', '  ada   SMITH ')).resolves.toMatchObject({
        ok: true,
        linked: true,
        clerkUserId: 'user_ada',
      });
      expect(owners('session', 'speakerClerkUserId')).toEqual(['user_ada']);
      expect(owners('sessionSpeaker')).toEqual(['user_ada', null]);
    });

    it('a Link without the expected speaker name is refused before any lookup', async () => {
      await expect(
        linkSessionSpeakerAccount({ sessionId: 'sess_ada', email: 'ada.smith@example.com' }),
      ).resolves.toMatchObject({ ok: false });
      expect(mocks.findUserIdsWithVerifiedEmail).not.toHaveBeenCalled();
      expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('a stale Unlink from the Ada modal never clears the link made for Grace', async () => {
      tables.session[0]!.speakerName = 'Grace Hopper';
      tables.session[0]!.speakerClerkUserId = 'user_grace';
      tables.sessionSpeaker[1]!.clerkUserId = 'user_grace';
      // Even with Grace's account id, Ada's name is refused.
      await expect(unlink('user_grace', 'Ada Smith')).resolves.toEqual({
        ok: false,
        error: UNLINK_CHANGED,
      });
      expect(owners('session', 'speakerClerkUserId')).toEqual(['user_grace']);
      expect(owners('sessionSpeaker')).toEqual([null, 'user_grace']);
      expect(operations).toEqual(['begin', 'lock:sess_ada', 'commit']);
    });

    it('a stale Unlink for an account since replaced writes nothing; a same-key name with the current account unlinks', async () => {
      tables.session[0]!.speakerClerkUserId = 'user_ada_work';
      tables.sessionSpeaker[0]!.clerkUserId = 'user_ada_work';
      await expect(unlink('user_ada')).resolves.toEqual({ ok: false, error: UNLINK_CHANGED });
      expect(owners('session', 'speakerClerkUserId')).toEqual(['user_ada_work']);
      expect(owners('sessionSpeaker')).toEqual(['user_ada_work', null]);

      await expect(unlink('user_ada_work', ' ADA  smith ')).resolves.toMatchObject({
        ok: true,
        linked: false,
      });
      expect(owners('session', 'speakerClerkUserId')).toEqual([null]);
      expect(owners('sessionSpeaker')).toEqual([null, null]);
    });

    it('speakerNameStillMatches compares strict keys', () => {
      expect(speakerNameStillMatches('Ada Smith', '  ada   SMITH ')).toBe(true);
      expect(speakerNameStillMatches('Ada Smith', 'Grace Hopper')).toBe(false);
      expect(speakerNameStillMatches('Ada Smith', 'Ada R. Smith')).toBe(false);
    });
  });
});

describe('replacing a linked speaker clears the account link (#2001 round 2)', () => {
  const ADA_PHOTO = 'https://images.example.com/ada-own.png';
  const ADA_PROFILE_VALUES = [ADA_PHOTO, 'Ada Own Co', 'Ada Own Title', 'Ada own bio', 'ada_own'];

  beforeEach(() => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 'user_ada',
      email: 'ada.smith@example.com',
      verifiedEmails: ['ada.smith@example.com'],
    });
    tables.event.push({ id: 'evt_2026', slug: 'ata-2026' });
    tables.session.push({
      id: 'sess_ada',
      eventId: 'evt_2026',
      title: 'Ada talk',
      description: null,
      isPublished: true,
      sessionType: 'TALK',
      roomId: null,
      room: null,
      capacityOverride: null,
      startTime: new Date('2026-03-23T15:00:00Z'),
      endTime: new Date('2026-03-23T16:00:00Z'),
      speakerName: 'Ada Smith',
      speakerTitle: 'Imported Ada title',
      speakerCompany: 'Imported Ada Co',
      speakerBio: 'Imported Ada bio',
      speakerPhoto: 'https://cdn.example.com/ada.jpg',
      speakerXHandle: null,
      speakerLinkedin: null,
      speakerClerkUserId: null,
      event: {
        name: 'All Things AI 2026',
        slug: 'ata-2026',
        hashtag: null,
        xHandle: null,
        timezone: 'America/New_York',
        scheduleStatus: 'PUBLISHED',
      },
    });
    tables.sessionSpeaker.push({ id: 'sp_ada', sessionId: 'sess_ada', name: 'Ada Smith', clerkUserId: null });
    tables.cfpSubmission.push({
      id: 'cfp_ada',
      email: 'ada.smith@example.com',
      clerkUserId: 'user_ada',
      status: 'ACCEPTED',
      sessionId: 'sess_ada',
      firstName: 'Ada',
      lastName: 'Smith',
    });
    tables.userProfile.push({
      clerkUserId: 'user_ada',
      avatarUrl: ADA_PHOTO,
      workplace: 'Ada Own Co',
      jobTitle: 'Ada Own Title',
      bio: 'Ada own bio',
      linkedinUrl: null,
      xHandle: 'ada_own',
      youtubeUrl: null,
      websiteUrl: null,
    });
  });

  it('decides by strict name key: a different person unlinks; case and spacing keep the link', () => {
    const linked = { speakerName: 'Ada Smith', speakerClerkUserId: 'user_ada' };
    expect(accountUnlinkedBySpeakerNameChange(linked, 'Grace Hopper')).toBe('user_ada');
    expect(accountUnlinkedBySpeakerNameChange(linked, null)).toBe('user_ada');
    expect(accountUnlinkedBySpeakerNameChange(linked, 'Ada R. Smith')).toBe('user_ada');
    expect(accountUnlinkedBySpeakerNameChange(linked, '  ada   SMITH ')).toBeNull();
    expect(accountUnlinkedBySpeakerNameChange(linked, undefined)).toBeNull();
    expect(
      accountUnlinkedBySpeakerNameChange({ speakerName: 'Ada Smith', speakerClerkUserId: null }, 'Grace Hopper'),
    ).toBeNull();
  });

  it("Ada links on /profile, an organizer replaces her with Grace: the public page shows Grace's snapshot, never Ada's profile", async () => {
    await expect(linkSpeakerRecordsForCurrentUser()).resolves.toMatchObject({
      sessions: 1,
      sessionSpeakers: 1,
    });
    expect(owners('session', 'speakerClerkUserId')).toEqual(['user_ada']);

    operations = [];
    await updateSession('evt_2026', 'sess_ada', {
      speakerName: 'Grace Hopper',
      speakerTitle: 'Rear Admiral',
      speakerCompany: 'US Navy',
      speakerBio: 'Grace bio',
      speakerPhoto: 'https://cdn.example.com/grace.jpg',
    });
    // One transaction: the link lock first, then the session and its speaker rows.
    expect(operations).toEqual([
      'begin',
      'lock:sess_ada',
      'update:session',
      'update:sessionSpeaker',
      'commit',
    ]);
    expect(owners('session', 'speakerClerkUserId')).toEqual([null]);
    expect(owners('sessionSpeaker')).toEqual([null]);

    const speaker = await findPublicEventSpeaker('ata-2026', 'sess_ada');
    expect(speaker?.speakerName).toBe('Grace Hopper');
    expect(speaker?.display).toEqual({
      photo: 'https://cdn.example.com/grace.jpg',
      company: 'US Navy',
      jobTitle: 'Rear Admiral',
      bio: 'Grace bio',
      linkedinUrl: null,
      xHandle: null,
      youtubeUrl: null,
      websiteUrl: null,
    });
    const text = JSON.stringify(speaker);
    for (const leaked of ADA_PROFILE_VALUES) expect(text).not.toContain(leaked);
  });

  it("a letter-case or spacing edit keeps the link, and Ada's profile still shows", async () => {
    await linkSpeakerRecordsForCurrentUser();
    operations = [];
    await updateSession('evt_2026', 'sess_ada', {
      speakerName: '  ada   SMITH ',
      speakerBio: 'Edited imported bio',
    });
    expect(operations).toEqual(['begin', 'lock:sess_ada', 'update:session', 'commit']);
    expect(owners('session', 'speakerClerkUserId')).toEqual(['user_ada']);
    expect(owners('sessionSpeaker')).toEqual(['user_ada']);

    const speaker = await findPublicEventSpeaker('ata-2026', 'sess_ada');
    expect(speaker?.display).toMatchObject({ photo: ADA_PHOTO, bio: 'Ada own bio' });
  });

  it('a save that does not write the speaker name takes no lock and keeps the link', async () => {
    await linkSpeakerRecordsForCurrentUser();
    operations = [];
    await updateSession('evt_2026', 'sess_ada', { title: 'Ada talk, revised' });
    expect(operations).toEqual(['update:session']);
    expect(owners('session', 'speakerClerkUserId')).toEqual(['user_ada']);
  });

  describe('MCP speaker and session tools', () => {
    const ctx: McpAuthContext = {
      keyId: 'key_event',
      eventId: 'evt_2026',
      scopes: ['mcp'],
      role: 'event_admin',
    };

    it('update_speaker replacing Ada with Grace clears both links in the locked write', async () => {
      await linkSpeakerRecordsForCurrentUser();
      operations = [];
      const { updateSpeaker } = await import('@/lib/mcp-tools/handlers');
      await updateSpeaker(
        { sessionId: 'sess_ada', speakerName: 'Grace Hopper', speakerBio: 'Grace bio' },
        ctx,
      );
      expect(operations).toEqual([
        'begin',
        'lock:sess_ada',
        'update:session',
        'update:sessionSpeaker',
        'commit',
      ]);
      expect(owners('session', 'speakerClerkUserId')).toEqual([null]);
      expect(owners('sessionSpeaker')).toEqual([null]);
    });

    it('update_session with a same-key name keeps the link; a different speaker clears it', async () => {
      await linkSpeakerRecordsForCurrentUser();
      const { updateSession: mcpUpdateSession } = await import('@/lib/mcp-tools/handlers');
      await mcpUpdateSession({ sessionId: 'sess_ada', speakerName: 'ADA smith' }, ctx);
      expect(owners('session', 'speakerClerkUserId')).toEqual(['user_ada']);
      expect(owners('sessionSpeaker')).toEqual(['user_ada']);

      await mcpUpdateSession({ sessionId: 'sess_ada', speakerName: 'Grace Hopper' }, ctx);
      expect(owners('session', 'speakerClerkUserId')).toEqual([null]);
      expect(owners('sessionSpeaker')).toEqual([null]);
    });
  });
});
