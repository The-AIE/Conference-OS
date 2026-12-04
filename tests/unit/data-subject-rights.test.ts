/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

vi.mock('@/lib/identity/provider', () => ({ findUserIdsWithVerifiedEmail: vi.fn(async () => ['user_subject']), findVerifiedEmailsForUser: vi.fn() }));
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { findUserIdsWithVerifiedEmail, findVerifiedEmailsForUser } from '@/lib/identity/provider';
beforeEach(() => {
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(['user_subject']);
  vi.mocked(findVerifiedEmailsForUser).mockResolvedValue(subjectEmailLookupValues('ada@example.com').concat('nobody@example.com'));
});

vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/inngest/client', () => ({
  inngest: { createFunction: () => ({}) },
}));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    appError: vi.fn(),
  }),
  redactEmail: (email: string) => {
    const at = email.lastIndexOf('@');
    return at > 0 ? `***@${email.slice(at + 1)}` : '[invalid]';
  },
}));

import {
  anonymizeEmail,
  eraseDataSubject,
  exportDataSubject,
  filterExportRowsToSubject,
  isAnonymizedEmail,
  isRegistrationErased,
  isVolunteerProfileErased,
  normalizeSubjectEmail,
  REDACTED_NAME,
  REDACTED_VOLUNTEER_GRANT_TEXT,
  registrationErasureUpdate,
  subjectEmailLookupValues,
  VOLUNTEER_WAIVER_ERASURE_MANUAL_REVIEW_ERROR,
  volunteerErasedAlias,
  type DataSubjectDb,
  type DataSubjectTransactionalDb,
  ERASE_DATA_SUBJECT_TX_TIMEOUT_MS,
  ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS,
} from '../../src/lib/data-subject-rights';
import { catalogFixture } from './erasure-legacy-fixture';
import { registrationsToCsv } from '@/lib/data-subject-rights/export-serialize';
import { SubjectExportError } from '@/lib/data-subject-rights/export-error';
import { exportDatabase } from '../helpers/data-subject-export-db';
import { Prisma } from '@prisma/client';
import { anonymizeEmail as keyedAlias, subjectLedgerKey } from '@/lib/data-subject-rights/alias';
import {
  DSAR_STALE_PROCESSING_MS,
  flagStaleProcessingDataSubjectRequests,
  type DsarWatchdogDb,
  type DsarWatchdogTx,
} from '../../src/inngest/data-subject-request-watchdog';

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
    registrationSource: 'NATIVE', isMediaCredential: false,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    answers: [
      {
        createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-01'),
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

function piiSnapshot(reg: {
  firstName: unknown;
  lastName: unknown;
  email: unknown;
  phone: unknown;
  emailVerifyTokenHash: unknown;
  phoneVerifyCodeHash: unknown;
  transferTokenHash?: unknown;
}) {
  return {
    firstName: String(reg.firstName),
    lastName: String(reg.lastName),
    email: String(reg.email),
    phone: (reg.phone as string | null) ?? null,
    emailVerifyTokenHash: (reg.emailVerifyTokenHash as string | null) ?? null,
    phoneVerifyCodeHash: (reg.phoneVerifyCodeHash as string | null) ?? null,
    transferTokenHash: (reg.transferTokenHash as string | null) ?? null,
  };
}

const ERASE_INPUT = {
  subjectEmail: 'ada@example.com',
  requestedByClerkId: 'admin_1',
  confirm: true as const,
};

function makeScholarship(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sch_subject',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@example.com',
    phone: '+15551212',
    organization: 'Analytical Engines',
    linkedinUrl: 'https://linkedin.com/in/ada',
    xHandle: '@ada',
    referredBy: 'Babbage',
    categoryDetail: 'student',
    careerSituation: 'between roles',
    whyAttending: 'to learn',
    ...overrides,
  };
}

/**
 * Watchdog adapter over the same in-memory DataSubjectRequest rows the
 * erasure mock owns. Reuses flagStaleProcessingDataSubjectRequests (the
 * same entry the watchdog test file calls) rather than re-deriving the
 * PROCESSING / updatedAt predicate.
 */
function watchdogDbFromRequests(
  requests: Array<Record<string, unknown>>
): DsarWatchdogDb {
  return {
    dataSubjectRequest: {
      findMany: async (args) => {
        const where = args.where as {
          status?: string;
          updatedAt?: { lt?: Date };
        };
        const cutoff = where.updatedAt?.lt;
        return requests
          .filter((row) => {
            if (where.status !== undefined && row.status !== where.status) {
              return false;
            }
            if (
              cutoff instanceof Date &&
              row.updatedAt instanceof Date &&
              !(row.updatedAt < cutoff)
            ) {
              return false;
            }
            return true;
          })
          .map((row) => ({
            id: String(row.id),
            type: String(row.type),
            status: String(row.status),
            subjectEmail: String(row.subjectEmail),
            requestedAt: row.requestedAt as Date,
            updatedAt: row.updatedAt as Date,
          }));
      },
    },
    $transaction: async <T,>(fn: (tx: DsarWatchdogTx) => Promise<T>) => {
      return fn({
        dataSubjectRequest: {
          updateMany: async (args) => {
            const where = args.where as { id?: string; status?: string };
            const data = args.data as Record<string, unknown>;
            const idx = requests.findIndex(
              (row) => row.id === where.id && row.status === where.status
            );
            if (idx < 0) return { count: 0 };
            requests[idx] = { ...requests[idx], ...data };
            return { count: 1 };
          },
        },
        auditLog: {
          create: async () => ({ id: 'watchdog_audit' }),
        },
      });
    },
  };
}

function createMockDb(seed: {
  registrations?: ReturnType<typeof makeReg>[];
  scholarships?: Array<Record<string, unknown>>;
  virtuals?: Array<Record<string, unknown>>;
  orders?: Array<Record<string, unknown>>;
  seats?: Array<Record<string, unknown>>;
  cfps?: Array<Record<string, unknown>>;
  comms?: Array<Record<string, unknown>>;
  volunteerProfiles?: Array<Record<string, unknown>>;
  volunteerBenefitGrants?: Array<Record<string, unknown>>;
  volunteerWaiverAcceptances?: Array<Record<string, unknown>>;
}) {
  let registrations = [...(seed.registrations ?? [])];
  const scholarships = [...(seed.scholarships ?? [])];
  const virtuals = [...(seed.virtuals ?? [])];
  const orders = [...(seed.orders ?? [])];
  const seats = [...(seed.seats ?? [])];
  const cfps = [...(seed.cfps ?? [])];
  const comms = [...(seed.comms ?? [])];
  const volunteerProfiles: Array<Record<string, unknown>> = (
    seed.volunteerProfiles ?? []
  ).map((row) => ({
    ...row,
    interests: Array.isArray(row.interests) ? [...row.interests] : [],
  }));
  const volunteerGrants = (seed.volunteerBenefitGrants ?? []).map((row) => ({
    ...row,
  }));
  const volunteerAcceptances = (seed.volunteerWaiverAcceptances ?? []).map(
    (row) => ({ ...row })
  );

  const requests: Array<Record<string, unknown>> = [];
  const audits: Array<Record<string, unknown>> = [];
  const events: Array<Record<string, unknown>> = [];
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
          'emailNormalized',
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

  type Row = Record<string, unknown>;
  type TableBag = {
    registrations: typeof registrations;
    scholarships: typeof scholarships;
    virtuals: typeof virtuals;
    orders: typeof orders;
    seats: typeof seats;
    cfps: typeof cfps;
    comms: typeof comms;
    volunteerProfiles: typeof volunteerProfiles;
    volunteerGrants: typeof volunteerGrants;
    volunteerAcceptances: typeof volunteerAcceptances;
    requests: typeof requests;
    audits: typeof audits;
    events: typeof events;
  };
  let throwNext: { key: string; error: Error | undefined; observe?: (t: TableBag) => void } | null = null;
  const updateById = (rows: Row[], id: string, data: Row) => {
    const idx = rows.findIndex((r) => r.id === id);
    if (idx < 0) throw new Error('not found');
    rows[idx] = { ...rows[idx], ...data };
    return rows[idx];
  };
  const filterSeats = (rows: Row[], where: unknown) => {
    const emails = extractEmailCandidates(where);
    const regIds = new Set<string>();
    for (const clause of (where as { OR?: Row[] } | undefined)?.OR ?? []) {
      for (const id of (clause.registrationId as { in?: string[] } | undefined)?.in ?? []) {
        regIds.add(id);
      }
    }
    if (emails.length === 0 && regIds.size === 0) return rows;
    return rows.filter(
      (seat) =>
        matchesEmailInsensitive(seat.inviteEmail as string, emails) ||
        (typeof seat.registrationId === 'string' && regIds.has(seat.registrationId))
    );
  };
  const emailClauseValues = (
    where: unknown,
    operator: 'equals' | 'startsWith'
  ): string[] => {
    if (!where || typeof where !== 'object') return [];
    const clauses = (where as { OR?: unknown }).OR;
    if (!Array.isArray(clauses)) return [];
    const values: string[] = [];
    for (const clause of clauses) {
      if (!clause || typeof clause !== 'object') continue;
      const record = clause as Record<string, unknown>;
      for (const key of ['email', 'emailNormalized']) {
        const field = record[key];
        if (field && typeof field === 'object' && operator in field) {
          values.push(String((field as Record<string, unknown>)[operator]));
        }
      }
    }
    return values;
  };
  const filterVolunteerProfiles = (rows: Row[], where: unknown) => {
    const equals = emailClauseValues(where, 'equals');
    const prefixes = emailClauseValues(where, 'startsWith');
    if (equals.length === 0 && prefixes.length === 0) return [];
    return rows.filter((row) => {
      const fields = [row.email, row.emailNormalized];
      return fields.some((value) => {
        if (typeof value !== 'string') return false;
        const lower = value.toLowerCase();
        if (equals.some((candidate) => candidate.toLowerCase() === lower)) return true;
        return prefixes.some((prefix) => lower.startsWith(prefix.toLowerCase()));
      });
    });
  };
  const profileIdsIn = (where: unknown): string[] | null => {
    if (!where || typeof where !== 'object') return null;
    const field = (where as Row).profileId;
    if (!field || typeof field !== 'object') return null;
    const ids = (field as { in?: unknown }).in;
    return Array.isArray(ids) ? ids.map((id) => String(id)) : null;
  };
  const filterByProfileId = (rows: Row[], where: unknown) => {
    const ids = profileIdsIn(where);
    if (!ids) return [];
    return rows.filter(
      (row) => typeof row.profileId === 'string' && ids.includes(row.profileId)
    );
  };
  // An unreadable `where` throws. Matching nothing would look like a
  // successful no-op and hide a predicate the mock does not implement.
  const rejectUnreadWhere = (model: string, shape: string): never => {
    throw new Error(`${model}: unrecognized ${shape}`);
  };
  const orClauses = (where: unknown, model: string): Row[] => {
    if (
      !where ||
      typeof where !== 'object' ||
      !Array.isArray((where as { OR?: unknown }).OR)
    ) {
      return rejectUnreadWhere(model, 'where');
    }
    return ((where as { OR: unknown[] }).OR).map((clause) => {
      if (!clause || typeof clause !== 'object') {
        return rejectUnreadWhere(model, 'where');
      }
      return clause as Row;
    });
  };
  const equalsValue = (clause: Row, key: string): string | undefined => {
    const field = clause[key];
    if (!field || typeof field !== 'object' || !('equals' in field)) {
      return undefined;
    }
    return String((field as { equals: unknown }).equals);
  };
  const inValues = (clause: Row, key: string): string[] | undefined => {
    const field = clause[key];
    if (!field || typeof field !== 'object' || !('in' in field)) {
      return undefined;
    }
    const raw = (field as { in?: unknown }).in;
    if (!Array.isArray(raw)) return rejectUnreadWhere(key, 'in');
    return raw.map((value) => String(value));
  };
  const emailEquals = (rowValue: unknown, candidate: string) =>
    typeof rowValue === 'string' &&
    rowValue.toLowerCase() === candidate.toLowerCase();
  const filterOrRows = (
    rows: Row[],
    where: unknown,
    model: string,
    accept: (row: Row, clause: Row) => boolean
  ) => {
    const clauses = orClauses(where, model);
    return rows.filter((row) =>
      clauses.some((clause) => {
        const keys = Object.keys(clause);
        if (keys.length !== 1) return rejectUnreadWhere(model, 'where');
        return accept(row, clause);
      })
    );
  };
  const filterVirtualRows = (rows: Row[], where: unknown) =>
    filterOrRows(rows, where, 'virtualRegistration.findMany', (row, clause) => {
      const email = equalsValue(clause, 'email');
      if (email !== undefined && Object.keys(clause)[0] === 'email') {
        return emailEquals(row.email, email);
      }
      const regIds = inValues(clause, 'registrationId');
      if (regIds && Object.keys(clause)[0] === 'registrationId') {
        return (
          typeof row.registrationId === 'string' &&
          regIds.includes(row.registrationId)
        );
      }
      return rejectUnreadWhere('virtualRegistration.findMany', 'where');
    });
  const filterCfpRows = (rows: Row[], where: unknown) =>
    filterOrRows(rows, where, 'cfpSubmission.findMany', (row, clause) => {
      const email = equalsValue(clause, 'email');
      if (email !== undefined && Object.keys(clause)[0] === 'email') {
        return emailEquals(row.email, email);
      }
      const clerks = inValues(clause, 'clerkUserId');
      if (clerks && Object.keys(clause)[0] === 'clerkUserId') {
        return (
          typeof row.clerkUserId === 'string' && clerks.includes(row.clerkUserId)
        );
      }
      return rejectUnreadWhere('cfpSubmission.findMany', 'where');
    });
  const filterSpeakerRows = (rows: Row[], where: unknown) =>
    filterOrRows(rows, where, 'speakerComm.findMany', (row, clause) => {
      if (Object.keys(clause)[0] !== 'recipientEmail') {
        return rejectUnreadWhere('speakerComm.findMany', 'where');
      }
      const email = equalsValue(clause, 'recipientEmail');
      if (email === undefined) {
        return rejectUnreadWhere('speakerComm.findMany', 'where');
      }
      return emailEquals(row.recipientEmail, email);
    });
  const idsFromUpdateManyWhere = (where: unknown, model: string): string[] => {
    if (!where || typeof where !== 'object') {
      return rejectUnreadWhere(model, 'where');
    }
    const id = (where as { id?: unknown }).id;
    if (typeof id === 'string') return [id];
    if (
      !id ||
      typeof id !== 'object' ||
      !Array.isArray((id as { in?: unknown }).in)
    ) {
      return rejectUnreadWhere(model, 'where');
    }
    return ((id as { in: unknown[] }).in).map((value) => String(value));
  };
  const applyUpdateMany = (
    rows: Row[],
    where: unknown,
    data: Row,
    model: string
  ) => {
    const ids = new Set(idsFromUpdateManyWhere(where, model));
    let count = 0;
    for (let index = 0; index < rows.length; index += 1) {
      const id = rows[index]?.id;
      if (typeof id === 'string' && ids.has(id)) {
        rows[index] = { ...rows[index], ...data };
        count += 1;
      }
    }
    return { count };
  };
  const registrationIdsFromAnswerWhere = (where: unknown): string[] => {
    if (!where || typeof where !== 'object') {
      return rejectUnreadWhere('registrationAnswer.updateMany', 'where');
    }
    const field = (where as { registrationId?: unknown }).registrationId;
    if (typeof field === 'string') return [field];
    if (
      field &&
      typeof field === 'object' &&
      Array.isArray((field as { in?: unknown }).in)
    ) {
      return ((field as { in: unknown[] }).in).map((value) => String(value));
    }
    return rejectUnreadWhere('registrationAnswer.updateMany', 'where');
  };
  const applyAnswerRedaction = (
    regs: typeof registrations,
    where: unknown,
    data: Row
  ) => {
    if (where && typeof where === 'object' && 'id' in where) {
      let count = 0;
      for (const reg of regs) for (const answer of reg.answers ?? []) if (answer.id === (where as { id: string }).id) { Object.assign(answer, data); count++; }
      return { count };
    }
    const ids = new Set(registrationIdsFromAnswerWhere(where));
    let count = 0;
    for (const reg of regs) {
      if (
        typeof reg.id === 'string' &&
        ids.has(reg.id) &&
        Array.isArray(reg.answers)
      ) {
        reg.answers = reg.answers.map((answer) => ({
          ...answer,
          ...data,
        })) as typeof reg.answers;
        count += reg.answers.length;
      }
    }
    return { count };
  };

  const db = {
    registration: {
      findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> }) => {
        if (!where) return registrations;
        if (where.OR) {
          const emails = extractEmailCandidates(where);
          const accountIds = (where.OR as Record<string, unknown>[]).flatMap(clause => inValues(clause, 'clerkUserId') ?? []);
          return registrations.filter((r) =>
            matchesEmailInsensitive(r.email as string, emails) || accountIds.includes(r.clerkUserId as string)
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
      updateMany: vi.fn(async ({ where, data }: { where: unknown; data: Row }) =>
        applyUpdateMany(registrations, where, data, 'registration.updateMany')
      ),
    },
    registrationAnswer: {
      updateMany: vi.fn(async ({ where, data }: { where: unknown; data: Row }) =>
        applyAnswerRedaction(registrations, where, data)
      ),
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
      updateMany: vi.fn(async ({ where, data }: { where: unknown; data: Row }) =>
        applyUpdateMany(
          scholarships,
          where,
          data,
          'scholarshipApplication.updateMany'
        )
      ),
    },
    virtualRegistration: {
      findMany: vi.fn(async ({ where }: { where?: unknown } = {}) =>
        filterVirtualRows(virtuals, where)
      ),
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
      updateMany: vi.fn(async ({ where, data }: { where: unknown; data: Row }) =>
        applyUpdateMany(virtuals, where, data, 'virtualRegistration.updateMany')
      ),
    },
    ticketOrder: {
      findMany: vi.fn(async ({ where }: { where?: unknown }) => {
        const filters = (where as { OR?: Array<Record<string, { equals: string }>> })?.OR ?? [];
        return orders.filter(row => filters.some(filter =>
          Object.entries(filter).some(([column, value]) =>
            matchesEmailInsensitive(row[column] as string, [value.equals]))));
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
      updateMany: vi.fn(async ({ where, data }: { where: unknown; data: Row }) =>
        applyUpdateMany(orders, where, data, 'ticketOrder.updateMany')
      ),
    },
    groupSeat: {
      findMany: vi.fn(async ({ where }: { where?: unknown } = {}) =>
        filterSeats(seats, where)
      ),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => updateById(seats, where.id, data)
      ),
      updateMany: vi.fn(async ({ where, data }: { where: unknown; data: Row }) =>
        applyUpdateMany(seats, where, data, 'groupSeat.updateMany')
      ),
    },
    cfpSubmission: {
      findMany: vi.fn(async ({ where }: { where?: unknown } = {}) =>
        filterCfpRows(cfps, where)
      ),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Row }) =>
          updateById(cfps, where.id, data)
      ),
      updateMany: vi.fn(async ({ where, data }: { where: unknown; data: Row }) =>
        applyUpdateMany(cfps, where, data, 'cfpSubmission.updateMany')
      ),
    },
    speakerComm: {
      findMany: vi.fn(async ({ where }: { where?: unknown } = {}) =>
        filterSpeakerRows(comms, where)
      ),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Row }) =>
          updateById(comms, where.id, data)
      ),
      updateMany: vi.fn(async ({ where, data }: { where: unknown; data: Row }) =>
        applyUpdateMany(comms, where, data, 'speakerComm.updateMany')
      ),
    },
    volunteerProfile: {
      findMany: vi.fn(async ({ where }: { where?: unknown } = {}) =>
        filterVolunteerProfiles(volunteerProfiles, where)
      ),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Row }) =>
          updateById(volunteerProfiles, where.id, data)
      ),
    },
    volunteerBenefitGrant: {
      findMany: vi.fn(async ({ where }: { where?: unknown } = {}) =>
        filterByProfileId(volunteerGrants, where)
      ),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Row }) =>
          updateById(volunteerGrants, where.id, data)
      ),
      updateMany: vi.fn(async ({ where, data }: { where: unknown; data: Row }) =>
        applyUpdateMany(
          volunteerGrants,
          where,
          data,
          'volunteerBenefitGrant.updateMany'
        )
      ),
    },
    volunteerWaiverAcceptance: {
      findMany: vi.fn(async ({ where }: { where?: unknown } = {}) =>
        filterByProfileId(volunteerAcceptances, where)
      ),
    },
    dataSubjectRequest: {
      findMany: vi.fn(async ({ where }: { where: { id?: { in: string[] }; OR?: Array<{ subjectEmail: string | { equals: string } }> } }) => requests.filter(row => where.id ? where.id.in.includes(String(row.id)) : where.OR?.some(part => String(row.subjectEmail).toLowerCase() === (typeof part.subjectEmail === 'string' ? part.subjectEmail : part.subjectEmail.equals).toLowerCase()))),
      findUnique: vi.fn(async ({ where }: { where: { id?: string; activeErasureKey?: string } }) => requests.find(row => where.id ? row.id === where.id : row.activeErasureKey === where.activeErasureKey) ?? null),
      updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const selected = requests.filter(row => Object.entries(where).every(([key, value]) => row[key] === value));
        selected.forEach(row => Object.assign(row, data));
        return { count: selected.length };
      }),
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
        const row = { createdAt: new Date(), id: `audit_${audits.length + 1}`, ...data };
        audits.push(row);
        return row;
      }),
    },
    _completionTx: null as null | Record<string, unknown>,
    _lastTx: null as null | Record<string, unknown>,
    _throwNext(
      key: string,
      error: Error | undefined,
      observe?: (tables: TableBag) => void
    ) {
      throwNext = { key, error, observe };
    },
    $transaction: vi.fn(
      async (
        fn: (tx: unknown) => Promise<unknown>,
        _options?: { timeout?: number; maxWait?: number; isolationLevel?: Prisma.TransactionIsolationLevel }
      ) => {
        const t: TableBag = {
          registrations: registrations.map((r) => ({
            ...r,
            answers: Array.isArray(r.answers)
              ? r.answers.map((answer) => ({ ...answer }))
              : r.answers,
          })),
          scholarships: scholarships.map((r) => ({ ...r })),
          virtuals: virtuals.map((r) => ({ ...r })),
          orders: orders.map((r) => ({ ...r })),
          seats: seats.map((r) => ({ ...r })),
          cfps: cfps.map((r) => ({ ...r })),
          comms: comms.map((r) => ({ ...r })),
          volunteerProfiles: volunteerProfiles.map((r) => ({
            ...r,
            interests: Array.isArray(r.interests) ? [...r.interests] : [],
          })),
          volunteerGrants: volunteerGrants.map((r) => ({ ...r })),
          volunteerAcceptances: volunteerAcceptances.map((r) => ({ ...r })),
          requests: requests.map((r) => ({ ...r })),
          audits: audits.map((r) => ({ ...r })),
          events: events.map((r) => ({ ...r })),
        };
        const touch = (key: string) => {
          if (throwNext?.key !== key) return;
          const hook = throwNext;
          throwNext = null;
          hook.observe?.(t);
          if (hook.error) throw hook.error;
        };
        const wrapUpdate = (key: string, table: Row[]) =>
          vi.fn(async ({ where, data }: { where: { id: string } & Row; data: Row }) => {
            touch(key);
            if (!table.some(row => Object.entries(where).every(([field, value]) => row[field] === value))) throw { code: 'P2025' };
            return updateById(table, where.id, data);
          });
        const wrapUpdateMany = (key: string, table: Row[]) =>
          vi.fn(async ({ where, data }: { where: unknown; data: Row }) => {
            touch(key);
            return applyUpdateMany(table, where, data, key);
          });
        const tx = {
          ...db,
          registration: {
            findMany: db.registration.findMany,
            update: wrapUpdate('registration.update', t.registrations),
            updateMany: wrapUpdateMany(
              'registration.updateMany',
              t.registrations
            ),
          },
          registrationAnswer: {
            updateMany: vi.fn(
              async ({ where, data }: { where: unknown; data: Row }) => {
                touch('registrationAnswer.updateMany');
                return applyAnswerRedaction(t.registrations, where, data);
              }
            ),
          },
          scholarshipApplication: {
            findMany: db.scholarshipApplication.findMany,
            update: wrapUpdate('scholarshipApplication.update', t.scholarships),
            updateMany: wrapUpdateMany(
              'scholarshipApplication.updateMany',
              t.scholarships
            ),
          },
          virtualRegistration: {
            findMany: vi.fn(async ({ where }: { where?: unknown } = {}) =>
              filterVirtualRows(t.virtuals, where)
            ),
            update: wrapUpdate('virtualRegistration.update', t.virtuals),
            updateMany: wrapUpdateMany(
              'virtualRegistration.updateMany',
              t.virtuals
            ),
          },
          ticketOrder: {
            findMany: db.ticketOrder.findMany,
            update: wrapUpdate('ticketOrder.update', t.orders),
            updateMany: wrapUpdateMany('ticketOrder.updateMany', t.orders),
          },
          groupSeat: {
            findMany: vi.fn(async ({ where }: { where?: unknown } = {}) =>
              filterSeats(t.seats, where)
            ),
            update: wrapUpdate('groupSeat.update', t.seats),
            updateMany: wrapUpdateMany('groupSeat.updateMany', t.seats),
          },
          cfpSubmission: {
            findMany: vi.fn(async ({ where }: { where?: unknown } = {}) =>
              filterCfpRows(t.cfps, where)
            ),
            update: wrapUpdate('cfpSubmission.update', t.cfps),
            updateMany: wrapUpdateMany('cfpSubmission.updateMany', t.cfps),
          },
          speakerComm: {
            findMany: vi.fn(async ({ where }: { where?: unknown } = {}) =>
              filterSpeakerRows(t.comms, where)
            ),
            update: wrapUpdate('speakerComm.update', t.comms),
            updateMany: wrapUpdateMany('speakerComm.updateMany', t.comms),
          },
          volunteerProfile: {
            findMany: vi.fn(async ({ where }: { where?: unknown } = {}) =>
              filterVolunteerProfiles(t.volunteerProfiles, where)
            ),
            update: wrapUpdate('volunteerProfile.updateMany', t.volunteerProfiles),
          },
          volunteerBenefitGrant: {
            findMany: vi.fn(async ({ where }: { where?: unknown } = {}) =>
              filterByProfileId(t.volunteerGrants, where)
            ),
            update: wrapUpdate(
              'volunteerBenefitGrant.update',
              t.volunteerGrants
            ),
            updateMany: wrapUpdateMany(
              'volunteerBenefitGrant.updateMany',
              t.volunteerGrants
            ),
          },
          volunteerWaiverAcceptance: {
            findMany: vi.fn(async ({ where }: { where?: unknown } = {}) =>
              filterByProfileId(t.volunteerAcceptances, where)
            ),
          },
          dataSubjectRequest: {
            findMany: vi.fn(async ({ where }: { where: { id?: { in: string[] }; type?: string; status?: string } }) => t.requests.filter(row => where.id ? where.id.in.includes(String(row.id)) : row.type === where.type && row.status === where.status)),
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => t.requests.find(row => row.id === where.id) ?? null),
            create: vi.fn(async ({ data }: { data: Row }) => {
              const row = { ...data, resultUrl: null, id: `dsr_${++requestSeq}`, requestedAt: new Date(), updatedAt: new Date() };
              t.requests.push(row); return row;
            }),
            update: wrapUpdate('dataSubjectRequest.update', t.requests),
          },
          // Install catalog writes against this transaction's event snapshot.
          domainEvent: {},
          auditLog: {
            create: vi.fn(async ({ data }: { data: Row }) => {
              touch('auditLog.create');
              const row = { createdAt: new Date(), id: `audit_${t.audits.length + 1}`, ...data };
              t.audits.push(row);
              return row;
            }),
          },
        };
        catalogFixture(tx, t, touch);
        const priorTx = db._lastTx;
        db._lastTx = tx;
        const result = await fn(tx);
        if (!tx.auditLog.create.mock.calls.some(([args]) => (args.data.diff as { status?: string })?.status === 'PROCESSING')) db._lastTx = priorTx;
        if (tx.dataSubjectRequest.update.mock.calls.some(([args]) => args.data.status === 'COMPLETED')) db._completionTx = tx;
        const commit = <T,>(live: T[], next: T[]) => live.splice(0, live.length, ...next);
        commit(registrations, t.registrations);
        commit(scholarships, t.scholarships);
        commit(virtuals, t.virtuals);
        commit(orders, t.orders);
        commit(seats, t.seats);
        commit(cfps, t.cfps);
        commit(comms, t.comms);
        commit(volunteerProfiles, t.volunteerProfiles);
        commit(volunteerGrants, t.volunteerGrants);
        commit(volunteerAcceptances, t.volunteerAcceptances);
        commit(requests, t.requests);
        commit(audits, t.audits);
        commit(events, t.events);
        return result;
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
      events,
      scholarships,
      virtuals,
      orders,
      seats,
      cfps,
      comms,
      volunteerProfiles,
      volunteerGrants,
      volunteerAcceptances,
    },
  };

  catalogFixture(db, { registrations, scholarships, virtuals, orders, seats, cfps, comms, volunteerProfiles, volunteerGrants, volunteerAcceptances, requests, audits, events });
  type TxSpy = { mock: { calls: unknown[][] } };

  return db as unknown as DataSubjectTransactionalDb &
    DataSubjectDb & {
      _state: {
        registrations: ReturnType<typeof makeReg>[];
        setRegistrations: (next: ReturnType<typeof makeReg>[]) => void;
        requests: Array<Record<string, unknown>>;
        audits: Array<Record<string, unknown>>;
        events: Array<Record<string, unknown>>;
        scholarships: Array<Record<string, unknown>>;
        virtuals: Array<Record<string, unknown>>;
        orders: Array<Record<string, unknown>>;
        seats: Array<Record<string, unknown>>;
        cfps: Array<Record<string, unknown>>;
        comms: Array<Record<string, unknown>>;
        volunteerProfiles: Array<Record<string, unknown>>;
        volunteerGrants: Array<Record<string, unknown>>;
        volunteerAcceptances: Array<Record<string, unknown>>;
      };
      _completionTx: Record<string, Record<string, TxSpy>> | null;
      _lastTx: Record<string, Record<string, TxSpy>> | null;
      _throwNext: (
        key: string,
        error: Error | undefined,
        observe?: (tables: TableBag) => void
      ) => void;
    };
}

function assertTxOnlyWrites(
  db: {
    _lastTx: Record<string, Record<string, { mock: { calls: unknown[][] } }>> | null;
  } & Record<string, unknown>,
  ops: Array<[string, string]>
) {
  const tx = db._lastTx!;
  expect(tx).not.toBe(db);
  for (const [model, method] of ops) {
    expect(tx[model][method].mock.calls.length).toBeGreaterThan(0);
    expect(
      (db[model] as Record<string, { mock: { calls: unknown[][] } }>)[method]
        .mock.calls.length
    ).toBe(0);
  }
}

describe('erasure prisma mock', () => {
  const cfpWhere = {
    OR: [
      { email: { equals: 'ada@example.com', mode: 'insensitive' as const } },
      { clerkUserId: { in: ['user_ada'] } },
    ],
  };
  const speakerWhere = {
    OR: [
      {
        recipientEmail: {
          equals: 'ada@example.com',
          mode: 'insensitive' as const,
        },
      },
    ],
  };

  function seeded() {
    return createMockDb({
      cfps: [
        {
          id: 'cfp_ada',
          email: 'ada@example.com',
          firstName: 'Ada',
          clerkUserId: 'user_ada',
        },
        {
          id: 'cfp_clerk',
          email: 'speaker@example.com',
          firstName: 'Speaker',
          clerkUserId: 'user_ada',
        },
        {
          id: 'cfp_other',
          email: 'grace@example.com',
          firstName: 'Grace',
          clerkUserId: 'user_grace',
        },
      ],
      comms: [
        {
          id: 'comm_ada',
          recipientEmail: 'Ada@Example.com',
          recipientName: 'Ada',
          body: 'secret',
          subject: 'Hello',
        },
        {
          id: 'comm_other',
          recipientEmail: 'grace@example.com',
          recipientName: 'Grace',
          body: 'other',
          subject: 'Hi',
        },
      ],
      virtuals: [
        {
          id: 'virt_linked',
          email: 'work@other.com',
          firstName: 'Work',
          registrationId: 'reg_subject',
        },
        {
          id: 'virt_other',
          email: 'grace@example.com',
          firstName: 'Grace',
          registrationId: 'reg_other',
        },
      ],
    });
  }

  it('applies CFP, speaker, and virtual findMany filters and rejects an unreadable where', async () => {
    const db = seeded();
    const cfps = await db.cfpSubmission.findMany({ where: cfpWhere });
    expect(cfps.map((row) => row.id).sort()).toEqual(['cfp_ada', 'cfp_clerk']);
    const comms = await db.speakerComm.findMany({ where: speakerWhere });
    expect(comms.map((row) => row.id)).toEqual(['comm_ada']);
    const virtuals = await db.virtualRegistration.findMany({
      where: {
        OR: [{ registrationId: { in: ['reg_subject'] } }],
      },
    });
    expect(virtuals.map((row) => row.id)).toEqual(['virt_linked']);

    await expect(
      db.speakerComm.findMany({ where: {} as never })
    ).rejects.toThrow(/unrecognized where/);
    await expect(
      db.cfpSubmission.findMany({
        where: { OR: [{ bio: { equals: 'x' } }] } as never,
      })
    ).rejects.toThrow(/unrecognized where/);
    expect(db._state.comms.find((row) => row.id === 'comm_other')?.body).toBe(
      'other'
    );
    expect(db._state.cfps.find((row) => row.id === 'cfp_other')?.firstName).toBe(
      'Grace'
    );
  });

  it('mutates CFP and speaker rows from update and updateMany and returns the matched count', async () => {
    const db = seeded();
    await db.cfpSubmission.update({
      where: { id: 'cfp_ada' },
      data: { bio: 'outer' },
    });
    expect(db._state.cfps.find((row) => row.id === 'cfp_ada')?.bio).toBe('outer');

    await db.$transaction(async (tx) => {
      const found = await tx.speakerComm.findMany({ where: speakerWhere });
      expect(found.map((row) => row.id)).toEqual(['comm_ada']);
      const written = await tx.cfpSubmission.updateMany({
        where: { id: { in: ['cfp_ada', 'cfp_missing', 'cfp_ada'] } },
        data: { firstName: REDACTED_NAME },
      });
      // Duplicate and missing ids do not inflate the count.
      expect(written.count).toBe(1);
      const speakerWritten = await tx.speakerComm.updateMany({
        where: { id: { in: ['comm_ada'] } },
        data: { recipientName: REDACTED_NAME, body: '[redacted]' },
      });
      expect(speakerWritten.count).toBe(1);
    });

    expect(db._state.cfps.find((row) => row.id === 'cfp_ada')?.firstName).toBe(
      REDACTED_NAME
    );
    expect(db._state.cfps.find((row) => row.id === 'cfp_other')?.firstName).toBe(
      'Grace'
    );
    expect(
      db._state.comms.find((row) => row.id === 'comm_ada')?.recipientName
    ).toBe(REDACTED_NAME);
    expect(db._state.comms.find((row) => row.id === 'comm_ada')?.body).toBe(
      '[redacted]'
    );
    expect(db._state.comms.find((row) => row.id === 'comm_other')?.body).toBe(
      'other'
    );

    await expect(
      db.cfpSubmission.updateMany({
        where: { email: 'ada@example.com' } as never,
        data: { firstName: 'Nope' },
      })
    ).rejects.toThrow(/unrecognized where/);
    expect(db._state.cfps.find((row) => row.id === 'cfp_clerk')?.firstName).toBe(
      'Speaker'
    );
  });

  it('rolls back a transaction when a later findMany where cannot be evaluated', async () => {
    const db = seeded();
    await expect(
      db.$transaction(async (tx) => {
        await tx.cfpSubmission.updateMany({
          where: { id: { in: ['cfp_ada'] } },
          data: { firstName: 'Touched' },
        });
        await tx.speakerComm.findMany({ where: { notAWhere: true } as never });
      })
    ).rejects.toThrow(/unrecognized where/);
    expect(db._state.cfps.find((row) => row.id === 'cfp_ada')?.firstName).toBe(
      'Ada'
    );
  });
});

describe('data-subject pure helpers', () => {
  it('normalizes and hashes email deterministically for anonymization', () => {
    expect(normalizeSubjectEmail('  Ada@Example.COM ')).toBe('ada@example.com');
    const a = anonymizeEmail('ada@example.com');
    const b = anonymizeEmail('  ADA@example.com ');
    expect(a).toBe(keyedAlias('ada@example.com'));
    expect(b).toBe(keyedAlias('ada@example.com'));
    const other = anonymizeEmail('grace@example.com');
    expect(other).toBe(keyedAlias('grace@example.com'));
    expect(a).not.toBe(other);
    expect(isAnonymizedEmail(a)).toBe(true);
    expect(isAnonymizedEmail('ada@example.com')).toBe(false);
    const firstProfile = volunteerErasedAlias('ada@example.com', 'vp_subject');
    const secondProfile = volunteerErasedAlias('  ADA@example.com ', 'vp_other');
    expect(firstProfile).toBe(volunteerErasedAlias('ada@example.com', 'vp_subject'));
    expect(firstProfile).not.toBe(secondProfile);
    expect(firstProfile).not.toBe(a);
    expect(firstProfile).toMatch(
      /^erased\+[0-9a-f]{32}\.[0-9a-f]{16}@erased\.invalid$/
    );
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

it('exports and erases a stored address with a 65-byte local part', async () => {
  const subjectEmail = `${'a'.repeat(65)}@example.com`;
  vi.mocked(findVerifiedEmailsForUser).mockResolvedValue([subjectEmail]);
  const db = createMockDb({ registrations: [makeReg({ email: subjectEmail }), makeOtherReg()] });
  const exported = await exportDataSubject(db, { subjectEmail, requestedByClerkId: 'admin_1' });
  expect(exported.status).toBe('COMPLETED');
  expect((exported.bundle.registrations as Array<{ email: string }>).map(row => row.email)).toEqual([subjectEmail]);
  const erased = await eraseDataSubject(db, { ...ERASE_INPUT, subjectEmail });
  expect(erased.status).toBe('COMPLETED');
  expect(db._state.registrations[0]?.email).toBe(anonymizeEmail(subjectEmail));
  expect(db._state.registrations[1]?.email).toBe('grace@example.com');
  expect(db._state.audits.map(row => row.action)).toEqual(['data_subject.export', 'data_subject.erasure', 'data_subject.erasure_verified']);
});

it('fails closed without an artifact when provider lookup rejects a 65-byte local part', async () => {
  const subjectEmail = `${'a'.repeat(65)}@example.com`;
  vi.mocked(findUserIdsWithVerifiedEmail).mockImplementationOnce(async address => {
    expect(address).toBe(subjectEmail);
    throw new Error('provider rejected long local part');
  });
  const db = createMockDb({ registrations: [makeReg({ email: subjectEmail }), makeOtherReg()] });
  const before = structuredClone(db._state.registrations);
  const failure = await exportDataSubject(db, { subjectEmail, requestedByClerkId: 'admin_1' }).catch(error => error);
  expect(failure).toBeInstanceOf(SubjectExportError);
  expect(failure.message).toBe('EXPORT_FAILED');
  expect(failure.requestId).toBe(db._state.requests[0].id);
  expect(failure.cause).toBeUndefined();
  expect(JSON.stringify(failure)).not.toContain(subjectEmail);
  expect(findUserIdsWithVerifiedEmail).toHaveBeenCalledWith(subjectEmail);
  expect(db._state.requests).toEqual([expect.objectContaining({ subjectEmail: subjectLedgerKey(subjectEmail), status: 'FAILED', notes: 'EXPORT_FAILED' })]);
  expect(db._state.audits).toEqual([]);
  expect(db._state.registrations).toEqual(before);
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
    expect(request.activeErasureKey).toBeNull();
    expect(db._state.audits[0].action).toBe('data_subject.export');
  });
});

describe('eraseDataSubject', () => {
  it('rejects unconfirmed or malformed erasure before any database access', async () => {
    const db = createMockDb({ registrations: [makeReg()] });
    for (const confirm of [false, undefined, null, 0, 1, 'true'] as const) {
      await expect(
        eraseDataSubject(db, { ...ERASE_INPUT, confirm: confirm as never })
      ).rejects.toThrow('Erasure requires explicit confirmation');
    }
    await expect(
      eraseDataSubject(db, { ...ERASE_INPUT, subjectEmail: 'not-an-email' })
    ).rejects.toThrow('Invalid subject email');
    expect(db.dataSubjectRequest.create).not.toHaveBeenCalled();
    expect(db._state.registrations[0]?.email).toBe('ada@example.com');
    expect(db._state.requests).toHaveLength(0);
    expect(db._state.audits).toHaveLength(0);
  });

  it('anonymizes PII fields, writes AuditLog, marks request COMPLETED', async () => {
    const inventoryExpiresAt = new Date('2026-09-20T00:00:00.000Z');
    const subject = makeReg({
      inventoryExpiresAt,
      ticketOrderId: 'ord_subject',
      status: 'PENDING',
    });
    const other = makeOtherReg();
    const db = createMockDb({
      registrations: [subject, other],
      scholarships: [makeScholarship()],
      orders: [{
        id: 'ord_subject',
        purchaserEmail: 'ada@example.com',
        purchaserFirstName: 'Ada',
        purchaserLastName: 'Lovelace',
        billingEmail: 'ada@example.com',
        billingContactName: 'Ada Lovelace',
        billingCompany: 'Analytical Engines',
        billingAddress: '1 Street',
        taxId: 'TAX-1',
        amountCents: 25000,
        currency: 'usd',
        paymentStatus: 'PAID',
      }],
      seats: [
        { id: 'seat_subject', registrationId: 'reg_subject', inviteEmail: 'ada@example.com', groupOrderId: 'go_1', claimToken: 'claim_subject' },
        { id: 'seat_other', registrationId: 'reg_other', inviteEmail: 'grace@example.com', groupOrderId: 'go_2', claimToken: 'claim_other' },
      ],
    });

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
    expect(updated.status).toBe('PENDING');
    expect(updated.qrCode).toBe('qr_1');
    expect(updated.inventoryExpiresAt).toEqual(inventoryExpiresAt);
    expect(updated.ticketOrderId).toBe('ord_subject');
    const subjectSeat = db._state.seats.find((row) => row.id === 'seat_subject')!;
    expect(subjectSeat.registrationId).toBe('reg_subject');
    expect(subjectSeat.groupOrderId).toBe('go_1');
    expect(subjectSeat.claimToken).toBe('claim_subject');
    expect(subjectSeat.inviteEmail).toBe(anonymizeEmail('ada@example.com'));
    const otherSeat = db._state.seats.find((row) => row.id === 'seat_other')!;
    expect(otherSeat.inviteEmail).toBe('grace@example.com');
    expect(otherSeat.registrationId).toBe('reg_other');
    const order = db._state.orders.find((row) => row.id === 'ord_subject')!;
    expect(order.amountCents).toBe(25000);
    expect(order.currency).toBe('usd');
    expect(order.paymentStatus).toBe('PAID');
    expect(order.purchaserFirstName).toBe(REDACTED_NAME);
    expect(order.purchaserLastName).toBe(REDACTED_NAME);
    expect(order.purchaserEmail).toBe(anonymizeEmail('ada@example.com'));
    expect(order.billingCompany).toBe(REDACTED_NAME);
    expect(order.billingContactName).toBe(REDACTED_NAME);
    expect(order.billingEmail).toBe(anonymizeEmail('ada@example.com'));
    expect(order.billingAddress).toBe('[redacted]');
    expect(order.taxId).toBeNull();
    const scholarship = db._state.scholarships[0]!;
    expect(scholarship.firstName).toBe(REDACTED_NAME);
    expect(scholarship.email).toBe(anonymizeEmail('ada@example.com'));
    expect(scholarship.organization).toBeNull();
    expect(scholarship.linkedinUrl).toBeNull();
    expect(scholarship.xHandle).toBeNull();
    expect(scholarship.referredBy).toBeNull();
    expect(
      (updated.answers as Array<{ value: unknown }>).map((answer) => answer.value)
    ).toEqual(['[redacted]']);

    // Other subject untouched
    const otherUpdated = db._state.registrations.find(
      (r) => r.id === 'reg_other'
    )!;
    expect(otherUpdated.firstName).toBe('Grace');
    expect(otherUpdated.email).toBe('grace@example.com');
    expect(otherUpdated.emailVerifyTokenHash).toBe('other_tok');

    const request = db._state.requests[0];
    expect(request.type).toBe('ERASURE');
    expect(request.status).toBe('COMPLETED');
    expect(request.activeErasureKey).toBeNull();

    const audit = db._state.audits.find(row => row.action === 'data_subject.erasure_verified')!;
    expect(audit.action).toBe('data_subject.erasure_verified');
    expect(audit.entityType).toBe('DataSubjectRequest');
    expect(audit.entityId).toBe(request.id);
    expect(audit.actorId).toBe('admin_1');

    assertTxOnlyWrites(db, [
      ['registration', 'updateMany'],
      ['registrationAnswer', 'updateMany'],
      ['scholarshipApplication', 'updateMany'],
      ['ticketOrder', 'updateMany'],
      ['groupSeat', 'updateMany'],
      ['dataSubjectRequest', 'update'],
      ['auditLog', 'create'],
    ]);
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
    expect(afterSecond.paidAmountCents).toBe(afterFirst.paidAmountCents);
    expect(afterSecond.status).toBe(afterFirst.status);
    expect(afterSecond.qrCode).toBe(afterFirst.qrCode);
    expect(afterSecond.ticketTypeId).toBe(afterFirst.ticketTypeId);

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

  it('commits COMPLETED receipt and audit only after the product pass and verification', async () => {
    const db = createMockDb({ registrations: [makeReg()] });
    const committed: Array<{ isolationLevel?: string; status: unknown; receiptStatuses: unknown[] }> = [];
    let txOptions: { timeout?: number; maxWait?: number } | undefined;
    const innerTx = vi.mocked(db.$transaction).getMockImplementation()!;
    vi.mocked(db.$transaction).mockImplementation(async (fn, options) => {
      txOptions = options as { timeout?: number; maxWait?: number };
      const result = await innerTx(fn, options);
      committed.push({
        isolationLevel: (options as { isolationLevel?: string })?.isolationLevel,
        status: db._state.requests[0]?.status,
        receiptStatuses: db._state.audits.map(row => (row.diff as { status?: string }).status),
      });
      return result;
    });

    const result = await eraseDataSubject(db, {
      subjectEmail: 'ada@example.com',
      requestedByClerkId: 'admin_1',
      confirm: true,
    });

    expect(result.status).toBe('COMPLETED');
    expect(txOptions).toEqual({
      isolationLevel: 'Serializable',
      timeout: ERASE_DATA_SUBJECT_TX_TIMEOUT_MS,
      maxWait: ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS,
    });
    expect(committed).toEqual([
      { isolationLevel: 'Serializable', status: 'PROCESSING', receiptStatuses: [] },
      { isolationLevel: 'Serializable', status: 'PROCESSING', receiptStatuses: ['PROCESSING'] },
      { isolationLevel: 'RepeatableRead', status: 'PROCESSING', receiptStatuses: ['PROCESSING'] },
      { isolationLevel: 'Serializable', status: 'COMPLETED', receiptStatuses: ['PROCESSING', 'COMPLETED'] },
    ]);
    expect(db._lastTx?.dataSubjectRequest.update.mock.calls.filter(
      ([args]) => (args as { data?: { status?: string } }).data?.status === 'COMPLETED'
    )).toHaveLength(0);
    expect(db._lastTx).not.toBe(db);
    const completedOnTx = db._completionTx?.dataSubjectRequest.update.mock.calls.filter(
      (call) => {
        const arg = call[0] as { data?: { status?: string } } | undefined;
        return arg?.data?.status === 'COMPLETED';
      }
    );
    const completedOnOuter = (
      db.dataSubjectRequest.update as unknown as { mock: { calls: unknown[][] } }
    ).mock.calls.filter((call) => {
      const arg = call[0] as { data?: { status?: string } } | undefined;
      return arg?.data?.status === 'COMPLETED';
    });
    expect(completedOnTx).toHaveLength(1);
    expect(completedOnOuter).toHaveLength(0);
    assertTxOnlyWrites(db, [
      ['registration', 'updateMany'],
      ['registrationAnswer', 'updateMany'],
      ['dataSubjectRequest', 'update'],
      ['auditLog', 'create'],
    ]);
    expect(db._state.events).toHaveLength(1);
    expect(db._state.events[0]?.name).toBe('data_subject.erasure_verified');
    expect(db._state.events[0]?.payload).toEqual(db._state.audits[1]?.diff);
    expect(db._state.requests[0]?.status).toBe('COMPLETED');
    expect(db._state.audits[0]?.action).toBe('data_subject.erasure');
  });

  it('rolls back completion evidence when the transaction fails after domain event creation', async () => {
    const db = createMockDb({ registrations: [makeReg()] });
    const innerTx = vi.mocked(db.$transaction).getMockImplementation()!;
    let reached = false;
    vi.mocked(db.$transaction).mockImplementation((fn, options) => innerTx(async tx => {
      const result = await fn(tx);
      const rows = await tx.domainEvent.findMany({ where: { name: 'data_subject.erasure_verified' } });
      if (rows.length) { reached = true; throw new Error('Synthetic failure after evidence'); }
      return result;
    }, options));
    await expect(eraseDataSubject(db, { subjectEmail: 'ada@example.com', requestedByClerkId: 'admin_1', confirm: true })).rejects.toThrow('ERASURE_FAILED');
    expect(reached).toBe(true);
    expect(db._state.events).toEqual([]);
    expect(db._state.audits.filter(row => row.action === 'data_subject.erasure_verified')).toEqual([]);
    expect(db._state.requests[0]?.status).toBe('FAILED');
  });

  it('rolls back the already-applied registration redaction when a LATER erasure step throws', async () => {
    const db = createMockDb({ registrations: [makeReg()] });
    let regRedactedWhenLaterStepRan: boolean | undefined;
    let outerClientStillOriginal: boolean | undefined;
    db._throwNext(
      'registrationAnswer.updateMany',
      new Error('mid-erasure boom'),
      (txTables) => {
        const txReg = txTables.registrations.find((r) => r.id === 'reg_subject');
        regRedactedWhenLaterStepRan = txReg?.email !== 'ada@example.com';
        const outer = db._state.registrations.find((r) => r.id === 'reg_subject');
        outerClientStillOriginal = outer?.email === 'ada@example.com';
      }
    );

    await expect(
      eraseDataSubject(db, {
        subjectEmail: 'ada@example.com',
        requestedByClerkId: 'admin_1',
        confirm: true,
      })
    ).rejects.toThrow(/^ERASURE_FAILED$/);

    expect(regRedactedWhenLaterStepRan).toBe(true);
    expect(outerClientStillOriginal).toBe(true);

    const rolledBack = db._state.registrations.find(
      (r) => r.id === 'reg_subject'
    )!;
    expect(rolledBack.firstName).toBe('Ada');
    expect(rolledBack.email).toBe('ada@example.com');
    expect(rolledBack.phone).toBe('+15551212');

    const request = db._state.requests[0];
    expect(request.status).toBe('FAILED');
    expect(request.activeErasureKey).toBeNull();
    expect(request.notes).toBe('ERASURE_FAILED');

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

  it('a PROCESSING audit-insert failure rolls back every write in the product pass', async () => {
    const db = createMockDb({ registrations: [makeReg()] });
    db._throwNext('auditLog.create', new Error('audit boom'));

    await expect(
      eraseDataSubject(db, {
        subjectEmail: 'ada@example.com',
        requestedByClerkId: 'admin_1',
        confirm: true,
      })
    ).rejects.toThrow(/^ERASURE_FAILED$/);

    // The pass receipt fails before verification or completion can run.
    // Product data is restored and the handled failure records FAILED.
    const reg = db._state.registrations.find((r) => r.id === 'reg_subject')!;
    expect(reg.email).toBe('ada@example.com');
    expect(db._state.requests[0]?.status).toBe('FAILED');
    expect(db._state.audits).toHaveLength(0);
  });
});

describe('eraseDataSubject crash-resume (#1725)', () => {
  const WATCHDOG_NOW = new Date('2026-08-30T12:00:00.000Z');

  it('watchdog does not select an old request with fresh progress', async () => {
    const requests: Array<Record<string, unknown>> = [{
      id: 'fresh_processing_request',
      type: 'ERASURE',
      status: 'PROCESSING',
      subjectEmail: 'ada@example.com',
      requestedAt: new Date(
        WATCHDOG_NOW.getTime() - DSAR_STALE_PROCESSING_MS - 60_000
      ),
      updatedAt: WATCHDOG_NOW,
    }];
    const before = structuredClone(requests);

    const result = await flagStaleProcessingDataSubjectRequests(
      WATCHDOG_NOW,
      { db: watchdogDbFromRequests(requests) }
    );

    expect(result).toEqual({ scanned: 0, flagged: 0 });
    expect(requests).toEqual(before);
  });

  it('mid-transaction crash rolls back fully, leaves PROCESSING for the watchdog, and resume erases exactly once', async () => {
    const db = createMockDb({
      registrations: [makeReg()],
      scholarships: [makeScholarship()],
    });

    // Crash = catch-path FAILED write never reaches durable storage
    // (process death, or the catch-write itself fails). The watchdog
    // exists for exactly this leftover PROCESSING row — a handled throw
    // whose catch succeeds already lands FAILED and does not need it.
    type RequestUpdateArgs = {
      where: { id: string };
      data: Record<string, unknown>;
    };
    type RequestUpdateFn = (
      args: RequestUpdateArgs
    ) => Promise<Record<string, unknown>>;
    const requestUpdate = db.dataSubjectRequest.updateMany as unknown as {
      mockImplementation: (fn: RequestUpdateFn) => void;
      getMockImplementation: () => RequestUpdateFn | undefined;
    };
    const innerRequestUpdate = requestUpdate.getMockImplementation()!;
    requestUpdate.mockImplementation(async (args) => {
      if (args.data?.status === 'FAILED') {
        return (
          db._state.requests.find((row) => row.id === args.where.id) ?? {
            id: args.where.id,
            status: 'PROCESSING',
          }
        );
      }
      return innerRequestUpdate(args);
    });

    let registrationRedactedWhenScholarshipThrew: boolean | undefined;
    let outerUnchangedWhenScholarshipThrew: boolean | undefined;
    db._throwNext(
      'scholarshipApplication.updateMany',
      new Error('simulated mid-transaction crash'),
      (txTables) => {
        const live = txTables.registrations.find((r) => r.id === 'reg_subject');
        registrationRedactedWhenScholarshipThrew = live
          ? isRegistrationErased(piiSnapshot(live))
          : false;
        const outer = db._state.registrations.find((r) => r.id === 'reg_subject');
        outerUnchangedWhenScholarshipThrew =
          outer?.email === 'ada@example.com';
      }
    );

    await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toThrow(
      'ERASURE_FAILED'
    );

    expect(registrationRedactedWhenScholarshipThrew).toBe(true);
    expect(outerUnchangedWhenScholarshipThrew).toBe(true);

    const rolledBackReg = db._state.registrations.find(
      (r) => r.id === 'reg_subject'
    )!;
    expect(isRegistrationErased(piiSnapshot(rolledBackReg))).toBe(false);
    expect(rolledBackReg.firstName).toBe('Ada');
    expect(rolledBackReg.email).toBe('ada@example.com');
    expect(rolledBackReg.phone).toBe('+15551212');

    const rolledBackScholarship = db._state.scholarships.find(
      (row) => row.id === 'sch_subject'
    )!;
    expect(rolledBackScholarship.firstName).toBe('Ada');
    expect(rolledBackScholarship.email).toBe('ada@example.com');

    // PROCESSING was created OUTSIDE the transaction, so rollback does
    // not remove it. Catch-write did not persist FAILED.
    expect(db._state.requests).toHaveLength(1);
    const crashed = db._state.requests[0]!;
    expect(crashed.status).toBe('PROCESSING');
    expect(crashed.type).toBe('ERASURE');
    expect(crashed.subjectEmail).toBe(subjectLedgerKey('ada@example.com'));
    expect(crashed.requestedAt).toBeInstanceOf(Date);
    expect(db._state.audits).toHaveLength(0);

    // Age past DSAR_STALE_PROCESSING_MS so the row matches the watchdog
    // query (status PROCESSING, updatedAt < cutoff). Then call the
    // same flagStaleProcessingDataSubjectRequests entry the watchdog
    // test file uses — do not re-implement the flip.
    crashed.updatedAt = new Date(
      WATCHDOG_NOW.getTime() - DSAR_STALE_PROCESSING_MS - 60_000
    );
    const watchdogResult = await flagStaleProcessingDataSubjectRequests(
      WATCHDOG_NOW,
      { db: watchdogDbFromRequests(db._state.requests) }
    );
    expect(watchdogResult).toEqual({ scanned: 1, flagged: 1 });
    expect(db._state.requests[0]?.status).toBe('FAILED');
    expect(String(db._state.requests[0]?.notes)).toMatch(/ERR_JOB_004/);
    expect(String(db._state.requests[0]?.notes)).toMatch(
      /never marks COMPLETED/i
    );

    const expectedErasedEmail = anonymizeEmail('ada@example.com');
    const resumed = await eraseDataSubject(db, ERASE_INPUT);
    expect(resumed.status).toBe('COMPLETED');
    expect(resumed.alreadyErased).toBe(false);
    expect(resumed.registrationsUpdated).toBe(1);
    expect(resumed.anonymizedEmail).toBe(expectedErasedEmail);

    const erased = db._state.registrations.find((r) => r.id === 'reg_subject')!;
    expect(isRegistrationErased(piiSnapshot(erased))).toBe(true);
    expect(erased.email).toBe(expectedErasedEmail);

    const erasedScholarship = db._state.scholarships.find(
      (row) => row.id === 'sch_subject'
    )!;
    expect(erasedScholarship.firstName).toBe(REDACTED_NAME);
    expect(erasedScholarship.email).toBe(expectedErasedEmail);

    const ledger = db._state.requests.filter((row) => row.type === 'ERASURE');
    expect(ledger).toHaveLength(2);
    expect(ledger[0]?.status).toBe('FAILED');
    expect(ledger[1]?.status).toBe('COMPLETED');

    // Third call: already-erased is a no-op; anonymized email stays
    // stable (not re-hashed into a different erased+… mailbox).
    const retry = await eraseDataSubject(db, ERASE_INPUT);
    expect(retry.status).toBe('COMPLETED');
    expect(retry.alreadyErased).toBe(true);
    expect(retry.registrationsUpdated).toBe(0);
    expect(
      db._state.registrations.find((r) => r.id === 'reg_subject')!.email
    ).toBe(expectedErasedEmail);
    expect(
      db._state.scholarships.find((row) => row.id === 'sch_subject')!.email
    ).toBe(expectedErasedEmail);
  });

  it('empty-subject erasure is a COMPLETED no-op with no partial writes', async () => {
    const db = createMockDb({ registrations: [makeOtherReg()] });

    const result = await eraseDataSubject(db, {
      subjectEmail: 'nobody@example.com',
      requestedByClerkId: 'admin_1',
      confirm: true,
    });

    expect(result.status).toBe('COMPLETED');
    expect(result.registrationsUpdated).toBe(0);
    expect(result.scholarshipApplicationsUpdated).toBe(0);
    expect(db._state.registrations).toHaveLength(1);
    expect(db._state.registrations[0]?.email).toBe('grace@example.com');
    expect(db._state.registrations[0]?.firstName).toBe('Grace');
    expect(db._state.requests).toHaveLength(1);
    expect(db._state.requests[0]?.status).toBe('COMPLETED');
    expect(String(db._state.requests[0]?.notes)).toMatch(/no matching records/i);
    expect(db._state.requests[0]?.activeErasureKey).toBeNull();
    assertTxOnlyWrites(db, [['dataSubjectRequest', 'update'], ['auditLog', 'create']]);
  });

  it.each([null, 'user_unverified'].flatMap(clerkUserId => [false, true].map(noRegistration => ({ clerkUserId, noRegistration }))))('erases live address matches after registration erasure without verified accounts: %s', async ({ clerkUserId, noRegistration }) => {
    vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue([]);
    const email = 'ada@example.com';
    const alias = anonymizeEmail(email);
    const neighbor = 'grace@example.com';
    const db = createMockDb({
      registrations: noRegistration ? [] : [makeReg({ ...registrationErasureUpdate(email), clerkUserId }), makeOtherReg()],
      scholarships: [makeScholarship(), makeScholarship({ id: 'sch_neighbor', email: neighbor })],
      cfps: [email, neighbor].map((address, i) => ({ id: `cfp_${i}`, email: address, clerkUserId, firstName: 'Ada', lastName: 'Lovelace', bio: 'Private bio' })),
      orders: [email, neighbor].map((address, i) => ({ id: `order_${i}`, purchaserEmail: address, billingEmail: address, purchaserFirstName: 'Ada', billingContactName: 'Ada Lovelace', billingAddress: 'Private address' })),
    });
    const before = structuredClone({ registrations: db._state.registrations, scholarships: db._state.scholarships, cfps: db._state.cfps, orders: db._state.orders });
    if (!noRegistration) expect(isRegistrationErased(piiSnapshot(before.registrations[0]))).toBe(true);
    const result = await eraseDataSubject(db, ERASE_INPUT);
    expect(result).toMatchObject({ status: 'COMPLETED', alreadyErased: false, registrationsUpdated: 0,
      scholarshipApplicationsUpdated: 1, cfpSubmissionsUpdated: 1, ticketOrdersUpdated: 1 });
    expect(db._state.registrations).toEqual(before.registrations.map(row => row.id === 'reg_subject' ? { ...row, answers: row.answers.map(answer => ({ ...answer, value: '[redacted]' })) } : row));
    expect(db._state.scholarships[0]).toMatchObject({ email: alias, firstName: REDACTED_NAME, careerSituation: '[redacted]' });
    expect(db._state.cfps[0]).toMatchObject({ email: alias, firstName: REDACTED_NAME, bio: '[redacted]' });
    expect(db._state.orders[0]).toMatchObject({ purchaserEmail: alias, billingEmail: alias, billingAddress: '[redacted]' });
    for (const table of ['scholarships', 'cfps', 'orders'] as const) expect(db._state[table][1]).toEqual(before[table][1]);
    expect(result.reason).toBe(clerkUserId ? 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED' : undefined);
    for (const evidence of [db._state.requests, db._state.audits]) {
      expect(JSON.stringify(evidence).includes('UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED')).toBe(clerkUserId !== null);
    }
  });

  it.each([['purchaser', true, false], ['billing', false, true], ['both', true, true], ['neither', false, false]] as const)(
    'erases only the matching order sides after registration erasure: %s', async (_, purchaser, billing) => {
      const email = 'ada@example.com';
      const alias = anonymizeEmail(email);
      const order = { id: 'order', purchaserEmail: purchaser ? email.toUpperCase() : 'grace@example.com',
        purchaserFirstName: 'Buyer', purchaserLastName: 'Name', billingEmail: billing ? email : 'finance@example.com',
        billingContactName: 'Finance', billingCompany: 'Company', billingAddress: '4 Street', taxId: 'TAX-4', amountCents: 300 };
      const neighbor = { ...order, id: 'neighbor', purchaserEmail: 'other@example.com', billingEmail: 'other@example.com' };
      const db = createMockDb({ registrations: [makeReg(registrationErasureUpdate(email))], orders: [order, neighbor] });
      const before = structuredClone(db._state.orders);
      const result = await eraseDataSubject(db, ERASE_INPUT);
      expect(result.ticketOrdersUpdated).toBe(purchaser || billing ? 1 : 0);
      expect(db._state.orders).toEqual([{ ...before[0],
        ...(purchaser ? { purchaserFirstName: REDACTED_NAME, purchaserLastName: REDACTED_NAME, purchaserEmail: alias } : {}),
        ...(billing ? { billingContactName: REDACTED_NAME, billingCompany: REDACTED_NAME, billingEmail: alias, billingAddress: '[redacted]', taxId: null } : {}),
      }, before[1]]);
      const persisted = structuredClone(db._state.orders);
      expect((await eraseDataSubject(db, ERASE_INPUT)).ticketOrdersUpdated).toBe(0);
      expect(db._state.orders).toEqual(persisted);
    });

  it('already-erased matching registrations complete without rewriting the anonymized email', async () => {
    const erasedEmail = anonymizeEmail('ada@example.com');
    const db = createMockDb({
      registrations: [
        makeReg({
          firstName: REDACTED_NAME,
          lastName: REDACTED_NAME,
          email: erasedEmail,
          phone: null,
          emailVerifyTokenHash: null, emailVerifyExpiresAt: null,
          phoneVerifyCodeHash: null, phoneVerifyExpiresAt: null,
          transferTokenHash: null, transferTokenExpiresAt: null, answers: [],
        }),
      ],
    });

    const result = await eraseDataSubject(db, ERASE_INPUT);

    expect(result.status).toBe('COMPLETED');
    expect(result.alreadyErased).toBe(true);
    expect(result.registrationsUpdated).toBe(0);
    const reg = db._state.registrations.find((r) => r.id === 'reg_subject')!;
    expect(isRegistrationErased(piiSnapshot(reg))).toBe(true);
    expect(reg.email).toBe(erasedEmail);
  });
});

function makeVolunteerProfile(overrides: Record<string, unknown> = {}) {
  return {
    id: 'vp_subject',
    eventId: 'evt_1',
    emailNormalized: 'ada@example.com',
    email: 'ada@example.com',
    name: 'Ada Lovelace',
    phone: '+15551212',
    interests: ['check-in', 'other'],
    availability: 'Mornings',
    skills: 'Desks',
    otherHelp: 'Anywhere useful',
    internalNotes: 'Called Tuesday',
    status: 'APPROVED',
    statusUpdatedAt: new Date('2026-06-01T00:00:00.000Z'),
    statusUpdatedById: 'organizer_9',
    createdAt: new Date('2026-05-01T00:00:00.000Z'),
    updatedAt: new Date('2026-06-01T00:00:00.000Z'),
    ...overrides,
  };
}

function makeVolunteerGrant(overrides: Record<string, unknown> = {}) {
  return {
    id: 'grant_subject',
    profileId: 'vp_subject',
    benefitKey: 'shirt',
    labelSnapshot: 'Volunteer shirt for Ada Lovelace',
    conditionsSnapshot: 'Deliver to Ada at the desk',
    status: 'FULFILLED',
    fulfilledAt: new Date('2026-06-02T00:00:00.000Z'),
    fulfilledById: 'organizer_9',
    createdAt: new Date('2026-05-02T00:00:00.000Z'),
    updatedAt: new Date('2026-06-02T00:00:00.000Z'),
    ...overrides,
  };
}

function makeWaiverAcceptance(overrides: Record<string, unknown> = {}) {
  return {
    id: 'acc_subject',
    eventId: 'evt_1',
    profileId: 'vp_subject',
    waiverVersionId: 'wv_1',
    textSnapshot: 'I agree to the volunteer waiver snapshot.',
    textSha256: 'abc123snapshot',
    typedName: 'Ada Lovelace',
    acceptedAt: new Date('2026-05-03T12:00:00.000Z'),
    waiverVersion: {
      id: 'wv_1',
      eventId: 'evt_1',
      version: 2,
      text: 'CATALOG WAIVER TEXT MUST NOT EXPORT',
    },
    ...overrides,
  };
}

const REGISTRATION_CSV_HEADER = [
  'registrationId',
  'eventSlug',
  'eventName',
  'firstName',
  'lastName',
  'email',
  'phone',
  'organization',
  'jobTitle',
  'status',
  'clerkUserId',
  'createdAt',
].join(',');

describe('volunteer data-subject coverage', () => {
  it('exports a volunteer-only subject and keeps the registration CSV contract', async () => {
    const db = createMockDb({
      volunteerProfiles: [
        makeVolunteerProfile(),
        makeVolunteerProfile({
          id: 'vp_normalized_only',
          eventId: 'evt_normalized_only',
          status: 'DECLINED',
          email: 'old-contact@example.com',
          emailNormalized: 'ada@example.com',
        }),
        makeVolunteerProfile({
          id: 'vp_other_event',
          eventId: 'evt_2',
          email: 'ADA@example.com',
          emailNormalized: 'ada@example.com',
        }),
        makeVolunteerProfile({
          id: 'vp_other',
          eventId: 'evt_9',
          email: 'grace@example.com',
          emailNormalized: 'grace@example.com',
          name: 'Grace Hopper',
          phone: '+15559999',
          statusUpdatedById: 'user_subject',
          internalNotes: 'not the subject',
        }),
      ],
      volunteerBenefitGrants: [
        makeVolunteerGrant(),
        makeVolunteerGrant({
          id: 'grant_other',
          profileId: 'vp_other',
          benefitKey: 'meal',
          labelSnapshot: 'Grace only shirt',
          conditionsSnapshot: 'Grace only conditions',
          fulfilledById: 'user_subject',
        }),
      ],
      volunteerWaiverAcceptances: [
        makeWaiverAcceptance(),
        makeWaiverAcceptance({
          id: 'acc_unrelated_version',
          profileId: 'vp_other',
          eventId: 'evt_9',
          textSnapshot: 'Grace acceptance snapshot',
          typedName: 'Grace Hopper',
          waiverVersion: {
            id: 'wv_other',
            eventId: 'evt_other',
            version: 9,
            text: 'UNRELATED WAIVER VERSION TEXT',
          },
        }),
      ],
    });

    const result = await exportDataSubject(db, {
      subjectEmail: '  Ada@Example.COM ',
      requestedByClerkId: 'admin_1',
      eventId: 'evt_label_only',
    });

    expect(new Set(db._state.volunteerProfiles.map(row => `${row.eventId}:${row.emailNormalized}`)).size).toBe(db._state.volunteerProfiles.length);
    expect(result.alreadyEmpty).toBe(false);
    expect(result.csv).toBe(REGISTRATION_CSV_HEADER);
    expect(result.csv).not.toContain('Ada');
    const bundle = result.bundle;
    const profiles = bundle.volunteerProfiles as Array<{
      id: string;
      eventId: string;
      name: string;
      email: string;
    }>;
    expect(profiles.map((profile) => profile.id).sort()).toEqual([
      'row-1',
      'row-2',
      'row-3',
    ]);
    expect(profiles.every((profile) => profile.eventId === undefined)).toBe(true);
    expect(profiles).toContainEqual(expect.objectContaining({ email: '[redacted]', emailNormalized: 'ada@example.com', status: 'DECLINED' }));
    expect(JSON.stringify(bundle.volunteerBenefitGrants)).not.toContain(
      'Volunteer shirt for Ada Lovelace'
    );
    expect(JSON.stringify(bundle.volunteerBenefitGrants)).not.toContain(
      'Grace only shirt'
    );
    const acceptances = bundle.volunteerWaiverAcceptances as Array<{
      typedName: string;
      textSnapshot: string;
      textSha256: string;
      version: number | null;
      acceptedAt: string | Date;
    }>;
    expect(acceptances).toEqual([]);
    expect(result.json).not.toContain('I agree to the volunteer waiver snapshot.');
    expect(result.json).not.toContain('CATALOG WAIVER TEXT MUST NOT EXPORT');
    expect(result.json).not.toContain('UNRELATED WAIVER VERSION TEXT');
    expect(result.json).not.toContain('Grace Hopper');
    expect(result.json).not.toContain('Grace acceptance snapshot');
    expect(profiles.map(profile => profile.email).sort()).toEqual(['[redacted]', 'ada@example.com', 'ada@example.com']);
    expect(result.json).not.toContain('old-contact@example.com');
    expect(db._state.requests[0]?.eventId).toBe('evt_label_only');
    expect(db._state.requests[0]?.status).toBe('COMPLETED');
    const diff = db._state.audits[0]?.diff as { modelCounts: Record<string, number> };
    expect(diff.modelCounts.VolunteerProfile).toBe(3);
    expect(diff.modelCounts.VolunteerBenefitGrant).toBe(1);
    expect(diff.modelCounts).not.toHaveProperty('VolunteerWaiverAcceptance');
  });

  it('exports a profile stored under the deterministic anonymized email', async () => {
    const erased = anonymizeEmail('ada@example.com');
    const db = createMockDb({
      volunteerProfiles: [
        makeVolunteerProfile({
          email: `Erased+${erased.slice('erased+'.length)}`,
          emailNormalized: erased.toUpperCase(),
          name: REDACTED_NAME,
          phone: null,
          interests: [],
          availability: '',
          skills: '',
          otherHelp: '',
          internalNotes: '',
          status: 'WITHDRAWN',
          statusUpdatedAt: null,
          statusUpdatedById: null,
        }),
      ],
    });

    const result = await exportDataSubject(db, {
      subjectEmail: 'ada@example.com',
      requestedByClerkId: 'admin_1',
    });

    expect(result.alreadyEmpty).toBe(false);
    expect(result.bundle.volunteerProfiles).toHaveLength(1);
    expect(result.bundle.registrations).toHaveLength(0);
  });

  it('anonymizes a volunteer-only profile and is idempotent', async () => {
    const db = createMockDb({
      volunteerProfiles: [
        makeVolunteerProfile({
          email: 'ADA@example.com',
          emailNormalized: 'Ada@Example.COM',
        }),
        makeVolunteerProfile({
          id: 'vp_other',
          eventId: 'evt_9',
          email: 'grace@example.com',
          emailNormalized: 'grace@example.com',
          name: 'Grace Hopper',
          phone: '+15559999',
          interests: ['usher'],
          internalNotes: 'keep grace',
          status: 'CONTACTED',
          statusUpdatedById: 'organizer_9',
        }),
      ],
      volunteerBenefitGrants: [makeVolunteerGrant()],
    });

    const first = await eraseDataSubject(db, ERASE_INPUT);
    const erasedEmail = volunteerErasedAlias('ada@example.com', 'vp_subject');
    expect(first.status).toBe('COMPLETED');
    expect(first.alreadyErased).toBe(false);
    expect(first.registrationsUpdated).toBe(0);
    expect(first.volunteerProfilesUpdated).toBe(1);
    expect(first.volunteerBenefitGrantsUpdated).toBe(1);
    expect(first.anonymizedEmail).toBe(anonymizeEmail('ada@example.com'));

    const profile = db._state.volunteerProfiles.find((row) => row.id === 'vp_subject')!;
    expect(isVolunteerProfileErased({
      name: String(profile.name),
      email: String(profile.email),
      emailNormalized: String(profile.emailNormalized),
      phone: (profile.phone as string | null) ?? null,
      interests: profile.interests as string[],
      availability: String(profile.availability),
      skills: String(profile.skills),
      otherHelp: String(profile.otherHelp),
      internalNotes: String(profile.internalNotes),
      status: String(profile.status),
      statusUpdatedAt: (profile.statusUpdatedAt as Date | null) ?? null,
      statusUpdatedById: (profile.statusUpdatedById as string | null) ?? null,
    })).toBe(true);
    expect(profile.email).toBe(erasedEmail);
    expect(profile.emailNormalized).toBe(erasedEmail);
    expect(profile.id).toBe('vp_subject');
    expect(profile.eventId).toBe('evt_1');
    const grant = db._state.volunteerGrants[0]!;
    expect(grant.benefitKey).toBe('shirt');
    expect(grant.status).toBe('FULFILLED');
    expect(grant.fulfilledAt).toEqual(new Date('2026-06-02T00:00:00.000Z'));
    expect(grant.fulfilledById).toBe('organizer_9');
    expect(grant.labelSnapshot).toBe(REDACTED_VOLUNTEER_GRANT_TEXT);
    expect(grant.conditionsSnapshot).toBe(REDACTED_VOLUNTEER_GRANT_TEXT);
    expect(grant.profileId).toBe('vp_subject');
    const other = db._state.volunteerProfiles.find((row) => row.id === 'vp_other')!;
    expect(other.name).toBe('Grace Hopper');
    expect(other.email).toBe('grace@example.com');
    expect(other.internalNotes).toBe('keep grace');
    expect(other.status).toBe('CONTACTED');
    expect(String(db._state.requests[0]?.notes)).not.toMatch(/no matching records/i);
    const erasureAudit = db._state.audits.find((row) => row.action === 'data_subject.erasure_verified');
    expect((erasureAudit?.diff as { counts: { volunteerProfilesUpdated: number } }).counts.volunteerProfilesUpdated).toBe(1);

    const second = await eraseDataSubject(db, ERASE_INPUT);
    expect(second.alreadyErased).toBe(true);
    expect(second.volunteerProfilesUpdated).toBe(0);
    expect(second.volunteerBenefitGrantsUpdated).toBe(0);
    const again = db._state.volunteerProfiles.find((row) => row.id === 'vp_subject')!;
    expect(again.email).toBe(erasedEmail);
    expect(again.emailNormalized).toBe(erasedEmail);
    expect(db._state.volunteerGrants[0]?.labelSnapshot).toBe(REDACTED_VOLUNTEER_GRANT_TEXT);
    expect(String(db._state.requests[1]?.notes)).toMatch(/already anonymized/i);
  });

  it('still erases a live volunteer profile when the registration is already erased', async () => {
    const erasedEmail = anonymizeEmail('ada@example.com');
    const db = createMockDb({
      registrations: [
        makeReg({
          firstName: REDACTED_NAME,
          lastName: REDACTED_NAME,
          email: erasedEmail,
          phone: null,
          emailVerifyTokenHash: null, emailVerifyExpiresAt: null,
          phoneVerifyCodeHash: null, phoneVerifyExpiresAt: null,
          transferTokenHash: null, transferTokenExpiresAt: null, answers: [],
        }),
      ],
      volunteerProfiles: [makeVolunteerProfile()],
      volunteerBenefitGrants: [makeVolunteerGrant()],
    });

    const result = await eraseDataSubject(db, ERASE_INPUT);
    expect(result.alreadyErased).toBe(false);
    expect(result.registrationsUpdated).toBe(0);
    expect(result.volunteerProfilesUpdated).toBe(1);
    expect(result.volunteerBenefitGrantsUpdated).toBe(1);
    const reg = db._state.registrations.find((row) => row.id === 'reg_subject')!;
    expect(reg.email).toBe(erasedEmail);
    expect(reg.firstName).toBe(REDACTED_NAME);
    const profile = db._state.volunteerProfiles[0]!;
    expect(profile.email).toBe(volunteerErasedAlias('ada@example.com', 'vp_subject'));
    expect(profile.emailNormalized).toBe(volunteerErasedAlias('ada@example.com', 'vp_subject'));
    expect(profile.name).toBe(REDACTED_NAME);
    expect(profile.status).toBe('WITHDRAWN');
    expect(String(db._state.requests[0]?.notes)).not.toMatch(/no matching records|already anonymized/i);
  });

  it('refuses erasure before any write when a waiver acceptance exists', async () => {
    const db = createMockDb({
      registrations: [makeReg()],
      volunteerProfiles: [makeVolunteerProfile()],
      volunteerBenefitGrants: [makeVolunteerGrant()],
      volunteerWaiverAcceptances: [makeWaiverAcceptance()],
    });

    await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toThrow(
      VOLUNTEER_WAIVER_ERASURE_MANUAL_REVIEW_ERROR
    );

    expect(db._state.registrations[0]?.email).toBe('ada@example.com');
    expect(db._state.registrations[0]?.firstName).toBe('Ada');
    const profile = db._state.volunteerProfiles[0]!;
    expect(profile.name).toBe('Ada Lovelace');
    expect(profile.email).toBe('ada@example.com');
    expect(profile.internalNotes).toBe('Called Tuesday');
    expect(profile.status).toBe('APPROVED');
    expect(db._state.volunteerGrants[0]?.labelSnapshot).toBe(
      'Volunteer shirt for Ada Lovelace'
    );
    const acceptance = db._state.volunteerAcceptances[0]!;
    expect(acceptance.typedName).toBe('Ada Lovelace');
    expect(acceptance.textSnapshot).toBe('I agree to the volunteer waiver snapshot.');
    expect(acceptance.textSha256).toBe('abc123snapshot');
    expect((acceptance.waiverVersion as { version: number }).version).toBe(2);
    expect(db._state.requests[0]?.status).toBe('FAILED');
    expect(db._state.requests[0]?.notes).toBe(VOLUNTEER_WAIVER_ERASURE_MANUAL_REVIEW_ERROR);
    expect(db._state.audits).toHaveLength(0);
    expect(db._lastTx?.registration.update.mock.calls).toHaveLength(0);
    expect(db._lastTx?.registration.updateMany.mock.calls).toHaveLength(0);
    expect(db._lastTx?.volunteerProfile.update.mock.calls).toHaveLength(0);
    expect(db._lastTx?.volunteerBenefitGrant.update.mock.calls).toHaveLength(0);
    expect(db._lastTx?.volunteerBenefitGrant.updateMany.mock.calls).toHaveLength(0);

    const exported = await exportDataSubject(db, {
      subjectEmail: 'ada@example.com',
      requestedByClerkId: 'admin_1',
    });
    expect(exported.alreadyEmpty).toBe(false);
    expect(JSON.stringify(exported.bundle.volunteerWaiverAcceptances)).not.toContain(
      'I agree to the volunteer waiver snapshot.'
    );
    expect(exported.bundle.registrations).toHaveLength(1);
  });

  it('rolls back registration and volunteer writes when a volunteer update throws', async () => {
    const db = createMockDb({
      registrations: [makeReg()],
      volunteerProfiles: [makeVolunteerProfile()],
      volunteerBenefitGrants: [makeVolunteerGrant()],
    });
    let registrationRedactedInTx = false;
    let profileStillLiveInTx = false;
    db._throwNext(
      'volunteerProfile.updateMany',
      new Error('volunteer update boom'),
      (txTables) => {
        const reg = txTables.registrations.find((row) => row.id === 'reg_subject');
        registrationRedactedInTx = reg?.email !== 'ada@example.com';
        const profile = txTables.volunteerProfiles.find((row) => row.id === 'vp_subject');
        profileStillLiveInTx = profile?.name === 'Ada Lovelace';
      }
    );

    await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toThrow(
      'ERASURE_FAILED'
    );

    expect(registrationRedactedInTx).toBe(true);
    expect(profileStillLiveInTx).toBe(true);
    expect(db._state.registrations[0]?.email).toBe('ada@example.com');
    expect(db._state.registrations[0]?.firstName).toBe('Ada');
    expect(db._state.volunteerProfiles[0]?.email).toBe('ada@example.com');
    expect(db._state.volunteerProfiles[0]?.name).toBe('Ada Lovelace');
    expect(db._state.volunteerGrants[0]?.labelSnapshot).toBe(
      'Volunteer shirt for Ada Lovelace'
    );
    expect(db._state.requests[0]?.status).toBe('FAILED');
    expect(db._state.audits).toHaveLength(0);
  });

  it('retries a serialization conflict once and anonymizes the profile one time', async () => {
    const db = createMockDb({
      volunteerProfiles: [makeVolunteerProfile()],
    });
    db._throwNext(
      'volunteerProfile.updateMany',
      new Prisma.PrismaClientKnownRequestError('write conflict', {
        code: 'P2034',
        clientVersion: 'test',
      })
    );

    const result = await eraseDataSubject(db, ERASE_INPUT);
    expect(result.status).toBe('COMPLETED');
    expect(result.alreadyErased).toBe(false);
    expect(result.volunteerProfilesUpdated).toBe(1);
    expect(db._state.volunteerProfiles[0]?.email).toBe(
      volunteerErasedAlias('ada@example.com', 'vp_subject')
    );
    expect(db._state.volunteerProfiles[0]?.name).toBe(REDACTED_NAME);
    expect(vi.mocked(db.$transaction).mock.calls).toHaveLength(5); // admission, two pass attempts, verification, completion
    expect(db._state.requests).toHaveLength(1);
    expect(db._state.requests.filter((row) => row.status === 'COMPLETED')).toHaveLength(1);
    expect(db._state.requests.some((row) => row.status === 'FAILED')).toBe(false);
    expect(db._state.audits).toHaveLength(2);
  });

  it('fails the request when serialization conflicts are exhausted', async () => {
    const db = createMockDb({
      volunteerProfiles: [makeVolunteerProfile()],
    });
    const conflict = new Prisma.PrismaClientKnownRequestError('write conflict', {
      code: 'P2034',
      clientVersion: 'test',
    });
    const inner = vi.mocked(db.$transaction).getMockImplementation()!;
    vi.mocked(db.$transaction).mockImplementationOnce(inner).mockImplementation(async () => {
      throw conflict;
    });

    await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toThrow(/^ERASURE_FAILED$/);
    expect(vi.mocked(db.$transaction).mock.calls).toHaveLength(4); // admission succeeds before erasure conflicts
    expect(db._state.volunteerProfiles[0]?.name).toBe('Ada Lovelace');
    expect(db._state.requests[0]?.status).toBe('FAILED');
    expect(db._state.requests[0]?.notes).toBe('ERASURE_FAILED');
    expect(db._state.audits).toHaveLength(0);
    void inner;
  });

  it('gives each same-event profile its own alias and erases both', async () => {
    const db = createMockDb({
      volunteerProfiles: [
        makeVolunteerProfile({ id: 'vp_first', eventId: 'evt_1' }),
        makeVolunteerProfile({ id: 'vp_second', eventId: 'evt_1' }),
      ],
    });

    const first = await eraseDataSubject(db, ERASE_INPUT);
    expect(first.volunteerProfilesUpdated).toBe(2);
    const firstAlias = volunteerErasedAlias('ada@example.com', 'vp_first');
    const secondAlias = volunteerErasedAlias('ada@example.com', 'vp_second');
    expect(firstAlias).not.toBe(secondAlias);
    expect(firstAlias).not.toBe(anonymizeEmail('ada@example.com'));
    const stored = db._state.volunteerProfiles.map((row) => String(row.email)).sort();
    expect(stored).toEqual([firstAlias, secondAlias].sort());

    const repeat = await eraseDataSubject(db, ERASE_INPUT);
    expect(repeat.alreadyErased).toBe(true);
    expect(repeat.volunteerProfilesUpdated).toBe(0);
    expect(db._state.volunteerProfiles.map((row) => String(row.email)).sort()).toEqual(stored);
  });

  it('finds derived and legacy aliases for the original email only', async () => {
    const legacy = anonymizeEmail('ada@example.com');
    const hash = legacy.slice('erased+'.length, legacy.indexOf('@'));
    const derived = volunteerErasedAlias('ada@example.com', 'vp_derived');
    const suffix = derived.split('.')[1]?.split('@')[0] ?? '';
    const db = createMockDb({
      volunteerProfiles: [
        makeVolunteerProfile({ id: 'vp_live' }),
        makeVolunteerProfile({
          id: 'vp_derived',
          eventId: 'evt_2',
          email: derived.toUpperCase(),
          emailNormalized: derived,
          name: REDACTED_NAME,
          phone: null,
          interests: [],
          availability: '',
          skills: '',
          otherHelp: '',
          internalNotes: '',
          status: 'WITHDRAWN',
          statusUpdatedAt: null,
          statusUpdatedById: null,
        }),
        makeVolunteerProfile({
          id: 'vp_legacy',
          eventId: 'evt_3',
          email: `Erased+${legacy.slice('erased+'.length)}`,
          emailNormalized: legacy.toUpperCase(),
          name: REDACTED_NAME,
          phone: null,
          interests: [],
          availability: '',
          skills: '',
          otherHelp: '',
          internalNotes: '',
          status: 'WITHDRAWN',
          statusUpdatedAt: null,
          statusUpdatedById: null,
        }),
        makeVolunteerProfile({
          id: 'vp_bad_suffix',
          eventId: 'evt_4',
          email: `erased+${hash}.zzzzzzzzzzzzzzzz@erased.invalid`,
          emailNormalized: `erased+${hash}.zzzzzzzzzzzzzzzz@erased.invalid`,
          name: 'Bad Suffix',
        }),
        makeVolunteerProfile({
          id: 'vp_wrong_domain',
          eventId: 'evt_5',
          email: `erased+${hash}.${suffix}@example.com`,
          emailNormalized: `erased+${hash}.${suffix}@example.com`,
          name: 'Wrong Domain',
        }),
        makeVolunteerProfile({
          id: 'vp_substring',
          eventId: 'evt_6',
          email: `not-erased+${hash}.${suffix}@example.com`,
          emailNormalized: `not-erased+${hash}.${suffix}@example.com`,
          name: 'Substring Only',
        }),
        makeVolunteerProfile({
          id: 'vp_longer',
          eventId: 'evt_7',
          email: `erased+${hash}ff@erased.invalid`,
          emailNormalized: `erased+${hash}ff@erased.invalid`,
          name: 'Longer Hash',
        }),
        makeVolunteerProfile({
          id: 'vp_other_subject',
          eventId: 'evt_8',
          email: volunteerErasedAlias('grace@example.com', 'vp_other_subject'),
          emailNormalized: volunteerErasedAlias('grace@example.com', 'vp_other_subject'),
          name: 'Grace Alias',
        }),
      ],
    });

    const exported = await exportDataSubject(db, {
      subjectEmail: 'ada@example.com',
      requestedByClerkId: 'admin_1',
    });
    const ids = (exported.bundle.volunteerProfiles as Array<{ id: string }>).map(
      (row) => row.id
    );
    expect(ids.sort()).toEqual(['row-1', 'row-2', 'row-3']);
    expect(JSON.stringify(exported.bundle)).not.toContain('Bad Suffix');
    expect(JSON.stringify(exported.bundle)).not.toContain('Wrong Domain');
    expect(JSON.stringify(exported.bundle)).not.toContain('Substring Only');
    expect(JSON.stringify(exported.bundle)).not.toContain('Longer Hash');
    expect(JSON.stringify(exported.bundle)).not.toContain('Grace Alias');
  });

  it('keeps an already-anonymized alias exact and does not rehash it', async () => {
    const derived = volunteerErasedAlias('ada@example.com', 'vp_derived');
    const sibling = volunteerErasedAlias('ada@example.com', 'vp_sibling');
    const legacy = anonymizeEmail('ada@example.com');
    const db = createMockDb({
      volunteerProfiles: [
        makeVolunteerProfile({
          id: 'vp_rehashed',
          email: anonymizeEmail(derived),
          emailNormalized: anonymizeEmail(derived),
          name: 'Rehashed Alias',
        }),
        makeVolunteerProfile({
          id: 'vp_derived',
          email: derived,
          emailNormalized: derived,
          name: REDACTED_NAME,
          phone: null,
          interests: [],
          availability: '',
          skills: '',
          otherHelp: '',
          internalNotes: '',
          status: 'WITHDRAWN',
          statusUpdatedAt: null,
          statusUpdatedById: null,
        }),
        makeVolunteerProfile({
          id: 'vp_sibling',
          eventId: 'evt_2',
          email: sibling,
          emailNormalized: sibling,
          name: 'Still Live Sibling',
        }),
        makeVolunteerProfile({
          id: 'vp_legacy',
          eventId: 'evt_3',
          email: legacy,
          emailNormalized: legacy,
          name: 'Legacy PII',
          phone: '555',
          internalNotes: 'old note',
        }),
      ],
    });

    const exported = await exportDataSubject(db, {
      subjectEmail: derived,
      requestedByClerkId: 'admin_1',
    });
    expect(
      (exported.bundle.volunteerProfiles as Array<{ id: string }>).map((row) => row.id)
    ).toEqual(['row-1']);
    expect(exported.json).not.toContain('Rehashed Alias');
    expect(exported.json).not.toContain(anonymizeEmail(derived));
    expect(exported.json).not.toContain('Still Live Sibling');
    expect(exported.json).not.toContain('Legacy PII');

    const erased = await eraseDataSubject(db, {
      ...ERASE_INPUT,
      subjectEmail: legacy,
    });
    expect(erased.volunteerProfilesUpdated).toBe(1);
    const legacyRow = db._state.volunteerProfiles.find((row) => row.id === 'vp_legacy')!;
    expect(legacyRow.email).toBe(legacy);
    expect(legacyRow.emailNormalized).toBe(legacy);
    expect(legacyRow.name).toBe(REDACTED_NAME);
    expect(legacyRow.internalNotes).toBe('');
    expect(legacyRow.email).not.toBe(volunteerErasedAlias(legacy, 'vp_legacy'));
    const siblingRow = db._state.volunteerProfiles.find((row) => row.id === 'vp_sibling')!;
    expect(siblingRow.name).toBe('Still Live Sibling');
    expect(siblingRow.email).toBe(sibling);
  });
});

const SUBJECT_WRITE_MODELS = [
  'registration',
  'registrationAnswer',
  'scholarshipApplication',
  'virtualRegistration',
  'ticketOrder',
  'groupSeat',
  'cfpSubmission',
  'speakerComm',
  'volunteerProfile',
  'volunteerBenefitGrant',
] as const;

function subjectDataWriteCalls(
  db: ReturnType<typeof createMockDb>
): number {
  const tx = db._lastTx;
  if (!tx) return 0;
  let calls = 0;
  for (const model of SUBJECT_WRITE_MODELS) {
    for (const method of ['update', 'updateMany'] as const) {
      calls += tx[model]?.[method]?.mock.calls.length ?? 0;
    }
  }
  return calls;
}

function cloneSubjectRows(db: ReturnType<typeof createMockDb>) {
  return structuredClone({
    registrations: db._state.registrations,
    scholarships: db._state.scholarships,
    virtuals: db._state.virtuals,
    orders: db._state.orders,
    seats: db._state.seats,
    cfps: db._state.cfps,
    comms: db._state.comms,
    volunteerProfiles: db._state.volunteerProfiles,
    volunteerGrants: db._state.volunteerGrants,
  });
}

describe('eraseDataSubject mixed-subject oracle', () => {
  beforeEach(() => vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(['user_ada']));
  function mixedDb() {
    const adaErased = anonymizeEmail('ada@example.com');
    const digest = adaErased.slice('erased+'.length, adaErased.indexOf('@'));
    const mixedCaseErased = `Erased+${digest.toUpperCase()}@erased.invalid`;
    const db = createMockDb({
      registrations: [
        makeReg({
          id: 'reg_ada',
          clerkUserId: 'user_ada',
          answers: [
            {
              id: 'ans_ada',
              registrationId: 'reg_ada',
              questionId: 'q_1',
              value: 'allergy',
            },
          ],
        }),
        makeReg({
          id: 'reg_case',
          email: 'ADA@example.com',
          clerkUserId: 'user_ada',
          answers: [
            {
              id: 'ans_case',
              registrationId: 'reg_case',
              questionId: 'q_1',
              value: 'CASE',
            },
          ],
        }),
        makeReg({
          id: 'reg_work',
          email: 'work@other.com',
          firstName: 'Work',
          lastName: 'Box',
          clerkUserId: 'user_ada',
          answers: [
            {
              id: 'ans_work',
              registrationId: 'reg_work',
              questionId: 'q_1',
              value: 'work-secret',
            },
          ],
        }),
        makeReg({
          id: 'reg_done',
          email: adaErased,
          firstName: REDACTED_NAME,
          lastName: REDACTED_NAME,
          phone: null,
          emailVerifyTokenHash: null,
          phoneVerifyCodeHash: null,
          transferTokenHash: null,
          clerkUserId: 'user_ada',
          organization: 'Keep Done Org',
          answers: [
            {
              id: 'ans_done',
              registrationId: 'reg_done',
              questionId: 'q_1',
              value: 'leave-me',
            },
          ],
        }),
        makeReg({
          id: 'reg_grace',
          email: 'grace@example.com',
          firstName: 'Grace',
          lastName: 'Hopper',
          clerkUserId: 'user_grace',
          phone: '+15559999',
          answers: [
            {
              id: 'ans_grace',
              registrationId: 'reg_grace',
              questionId: 'q_1',
              value: 'grace-secret',
            },
          ],
        }),
      ],
      scholarships: [
        makeScholarship({ id: 'sch_ada' }),
        makeScholarship({
          id: 'sch_mixed',
          email: mixedCaseErased,
          firstName: 'Still',
          lastName: 'Visible',
          phone: '+1999',
          organization: 'Old Org',
        }),
        makeScholarship({
          id: 'sch_done',
          email: adaErased,
          firstName: REDACTED_NAME,
          lastName: REDACTED_NAME,
          phone: null,
          organization: 'keep-org',
        }),
        makeScholarship({
          id: 'sch_grace',
          email: 'grace@example.com',
          firstName: 'Grace',
          organization: 'Navy',
        }),
      ],
      virtuals: [
        {
          id: 'virt_ada',
          email: 'ada@example.com',
          firstName: 'Ada',
          lastName: 'Lovelace',
          organization: 'Analytical Engines',
          registrationId: 'reg_ada',
          eventId: 'evt_1',
        },
        {
          id: 'virt_linked',
          email: 'work@other.com',
          firstName: 'Work',
          lastName: 'Box',
          organization: 'Elsewhere',
          registrationId: 'reg_ada',
          eventId: 'evt_1',
        },
        {
          id: 'virt_done',
          email: adaErased,
          firstName: REDACTED_NAME,
          lastName: REDACTED_NAME,
          organization: 'stay-org',
          registrationId: 'reg_done',
          eventId: 'evt_1',
        },
        {
          id: 'virt_grace',
          email: 'grace@example.com',
          firstName: 'Grace',
          lastName: 'Hopper',
          organization: 'Navy',
          registrationId: 'reg_grace',
          eventId: 'evt_1',
        },
      ],
      orders: [
        {
          id: 'ord_company',
          purchaserEmail: 'ada@example.com',
          purchaserFirstName: 'Ada',
          purchaserLastName: 'Lovelace',
          billingEmail: 'ada@example.com',
          billingContactName: 'Ada Lovelace',
          billingCompany: 'Analytical Engines',
          billingAddress: '1 Street',
          taxId: 'TAX-1',
          amountCents: 25000,
          currency: 'usd',
          paymentStatus: 'PAID',
        },
        {
          id: 'ord_blank_company',
          purchaserEmail: 'ada@example.com',
          purchaserFirstName: 'Ada',
          purchaserLastName: 'Lovelace',
          billingEmail: 'ada@example.com',
          billingContactName: 'Ada',
          billingCompany: '',
          billingAddress: '2 Street',
          taxId: 'TAX-2',
          amountCents: 100,
        },
        {
          id: 'ord_null_company',
          purchaserEmail: 'ada@example.com',
          purchaserFirstName: 'Ada',
          purchaserLastName: 'Lovelace',
          billingEmail: 'ada@example.com',
          billingContactName: 'Ada',
          billingCompany: null,
          billingAddress: '3 Street',
          taxId: 'TAX-3',
          amountCents: 200,
        },
        {
          id: 'ord_split',
          purchaserEmail: 'ada@example.com',
          purchaserFirstName: 'Ada',
          purchaserLastName: 'Lovelace',
          billingEmail: 'finance@corp.com',
          billingContactName: 'Finance',
          billingCompany: 'Finance Co',
          billingAddress: '4 Street',
          taxId: 'TAX-4',
          amountCents: 300,
        },
        {
          id: 'ord_done',
          purchaserEmail: adaErased,
          purchaserFirstName: REDACTED_NAME,
          purchaserLastName: REDACTED_NAME,
          billingEmail: adaErased,
          billingContactName: REDACTED_NAME,
          billingCompany: 'Already',
          billingAddress: 'old address',
          taxId: 'KEEP-TAX',
          amountCents: 400,
        },
        {
          id: 'ord_grace',
          purchaserEmail: 'grace@example.com',
          purchaserFirstName: 'Grace',
          purchaserLastName: 'Hopper',
          billingEmail: 'grace@example.com',
          billingContactName: 'Grace',
          billingCompany: 'Navy',
          billingAddress: '5 Street',
          taxId: 'TAX-G',
          amountCents: 500,
        },
      ],
      seats: [
        {
          id: 'seat_ada',
          registrationId: 'reg_ada',
          inviteEmail: 'ada@example.com',
          claimToken: 'claim_ada',
        },
        {
          id: 'seat_guest',
          registrationId: 'reg_ada',
          inviteEmail: 'guest@example.com',
          claimToken: 'claim_guest',
        },
        {
          id: 'seat_null',
          registrationId: 'reg_ada',
          inviteEmail: null,
          claimToken: 'claim_null',
        },
        {
          id: 'seat_done',
          registrationId: 'reg_done',
          inviteEmail: adaErased,
          claimToken: 'claim_done',
        },
        {
          id: 'seat_grace',
          registrationId: 'reg_grace',
          inviteEmail: 'grace@example.com',
          claimToken: 'claim_grace',
        },
      ],
      cfps: [
        {
          id: 'cfp_ada',
          email: 'ada@example.com',
          firstName: 'Ada',
          lastName: 'Lovelace',
          clerkUserId: 'user_ada',
          bio: 'bio',
          photoUrl: 'http://photo',
          organization: 'Analytical Engines',
          jobTitle: 'Mathematician',
          linkedinUrl: 'https://linkedin.com/in/ada',
          xHandle: '@ada',
          youtubeUrl: 'https://youtube.com/ada',
          websiteUrl: 'https://ada.example',
          speakerNotes: 'notes',
          travelDetails: 'train',
          avNeeds: 'mic',
          shirtSize: 'M',
          eventId: 'evt_1',
        },
        {
          id: 'cfp_clerk',
          email: 'speaker@example.com',
          firstName: 'Speaker',
          lastName: 'Person',
          clerkUserId: 'user_ada',
          bio: 'talk',
          photoUrl: 'http://speaker',
          organization: 'Stage',
          jobTitle: 'Host',
          eventId: 'evt_1',
        },
        {
          id: 'cfp_done',
          email: adaErased,
          firstName: REDACTED_NAME,
          lastName: REDACTED_NAME,
          clerkUserId: 'user_ada',
          bio: 'stay-bio',
          photoUrl: 'http://stay',
          eventId: 'evt_1',
        },
        {
          id: 'cfp_grace',
          email: 'grace@example.com',
          firstName: 'Grace',
          lastName: 'Hopper',
          clerkUserId: 'user_grace',
          bio: 'navy',
          eventId: 'evt_1',
        },
      ],
      comms: [
        {
          id: 'comm_subject',
          recipientEmail: 'Ada@Example.com',
          recipientName: 'Ada',
          body: 'secret',
          subject: 'Hello',
        },
        {
          id: 'comm_null_subject',
          recipientEmail: 'ada@example.com',
          recipientName: 'Ada',
          body: 'null-body',
          subject: null,
        },
        {
          id: 'comm_blank_subject',
          recipientEmail: 'ada@example.com',
          recipientName: 'Ada',
          body: 'blank-body',
          subject: '',
        },
        {
          id: 'comm_done',
          recipientEmail: adaErased,
          recipientName: REDACTED_NAME,
          body: 'keep-body',
          subject: 'keep-subject',
        },
        {
          id: 'comm_grace',
          recipientEmail: 'grace@example.com',
          recipientName: 'Grace',
          body: 'other',
          subject: 'Hi',
        },
      ],
      volunteerProfiles: [
        makeVolunteerProfile({ id: 'vp_ada' }),
        makeVolunteerProfile({ id: 'vp_second' }),
        makeVolunteerProfile({
          id: 'vp_done',
          name: REDACTED_NAME,
          email: volunteerErasedAlias('ada@example.com', 'vp_done'),
          emailNormalized: volunteerErasedAlias('ada@example.com', 'vp_done'),
          phone: null,
          interests: [],
          availability: '',
          skills: '',
          otherHelp: '',
          internalNotes: '',
          status: 'WITHDRAWN',
          statusUpdatedAt: null,
          statusUpdatedById: null,
        }),
        makeVolunteerProfile({
          id: 'vp_grace',
          email: 'grace@example.com',
          emailNormalized: 'grace@example.com',
          name: 'Grace Hopper',
        }),
      ],
      volunteerBenefitGrants: [
        makeVolunteerGrant({ id: 'grant_ada', profileId: 'vp_ada' }),
        makeVolunteerGrant({ id: 'grant_second', profileId: 'vp_second' }),
        makeVolunteerGrant({
          id: 'grant_on_done',
          profileId: 'vp_done',
          labelSnapshot: 'still visible',
          conditionsSnapshot: 'still visible too',
          status: 'OFFERED',
        }),
        makeVolunteerGrant({
          id: 'grant_redacted',
          profileId: 'vp_ada',
          labelSnapshot: REDACTED_VOLUNTEER_GRANT_TEXT,
          conditionsSnapshot: REDACTED_VOLUNTEER_GRANT_TEXT,
          status: 'PENDING',
        }),
        makeVolunteerGrant({
          id: 'grant_grace',
          profileId: 'vp_grace',
          labelSnapshot: 'Grace shirt',
          conditionsSnapshot: 'For Grace',
        }),
      ],
    });
    return { db, adaErased, mixedCaseErased };
  }

  it('redacts a mixed subject to today\'s payloads and is silent on the second pass', async () => {
    const { db, adaErased } = mixedDb();
    const workErased = anonymizeEmail('ada@example.com');
    const speakerErased = anonymizeEmail('ada@example.com');
    const adaAlias = volunteerErasedAlias('ada@example.com', 'vp_ada');
    const secondAlias = volunteerErasedAlias('ada@example.com', 'vp_second');
    const doneAlias = volunteerErasedAlias('ada@example.com', 'vp_done');

    const before = cloneSubjectRows(db);
    const result = await eraseDataSubject(db, ERASE_INPUT);

    expect(result).toMatchObject({
      status: 'COMPLETED',
      reason: 'COPIED_IDENTITY_ROWS_RETAINED',
      alreadyErased: false,
      registrationsUpdated: 4,
      scholarshipApplicationsUpdated: 3,
      virtualRegistrationsUpdated: 2,
      ticketOrdersUpdated: 5,
      groupSeatsUpdated: 1,
      cfpSubmissionsUpdated: 3,
      speakerCommsUpdated: 4,
      volunteerProfilesUpdated: 2,
      volunteerBenefitGrantsUpdated: 3,
      anonymizedEmail: adaErased,
    });
    expect(db._state.requests[0]?.notes).toBe(
      'Erasure completed after catalog verification. COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned parent were left unchanged and excluded from export. A parent link alone does not prove that these records belong to the subject.'
    );

    const byId = (rows: Array<Record<string, unknown>>, id: string) => {
      const row = rows.find((item) => item.id === id);
      expect(row, id).toBeTruthy();
      return row!;
    };

    const regAda = byId(db._state.registrations, 'reg_ada');
    expect(regAda).toMatchObject({
      firstName: REDACTED_NAME,
      lastName: REDACTED_NAME,
      email: adaErased,
      phone: null,
      emailVerifyTokenHash: null,
      phoneVerifyCodeHash: null,
      transferTokenHash: null,
      organization: 'Analytical Engines',
      paidAmountCents: 10000,
      status: 'CONFIRMED',
      qrCode: 'qr_1',
    });
    expect(
      (regAda.answers as Array<{ value: unknown }>).map((answer) => answer.value)
    ).toEqual(['[redacted]']);
    const regCase = byId(db._state.registrations, 'reg_case');
    expect(regCase.email).toBe(adaErased);
    expect(regCase.firstName).toBe(REDACTED_NAME);
    expect(
      (regCase.answers as Array<{ value: unknown }>).map((answer) => answer.value)
    ).toEqual(['[redacted]']);
    const regWork = byId(db._state.registrations, 'reg_work');
    expect(regWork).toMatchObject({
      firstName: REDACTED_NAME,
      lastName: REDACTED_NAME,
      email: workErased,
      phone: null,
    });
    expect(
      (regWork.answers as Array<{ value: unknown }>).map((answer) => answer.value)
    ).toEqual(['[redacted]']);
    const regDone = byId(db._state.registrations, 'reg_done');
    expect(regDone).toMatchObject({
      email: adaErased,
      organization: 'Keep Done Org',
    });
    expect(
      (regDone.answers as Array<{ value: unknown }>).map((answer) => answer.value)
    ).toEqual(['[redacted]']);
    const regGrace = byId(db._state.registrations, 'reg_grace');
    expect(regGrace).toMatchObject({
      firstName: 'Grace',
      email: 'grace@example.com',
      phone: '+15559999',
    });
    expect(
      (regGrace.answers as Array<{ value: unknown }>).map((answer) => answer.value)
    ).toEqual(['grace-secret']);

    expect(byId(db._state.scholarships, 'sch_ada')).toMatchObject({
      firstName: REDACTED_NAME,
      lastName: REDACTED_NAME,
      email: adaErased,
      phone: null,
      organization: null,
      linkedinUrl: null,
      xHandle: null,
      referredBy: null,
      categoryDetail: null,
      careerSituation: '[redacted]',
      whyAttending: '[redacted]',
    });
    expect(byId(db._state.scholarships, 'sch_mixed')).toMatchObject({
      firstName: REDACTED_NAME,
      lastName: REDACTED_NAME,
      email: adaErased,
      phone: null,
      organization: null,
      careerSituation: '[redacted]',
    });
    expect(byId(db._state.scholarships, 'sch_done')).toMatchObject({
      email: adaErased,
      organization: null,
      phone: null,
    });
    expect(byId(db._state.scholarships, 'sch_grace')).toMatchObject({
      firstName: 'Grace',
      email: 'grace@example.com',
      organization: 'Navy',
    });

    expect(byId(db._state.virtuals, 'virt_ada')).toMatchObject({
      firstName: REDACTED_NAME,
      lastName: REDACTED_NAME,
      email: volunteerErasedAlias('ada@example.com', 'virt_ada'),
      organization: null,
      registrationId: 'reg_ada',
      eventId: 'evt_1',
    });
    expect(byId(db._state.virtuals, 'virt_linked')).toEqual(byId(before.virtuals, 'virt_linked'));
    expect(byId(db._state.virtuals, 'virt_done')).toMatchObject({
      email: adaErased,
      organization: null,
    });
    expect(byId(db._state.virtuals, 'virt_grace')).toMatchObject({
      firstName: 'Grace',
      email: 'grace@example.com',
      organization: 'Navy',
    });

    expect(byId(db._state.orders, 'ord_company')).toMatchObject({
      purchaserFirstName: REDACTED_NAME,
      purchaserLastName: REDACTED_NAME,
      purchaserEmail: adaErased,
      billingCompany: REDACTED_NAME,
      billingContactName: REDACTED_NAME,
      billingEmail: adaErased,
      billingAddress: '[redacted]',
      taxId: null,
      amountCents: 25000,
      currency: 'usd',
      paymentStatus: 'PAID',
    });
    expect(byId(db._state.orders, 'ord_blank_company')).toMatchObject({
      purchaserEmail: adaErased,
      billingEmail: adaErased,
      billingCompany: '',
      billingAddress: '[redacted]',
      taxId: null,
      amountCents: 100,
    });
    expect(byId(db._state.orders, 'ord_null_company')).toMatchObject({
      purchaserEmail: adaErased,
      billingEmail: adaErased,
      billingCompany: null,
      amountCents: 200,
    });
    expect(byId(db._state.orders, 'ord_split')).toEqual({ ...byId(before.orders, 'ord_split'), purchaserEmail: adaErased, purchaserFirstName: REDACTED_NAME, purchaserLastName: REDACTED_NAME });
    expect(byId(db._state.orders, 'ord_done')).toMatchObject({
      purchaserEmail: adaErased,
      billingCompany: REDACTED_NAME,
      billingAddress: '[redacted]',
      taxId: null,
      amountCents: 400,
    });
    expect(byId(db._state.orders, 'ord_grace')).toMatchObject({
      purchaserEmail: 'grace@example.com',
      purchaserFirstName: 'Grace',
      billingCompany: 'Navy',
      billingAddress: '5 Street',
      taxId: 'TAX-G',
      amountCents: 500,
    });

    expect(byId(db._state.seats, 'seat_ada')).toMatchObject({
      inviteEmail: adaErased,
      registrationId: 'reg_ada',
      claimToken: 'claim_ada',
    });
    expect(byId(db._state.seats, 'seat_guest')).toMatchObject({
      inviteEmail: 'guest@example.com',
      claimToken: 'claim_guest',
    });
    expect(byId(db._state.seats, 'seat_null')).toMatchObject({
      inviteEmail: null,
      claimToken: 'claim_null',
    });
    expect(byId(db._state.seats, 'seat_done')).toMatchObject({
      inviteEmail: adaErased,
      claimToken: 'claim_done',
    });
    expect(byId(db._state.seats, 'seat_grace')).toMatchObject({
      inviteEmail: 'grace@example.com',
      claimToken: 'claim_grace',
    });

    expect(byId(db._state.cfps, 'cfp_ada')).toMatchObject({
      firstName: REDACTED_NAME,
      lastName: REDACTED_NAME,
      email: adaErased,
      bio: '[redacted]',
      photoUrl: null,
      organization: null,
      jobTitle: null,
      linkedinUrl: null,
      xHandle: null,
      youtubeUrl: null,
      websiteUrl: null,
      speakerNotes: null,
      travelDetails: null,
      avNeeds: null,
      shirtSize: null,
      eventId: 'evt_1',
      clerkUserId: 'user_ada',
    });
    expect(byId(db._state.cfps, 'cfp_clerk')).toMatchObject({
      firstName: REDACTED_NAME,
      lastName: REDACTED_NAME,
      email: speakerErased,
      bio: '[redacted]',
      photoUrl: null,
      organization: null,
      jobTitle: null,
      clerkUserId: 'user_ada',
    });
    expect(byId(db._state.cfps, 'cfp_done')).toMatchObject({
      email: adaErased,
      bio: '[redacted]',
      photoUrl: null,
    });
    expect(byId(db._state.cfps, 'cfp_grace')).toMatchObject({
      firstName: 'Grace',
      email: 'grace@example.com',
      bio: 'navy',
      clerkUserId: 'user_grace',
    });

    expect(byId(db._state.comms, 'comm_subject')).toMatchObject({
      recipientName: REDACTED_NAME,
      recipientEmail: adaErased,
      body: '[redacted]',
      subject: '[redacted]',
    });
    expect(byId(db._state.comms, 'comm_null_subject')).toMatchObject({
      recipientName: REDACTED_NAME,
      recipientEmail: adaErased,
      body: '[redacted]',
      subject: null,
    });
    expect(byId(db._state.comms, 'comm_blank_subject')).toMatchObject({
      recipientName: REDACTED_NAME,
      recipientEmail: adaErased,
      body: '[redacted]',
      subject: '',
    });
    expect(byId(db._state.comms, 'comm_done')).toMatchObject({
      recipientEmail: adaErased,
      body: '[redacted]',
      subject: '[redacted]',
    });
    expect(byId(db._state.comms, 'comm_grace')).toMatchObject({
      recipientName: 'Grace',
      recipientEmail: 'grace@example.com',
      body: 'other',
      subject: 'Hi',
    });

    expect(adaAlias).not.toBe(secondAlias);
    expect(adaAlias).not.toBe(adaErased);
    expect(byId(db._state.volunteerProfiles, 'vp_ada')).toMatchObject({
      name: REDACTED_NAME,
      email: adaAlias,
      emailNormalized: adaAlias,
      phone: null,
      interests: [],
      availability: '',
      skills: '',
      otherHelp: '',
      internalNotes: '',
      status: 'WITHDRAWN',
      statusUpdatedAt: null,
      statusUpdatedById: null,
      eventId: 'evt_1',
    });
    expect(byId(db._state.volunteerProfiles, 'vp_second')).toMatchObject({
      email: secondAlias,
      emailNormalized: secondAlias,
      name: REDACTED_NAME,
      status: 'WITHDRAWN',
    });
    expect(byId(db._state.volunteerProfiles, 'vp_done')).toMatchObject({
      email: doneAlias,
      name: REDACTED_NAME,
      status: 'WITHDRAWN',
    });
    expect(byId(db._state.volunteerProfiles, 'vp_grace')).toMatchObject({
      email: 'grace@example.com',
      name: 'Grace Hopper',
      status: 'APPROVED',
    });

    expect(byId(db._state.volunteerGrants, 'grant_ada')).toMatchObject({
      labelSnapshot: REDACTED_VOLUNTEER_GRANT_TEXT,
      conditionsSnapshot: REDACTED_VOLUNTEER_GRANT_TEXT,
      status: 'FULFILLED',
      benefitKey: 'shirt',
    });
    expect(byId(db._state.volunteerGrants, 'grant_second')).toMatchObject({
      labelSnapshot: REDACTED_VOLUNTEER_GRANT_TEXT,
      conditionsSnapshot: REDACTED_VOLUNTEER_GRANT_TEXT,
    });
    expect(byId(db._state.volunteerGrants, 'grant_on_done')).toMatchObject({
      labelSnapshot: REDACTED_VOLUNTEER_GRANT_TEXT,
      conditionsSnapshot: REDACTED_VOLUNTEER_GRANT_TEXT,
      status: 'OFFERED',
    });
    expect(byId(db._state.volunteerGrants, 'grant_redacted')).toMatchObject({
      labelSnapshot: REDACTED_VOLUNTEER_GRANT_TEXT,
      conditionsSnapshot: REDACTED_VOLUNTEER_GRANT_TEXT,
      status: 'PENDING',
    });
    expect(byId(db._state.volunteerGrants, 'grant_grace')).toMatchObject({
      labelSnapshot: 'Grace shirt',
      conditionsSnapshot: 'For Grace',
      profileId: 'vp_grace',
    });

    const persisted = cloneSubjectRows(db);
    const second = await eraseDataSubject(db, ERASE_INPUT);
    expect(second).toMatchObject({
      status: 'COMPLETED',
      reason: 'COPIED_IDENTITY_ROWS_RETAINED',
      alreadyErased: true,
      registrationsUpdated: 0,
      scholarshipApplicationsUpdated: 0,
      virtualRegistrationsUpdated: 0,
      ticketOrdersUpdated: 0,
      groupSeatsUpdated: 0,
      cfpSubmissionsUpdated: 0,
      speakerCommsUpdated: 0,
      volunteerProfilesUpdated: 0,
      volunteerBenefitGrantsUpdated: 0,
      anonymizedEmail: adaErased,
    });
    expect(subjectDataWriteCalls(db)).toBe(0);
    expect(db._lastTx?.dataSubjectRequest.update.mock.calls).toHaveLength(1);
    expect(db._lastTx?.auditLog.create.mock.calls).toHaveLength(1);
    expect(cloneSubjectRows(db)).toEqual(persisted);
    expect(db._state.requests[1]?.notes).toBe('Erasure completed (already anonymized; idempotent no-op). COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned parent were left unchanged and excluded from export. A parent link alone does not prove that these records belong to the subject.');
  });

  it('writes each pending row once by its verified ID', async () => {
    const { db } = mixedDb();
    await eraseDataSubject(db, ERASE_INPUT);
    const groups = (model: string) => {
      const calls = db._lastTx?.[model]?.updateMany?.mock.calls ?? [];
      return calls
        .map((call) => {
          const ids = [(call[0] as { where: { id: string } }).where.id];
          if (!Array.isArray(ids)) {
            throw new Error(`${model} updateMany where.id.in missing`);
          }
          return [...ids].sort();
        })
        .sort((left, right) => left.join().localeCompare(right.join()));
    };
    const dataFor = (model: string, id: string) => {
      const call = (db._lastTx?.[model]?.updateMany?.mock.calls ?? []).find((item) => {
        const ids = [(item[0] as { where: { id: string } }).where.id];
        return ids.includes(id);
      });
      expect(call, `${model} group for ${id}`).toBeTruthy();
      return (call![0] as { data: Record<string, unknown> }).data;
    };

    expect(groups('registration')).toEqual([
      ['reg_ada'], ['reg_case'], ['reg_done'],
      ['reg_work'],
    ]);
    expect(dataFor('registration', 'reg_work').email).toBe(
      anonymizeEmail('ada@example.com')
    );
    expect(dataFor('registration', 'reg_ada').email).toBe(
      anonymizeEmail('ada@example.com')
    );
    const answerCalls = db._lastTx?.registrationAnswer.updateMany.mock.calls ?? [];
    expect(answerCalls.map(call => (call[0] as { where: { id: string } }).where.id).sort()).toEqual(['ans_ada', 'ans_case', 'ans_done', 'ans_work']);

    expect(groups('scholarshipApplication')).toEqual([['sch_ada'], ['sch_done'], ['sch_mixed']]);
    expect(dataFor('scholarshipApplication', 'sch_mixed').email).toBe(
      anonymizeEmail('ada@example.com')
    );
    expect(groups('virtualRegistration')).toEqual([['virt_ada'], ['virt_done']]);
    expect(groups('ticketOrder')).toEqual([
      ['ord_blank_company'],
      ['ord_company'], ['ord_done'],
      ['ord_null_company'],
      ['ord_split'],
    ]);
    expect(dataFor('ticketOrder', 'ord_blank_company')).not.toHaveProperty('billingCompany');
    expect(db._state.orders.find(row => row.id === 'ord_blank_company')?.billingCompany).toBe('');
    expect(dataFor('ticketOrder', 'ord_null_company')).not.toHaveProperty('billingCompany');
    expect(db._state.orders.find(row => row.id === 'ord_null_company')?.billingCompany).toBeNull();
    expect(groups('groupSeat')).toEqual([['seat_ada']]);
    expect(groups('cfpSubmission')).toEqual([['cfp_ada'], ['cfp_clerk'], ['cfp_done']]);
    expect(groups('speakerComm')).toEqual([
      ['comm_blank_subject'], ['comm_done'],
      ['comm_null_subject'],
      ['comm_subject'],
    ]);
    expect(dataFor('speakerComm', 'comm_subject').subject).toBe('[redacted]');
    expect(dataFor('speakerComm', 'comm_null_subject')).not.toHaveProperty('subject');
    expect(db._state.comms.find(row => row.id === 'comm_null_subject')?.subject).toBeNull();
    expect(dataFor('speakerComm', 'comm_blank_subject')).not.toHaveProperty('subject');
    expect(db._state.comms.find(row => row.id === 'comm_blank_subject')?.subject).toBe('');
    expect(groups('volunteerBenefitGrant')).toEqual([
      ['grant_ada'], ['grant_on_done'], ['grant_second'],
    ]);

    const profileCalls = db._lastTx?.volunteerProfile.updateMany.mock.calls ?? [];
    expect(profileCalls.map((call) => (call[0] as { where: { id: string } }).where.id).sort()).toEqual([
      'vp_ada',
      'vp_second',
    ]);
    expect(db._lastTx?.volunteerProfile.update.mock.calls).toHaveLength(0);

    const banned = ['reg_grace', 'sch_grace', 'virt_grace', 'ord_grace', 'seat_grace', 'cfp_grace', 'comm_grace', 'grant_grace', 'seat_guest'];
    const allIds = [
      'registration',
      'scholarshipApplication',
      'virtualRegistration',
      'ticketOrder',
      'groupSeat',
      'cfpSubmission',
      'speakerComm',
      'volunteerBenefitGrant',
    ].flatMap((model) => groups(model).flat());
    for (const id of banned) {
      expect(allIds, id).not.toContain(id);
    }
  });

  it('writes each pending ID once for 1 row and for 500 rows within the pass budget', async () => {
    const expectedWrites = {
      'registration.updateMany': 1,
      'registrationAnswer.updateMany': 1,
      'scholarshipApplication.updateMany': 1,
      'virtualRegistration.updateMany': 1,
      'ticketOrder.updateMany': 1,
      'groupSeat.updateMany': 1,
      'cfpSubmission.updateMany': 1,
      'speakerComm.updateMany': 1,
      'dataSubjectRequest.update': 1,
      'auditLog.create': 1,
    };

    async function eraseScale(count: number) {
      const registrations = [];
      const scholarships = [];
      const virtuals = [];
      const orders = [];
      const seats = [];
      const cfps = [];
      const comms = [];
      for (let index = 0; index < count; index += 1) {
        const id = String(index);
        registrations.push(
          makeReg({
            id: `reg_${id}`,
            email: 'ada@example.com',
            clerkUserId: 'user_ada',
            answers: [
              {
                id: `ans_${id}`,
                registrationId: `reg_${id}`,
                questionId: 'q_1',
                value: `secret-${id}`,
              },
            ],
          })
        );
        scholarships.push(
          makeScholarship({ id: `sch_${id}`, email: 'ada@example.com' })
        );
        virtuals.push({
          id: `virt_${id}`,
          email: 'ada@example.com',
          firstName: 'Ada',
          lastName: 'Lovelace',
          organization: 'Org',
          registrationId: `reg_${id}`,
        });
        orders.push({
          id: `ord_${id}`,
          purchaserEmail: 'ada@example.com',
          purchaserFirstName: 'Ada',
          purchaserLastName: 'Lovelace',
          billingEmail: 'ada@example.com',
          billingContactName: 'Ada',
          billingCompany: 'Co',
          billingAddress: '1 Street',
          taxId: 'TAX',
          amountCents: 10,
        });
        seats.push({
          id: `seat_${id}`,
          registrationId: `reg_${id}`,
          inviteEmail: 'ada@example.com',
          claimToken: `claim_${id}`,
        });
        cfps.push({
          id: `cfp_${id}`,
          email: 'ada@example.com',
          firstName: 'Ada',
          lastName: 'Lovelace',
          clerkUserId: 'user_ada',
          bio: 'bio',
        });
        comms.push({
          id: `comm_${id}`,
          recipientEmail: 'ada@example.com',
          recipientName: 'Ada',
          body: 'body',
          subject: 'Hello',
        });
      }
      registrations.push(
        makeReg({
          id: 'reg_grace',
          email: 'grace@example.com',
          firstName: 'Grace',
          lastName: 'Hopper',
          clerkUserId: 'user_grace',
          phone: '+15559999',
          answers: [
            {
              id: 'ans_grace',
              registrationId: 'reg_grace',
              questionId: 'q_1',
              value: 'grace-secret',
            },
          ],
        })
      );
      scholarships.push(
        makeScholarship({
          id: 'sch_grace',
          email: 'grace@example.com',
          firstName: 'Grace',
        })
      );
      virtuals.push({
        id: 'virt_grace',
        email: 'grace@example.com',
        firstName: 'Grace',
        lastName: 'Hopper',
        organization: 'Navy',
        registrationId: 'reg_grace',
      });
      orders.push({
        id: 'ord_grace',
        purchaserEmail: 'grace@example.com',
        purchaserFirstName: 'Grace',
        purchaserLastName: 'Hopper',
        billingEmail: 'grace@example.com',
        billingContactName: 'Grace',
        billingCompany: 'Navy',
        billingAddress: '5 Street',
        taxId: 'TAX-G',
        amountCents: 500,
      });
      seats.push({
        id: 'seat_grace',
        registrationId: 'reg_grace',
        inviteEmail: 'grace@example.com',
        claimToken: 'claim_grace',
      });
      cfps.push({
        id: 'cfp_grace',
        email: 'grace@example.com',
        firstName: 'Grace',
        lastName: 'Hopper',
        clerkUserId: 'user_grace',
        bio: 'navy',
      });
      comms.push({
        id: 'comm_grace',
        recipientEmail: 'grace@example.com',
        recipientName: 'Grace',
        body: 'other',
        subject: 'Hi',
      });

      const db = createMockDb({
        registrations,
        scholarships,
        virtuals,
        orders,
        seats,
        cfps,
        comms,
      });
      const result = await eraseDataSubject(db, ERASE_INPUT);
      return { db, result };
    }

    const small = await eraseScale(1);
    const large = await eraseScale(500);
    const histogram = (db: ReturnType<typeof createMockDb>) => {
      const tx = db._lastTx;
      const counts: Record<string, number> = {};
      if (!tx) return counts;
      for (const model of [
        ...SUBJECT_WRITE_MODELS,
        'dataSubjectRequest',
        'auditLog',
      ]) {
        for (const method of ['update', 'updateMany', 'create'] as const) {
          const calls = tx[model]?.[method]?.mock.calls.length ?? 0;
          if (calls > 0) counts[`${model}.${method}`] = calls;
        }
      }
      return counts;
    };

    expect(histogram(small.db)).toEqual(expectedWrites);
    expect(histogram(large.db)).toEqual(Object.fromEntries(Object.entries(expectedWrites).map(([name, count]) => [name, name.endsWith("updateMany") ? 500 : count])));

    for (const { db, result } of [small, large]) {
      const regIds = db._state.registrations
        .map((row) => String(row.id))
        .filter((id) => id !== 'reg_grace')
        .sort();
      expect(result.registrationsUpdated).toBe(regIds.length);
      expect(result.scholarshipApplicationsUpdated).toBe(regIds.length);
      expect(result.virtualRegistrationsUpdated).toBe(regIds.length);
      expect(result.ticketOrdersUpdated).toBe(regIds.length);
      expect(result.groupSeatsUpdated).toBe(regIds.length);
      expect(result.cfpSubmissionsUpdated).toBe(regIds.length);
      expect(result.speakerCommsUpdated).toBe(regIds.length);
      expect(result.volunteerProfilesUpdated).toBe(0);
      expect(result.volunteerBenefitGrantsUpdated).toBe(0);

      const regCall = db._lastTx?.registration.updateMany.mock.calls ?? [];
      expect(regCall.map(call => (call[0] as { where: { id: string } }).where.id).sort()).toEqual(regIds);
      const answerCall = db._lastTx?.registrationAnswer.updateMany.mock.calls ?? [];
      expect(answerCall).toHaveLength(regIds.length);
      expect(new Set(answerCall.map(call => (call[0] as { where: { id: string } }).where.id)).size).toBe(regIds.length);

      for (const [model, prefix] of [
        ['scholarshipApplication', 'sch'],
        ['virtualRegistration', 'virt'],
        ['ticketOrder', 'ord'],
        ['groupSeat', 'seat'],
        ['cfpSubmission', 'cfp'],
        ['speakerComm', 'comm'],
      ] as const) {
        const calls = db._lastTx?.[model]?.updateMany?.mock.calls ?? [];
        expect(calls, model).toHaveLength(regIds.length);
        const ids = calls.map(call => (call[0] as { where: { id: string } }).where.id).sort();
        expect(ids.some((id) => id.endsWith('_grace'))).toBe(false);
        expect(ids).toHaveLength(regIds.length);
        expect(ids.every((id) => id.startsWith(`${prefix}_`))).toBe(true);
      }

      const adaErased = anonymizeEmail('ada@example.com');
      for (const row of db._state.registrations) {
        if (row.id === 'reg_grace') {
          expect(row.email).toBe('grace@example.com');
          expect(row.firstName).toBe('Grace');
          expect(
            (row.answers as Array<{ value: unknown }>).map((answer) => answer.value)
          ).toEqual(['grace-secret']);
        } else {
          expect(row.email).toBe(adaErased);
          expect(row.firstName).toBe(REDACTED_NAME);
          expect(
            (row.answers as Array<{ value: unknown }>).map((answer) => answer.value)
          ).toEqual(['[redacted]']);
        }
      }
      expect(
        db._state.scholarships.find((row) => row.id === 'sch_grace')?.firstName
      ).toBe('Grace');
      expect(
        db._state.orders.find((row) => row.id === 'ord_grace')?.purchaserEmail
      ).toBe('grace@example.com');
      expect(
        db._state.seats.find((row) => row.id === 'seat_grace')?.inviteEmail
      ).toBe('grace@example.com');
      expect(db._state.cfps.find((row) => row.id === 'cfp_grace')?.bio).toBe('navy');
      expect(db._state.comms.find((row) => row.id === 'comm_grace')?.body).toBe(
        'other'
      );
      expect(
        db._state.virtuals.find((row) => row.id === 'virt_grace')?.organization
      ).toBe('Navy');
    }
  });

  it('writes each volunteer and registration once while preserving distinct profile aliases', async () => {
    const db = createMockDb({
      registrations: [
        makeReg({ id: 'reg_a', answers: [] }),
        makeReg({ id: 'reg_b', answers: [] }),
        makeReg({ id: 'reg_c', answers: [] }),
      ],
      volunteerProfiles: [
        makeVolunteerProfile({ id: 'vp_a' }),
        makeVolunteerProfile({ id: 'vp_b' }),
        makeVolunteerProfile({ id: 'vp_c' }),
      ],
    });
    const result = await eraseDataSubject(db, ERASE_INPUT);
    expect(result.registrationsUpdated).toBe(3);
    expect(result.volunteerProfilesUpdated).toBe(3);
    expect(db._lastTx?.registration.update.mock.calls).toHaveLength(0);
    expect(db._lastTx?.registration.updateMany.mock.calls).toHaveLength(3);
    expect(db._lastTx?.volunteerProfile.updateMany.mock.calls).toHaveLength(3);
    expect(db._lastTx?.volunteerProfile.update.mock.calls).toHaveLength(0);
    const aliases = ['vp_a', 'vp_b', 'vp_c'].map(
      (id) => db._state.volunteerProfiles.find((row) => row.id === id)?.email
    );
    expect(new Set(aliases).size).toBe(3);
  });

  it('rejects inflated or missing updateMany counts and rolls back actual writes', async () => {
    const counted = createMockDb({
      registrations: [
        makeReg({ id: 'reg_a', answers: [] }),
        makeReg({ id: 'reg_b', answers: [] }),
      ],
    });
    const countedInner = vi.mocked(counted.$transaction).getMockImplementation()!;
    vi.mocked(counted.$transaction).mockImplementation(async (fn, options) =>
      countedInner(async (tx) => {
        const client = tx as unknown as {
          registration: {
            updateMany: (args: {
              where: { id: { in: string[] } };
              data: Record<string, unknown>;
            }) => Promise<{ count: number }>;
          };
        };
        const real = client.registration.updateMany.bind(client.registration);
        client.registration.updateMany = async (args) => {
          const written = await real(args);
          return { count: written.count + 11 };
        };
        return fn(tx);
      }, options)
    );
    await expect(eraseDataSubject(counted, ERASE_INPUT)).rejects.toThrow(/^ERASURE_FAILED$/);
    expect(counted._state.registrations.every((row) => row.email === 'ada@example.com')).toBe(true);
    expect(counted._state.requests[0]?.status).toBe('FAILED');

    const missing = createMockDb({ registrations: [makeReg()] });
    const missingInner = vi.mocked(missing.$transaction).getMockImplementation()!;
    vi.mocked(missing.$transaction).mockImplementation(async (fn, options) =>
      missingInner(async (tx) => {
        const client = tx as unknown as {
          registration: {
            updateMany: (args: unknown) => Promise<{ count?: number }>;
          };
        };
        client.registration.updateMany = async () => ({});
        return fn(tx);
      }, options)
    );
    await expect(eraseDataSubject(missing, ERASE_INPUT)).rejects.toThrow(
      /ERASURE_FAILED/
    );
    expect(missing._state.registrations[0]?.email).toBe('ada@example.com');
    expect(missing._state.registrations[0]?.firstName).toBe('Ada');
    expect(missing._state.requests[0]?.status).toBe('FAILED');
    expect(missing._state.audits).toHaveLength(0);
  });
});

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === '\n') break;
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
      const comma = line.indexOf(',', i), newline = line.indexOf('\n', i);
      if (newline !== -1 && (comma === -1 || newline < comma)) {
        fields.push(line.slice(i, newline));
        break;
      }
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
  const boundary = csv.indexOf('\n');
  const headerLine = csv.slice(0, boundary), dataLine = csv.slice(boundary + 1);
  const headers = parseCsvLine(headerLine ?? '');
  const values = parseCsvLine(dataLine ?? '');
  const row: Record<string, string> = {};
  for (let i = 0; i < headers.length; i += 1) {
    row[headers[i]!] = values[i] ?? '';
  }
  return row;
}

async function exportCsvFor(overrides: Record<string, unknown> = {}) {
  const row = makeReg(overrides);
  return registrationsToCsv([{ ...row, createdAt: row.createdAt.toISOString() }]);
}

describe('DSAR CSV formula injection', () => {
  it.each(['=', '+', '-', '@', '\t', '\r', '＝', '＋', '－', '＠', ' =', ' \t=', ' \r＋', '   ＝', '\n', '\n=', ' \n=', ' \n＋', ' +', ' -', ' @'])('neutralizes CSV prefix %j while preserving subject JSON exactly', async prefix => {
    const payload = `${prefix}subject,"text"`;
    const db = createMockDb({ registrations: [makeReg({ firstName: payload }), makeOtherReg()] });
    const result = await exportDataSubject(db, { subjectEmail: 'ada@example.com', requestedByClerkId: 'admin_1' });
    expect(parseExportCsvRow(result.csv).firstName).toBe(`'${payload}`);
    expect(JSON.parse(result.json).models.Registration[0].firstName).toBe(payload);
    expect(result.json).toContain(`"firstName": ${JSON.stringify(payload)}`);
    expect(JSON.parse(result.json).registrations[0].firstName).toBe(payload);
    expect(db._state.registrations[0].firstName).toBe(payload);
    expect(result.json).not.toContain('grace@example.com');
    expect(result.csv).not.toContain('grace@example.com');
  });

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
        'reg_subject,,,Ada,Lovelace,ada@example.com,555-1212,Analytical Engines,Mathematician,CONFIRMED,,2026-01-01T00:00:00.000Z',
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
    expect(row.eventName).toBe('');
  });
});

it.each([{ status: 'FAILED' }, { activeErasureKey: 'changed-claim' }])('rejects completion when its claim changes after the barrier: %s', async changed => {
  const db = createMockDb({ registrations: [makeReg()] });
  const before = structuredClone(db._state.registrations);
  db._throwNext('dataSubjectRequest.update', undefined, tables => Object.assign(tables.requests[0], changed));
  await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toEqual(new Error('ERASURE_FAILED'));
  expect(db._state.registrations).toEqual(before);
  expect(db._state.requests[0]).toMatchObject({ status: 'FAILED', notes: 'ERASURE_FAILED' });
  expect(db._state.audits).toEqual([]);
});
it('uses admitted registration lookup results under another verified mailbox', async () => {
  const db = createMockDb({ registrations: [makeReg({ email: 'other-mailbox@example.com' }), makeOtherReg()] });
  const neighbour = structuredClone(db._state.registrations[1]);
  const result = await eraseDataSubject(db, ERASE_INPUT);
  expect(result.registrationsUpdated).toBe(1);
  expect(db._state.registrations[0]).toMatchObject({ email: anonymizeEmail(ERASE_INPUT.subjectEmail), firstName: REDACTED_NAME, clerkUserId: 'user_subject' });
  expect(db._state.registrations[1]).toEqual(neighbour);
  expect(db._state.requests[0]).toMatchObject({ status: 'COMPLETED', activeErasureKey: null });
  assertTxOnlyWrites(db, [['registration', 'updateMany'], ['dataSubjectRequest', 'update']]);
});
