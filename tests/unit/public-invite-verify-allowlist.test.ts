/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Public invite / verify / reviewer / sponsor-claim actions are intentionally
 * unauthenticated. Each success payload is an allowlist, and registration
 * reads are event-scoped and actions check ownership before returning data or writing.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { issueCfpReviewerInviteToken } from '../../src/lib/cfp-reviewer-invite';
import { issueConfirmationToken } from '../../src/lib/confirmation-token';
import { issueInviteClaimToken } from '../../src/lib/invite-lists';

type RegRow = {
  id: string;
  clerkUserId: string | null;
  email: string;
  phone: string | null;
  smsConsent: boolean;
  emailVerifiedAt: Date | null;
  phoneVerifiedAt: Date | null;
  emailVerifyExpiresAt: Date | null;
  phoneVerifyExpiresAt: Date | null;
  internalNote?: string;
};

type RegistrationWhere = {
  id?: string;
  event?: { slug?: string };
  clerkUserId?: unknown;
  OR?: Array<{ clerkUserId?: unknown }>;
};

const VICTIM: RegRow = {
  id: 'reg_1',
  clerkUserId: 'user_other',
  email: 'victim@example.com',
  phone: '+15555550100',
  smsConsent: false,
  emailVerifiedAt: null,
  phoneVerifiedAt: null,
  emailVerifyExpiresAt: null,
  phoneVerifyExpiresAt: null,
};

const OWNED: RegRow = {
  id: 'reg_me',
  clerkUserId: 'user_me',
  email: 'ada@example.com',
  phone: '+15555550199',
  smsConsent: true,
  emailVerifiedAt: null,
  phoneVerifiedAt: null,
  emailVerifyExpiresAt: null,
  phoneVerifyExpiresAt: null,
  internalNote: 'secret-note',
};

const PHONE_ROW: RegRow = {
  id: 'reg_phone',
  clerkUserId: 'user_me',
  email: 'victim@example.com',
  phone: '+15555550100',
  smsConsent: true,
  emailVerifiedAt: null,
  phoneVerifiedAt: null,
  emailVerifyExpiresAt: null,
  phoneVerifyExpiresAt: null,
  internalNote: 'secret-note',
};

const RESEND_ROW: RegRow = {
  id: 'reg_resend',
  clerkUserId: 'user_me',
  email: 'victim@example.com',
  phone: '+15555550100',
  smsConsent: false,
  emailVerifiedAt: null,
  phoneVerifiedAt: null,
  emailVerifyExpiresAt: null,
  phoneVerifyExpiresAt: null,
};

const ANON_OWNED: RegRow = {
  id: 'reg_anon',
  clerkUserId: 'anon_browser_1',
  email: 'anon@example.com',
  phone: '+15555550177',
  smsConsent: true,
  emailVerifiedAt: null,
  phoneVerifiedAt: null,
  emailVerifyExpiresAt: null,
  phoneVerifyExpiresAt: null,
  internalNote: 'anon-secret-note',
};

const ROWS = [VICTIM, OWNED, PHONE_ROW, RESEND_ROW, ANON_OWNED];

function ownershipMode(
  where: RegistrationWhere
): 'actor' | 'anon' | 'actor-or-anon' | 'open' {
  if (typeof where.clerkUserId === 'string' && where.clerkUserId.length > 0) {
    return 'actor';
  }
  const clauses = where.OR ?? [];
  const actorId = clauses.find(
    (clause) => typeof clause?.clerkUserId === 'string' && clause.clerkUserId.length > 0
  )?.clerkUserId;
  const hasNull = clauses.some((clause) => clause?.clerkUserId === null);
  const hasAnon = clauses.some((clause) => {
    const clerkUserId = clause?.clerkUserId;
    return (
      typeof clerkUserId === 'object' &&
      clerkUserId !== null &&
      'startsWith' in clerkUserId &&
      (clerkUserId as { startsWith?: unknown }).startsWith === 'anon_'
    );
  });
  if (typeof actorId === 'string' && hasAnon) return 'actor-or-anon';
  if (hasNull && hasAnon) return 'anon';
  return 'open';
}

function selectRegistration(where: RegistrationWhere | undefined): RegRow | null {
  const clause = where ?? {};
  const mode = ownershipMode(clause);
  if (mode === 'open') return ROWS.find((row) => row.id === clause.id) ?? null;
  const actorFromOr = (clause.OR ?? []).find(
    (orClause) =>
      typeof orClause?.clerkUserId === 'string' && orClause.clerkUserId.length > 0
  )?.clerkUserId;
  return (
    ROWS.find((row) => {
      if (clause.id && row.id !== clause.id) return false;
      if (clause.event?.slug && clause.event.slug !== 'summit') return false;
      if (mode === 'actor') return row.clerkUserId === clause.clerkUserId;
      if (mode === 'actor-or-anon') {
        return (
          row.clerkUserId === actorFromOr ||
          (typeof row.clerkUserId === 'string' &&
            row.clerkUserId.startsWith('anon_'))
        );
      }
      return (
        row.clerkUserId == null ||
        (typeof row.clerkUserId === 'string' && row.clerkUserId.startsWith('anon_'))
      );
    }) ?? null
  );
}

const WRITE_METHODS = new Set([
  'create',
  'createMany',
  'update',
  'updateMany',
  'upsert',
  'delete',
  'deleteMany',
]);

const mocks = vi.hoisted(() => {
  const order: string[] = [];
  const writes: Array<{ model: string; method: string; args: unknown }> = [];
  const bag: {
    user: { id: string; verifiedEmails?: string[] } | null;
    selectedRegistration: RegRow | null;
    lastRegistrationWhere: RegistrationWhere | null;
    confirmCookies: Map<string, string>;
    inviteesByHash: Map<string, Record<string, unknown>>;
    reviewersById: Map<string, Record<string, unknown>>;
    tx: Record<string, unknown>;
  } = {
    user: null,
    selectedRegistration: null,
    lastRegistrationWhere: null,
    confirmCookies: new Map(),
    inviteesByHash: new Map(),
    reviewersById: new Map(),
    tx: {},
  };

  function note(model: string, method: string, args: unknown) {
    order.push(`prisma.${model}.${method}`);
    if (WRITE_METHODS.has(method)) writes.push({ model, method, args });
  }

  class TicketInventoryError extends Error {}

  return {
    order,
    writes,
    bag,
    note,
    TicketInventoryError,
    assertPublicActionRateLimit: vi.fn(
      async (
        bucket: string,
        preset: string
      ): Promise<{ ok: true } | { ok: false; error: string }> => {
        order.push(`rl:${bucket}:${preset}`);
        return { ok: true };
      }
    ),
    assertNotBot: vi.fn(async () => {
      order.push('bot');
      return { ok: true as const };
    }),
    getCurrentUser: vi.fn(async () => {
      order.push('getCurrentUser');
      return bag.user;
    }),
    applyEmailVerification: vi.fn(async () => {
      order.push('applyEmail');
      return {
        outcome: 'ok' as const,
        registrationId: 'reg_email',
        email: 'victim@example.com',
      };
    }),
    applyPhoneVerification: vi.fn(
      async (input: { registrationId: string; eventSlug: string; code: string }) => {
        order.push(`applyPhone:${input.registrationId}`);
        return {
          outcome: 'ok' as const,
          email: 'victim@example.com',
          registrationId: input.registrationId,
        };
      }
    ),
    issueAndSendContactVerification: vi.fn(async (input: { registrationId: string }) => {
      order.push(`issue:${input.registrationId}`);
      return {
        email: 'sent' as const,
        phone: 'not_applicable' as const,
        emailExpiresAt: null,
        phoneExpiresAt: null,
        leakedEmail: 'victim@example.com',
      };
    }),
    registrationFindFirst: vi.fn(async (args: { where?: RegistrationWhere }) => {
      note('registration', 'findFirst', args);
      const where = args?.where ?? {};
      bag.lastRegistrationWhere = where;
      const row = selectRegistration(where);
      bag.selectedRegistration = row;
      return row;
    }),
    inviteeFindUnique: vi.fn(async (args: { where: { claimTokenHash: string } }) => {
      note('invitee', 'findUnique', args);
      return bag.inviteesByHash.get(args.where.claimTokenHash) ?? null;
    }),
    inviteeUpdate: vi.fn(async (args: { where: { id: string }; data: Record<string, unknown> }) => {
      note('invitee', 'update', args);
      return args;
    }),
    eventFindUnique: vi.fn(async (args: { where: { slug: string } }) => {
      note('event', 'findUnique', args);
      if (args.where.slug !== 'summit') return null;
      return {
        id: 'event_1',
        slug: 'summit',
        name: 'Summit',
        privateNotes: 'event-secret',
      };
    }),
    reviewerFindUnique: vi.fn(async (args: { where: { id: string } }) => {
      note('cfpReviewer', 'findUnique', args);
      return bag.reviewersById.get(args.where.id) ?? null;
    }),
    reviewerUpdateMany: vi.fn(async (args: { where: { id: string } }) => {
      note('cfpReviewer', 'updateMany', args);
      return { count: 1 };
    }),
    createRegistration: vi.fn(async (_tx: unknown, input: { data: { email: string } }) => {
      order.push('createRegistration');
      writes.push({ model: 'registration', method: 'create', args: input });
      return {
        id: 'reg-created',
        email: 'victim@example.com',
        organizerNote: 'secret-organizer-note',
        clerkUserId: 'user_other',
      };
    }),
    runInventoryTransaction: vi.fn(async (operation: (tx: Record<string, unknown>) => Promise<unknown>) => {
      order.push('runInventoryTransaction');
      return operation(bag.tx);
    }),
    claimCompTicket: vi.fn(async () => {
      order.push('claimComp');
      return {
        registrationId: 'reg_comp',
        eventId: 'event_1',
        eventSlug: 'summit',
        confirmationToken: 'should-not-pass-through-raw',
        email: 'victim@example.com',
        organizerNote: 'comp-secret-note',
      };
    }),
  };
});

vi.mock('@/lib/rate-limit', () => ({
  assertPublicActionRateLimit: mocks.assertPublicActionRateLimit,
}));
vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: mocks.assertNotBot,
}));
vi.mock('@/lib/auth', () => ({
  resolveCurrentIdentity: async () => {
    const actor = await mocks.getCurrentUser();
    return actor ? { status: 'ok', subject: actor.id, actor } : { status: 'unauthenticated' };
  },
  getCurrentUser: mocks.getCurrentUser,
  isClerkConfigured: false,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    registration: { findFirst: mocks.registrationFindFirst },
    invitee: {
      findUnique: mocks.inviteeFindUnique,
      update: mocks.inviteeUpdate,
    },
    event: { findUnique: mocks.eventFindUnique },
    cfpReviewer: {
      findUnique: mocks.reviewerFindUnique,
      updateMany: mocks.reviewerUpdateMany,
    },
  },
}));
vi.mock('@/lib/registration-verify-server', () => ({
  applyEmailVerification: mocks.applyEmailVerification,
  applyPhoneVerification: mocks.applyPhoneVerification,
  issueAndSendContactVerification: mocks.issueAndSendContactVerification,
}));
vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', () => ({
  createRegistrationInInventoryTransaction: mocks.createRegistration,
  runInventoryTransaction: mocks.runInventoryTransaction,
  TicketInventoryError: mocks.TicketInventoryError,
}));
vi.mock('@/lib/services/sponsorship', () => ({
  claimCompTicket: mocks.claimCompTicket,
}));
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({
    get: (name: string) => {
      const value = mocks.bag.confirmCookies.get(name);
      return value ? { name, value } : undefined;
    },
    set: vi.fn((name: string, value: string) => {
      mocks.bag.confirmCookies.set(name, value);
    }),
    delete: vi.fn((name: string) => {
      mocks.bag.confirmCookies.delete(name);
    }),
  })),
}));

import { claimInviteRegistrationAction, markInviteOpenedByToken } from '../../src/app/(public)/events/[eventSlug]/invite/actions';
import { claimCfpReviewerInviteAction } from '../../src/app/(public)/events/[eventSlug]/reviewer-invite/actions';
import { claimSponsorCompTicketAction } from '../../src/app/(public)/events/[eventSlug]/sponsor-claim/actions';
import {
  getContactVerificationStatusAction,
  resendContactVerificationAction,
  verifyEmailTokenAction,
  verifyPhoneCodeAction,
} from '../../src/app/(public)/events/[eventSlug]/verify/actions';

const STATUS_KEYS = [
  'email',
  'phone',
  'smsConsent',
  'emailVerified',
  'phoneVerified',
  'emailPending',
  'phonePending',
  'resendConfigured',
  'twilioConfigured',
];

function sortedKeys(value: object): string[] {
  return Object.keys(value).sort();
}

function expectNoSecrets(value: unknown, secrets: string[]) {
  const encoded = JSON.stringify(value) ?? '';
  for (const secret of secrets) {
    expect(encoded).not.toContain(secret);
  }
}

function expectBefore(earlier: string, later: string) {
  const from = mocks.order.indexOf(earlier);
  const to = mocks.order.indexOf(later);
  expect(from, mocks.order.join(' | ')).toBeGreaterThanOrEqual(0);
  expect(to, mocks.order.join(' | ')).toBeGreaterThan(from);
}

function markerAbove(relativePath: string, exportName: string): string {
  const source = readFileSync(join(process.cwd(), relativePath), 'utf8');
  const needle = `export async function ${exportName}`;
  const index = source.indexOf(needle);
  expect(index, needle).toBeGreaterThan(-1);
  return source.slice(0, index).split('\n').at(-2) ?? '';
}

beforeEach(() => {
  mocks.order.length = 0;
  mocks.writes.length = 0;
  mocks.bag.user = null;
  mocks.bag.selectedRegistration = null;
  mocks.bag.lastRegistrationWhere = null;
  mocks.bag.confirmCookies.clear();
  mocks.bag.inviteesByHash.clear();
  mocks.bag.reviewersById.clear();
  mocks.bag.tx = {};
  vi.clearAllMocks();
});

describe('public verify and invite action allowlists', () => {
  it('marks each action public for its page and a control the function runs', () => {
    const cases: Array<[string, string, string, string]> = [
      [
        'src/app/(public)/events/[eventSlug]/verify/actions.ts',
        'verifyEmailTokenAction',
        '/events/[eventSlug]/verify',
        'public:verify-email',
      ],
      [
        'src/app/(public)/events/[eventSlug]/verify/actions.ts',
        'verifyPhoneCodeAction',
        '/events/[eventSlug]/verify',
        'public:verify-phone',
      ],
      [
        'src/app/(public)/events/[eventSlug]/verify/actions.ts',
        'resendContactVerificationAction',
        '/events/[eventSlug]/verify',
        'public:verify-resend',
      ],
      [
        'src/app/(public)/events/[eventSlug]/verify/actions.ts',
        'getContactVerificationStatusAction',
        '/events/[eventSlug]/verify',
        'public:verify-status',
      ],
      [
        'src/app/(public)/events/[eventSlug]/invite/actions.ts',
        'claimInviteRegistrationAction',
        '/events/[eventSlug]/invite',
        'public:invite-claim',
      ],
      [
        'src/app/(public)/events/[eventSlug]/invite/actions.ts',
        'markInviteOpenedByToken',
        '/events/[eventSlug]/invite',
        'public:invite-opened',
      ],
      [
        'src/app/(public)/events/[eventSlug]/reviewer-invite/actions.ts',
        'claimCfpReviewerInviteAction',
        '/events/[eventSlug]/reviewer-invite',
        'public:reviewer-invite-claim',
      ],
      [
        'src/app/(public)/events/[eventSlug]/sponsor-claim/actions.ts',
        'claimSponsorCompTicketAction',
        '/events/[eventSlug]/sponsor-claim',
        'public:sponsor-claim',
      ],
    ];
    for (const [file, name, page, control] of cases) {
      const marker = markerAbove(file, name);
      expect(marker).toMatch(/^\/\/ server-action-guard: public — \S/);
      expect(marker).toContain(page);
      expect(marker).toContain(control);
    }
  });

  it('verifyEmailTokenAction returns only outcome, message, and confirmationUrl', async () => {
    const result = await verifyEmailTokenAction({
      eventSlug: 'summit',
      token: 'email-token-value',
    });

    expectBefore('rl:public:verify-email:publicForm', 'bot');
    expectBefore('bot', 'applyEmail');
    expect(sortedKeys(result)).toEqual(['confirmationUrl', 'message', 'outcome']);
    expect(result.outcome).toBe('ok');
    expect(result.confirmationUrl).toContain('/events/summit/confirmation');
    expectNoSecrets(result, ['victim@example.com']);
  });

  it('verifyPhoneCodeAction returns only outcome and message for the owned registration', async () => {
    mocks.bag.user = { id: 'user_me' };

    const result = await verifyPhoneCodeAction({
      eventSlug: 'summit',
      registrationId: 'reg_phone',
      code: '123456',
    });

    expectBefore('rl:public:verify-phone:publicSensitive', 'getCurrentUser');
    expectBefore('getCurrentUser', 'prisma.registration.findFirst');
    expect(mocks.bag.lastRegistrationWhere).toEqual({
      id: 'reg_phone',
      event: { slug: 'summit' },
    });
    expect(mocks.bag.selectedRegistration?.email).toBe('victim@example.com');
    expect(mocks.applyPhoneVerification).toHaveBeenCalledTimes(1);
    expect(mocks.applyPhoneVerification).toHaveBeenCalledWith({
      registrationId: 'reg_phone',
      eventSlug: 'summit',
      code: '123456',
    });
    expect(sortedKeys(result)).toEqual(['message', 'outcome']);
    expect(result.outcome).toBe('ok');
    expectNoSecrets(result, ['victim@example.com', '+15555550100', 'secret-note']);
    expect(mocks.writes).toEqual([]);
  });

  it('verifyPhoneCodeAction does not verify another person registration', async () => {
    mocks.bag.user = { id: 'user_me' };

    const result = await verifyPhoneCodeAction({
      eventSlug: 'summit',
      registrationId: 'reg_1',
      code: '123456',
    });

    expect(mocks.bag.selectedRegistration?.id).toBe(mocks.bag.lastRegistrationWhere?.id);
    expect(mocks.applyPhoneVerification).not.toHaveBeenCalled();
    expect(mocks.writes).toEqual([]);
    expect(result.outcome).toBe('invalid');
    expectNoSecrets(result, ['victim@example.com', 'user_other']);
  });

  it('resendContactVerificationAction returns only delivery and message', async () => {
    mocks.bag.user = { id: 'user_me' };

    const result = await resendContactVerificationAction({
      eventSlug: 'summit',
      registrationId: 'reg_resend',
      channel: 'email',
    });

    expectBefore('rl:public:verify-resend:publicSensitive', 'prisma.registration.findFirst');
    expect(mocks.issueAndSendContactVerification).toHaveBeenCalledTimes(1);
    expect(mocks.issueAndSendContactVerification).toHaveBeenCalledWith({
      registrationId: 'reg_resend',
      channels: 'email',
      expectedTransferCount: 0,
    });
    expect(result.error).toBeUndefined();
    expect(sortedKeys(result)).toEqual(['data']);
    expect(sortedKeys(result.data!)).toEqual(['delivery', 'message']);
    expect(result.data).toEqual({
      delivery: 'sent',
      message: 'We sent a new verification link to your email.',
    });
    expectNoSecrets(result, ['victim@example.com', '+15555550100']);
    expect(mocks.writes).toEqual([]);
  });

  describe('getContactVerificationStatusAction ownership', () => {
    it('does not return a victim row to a signed-in caller', async () => {
      mocks.bag.user = { id: 'user_me' };

      const result = await getContactVerificationStatusAction({
        eventSlug: 'summit',
        registrationId: 'reg_1',
      });

      expectBefore('rl:public:verify-status:publicSensitive', 'getCurrentUser');
      expectBefore('getCurrentUser', 'prisma.registration.findFirst');
      expect(mocks.bag.lastRegistrationWhere).toEqual({
        id: 'reg_1',
        event: { slug: 'summit' },
      });
      expect(mocks.bag.selectedRegistration?.id).toBe(mocks.bag.lastRegistrationWhere?.id);
      expect(result).toEqual({
        error: 'You can only view verification status for your own registration.',
      });
      expectNoSecrets(result, ['victim@example.com', 'user_other', '+15555550100']);
      expect(mocks.writes).toEqual([]);
    });

    it('does not expose another person row to an anonymous caller', async () => {
      mocks.bag.user = null;

      const result = await getContactVerificationStatusAction({
        eventSlug: 'summit',
        registrationId: 'reg_1',
      });

      expectBefore('rl:public:verify-status:publicSensitive', 'prisma.registration.findFirst');
      expect(mocks.order.indexOf('bot')).toBe(-1);
      expect(mocks.bag.lastRegistrationWhere).toEqual({
        id: 'reg_1',
        event: { slug: 'summit' },
      });
      expect(mocks.bag.selectedRegistration?.id).toBe(mocks.bag.lastRegistrationWhere?.id);
      expect(result).toEqual({
        error: 'You can only view verification status for your own registration.',
      });
      expectNoSecrets(result, ['victim@example.com', 'user_other']);
      expect(mocks.writes).toEqual([]);
    });

    it('returns only the allowlisted fields of the caller row', async () => {
      mocks.bag.user = { id: 'user_me' };

      const result = await getContactVerificationStatusAction({
        eventSlug: 'summit',
        registrationId: 'reg_me',
      });

      expect(mocks.bag.selectedRegistration?.internalNote).toBe('secret-note');
      expect(result.error).toBeUndefined();
      expect(sortedKeys(result.data!)).toEqual([...STATUS_KEYS].sort());
      expect(result.data).toEqual({
        email: '***@example.com',
        phone: '***-***-0199',
        smsConsent: true,
        emailVerified: false,
        phoneVerified: false,
        emailPending: true,
        phonePending: true,
        resendConfigured: expect.any(Boolean),
        twilioConfigured: expect.any(Boolean),
      });
      expect(result.data).not.toHaveProperty('internalNote');
      expect(result.data).not.toHaveProperty('clerkUserId');
      expectNoSecrets(result, ['secret-note', 'user_me', 'victim@example.com']);
      expect(mocks.writes).toEqual([]);
    });

    it('rate-limit denial reads and writes nothing', async () => {
      mocks.assertPublicActionRateLimit.mockImplementationOnce(async (bucket: string, preset: string) => {
        mocks.order.push(`rl:${bucket}:${preset}`);
        return { ok: false, error: 'limited' };
      });

      const result = await getContactVerificationStatusAction({
        eventSlug: 'summit',
        registrationId: 'reg_me',
      });

      expect(result).toEqual({ error: 'limited' });
      expect(mocks.order).not.toContain('prisma.registration.findFirst');
      expect(mocks.getCurrentUser).not.toHaveBeenCalled();
      expect(mocks.writes).toEqual([]);
    });

    it('allows a signed-in verified email owner of an anonymous registration', async () => {
      mocks.bag.user = { id: 'user_me', verifiedEmails: ['anon@example.com'] };
      const token = issueConfirmationToken('reg_anon', 'summit');
      expect(token).toBeTruthy();
      mocks.bag.confirmCookies.set('cos_confirm_reg_anon', token!);

      const result = await getContactVerificationStatusAction({
        eventSlug: 'summit',
        registrationId: 'reg_anon',
      });

      expect(mocks.bag.lastRegistrationWhere).toEqual({
        id: 'reg_anon',
        event: { slug: 'summit' },
      });
      expect(mocks.bag.selectedRegistration?.id).toBe('reg_anon');
      expect(result.error).toBeUndefined();
      expect(result.data).toEqual({
        email: '***@example.com',
        phone: '***-***-0177',
        smsConsent: true,
        emailVerified: false,
        phoneVerified: false,
        emailPending: true,
        phonePending: true,
        resendConfigured: expect.any(Boolean),
        twilioConfigured: expect.any(Boolean),
      });
      expectNoSecrets(result, ['anon-secret-note', 'anon_browser_1', 'user_me']);
      expect(mocks.writes).toEqual([]);
    });
  });

  it('refuses a signed-in caller who supplies a bare anon owner id instead of the HMAC token', async () => {
    mocks.bag.user = { id: 'user_me' };
    mocks.bag.confirmCookies.set('cos_confirm_reg_anon', 'anon_browser_1');

    const result = await verifyPhoneCodeAction({
      eventSlug: 'summit',
      registrationId: 'reg_anon',
      code: '123456',
      confirmationToken: 'anon_browser_1',
    });

    expect(mocks.bag.lastRegistrationWhere).toEqual({
      id: 'reg_anon',
      event: { slug: 'summit' },
    });
    expect(mocks.bag.selectedRegistration?.id).toBe(mocks.bag.lastRegistrationWhere?.id);
    expect(mocks.applyPhoneVerification).not.toHaveBeenCalled();
    expect(mocks.writes).toEqual([]);
    expect(result.outcome).toBe('invalid');
  });

  it('refuses a different signed-in user with no anon-owner proof before any write', async () => {
    mocks.bag.user = { id: 'user_me' };

    const result = await verifyPhoneCodeAction({
      eventSlug: 'summit',
      registrationId: 'reg_anon',
      code: '123456',
    });

    expect(mocks.bag.lastRegistrationWhere).toEqual({
      id: 'reg_anon',
      event: { slug: 'summit' },
    });
    expect(mocks.bag.selectedRegistration?.id).toBe(mocks.bag.lastRegistrationWhere?.id);
    expect(mocks.applyPhoneVerification).not.toHaveBeenCalled();
    expect(mocks.issueAndSendContactVerification).not.toHaveBeenCalled();
    expect(mocks.writes).toEqual([]);
    expect(result.outcome).toBe('invalid');
    expect(result.error).toBe(
      'You can only verify contact details for your own registration.'
    );
    expectNoSecrets(result, ['anon@example.com', 'anon_browser_1', '+15555550177']);
  });

  it('claimInviteRegistrationAction returns only the claim allowlist and writes the caller invitee', async () => {
    const inviteeA = issueInviteClaimToken();
    const inviteeB = issueInviteClaimToken();
    expect(inviteeA.tokenHash).not.toBe(inviteeB.tokenHash);
    const inviteeUpdateMany = vi.fn(async (args: unknown) => {
      mocks.writes.push({ model: 'invitee', method: 'updateMany', args });
      return { count: 1 };
    });
    const registrationUpdate = vi.fn(async (args: unknown) => {
      mocks.writes.push({ model: 'registration', method: 'update', args });
      return {};
    });
    const answerCreateMany = vi.fn(async (args: unknown) => {
      mocks.writes.push({ model: 'registrationAnswer', method: 'createMany', args });
      return { count: 0 };
    });
    mocks.bag.tx = {
      $queryRaw: vi.fn(async () => []),
      invitee: {
        findUnique: vi.fn(async (args: { where: { claimTokenHash: string } }) => {
          if (args.where.claimTokenHash === inviteeA.tokenHash) {
            return {
              id: 'invitee-a',
              status: 'INVITED',
              suppressed: false,
              claimTokenHash: inviteeA.tokenHash,
              claimTokenExpiresAt: null,
              registrationId: null,
              openedAt: null,
              email: 'other-invitee@example.com',
              organizerNote: 'invitee-secret-note',
              inviteList: {
                id: 'list-1',
                eventId: 'event-1',
                event: { id: 'event-1', slug: 'summit', name: 'Summit' },
              },
            };
          }
          if (args.where.claimTokenHash === inviteeB.tokenHash) {
            return {
              id: 'invitee-b',
              email: 'b-secret@example.com',
              status: 'INVITED',
              suppressed: false,
              registrationId: null,
              inviteList: {
                eventId: 'event-1',
                event: { id: 'event-1', slug: 'summit', name: 'Summit' },
              },
            };
          }
          return null;
        }),
        updateMany: inviteeUpdateMany,
      },
      ticketType: {
        findFirst: vi.fn(async () => ({ id: 'ticket-1', price: 0, name: 'Guest' })),
      },
      registrationQuestion: { findMany: vi.fn(async () => []) },
      registration: {
        findFirst: vi.fn(async () => null),
        update: registrationUpdate,
      },
      registrationAnswer: { createMany: answerCreateMany },
    };

    const result = await claimInviteRegistrationAction({
      claimToken: inviteeA.token,
      eventSlug: 'summit',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      ticketTypeId: 'ticket-1',
    });

    expectBefore('rl:public:invite-claim:publicForm', 'bot');
    expectBefore('bot', 'runInventoryTransaction');
    expect(result).toMatchObject({
      data: {
        registrationId: 'reg-created',
        eventId: 'event-1',
        eventSlug: 'summit',
      },
    });
    if (!('data' in result) || !result.data) throw new Error('expected a successful claim');
    expect(sortedKeys(result)).toEqual(['data']);
    expect(sortedKeys(result.data)).toEqual([
      'confirmationToken',
      'eventId',
      'eventSlug',
      'registrationId',
    ]);
    expect(typeof result.data.confirmationToken).toBe('string');
    expectNoSecrets(result, [
      'victim@example.com',
      'secret-organizer-note',
      'other-invitee@example.com',
      'invitee-secret-note',
      'b-secret@example.com',
      'user_other',
      'invite_claim_invitee-a',
    ]);
    expect(mocks.createRegistration).toHaveBeenCalledTimes(1);
    expect(mocks.createRegistration).toHaveBeenCalledWith(
      mocks.bag.tx,
      expect.objectContaining({
        data: expect.objectContaining({
          email: 'ada@example.com',
          clerkUserId: 'invite_claim_invitee-a',
          eventId: 'event-1',
        }),
      })
    );
    expect(inviteeUpdateMany).toHaveBeenCalledTimes(1);
    expect(inviteeUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'invitee-a' }),
      })
    );
    expect(JSON.stringify(inviteeUpdateMany.mock.calls)).not.toContain('invitee-b');
    expect(registrationUpdate).not.toHaveBeenCalled();
    expect(answerCreateMany).not.toHaveBeenCalled();
  });

  it('markInviteOpenedByToken updates only the hashed invitee and returns undefined', async () => {
    const inviteeA = issueInviteClaimToken();
    const inviteeB = issueInviteClaimToken();
    mocks.bag.inviteesByHash.set(inviteeA.tokenHash, {
      id: 'invitee-a',
      status: 'INVITED',
      suppressed: false,
      openedAt: null,
      registrationId: null,
      claimTokenExpiresAt: null,
      claimTokenHash: inviteeA.tokenHash,
      email: 'invitee@example.com',
      inviteList: { event: { slug: 'summit' } },
    });
    mocks.bag.inviteesByHash.set(inviteeB.tokenHash, {
      id: 'invitee-b',
      status: 'INVITED',
      suppressed: false,
      openedAt: null,
      registrationId: null,
      claimTokenExpiresAt: null,
      claimTokenHash: inviteeB.tokenHash,
      email: 'other-invitee@example.com',
      inviteList: { event: { slug: 'summit' } },
    });

    const result = await markInviteOpenedByToken(inviteeA.token, 'summit');

    expectBefore('rl:public:invite-opened:publicForm', 'prisma.invitee.findUnique');
    expect(result).toBeUndefined();
    expectNoSecrets(result, ['invitee@example.com', 'other-invitee@example.com']);
    expect(mocks.inviteeUpdate).toHaveBeenCalledTimes(1);
    const update = mocks.inviteeUpdate.mock.calls[0]?.[0];
    expect(update?.where).toEqual({ id: 'invitee-a' });
    expect(Object.keys(update?.data ?? {}).sort()).toEqual(['openedAt', 'status']);
    expect(update?.data.status).toBe('OPENED');
    expect(update?.data.openedAt).toBeInstanceOf(Date);
    expect(JSON.stringify(mocks.writes)).not.toContain('invitee-b');
  });

  it('markInviteOpenedByToken writes nothing when rate limited', async () => {
    const inviteeA = issueInviteClaimToken();
    mocks.assertPublicActionRateLimit.mockImplementationOnce(
      async (bucket: string, preset: string) => {
        mocks.order.push(`rl:${bucket}:${preset}`);
        return { ok: false, error: 'limited' };
      }
    );

    const result = await markInviteOpenedByToken(inviteeA.token, 'summit');

    expect(result).toBeUndefined();
    expect(mocks.inviteeFindUnique).not.toHaveBeenCalled();
    expect(mocks.inviteeUpdate).not.toHaveBeenCalled();
    expect(mocks.writes).toEqual([]);
  });

  it('claimCfpReviewerInviteAction returns only the reviewer allowlist for that reviewer', async () => {
    const issued = issueCfpReviewerInviteToken({
      reviewerId: 'rev_a',
      eventId: 'event_1',
      jti: 'jti_a',
    });
    mocks.bag.reviewersById.set('rev_a', {
      id: 'rev_a',
      email: 'reviewer-secret@example.com',
      status: 'INVITED',
      clerkUserId: null,
      inviteTokenJti: issued.jti,
      inviteTokenExpiresAt: issued.expiresAt,
      inviteTokenUsedAt: null,
      eventId: 'event_1',
      privateNote: 'reviewer-private-note',
    });
    mocks.bag.reviewersById.set('rev_b', {
      id: 'rev_b',
      email: 'other-reviewer@example.com',
      status: 'INVITED',
      clerkUserId: null,
      inviteTokenJti: 'jti_b',
      inviteTokenExpiresAt: issued.expiresAt,
      inviteTokenUsedAt: null,
      eventId: 'event_1',
    });

    const result = await claimCfpReviewerInviteAction({
      eventSlug: 'summit',
      token: issued.token,
    });

    expectBefore('rl:public:reviewer-invite-claim:publicForm', 'bot');
    expectBefore('bot', 'prisma.event.findUnique');
    expect(result).toEqual({
      success: true,
      eventSlug: 'summit',
      eventName: 'Summit',
      alreadyActive: false,
      linkedClerk: false,
    });
    expect(sortedKeys(result)).toEqual([
      'alreadyActive',
      'eventName',
      'eventSlug',
      'linkedClerk',
      'success',
    ]);
    expectNoSecrets(result, [
      'reviewer-secret@example.com',
      'other-reviewer@example.com',
      'reviewer-private-note',
      'event-secret',
    ]);
    expect(mocks.reviewerUpdateMany).toHaveBeenCalledTimes(1);
    expect(mocks.reviewerUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'rev_a' }),
      })
    );
    expect(JSON.stringify(mocks.reviewerUpdateMany.mock.calls)).not.toContain('rev_b');
  });

  it('claimSponsorCompTicketAction does not spread claimCompTicket fields', async () => {
    const result = await claimSponsorCompTicketAction({
      claimToken: 'a'.repeat(43),
      eventSlug: 'summit',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
    });

    expectBefore('rl:public:sponsor-claim:publicForm', 'bot');
    expectBefore('bot', 'claimComp');
    expect(result.error).toBeUndefined();
    if (!('data' in result) || !result.data) throw new Error('expected sponsor claim data');
    expect(sortedKeys(result)).toEqual(['data']);
    expect(sortedKeys(result.data)).toEqual([
      'confirmationToken',
      'eventId',
      'eventSlug',
      'registrationId',
    ]);
    expect(result.data).toMatchObject({
      registrationId: 'reg_comp',
      eventId: 'event_1',
      eventSlug: 'summit',
    });
    expect(result.data.confirmationToken).not.toBe('should-not-pass-through-raw');
    expectNoSecrets(result, ['victim@example.com', 'comp-secret-note', 'ada@example.com']);
  });
});
