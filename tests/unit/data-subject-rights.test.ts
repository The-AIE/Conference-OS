/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  anonymizeEmail,
  eraseDataSubject,
  exportDataSubject,
  filterExportRowsToSubject,
  isAnonymizedEmail,
  isRegistrationErased,
  normalizeSubjectEmail,
  REDACTED_NAME,
  registrationErasureUpdate,
  subjectEmailLookupValues,
  type DataSubjectDb,
} from '../../src/lib/data-subject-rights';

function makeReg(overrides: Record<string, unknown> = {}) {
  return {
    id: 'reg_subject',
    eventId: 'evt_1',
    ticketTypeId: 'tt_1',
    clerkUserId: 'user_subject',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@example.com',
    phone: '+15551212',
    organization: 'Analytical Engines',
    jobTitle: 'Mathematician',
    avatarUrl: null,
    xHandle: null,
    linkedinUrl: null,
    smsConsent: null,
    smsConsentAt: null,
    smsConsentSource: null,
    checkInAt: null,
    qrCode: 'qr_1',
    transferTokenHash: 'xfer_hash',
    transferTokenExpiresAt: new Date('2026-08-01'),
    transferLinkSentAt: null,
    transferredAt: null,
    transferCount: 0,
    attributionVisitorId: null,
    firstTouchUtmSource: null,
    firstTouchUtmMedium: null,
    firstTouchUtmCampaign: null,
    firstTouchUtmContent: null,
    firstTouchUtmTerm: null,
    lastTouchUtmSource: null,
    lastTouchUtmMedium: null,
    lastTouchUtmCampaign: null,
    lastTouchUtmContent: null,
    lastTouchUtmTerm: null,
    stripePaymentId: null,
    paidAmountCents: 10000,
    inventoryExpiresAt: null,
    stripeCheckoutSessionId: null,
    ticketOrderId: null,
    discountCodeId: null,
    isScholarship: false,
    emailVerifiedAt: null,
    emailVerifyTokenHash: 'email_tok',
    emailVerifyExpiresAt: new Date('2026-08-01'),
    phoneVerifiedAt: null,
    phoneVerifyCodeHash: 'phone_tok',
    phoneVerifyExpiresAt: new Date('2026-08-01'),
    espSynced: false,
    status: 'CONFIRMED',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    answers: [
      {
        id: 'ans_1',
        registrationId: 'reg_subject',
        questionId: 'q_1',
        value: 'Yes I have allergies',
        question: { id: 'q_1', label: 'Dietary', type: 'TEXT' },
      },
    ],
    event: { id: 'evt_1', name: 'Demo Conf', slug: 'demo' },
    ticketType: { id: 'tt_1', name: 'General' },
    ticketOrder: null,
    scholarshipApplication: null,
    virtualRegistrations: [],
    groupSeat: null,
    ...overrides,
  };
}

function makeOtherReg() {
  return makeReg({
    id: 'reg_other',
    clerkUserId: 'user_other',
    firstName: 'Grace',
    lastName: 'Hopper',
    email: 'grace@example.com',
    phone: '+15559999',
    emailVerifyTokenHash: 'other_tok',
    phoneVerifyCodeHash: 'other_phone',
    answers: [],
  });
}

function createMockDb(seed: {
  registrations?: ReturnType<typeof makeReg>[];
  scholarships?: Array<Record<string, unknown>>;
  virtuals?: Array<Record<string, unknown>>;
  orders?: Array<Record<string, unknown>>;
  seats?: Array<Record<string, unknown>>;
  cfps?: Array<Record<string, unknown>>;
  comms?: Array<Record<string, unknown>>;
}) {
  let registrations = [...(seed.registrations ?? [])];
  const scholarships = [...(seed.scholarships ?? [])];
  const virtuals = [...(seed.virtuals ?? [])];
  const orders = [...(seed.orders ?? [])];
  const seats = [...(seed.seats ?? [])];
  const cfps = [...(seed.cfps ?? [])];
  const comms = [...(seed.comms ?? [])];

  const requests: Array<Record<string, unknown>> = [];
  const audits: Array<Record<string, unknown>> = [];
  let requestSeq = 0;

  const matchesEmailInsensitive = (
    rowEmail: string | null | undefined,
    candidates: string[]
  ) => {
    if (!rowEmail) return false;
    const lower = rowEmail.toLowerCase();
    return candidates.some((c) => c.toLowerCase() === lower);
  };

  const extractEmailCandidates = (where: unknown): string[] => {
    if (!where || typeof where !== 'object') return [];
    const w = where as Record<string, unknown>;
    if (Array.isArray(w.OR)) {
      const emails: string[] = [];
      for (const clause of w.OR) {
        if (!clause || typeof clause !== 'object') continue;
        const c = clause as Record<string, unknown>;
        for (const key of [
          'email',
          'purchaserEmail',
          'billingEmail',
          'inviteEmail',
          'recipientEmail',
        ]) {
          const field = c[key];
          if (field && typeof field === 'object' && 'equals' in field) {
            emails.push(String((field as { equals: string }).equals));
          }
        }
      }
      return emails;
    }
    return [];
  };

  const db = {
    registration: {
      findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> }) => {
        if (!where) return registrations;
        if (where.OR) {
          const emails = extractEmailCandidates(where);
          return registrations.filter((r) =>
            matchesEmailInsensitive(r.email as string, emails)
          );
        }
        if (where.clerkUserId && typeof where.clerkUserId === 'object') {
          const ids = (where.clerkUserId as { in: string[] }).in ?? [];
          const notIn =
            where.id && typeof where.id === 'object'
              ? ((where.id as { notIn?: string[] }).notIn ?? [])
              : [];
          return registrations.filter(
            (r) =>
              ids.includes(r.clerkUserId as string) &&
              !notIn.includes(r.id as string)
          );
        }
        return registrations;
      }),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          const idx = registrations.findIndex((r) => r.id === where.id);
          if (idx < 0) throw new Error('not found');
          registrations[idx] = { ...registrations[idx], ...data };
          return registrations[idx];
        }
      ),
    },
    registrationAnswer: {
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    scholarshipApplication: {
      findMany: vi.fn(async ({ where }: { where?: unknown }) => {
        const emails = extractEmailCandidates(where);
        return scholarships.filter((r) =>
          matchesEmailInsensitive(r.email as string, emails)
        );
      }),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          const idx = scholarships.findIndex((r) => r.id === where.id);
          if (idx >= 0) scholarships[idx] = { ...scholarships[idx], ...data };
          return scholarships[idx];
        }
      ),
    },
    virtualRegistration: {
      findMany: vi.fn(async ({ where }: { where?: unknown }) => {
        const emails = extractEmailCandidates(where);
        return virtuals.filter((r) =>
          matchesEmailInsensitive(r.email as string, emails)
        );
      }),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          const idx = virtuals.findIndex((r) => r.id === where.id);
          if (idx >= 0) virtuals[idx] = { ...virtuals[idx], ...data };
          return virtuals[idx];
        }
      ),
    },
    ticketOrder: {
      findMany: vi.fn(async ({ where }: { where?: unknown }) => {
        const emails = extractEmailCandidates(where);
        return orders.filter(
          (r) =>
            matchesEmailInsensitive(r.purchaserEmail as string, emails) ||
            matchesEmailInsensitive(r.billingEmail as string, emails)
        );
      }),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          const idx = orders.findIndex((r) => r.id === where.id);
          if (idx >= 0) orders[idx] = { ...orders[idx], ...data };
          return orders[idx];
        }
      ),
    },
    groupSeat: {
      findMany: vi.fn(async () => seats),
      update: vi.fn(async () => ({})),
    },
    cfpSubmission: {
      findMany: vi.fn(async ({ where }: { where?: unknown }) => {
        const emails = extractEmailCandidates(where);
        return cfps.filter((r) =>
          matchesEmailInsensitive(r.email as string, emails)
        );
      }),
      update: vi.fn(async () => ({})),
    },
    speakerComm: {
      findMany: vi.fn(async () => comms),
      update: vi.fn(async () => ({})),
    },
    dataSubjectRequest: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        requestSeq += 1;
        const row = {
          id: `dsr_${requestSeq}`,
          ...data,
          requestedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        requests.push(row);
        return row;
      }),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          const idx = requests.findIndex((r) => r.id === where.id);
          if (idx >= 0) requests[idx] = { ...requests[idx], ...data };
          return requests[idx];
        }
      ),
    },
    auditLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `audit_${audits.length + 1}`, ...data };
        audits.push(row);
        return row;
      }),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn(db)
    ),
    _state: {
      get registrations() {
        return registrations;
      },
      setRegistrations(next: ReturnType<typeof makeReg>[]) {
        registrations = next;
      },
      requests,
      audits,
    },
  };

  return db as unknown as DataSubjectDb & {
    _state: {
      registrations: ReturnType<typeof makeReg>[];
      setRegistrations: (next: ReturnType<typeof makeReg>[]) => void;
      requests: Array<Record<string, unknown>>;
      audits: Array<Record<string, unknown>>;
    };
  };
}

describe('data-subject pure helpers', () => {
  it('normalizes and hashes email deterministically for anonymization', () => {
    expect(normalizeSubjectEmail('  Ada@Example.COM ')).toBe('ada@example.com');
    const a = anonymizeEmail('ada@example.com');
    const b = anonymizeEmail('  ADA@example.com ');
    expect(a).toBe(b);
    expect(a).toMatch(/^erased\+[0-9a-f]{12}@erased\.invalid$/);
    expect(isAnonymizedEmail(a)).toBe(true);
    expect(isAnonymizedEmail('ada@example.com')).toBe(false);
  });

  it('builds registration erasure payload clearing verify tokens', () => {
    const data = registrationErasureUpdate('ada@example.com');
    expect(data.firstName).toBe(REDACTED_NAME);
    expect(data.lastName).toBe(REDACTED_NAME);
    expect(data.email).toBe(anonymizeEmail('ada@example.com'));
    expect(data.phone).toBeNull();
    expect(data.emailVerifyTokenHash).toBeNull();
    expect(data.phoneVerifyCodeHash).toBeNull();
    expect(data.transferTokenHash).toBeNull();
  });

  it('detects already-erased registrations for idempotency', () => {
    const erasedEmail = anonymizeEmail('ada@example.com');
    expect(
      isRegistrationErased({
        firstName: REDACTED_NAME,
        lastName: REDACTED_NAME,
        email: erasedEmail,
        phone: null,
        emailVerifyTokenHash: null,
        phoneVerifyCodeHash: null,
        transferTokenHash: null,
      })
    ).toBe(true);
    expect(
      isRegistrationErased({
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        phone: null,
        emailVerifyTokenHash: null,
        phoneVerifyCodeHash: null,
      })
    ).toBe(false);
  });

  it('filters export rows to subject email / clerk ids only', () => {
    const rows = [
      { email: 'ada@example.com', clerkUserId: 'u1' },
      { email: 'grace@example.com', clerkUserId: 'u2' },
      { email: 'other@example.com', clerkUserId: 'u1' },
    ];
    const filtered = filterExportRowsToSubject(
      rows,
      'ada@example.com',
      new Set(['u1'])
    );
    expect(filtered.map((r) => r.email)).toEqual([
      'ada@example.com',
      'other@example.com',
    ]);
    expect(filtered.some((r) => r.email === 'grace@example.com')).toBe(false);
  });

  it('includes anonymized form in subject email lookup', () => {
    const values = subjectEmailLookupValues('ada@example.com');
    expect(values).toContain('ada@example.com');
    expect(values).toContain(anonymizeEmail('ada@example.com'));
  });
});

describe('exportDataSubject', () => {
  it('returns the subject registrations and NOT other subjects', async () => {
    const db = createMockDb({
      registrations: [makeReg(), makeOtherReg()],
    });

    const result = await exportDataSubject(db, {
      subjectEmail: 'ada@example.com',
      requestedByClerkId: 'admin_1',
    });

    expect(result.status).toBe('COMPLETED');
    expect(result.alreadyEmpty).toBe(false);
    const emails = (result.bundle.registrations as Array<{ email: string }>).map(
      (r) => r.email
    );
    expect(emails).toEqual(['ada@example.com']);
    expect(emails).not.toContain('grace@example.com');
    expect(result.json).toContain('ada@example.com');
    expect(result.json).not.toContain('grace@example.com');
    expect(result.csv).toContain('ada@example.com');
    expect(result.csv).not.toContain('grace@example.com');

    const request = db._state.requests[0];
    expect(request.type).toBe('EXPORT');
    expect(request.status).toBe('COMPLETED');
    expect(db._state.audits[0].action).toBe('data_subject.export');
  });
});

describe('eraseDataSubject', () => {
  it('anonymizes PII fields, writes AuditLog, marks request COMPLETED', async () => {
    const subject = makeReg();
    const other = makeOtherReg();
    const db = createMockDb({ registrations: [subject, other] });

    const result = await eraseDataSubject(db, {
      subjectEmail: 'ada@example.com',
      requestedByClerkId: 'admin_1',
      confirm: true,
    });

    expect(result.status).toBe('COMPLETED');
    expect(result.alreadyErased).toBe(false);
    expect(result.registrationsUpdated).toBe(1);
    expect(result.anonymizedEmail).toBe(anonymizeEmail('ada@example.com'));

    const updated = db._state.registrations.find((r) => r.id === 'reg_subject')!;
    expect(updated.firstName).toBe(REDACTED_NAME);
    expect(updated.lastName).toBe(REDACTED_NAME);
    expect(updated.email).toBe(anonymizeEmail('ada@example.com'));
    expect(updated.phone).toBeNull();
    expect(updated.emailVerifyTokenHash).toBeNull();
    expect(updated.phoneVerifyCodeHash).toBeNull();
    expect(updated.transferTokenHash).toBeNull();
    // Financial / non-PII integrity preserved
    expect(updated.paidAmountCents).toBe(10000);
    expect(updated.status).toBe('CONFIRMED');
    expect(updated.qrCode).toBe('qr_1');

    // Other subject untouched
    const otherUpdated = db._state.registrations.find(
      (r) => r.id === 'reg_other'
    )!;
    expect(otherUpdated.firstName).toBe('Grace');
    expect(otherUpdated.email).toBe('grace@example.com');
    expect(otherUpdated.emailVerifyTokenHash).toBe('other_tok');

    expect(db.registrationAnswer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { registrationId: 'reg_subject' },
        data: { value: '[redacted]' },
      })
    );

    const request = db._state.requests[0];
    expect(request.type).toBe('ERASURE');
    expect(request.status).toBe('COMPLETED');

    const audit = db._state.audits[0];
    expect(audit.action).toBe('data_subject.erasure');
    expect(audit.entityType).toBe('DataSubjectRequest');
    expect(audit.entityId).toBe(request.id);
    expect(audit.actorId).toBe('admin_1');
  });

  it('is idempotent: second erasure is a no-op success', async () => {
    const subject = makeReg();
    const db = createMockDb({ registrations: [subject] });

    const first = await eraseDataSubject(db, {
      subjectEmail: 'ada@example.com',
      requestedByClerkId: 'admin_1',
      confirm: true,
    });
    expect(first.registrationsUpdated).toBe(1);
    expect(first.alreadyErased).toBe(false);

    const afterFirst = {
      ...db._state.registrations.find((r) => r.id === 'reg_subject')!,
    };

    const second = await eraseDataSubject(db, {
      subjectEmail: 'ada@example.com',
      requestedByClerkId: 'admin_1',
      confirm: true,
    });

    expect(second.status).toBe('COMPLETED');
    expect(second.alreadyErased).toBe(true);
    expect(second.registrationsUpdated).toBe(0);

    const afterSecond = db._state.registrations.find(
      (r) => r.id === 'reg_subject'
    )!;
    expect(afterSecond.email).toBe(afterFirst.email);
    expect(afterSecond.firstName).toBe(REDACTED_NAME);

    // Two COMPLETED erasure requests in the ledger
    const erasureRequests = db._state.requests.filter(
      (r) => r.type === 'ERASURE'
    );
    expect(erasureRequests).toHaveLength(2);
    expect(erasureRequests.every((r) => r.status === 'COMPLETED')).toBe(true);
    expect(db._state.audits.filter((a) => a.action === 'data_subject.erasure')).toHaveLength(
      2
    );
  });
});
