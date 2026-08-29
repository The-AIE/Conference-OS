/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from 'vitest';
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
  type DataSubjectTransactionalDb,
  ERASE_DATA_SUBJECT_TX_TIMEOUT_MS,
  ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS,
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
    $transaction: vi.fn(
      async (
        fn: (tx: unknown) => Promise<unknown>,
        _options?: { timeout?: number; maxWait?: number }
      ) => {
        const snapRegs = registrations.map((r) => ({ ...r }));
        const snapScholarships = scholarships.map((r) => ({ ...r }));
        const snapVirtuals = virtuals.map((r) => ({ ...r }));
        const snapOrders = orders.map((r) => ({ ...r }));
        const snapSeats = seats.map((r) => ({ ...r }));
        const snapCfps = cfps.map((r) => ({ ...r }));
        const snapComms = comms.map((r) => ({ ...r }));
        const snapRequests = requests.map((r) => ({ ...r }));
        const snapAudits = audits.map((r) => ({ ...r }));
        try {
          return await fn(db);
        } catch (error) {
          registrations.splice(0, registrations.length, ...snapRegs);
          scholarships.splice(0, scholarships.length, ...snapScholarships);
          virtuals.splice(0, virtuals.length, ...snapVirtuals);
          orders.splice(0, orders.length, ...snapOrders);
          seats.splice(0, seats.length, ...snapSeats);
          cfps.splice(0, cfps.length, ...snapCfps);
          comms.splice(0, comms.length, ...snapComms);
          requests.splice(0, requests.length, ...snapRequests);
          audits.splice(0, audits.length, ...snapAudits);
          throw error;
        }
      }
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

  return db as unknown as DataSubjectTransactionalDb &
    DataSubjectDb & {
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

  it('commits COMPLETED receipt and audit inside the same transaction as erasure', async () => {
    const db = createMockDb({ registrations: [makeReg()] });
    let statusInsideTx: unknown;
    let auditCountInsideTx = 0;
    let txOptions: { timeout?: number; maxWait?: number } | undefined;
    const innerTx = vi.mocked(db.$transaction).getMockImplementation()!;
    vi.mocked(db.$transaction).mockImplementation(async (fn, options) => {
      txOptions = options as { timeout?: number; maxWait?: number };
      const result = await innerTx(fn, options);
      statusInsideTx = db._state.requests[0]?.status;
      auditCountInsideTx = db._state.audits.length;
      return result;
    });

    const result = await eraseDataSubject(db, {
      subjectEmail: 'ada@example.com',
      requestedByClerkId: 'admin_1',
      confirm: true,
    });

    expect(result.status).toBe('COMPLETED');
    expect(txOptions).toEqual({
      timeout: ERASE_DATA_SUBJECT_TX_TIMEOUT_MS,
      maxWait: ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS,
    });
    expect(statusInsideTx).toBe('COMPLETED');
    expect(auditCountInsideTx).toBe(1);
    expect(db._state.requests[0]?.status).toBe('COMPLETED');
    expect(db._state.audits[0]?.action).toBe('data_subject.erasure');
  });

  // Round-2 review: the original version of this test threw on the FIRST
  // mutation, so nothing had been written yet and the "rolled back"
  // assertions passed vacuously even against a $transaction mock with no
  // rollback behavior. The failure is now injected AFTER the registration
  // mutation has really applied, and the test first proves the earlier
  // write was visible mid-tx, then proves rollback restored it.
  it('rolls back the already-applied registration redaction when a LATER erasure step throws', async () => {
    const db = createMockDb({ registrations: [makeReg()] });
    const answersUpdate = db.registrationAnswer.updateMany as unknown as ReturnType<
      typeof vi.fn
    >;
    let regRedactedWhenLaterStepRan: boolean | undefined;
    answersUpdate.mockImplementationOnce(() => {
      // Prove the earlier registration mutation genuinely applied before
      // the failure -- the rollback assertion below is only meaningful if
      // there was something to roll back.
      const reg = db._state.registrations.find((r) => r.id === 'reg_subject');
      regRedactedWhenLaterStepRan = reg?.email !== 'ada@example.com';
      throw new Error('mid-erasure boom');
    });

    await expect(
      eraseDataSubject(db, {
        subjectEmail: 'ada@example.com',
        requestedByClerkId: 'admin_1',
        confirm: true,
      })
    ).rejects.toThrow('mid-erasure boom');

    expect(regRedactedWhenLaterStepRan).toBe(true);

    const rolledBack = db._state.registrations.find(
      (r) => r.id === 'reg_subject'
    )!;
    expect(rolledBack.firstName).toBe('Ada');
    expect(rolledBack.email).toBe('ada@example.com');
    expect(rolledBack.phone).toBe('+15551212');

    const request = db._state.requests[0];
    expect(request.status).toBe('FAILED');
    expect(request.notes).toMatch(/mid-erasure boom/);

    const requestUpdate = db.dataSubjectRequest.update as unknown as ReturnType<
      typeof vi.fn
    >;
    const completedWrites = requestUpdate.mock.calls.filter((call) => {
      const arg = call[0] as { data?: { status?: string } } | undefined;
      return arg?.data?.status === 'COMPLETED';
    });
    expect(completedWrites).toHaveLength(0);
    expect(db._state.audits).toHaveLength(0);
  });

  it('an audit-insert failure rolls back the COMPLETED receipt and every erasure write', async () => {
    const db = createMockDb({ registrations: [makeReg()] });
    const auditCreate = db.auditLog.create as unknown as ReturnType<typeof vi.fn>;
    auditCreate.mockImplementationOnce(() => {
      throw new Error('audit boom');
    });

    await expect(
      eraseDataSubject(db, {
        subjectEmail: 'ada@example.com',
        requestedByClerkId: 'admin_1',
        confirm: true,
      })
    ).rejects.toThrow('audit boom');

    // An attempted COMPLETED receipt must not survive the rollback: the
    // subject's data is restored and the request lands FAILED, never
    // COMPLETED-without-audit.
    const reg = db._state.registrations.find((r) => r.id === 'reg_subject')!;
    expect(reg.email).toBe('ada@example.com');
    expect(db._state.requests[0]?.status).toBe('FAILED');
    expect(db._state.audits).toHaveLength(0);
  });
});

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === '"') {
      let field = '';
      i += 1;
      while (i < line.length) {
        if (line[i] === '"') {
          if (line[i + 1] === '"') {
            field += '"';
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        field += line[i];
        i += 1;
      }
      fields.push(field);
      if (line[i] === ',') i += 1;
    } else {
      const comma = line.indexOf(',', i);
      if (comma === -1) {
        fields.push(line.slice(i));
        break;
      }
      fields.push(line.slice(i, comma));
      i = comma + 1;
    }
  }
  return fields;
}

function parseExportCsvRow(csv: string): Record<string, string> {
  const [headerLine, dataLine] = csv.split('\n');
  const headers = parseCsvLine(headerLine ?? '');
  const values = parseCsvLine(dataLine ?? '');
  const row: Record<string, string> = {};
  for (let i = 0; i < headers.length; i += 1) {
    row[headers[i]!] = values[i] ?? '';
  }
  return row;
}

async function exportCsvFor(overrides: Record<string, unknown> = {}) {
  const db = createMockDb({
    registrations: [makeReg(overrides)],
  });
  const result = await exportDataSubject(db, {
    subjectEmail: 'ada@example.com',
    requestedByClerkId: 'admin_1',
  });
  return result.csv;
}

describe('DSAR CSV formula injection', () => {
  it('prefixes a firstName starting with =', async () => {
    const payload = '=HYPERLINK("http://evil","click")';
    const csv = await exportCsvFor({ firstName: payload });
    const row = parseExportCsvRow(csv);
    expect(row.firstName).toBe(`'${payload}`);
  });

  it('prefixes a firstName starting with +', async () => {
    const payload = "+cmd|'/c calc'!A1";
    const csv = await exportCsvFor({ firstName: payload });
    const row = parseExportCsvRow(csv);
    expect(row.firstName).toBe(`'${payload}`);
  });

  it('prefixes a jobTitle starting with - even when it looks like -1 IQ', async () => {
    const payload = '-1 IQ';
    const csv = await exportCsvFor({ jobTitle: payload });
    const row = parseExportCsvRow(csv);
    expect(row.jobTitle).toBe(`'${payload}`);
  });

  it('prefixes a firstName starting with @', async () => {
    const payload = '@SUM(A1)';
    const csv = await exportCsvFor({ firstName: payload });
    const row = parseExportCsvRow(csv);
    expect(row.firstName).toBe(`'${payload}`);
  });

  it('prefixes a firstName starting with tab', async () => {
    const payload = '\tSUM(A1)';
    const csv = await exportCsvFor({ firstName: payload });
    const row = parseExportCsvRow(csv);
    expect(row.firstName).toBe(`'${payload}`);
  });

  it('prefixes a firstName starting with CR', async () => {
    const payload = '\rHYPERLINK("http://evil")';
    const csv = await exportCsvFor({ firstName: payload });
    const row = parseExportCsvRow(csv);
    expect(row.firstName).toBe(`'${payload}`);
  });

  it('leaves a firstName with no trigger character byte-for-byte unchanged', async () => {
    const csv = await exportCsvFor({
      firstName: 'Ada',
      phone: '555-1212',
    });
    expect(csv).toBe(
      [
        'registrationId,eventSlug,eventName,firstName,lastName,email,phone,organization,jobTitle,status,clerkUserId,createdAt',
        'reg_subject,demo,Demo Conf,Ada,Lovelace,ada@example.com,555-1212,Analytical Engines,Mathematician,CONFIRMED,user_subject,2026-01-01T00:00:00.000Z',
      ].join('\n')
    );
  });

  it('applies formula prefix then CSV quoting when a value starts with = and contains a comma', async () => {
    const payload = '=1,2';
    const csv = await exportCsvFor({ firstName: payload });
    const row = parseExportCsvRow(csv);
    expect(row.firstName).toBe(`'${payload}`);
    expect(csv).toContain(`"'=1,2"`);
  });

  it('applies formula prefix then CSV quoting when a value starts with = and contains a quote', async () => {
    const payload = '="x"';
    const csv = await exportCsvFor({ firstName: payload });
    const row = parseExportCsvRow(csv);
    expect(row.firstName).toBe(`'${payload}`);
    expect(csv).toContain(`"'=""x"""`);
  });

  it('neutralizes trigger values in organization, jobTitle, phone, lastName, and eventName', async () => {
    const payload = '=HYPERLINK("http://evil","click")';
    const csv = await exportCsvFor({
      lastName: payload,
      phone: payload,
      organization: payload,
      jobTitle: payload,
      event: { id: 'evt_1', name: payload, slug: 'demo' },
    });
    const row = parseExportCsvRow(csv);
    expect(row.lastName).toBe(`'${payload}`);
    expect(row.phone).toBe(`'${payload}`);
    expect(row.organization).toBe(`'${payload}`);
    expect(row.jobTitle).toBe(`'${payload}`);
    expect(row.eventName).toBe(`'${payload}`);
  });
});
