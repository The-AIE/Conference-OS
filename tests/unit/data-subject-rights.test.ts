/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createHash, createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setIdentityProviderForTests } from '@/lib/identity/provider';
import type { IdentityProvider } from '@/lib/identity/types';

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

import { COVERAGE_MODELS } from '../../src/lib/data-subject-rights/coverage-models';
import * as coverage from '../../src/lib/data-subject-rights/coverage';
import {
  legacyAnonymizeEmail,
  subjectLedgerKey,
} from '../../src/lib/data-subject-rights/alias';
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
import { Prisma } from '@prisma/client';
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

function piiSnapshot(reg: {
  firstName: unknown;
  lastName: unknown;
  email: unknown;
  phone: unknown;
  organization: unknown;
  jobTitle: unknown;
  xHandle: unknown;
  linkedinUrl: unknown;
  avatarUrl: unknown;
  emailVerifyTokenHash: unknown;
  phoneVerifyCodeHash: unknown;
  transferTokenHash?: unknown;
}) {
  return {
    firstName: String(reg.firstName),
    lastName: String(reg.lastName),
    email: String(reg.email),
    phone: (reg.phone as string | null) ?? null,
    organization: reg.organization as string | null,
    jobTitle: reg.jobTitle as string | null,
    xHandle: reg.xHandle as string | null,
    linkedinUrl: reg.linkedinUrl as string | null,
    avatarUrl: reg.avatarUrl as string | null,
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

afterEach(() => {
  setIdentityProviderForTests(null);
});

function verifiedClerkProvider(idsFor: (email: string) => readonly string[]): IdentityProvider {
  return {
    name: 'dsar-unit',
    isConfigured: () => true,
    resolveActor: async () => ({ status: 'unauthenticated' }),
    getSubject: async () => null,
    getActor: async () => null,
    findUserIdsWithVerifiedEmail: async (email) => [...idsFor(email)],
  };
}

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
 * PROCESSING / requestedAt predicate.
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

function ledgerRowsFor(
  rows: Array<Record<string, unknown>>,
  where: { OR?: Array<{ subjectEmail?: unknown }>; id?: { in?: unknown } } | undefined,
): Array<Record<string, unknown>> {
  const idIn = where?.id?.in;
  if (Array.isArray(idIn)) {
    const allowed = new Set(idIn.map((id) => String(id)));
    return rows.filter((row) => allowed.has(String(row.id)));
  }
  const or = where?.OR;
  if (!Array.isArray(or) || or.length === 0) {
    throw new Error('dataSubjectRequest.findMany: unrecognized where');
  }
  return rows.filter((row) =>
    or.some((clause) => {
      const spec = clause.subjectEmail;
      const stored = String(row.subjectEmail);
      if (typeof spec === 'string') return spec === stored;
      if (
        spec &&
        typeof spec === 'object' &&
        (spec as { mode?: unknown }).mode === 'insensitive' &&
        typeof (spec as { equals?: unknown }).equals === 'string'
      ) {
        return stored.trim().toLowerCase() === (spec as { equals: string }).equals.trim().toLowerCase();
      }
      throw new Error('dataSubjectRequest.findMany: unrecognized where');
    }),
  );
}

function pageCoverageRows(
  rows: Array<Record<string, unknown>>,
  args: {
    where?: unknown;
    take?: number;
    cursor?: { id?: string };
    skip?: number;
    orderBy?: unknown;
  },
  model: string,
): Array<Record<string, unknown>> {
  if (args.orderBy && JSON.stringify(args.orderBy) !== JSON.stringify({ id: 'asc' })) {
    throw new Error(`${model}: unrecognized orderBy`);
  }
  const fieldMatches = (value: unknown, field: unknown): boolean => {
    if (typeof field === 'string' || typeof field === 'boolean') return value === field;
    if (!field || typeof field !== 'object') throw new Error(`${model}: unrecognized where`);
    const spec = field as { equals?: unknown; in?: unknown; has?: unknown; startsWith?: string };
    const ops = (['equals', 'in', 'has', 'startsWith'] as const).filter((op) => op in spec);
    if (ops.length !== 1) throw new Error(`${model}: unrecognized where`);
    if (ops[0] === 'startsWith') return typeof value === 'string' && value.toLowerCase().startsWith(String(spec.startsWith).toLowerCase());
    if (ops[0] === 'equals') {
      return (
        typeof value === 'string' &&
        typeof spec.equals === 'string' &&
        value.toLowerCase() === spec.equals.toLowerCase()
      );
    }
    if (ops[0] === 'in') {
      return typeof value === 'string' && Array.isArray(spec.in) && spec.in.map(String).includes(value);
    }
    return Array.isArray(value) && value.some((item) => item === spec.has);
  };
  const whereMatches = (row: Record<string, unknown>, where: unknown): boolean => {
    if (!where || typeof where !== 'object') throw new Error(`${model}: unrecognized where`);
    const record = where as Record<string, unknown>;
    if (Array.isArray(record.AND)) return record.AND.every((clause) => whereMatches(row, clause));
    if (Array.isArray(record.OR)) return record.OR.some((clause) => whereMatches(row, clause));
    return Object.entries(record).every(([key, field]) => fieldMatches(row[key], field));
  };
  let matched: Array<Record<string, unknown>>;
  if (args.where === undefined) {
    matched = [...rows];
  } else {
    matched = rows.filter((row) => whereMatches(row, args.where));
  }
  matched.sort((left, right) => String(left.id).localeCompare(String(right.id)));
  if (args.cursor) {
    if (args.skip !== 1 || typeof args.cursor.id !== 'string') {
      throw new Error(`${model}: unrecognized cursor`);
    }
    const index = matched.findIndex((row) => row.id === args.cursor?.id);
    if (index < 0) throw new Error(`${model}: cursor not found`);
    matched = matched.slice(index + 1);
  }
  const take = args.take ?? matched.length;
  if (!Number.isFinite(take) || take <= 0) throw new Error(`${model}: unrecognized take`);
  return matched.slice(0, take);
}

function idsInWhere(where: unknown): string[] | null {
  if (!where || typeof where !== 'object') return null;
  const keys = Object.keys(where as object);
  if (keys.length !== 1 || keys[0] !== 'id') return null;
  const id = (where as { id?: unknown }).id;
  if (!id || typeof id !== 'object' || !Array.isArray((id as { in?: unknown }).in)) return null;
  return ((id as { in: unknown[] }).in).map((value) => String(value));
}

function matchIdIn<T extends { id?: unknown }>(rows: T[], where: unknown): T[] | null {
  const clauses = (where as { OR?: unknown[] } | undefined)?.OR;
  if (Array.isArray(clauses) && clauses.every((clause) => idsInWhere(clause) !== null)) {
    const allowed = new Set(clauses.flatMap((clause) => idsInWhere(clause) ?? []));
    return rows.filter((row) => allowed.has(String(row.id)));
  }
  const ids = idsInWhere(where);
  if (!ids) return null;
  const set = new Set(ids);
  return rows.filter((row) => typeof row.id === 'string' && set.has(row.id));
}

/** Apply `{ AND: [...] }` by intersecting each clause. Null when `where` is not AND. */
function intersectAnd<T extends { id?: unknown }>(
  rows: T[],
  where: unknown,
  filter: (rows: T[], clause: unknown) => T[],
): T[] | null {
  if (!where || typeof where !== 'object' || !Array.isArray((where as { AND?: unknown }).AND)) {
    return null;
  }
  let matched = rows;
  for (const clause of (where as { AND: unknown[] }).AND) {
    const ids = new Set(filter(matched, clause).map((row) => String(row.id)));
    matched = matched.filter((row) => ids.has(String(row.id)));
  }
  return matched;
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
  coverage?: Record<string, Array<Record<string, unknown>>>;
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
  const audits: Array<Record<string, unknown>> = (seed.coverage?.auditLog ?? []).map((row) => ({ ...row }));
  const coverageTables = new Map<string, Array<Record<string, unknown>>>();
  for (const spec of COVERAGE_MODELS) {
    coverageTables.set(
      spec.delegate,
      (seed.coverage?.[spec.delegate] ?? []).map((row) => ({ ...row })),
    );
  }
  coverageTables.set('auditLog', audits);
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
  };
  let throwNext: { key: string; error: Error; observe?: (t: TableBag) => void } | null = null;
  const updateById = (rows: Row[], id: string, data: Row) => {
    const idx = rows.findIndex((r) => r.id === id);
    if (idx < 0) throw new Error('not found');
    rows[idx] = { ...rows[idx], ...data };
    return rows[idx];
  };
  const filterSeats = (rows: Row[], where: unknown): Row[] => {
    const anded = intersectAnd(rows, where, filterSeats);
    if (anded) return anded;
    const byId = matchIdIn(rows, where);
    if (byId) return byId;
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
  const filterVolunteerProfiles = (rows: Row[], where: unknown): Row[] => {
    const anded = intersectAnd(rows, where, filterVolunteerProfiles);
    if (anded) return anded;
    const byId = matchIdIn(rows, where);
    if (byId) return byId;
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
  const filterVirtualRows = (rows: Row[], where: unknown): Row[] => {
    const anded = intersectAnd(rows, where, filterVirtualRows);
    if (anded) return anded;
    const byId = matchIdIn(rows, where);
    if (byId) return byId;
    return filterOrRows(rows, where, 'virtualRegistration.findMany', (row, clause) => {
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
  };
  const filterCfpRows = (rows: Row[], where: unknown): Row[] => {
    const anded = intersectAnd(rows, where, filterCfpRows);
    if (anded) return anded;
    const byId = matchIdIn(rows, where);
    if (byId) return byId;
    return filterOrRows(rows, where, 'cfpSubmission.findMany', (row, clause) => {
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
  };
  const filterSpeakerRows = (rows: Row[], where: unknown): Row[] => {
    const anded = intersectAnd(rows, where, filterSpeakerRows);
    if (anded) return anded;
    const byId = matchIdIn(rows, where);
    if (byId) return byId;
    return filterOrRows(rows, where, 'speakerComm.findMany', (row, clause) => {
      if (Object.keys(clause)[0] !== 'recipientEmail') {
        return rejectUnreadWhere('speakerComm.findMany', 'where');
      }
      const email = equalsValue(clause, 'recipientEmail');
      if (email === undefined) {
        return rejectUnreadWhere('speakerComm.findMany', 'where');
      }
      return emailEquals(row.recipientEmail, email);
    });
  };
  const idsFromUpdateManyWhere = (where: unknown, model: string): string[] => {
    if (!where || typeof where !== 'object') {
      return rejectUnreadWhere(model, 'where');
    }
    const id = (where as { id?: unknown }).id;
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
  const answerWhereIds = (
    where: unknown,
  ): { registrationIds: Set<string> | null; answerIds: Set<string> | null } => {
    if (!where || typeof where !== 'object') {
      return rejectUnreadWhere('registrationAnswer.updateMany', 'where');
    }
    const record = where as { registrationId?: unknown; id?: unknown };
    const idField = record.id;
    if (idField && typeof idField === 'object' && Array.isArray((idField as { in?: unknown }).in)) {
      return {
        registrationIds: null,
        answerIds: new Set(((idField as { in: unknown[] }).in).map((value) => String(value))),
      };
    }
    const field = record.registrationId;
    if (typeof field === 'string') {
      return { registrationIds: new Set([field]), answerIds: null };
    }
    if (field && typeof field === 'object' && Array.isArray((field as { in?: unknown }).in)) {
      return {
        registrationIds: new Set(((field as { in: unknown[] }).in).map((value) => String(value))),
        answerIds: null,
      };
    }
    return rejectUnreadWhere('registrationAnswer.updateMany', 'where');
  };
  const applyAnswerRedaction = (
    regs: typeof registrations,
    where: unknown,
    data: Row
  ) => {
    const spec = answerWhereIds(where);
    let count = 0;
    for (const reg of regs) {
      if (!Array.isArray(reg.answers)) continue;
      if (spec.answerIds) {
        reg.answers = reg.answers.map((answer) => {
          if (typeof answer.id === 'string' && spec.answerIds?.has(answer.id)) {
            count += 1;
            return { ...answer, ...data };
          }
          return answer;
        }) as typeof reg.answers;
        continue;
      }
      if (typeof reg.id === 'string' && spec.registrationIds?.has(reg.id)) {
        reg.answers = reg.answers.map((answer) => ({
          ...answer,
          ...data,
        })) as typeof reg.answers;
        count += reg.answers.length;
      }
    }
    return { count };
  };

  const TX_MODELS = [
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
    'dataSubjectRequest',
    'auditLog',
  ] as const;
  const emptyTxAgg = () => {
    const agg: Record<string, Record<string, { mock: { calls: unknown[][] } }>> = {};
    for (const model of TX_MODELS) {
      agg[model] = {
        update: { mock: { calls: [] } },
        updateMany: { mock: { calls: [] } },
        create: { mock: { calls: [] } },
      };
    }
    return agg;
  };
  let txAgg = emptyTxAgg();
  const recordTx = (key: string, args: unknown) => {
    const at = key.lastIndexOf('.');
    const model = at >= 0 ? key.slice(0, at) : key;
    const method = at >= 0 ? key.slice(at + 1) : 'update';
    if (!txAgg[model]) {
      txAgg[model] = {
        update: { mock: { calls: [] } },
        updateMany: { mock: { calls: [] } },
        create: { mock: { calls: [] } },
      };
    }
    if (!txAgg[model][method]) txAgg[model][method] = { mock: { calls: [] } };
    txAgg[model][method].mock.calls.push([args]);
  };

  const findRegistrationRows = (rows: typeof registrations, where?: Record<string, unknown>) => {
        const filterRegs = (rows: typeof registrations, clause: unknown) => {
          const byId = matchIdIn(rows, clause);
          if (byId) return byId;
          if (!clause || typeof clause !== 'object') return [];
          const record = clause as Record<string, unknown>;
          if (Array.isArray(record.OR)) {
            return rows.filter((row) =>
              (record.OR as Array<Record<string, unknown>>).some((part) => {
                const email = equalsValue(part, 'email');
                if (email !== undefined) return matchesEmailInsensitive(row.email as string, [email]);
                const phone = equalsValue(part, 'phone');
                if (phone !== undefined) return row.phone === phone;
                const clerks = inValues(part, 'clerkUserId');
                return (
                  clerks !== undefined &&
                  typeof row.clerkUserId === 'string' &&
                  clerks.includes(row.clerkUserId)
                );
              }),
            );
          }
          if (record.clerkUserId && typeof record.clerkUserId === 'object') {
            const ids = (record.clerkUserId as { in: string[] }).in ?? [];
            return rows.filter((row) => ids.includes(row.clerkUserId as string));
          }
          return [];
        };
        const anded = intersectAnd(rows, where, filterRegs);
        if (anded) return anded;
        if (!where) return rows;
        return filterRegs(rows, where);
  };

  const db = {
    registration: {
      findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> }) => {
        return findRegistrationRows(registrations, where);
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
      findMany: vi.fn(async ({ where }: { where: { registrationId: { in: string[] } } }) =>
        registrations.filter((row) => where.registrationId.in.includes(row.id)).flatMap((row) => row.answers.map((answer) => ({ ...answer })))
      ),
      updateMany: vi.fn(async ({ where, data }: { where: unknown; data: Row }) =>
        applyAnswerRedaction(registrations, where, data)
      ),
    },
    scholarshipApplication: {
      findMany: vi.fn(async ({ where }: { where?: unknown }) => {
        const filter = (rows: typeof scholarships, clause: unknown) => {
          const byId = matchIdIn(rows, clause);
          if (byId) return byId;
          const emails = extractEmailCandidates(clause);
          return rows.filter((row) => matchesEmailInsensitive(row.email as string, emails));
        };
        return intersectAnd(scholarships, where, filter) ?? filter(scholarships, where);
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
        const filter = (rows: typeof orders, clause: unknown) => {
          const byId = matchIdIn(rows, clause);
          if (byId) return byId;
          const emails = extractEmailCandidates(clause);
          return rows.filter(
            (row) =>
              matchesEmailInsensitive(row.purchaserEmail as string, emails) ||
              matchesEmailInsensitive(row.billingEmail as string, emails),
          );
        };
        return intersectAnd(orders, where, filter) ?? filter(orders, where);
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
      findMany: vi.fn(async ({ where }: { where?: unknown } = {}) => {
        const filter = (rows: typeof volunteerGrants, clause: unknown) => {
          const byId = matchIdIn(rows, clause);
          if (byId) return byId;
          return filterByProfileId(rows, clause);
        };
        return intersectAnd(volunteerGrants, where, filter) ?? filter(volunteerGrants, where);
      }),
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
      findMany: vi.fn(async ({ where }: { where?: { OR?: Array<{ subjectEmail?: unknown }> } }) =>
        ledgerRowsFor(requests, where),
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        requestSeq += 1;
        txAgg = emptyTxAgg();
        db._lastTx = txAgg;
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
    _beforeCommit: undefined as ((tables: TableBag, coverage: Map<string, Row[]>) => void) | undefined,
    _lastTx: txAgg as Record<string, unknown>,
    _lastClient: undefined as DataSubjectDb | undefined,
    _onTx: undefined as ((tx: DataSubjectDb) => void) | undefined,
    _throwNext(
      key: string,
      error: Error,
      observe?: (tables: TableBag) => void
    ) {
      throwNext = { key, error, observe };
    },
    $transaction: vi.fn(
      async (
        fn: (tx: unknown) => Promise<unknown>,
        _options?: { timeout?: number; maxWait?: number }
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
        };
        const touch = (key: string) => {
          if (throwNext?.key !== key) return;
          const hook = throwNext;
          throwNext = null;
          hook.observe?.(t);
          throw hook.error;
        };
        const wrapUpdate = (key: string, table: Row[]) =>
          vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
            touch(key);
            recordTx(key, { where, data });
            return updateById(table, where.id, data);
          });
        const wrapUpdateMany = (key: string, table: Row[]) =>
          vi.fn(async ({ where, data }: { where: unknown; data: Row }) => {
            touch(key);
            recordTx(key, { where, data });
            return applyUpdateMany(table, where, data, key);
          });
        const tx = {
          ...db,
          registration: {
            findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> }) => findRegistrationRows(t.registrations, where)),
            update: wrapUpdate('registration.update', t.registrations),
            updateMany: wrapUpdateMany(
              'registration.updateMany',
              t.registrations
            ),
          },
          registrationAnswer: {
            findMany: vi.fn(async ({ where }: { where: { registrationId: { in: string[] } } }) =>
              t.registrations.filter((row) => where.registrationId.in.includes(row.id)).flatMap((row) => row.answers.map((answer) => ({ ...answer })))
            ),
            updateMany: vi.fn(
              async ({ where, data }: { where: unknown; data: Row }) => {
                touch('registrationAnswer.updateMany');
                recordTx('registrationAnswer.updateMany', { where, data });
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
            findMany: vi.fn(async ({ where, include }: { where?: unknown; include?: { waiverAcceptances?: unknown } } = {}) =>
              filterVolunteerProfiles(t.volunteerProfiles, where).map((row) => include?.waiverAcceptances
                ? { ...row, waiverAcceptances: t.volunteerAcceptances.filter((acceptance) => acceptance.profileId === row.id) }
                : row)
            ),
            update: wrapUpdate('volunteerProfile.update', t.volunteerProfiles),
          },
          volunteerBenefitGrant: {
            findMany: vi.fn(async ({ where }: { where?: unknown } = {}) => {
              const filter = (rows: typeof t.volunteerGrants, clause: unknown) => {
                const byId = matchIdIn(rows, clause);
                if (byId) return byId;
                return filterByProfileId(rows, clause);
              };
              return intersectAnd(t.volunteerGrants, where, filter) ?? filter(t.volunteerGrants, where);
            }),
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
            findMany: vi.fn(async ({ where }: { where?: { OR?: Array<{ subjectEmail?: unknown }> } }) =>
              ledgerRowsFor(t.requests, where),
            ),
            create: db.dataSubjectRequest.create,
            update: wrapUpdate('dataSubjectRequest.update', t.requests),
          },
          auditLog: {
            create: vi.fn(async ({ data }: { data: Row }) => {
              touch('auditLog.create');
              recordTx('auditLog.create', { data });
              const row = { id: `audit_${t.audits.length + 1}`, ...data };
              t.audits.push(row);
              return row;
            }),
          },
        };
        const tCoverage = new Map<string, Row[]>();
        for (const [name, rows] of coverageTables) {
          tCoverage.set(
            name,
            rows.map((row) => ({ ...row })),
          );
        }
        tCoverage.set('auditLog', t.audits);
        db._lastTx = txAgg;
        for (const [name, rows] of tCoverage) {
          const existing = ((tx as Record<string, unknown>)[name] ?? {}) as Record<string, unknown>;
          (tx as Record<string, unknown>)[name] = {
            ...existing,
            findMany: vi.fn(
              async (args: {
                where?: unknown;
                take?: number;
                cursor?: { id?: string };
                skip?: number;
                orderBy?: unknown;
              }) => pageCoverageRows(rows, args, name),
            ),
            updateMany: vi.fn(async ({ where, data }: { where: unknown; data: Row }) => {
              touch(`${name}.updateMany`);
              recordTx(`${name}.updateMany`, { where, data });
              return applyUpdateMany(rows, where, data, `${name}.updateMany`);
            }),
          };
        }
        db._lastClient = tx as unknown as DataSubjectDb;
        db._onTx?.(db._lastClient);
        const result = await fn(tx);
        db._beforeCommit?.(t, tCoverage);
        db._beforeCommit = undefined;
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
        for (const [name, rows] of tCoverage) {
          const live = coverageTables.get(name);
          if (!live) throw new Error(`coverage table ${name} missing on commit`);
          live.splice(0, live.length, ...rows);
        }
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
      scholarships,
      virtuals,
      orders,
      seats,
      cfps,
      comms,
      volunteerProfiles,
      volunteerGrants,
      volunteerAcceptances,
      coverage: coverageTables,
    },
  };

  for (const [name, rows] of coverageTables) {
    const existing = ((db as Record<string, unknown>)[name] ?? {}) as Record<string, unknown>;
    (db as Record<string, unknown>)[name] = {
      ...existing,
      findMany: vi.fn(
        async (args: {
          where?: unknown;
          take?: number;
          cursor?: { id?: string };
          skip?: number;
          orderBy?: unknown;
        }) => pageCoverageRows(rows, args, name),
      ),
      updateMany: vi.fn(async ({ where, data }: { where: unknown; data: Row }) =>
        applyUpdateMany(rows, where, data, `${name}.updateMany`),
      ),
    };
  }

  type TxSpy = { mock: { calls: unknown[][] } };

  return db as unknown as DataSubjectTransactionalDb &
    DataSubjectDb & {
      _state: {
        registrations: ReturnType<typeof makeReg>[];
        setRegistrations: (next: ReturnType<typeof makeReg>[]) => void;
        requests: Array<Record<string, unknown>>;
        audits: Array<Record<string, unknown>>;
        scholarships: Array<Record<string, unknown>>;
        virtuals: Array<Record<string, unknown>>;
        orders: Array<Record<string, unknown>>;
        seats: Array<Record<string, unknown>>;
        cfps: Array<Record<string, unknown>>;
        comms: Array<Record<string, unknown>>;
        volunteerProfiles: Array<Record<string, unknown>>;
        volunteerGrants: Array<Record<string, unknown>>;
        volunteerAcceptances: Array<Record<string, unknown>>;
        coverage: Map<string, Array<Record<string, unknown>>>;
      };
      _beforeCommit?: (tables: TableBag, coverage: Map<string, Row[]>) => void;
      _lastTx: Record<string, Record<string, TxSpy>> | null;
      _lastClient?: DataSubjectDb;
      _onTx?: (tx: DataSubjectDb) => void;
      _throwNext: (
        key: string,
        error: Error,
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
    const legacy = legacyAnonymizeEmail('ada@example.com');
    expect(legacy).toBe('erased+b5fc85e55755@erased.invalid');
    expect(legacyAnonymizeEmail('grace@example.com')).toBe(
      'erased+b533d4547eaa@erased.invalid',
    );
    expect(a).toMatch(/^erased\+[0-9a-f]{32}@erased\.invalid$/);
    expect(a).toBe(b);
    expect(a).not.toBe(legacy);
    const key = process.env.DATA_SUBJECT_ERASURE_KEY ?? '';
    const keyed = createHmac('sha256', key)
      .update('alias\0ada@example.com', 'utf8')
      .digest('hex')
      .slice(0, 32);
    const bare = createHash('sha256').update('ada@example.com').digest('hex').slice(0, 32);
    expect(a).toBe(`erased+${keyed}@erased.invalid`);
    expect(a).not.toBe(`erased+${bare}@erased.invalid`);
    const previousKey = process.env.DATA_SUBJECT_ERASURE_KEY;
    process.env.DATA_SUBJECT_ERASURE_KEY =
      'another-test-only-data-subject-erasure-key-99'; // gitleaks:allow
    try {
      expect(anonymizeEmail('ada@example.com')).not.toBe(a);
    } finally {
      if (previousKey === undefined) delete process.env.DATA_SUBJECT_ERASURE_KEY;
      else process.env.DATA_SUBJECT_ERASURE_KEY = previousKey;
    }
    const other = anonymizeEmail('grace@example.com');
    expect(other).toMatch(/^erased\+[0-9a-f]{32}@erased\.invalid$/);
    expect(a).not.toBe(other);
    expect(isAnonymizedEmail(a)).toBe(true);
    expect(isAnonymizedEmail(legacy)).toBe(true);
    expect(isAnonymizedEmail('ada@example.com')).toBe(false);
    expect(isAnonymizedEmail(`erased+${legacy.slice(7, 19)}ff@erased.invalid`)).toBe(
      false,
    );
    const firstProfile = volunteerErasedAlias('ada@example.com', 'vp_subject');
    const secondProfile = volunteerErasedAlias('  ADA@example.com ', 'vp_other');
    expect(firstProfile).toBe(volunteerErasedAlias('ada@example.com', 'vp_subject'));
    expect(firstProfile).not.toBe(secondProfile);
    expect(firstProfile).not.toBe(a);
    const hash = a.slice('erased+'.length, a.indexOf('@'));
    expect(firstProfile).toMatch(
      new RegExp(`^erased\\+${hash}\\.[0-9a-f]{16}@erased\\.invalid$`),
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
    expect(data.organization).toBeNull();
    expect(data.jobTitle).toBeNull();
    expect(data.xHandle).toBeNull();
    expect(data.linkedinUrl).toBeNull();
    expect(data.avatarUrl).toBeNull();
  });

  it('detects already-erased registrations for idempotency', () => {
    const erasedEmail = anonymizeEmail('ada@example.com');
    expect(
      isRegistrationErased({
        firstName: REDACTED_NAME,
        lastName: REDACTED_NAME,
        email: erasedEmail,
        phone: null,
        organization: null,
        jobTitle: null,
        xHandle: null,
        linkedinUrl: null,
        avatarUrl: null,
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
        organization: 'Analytical Engines',
        jobTitle: 'Mathematician',
        xHandle: null,
        linkedinUrl: null,
        avatarUrl: null,
        emailVerifyTokenHash: null,
        phoneVerifyCodeHash: null,
      })
    ).toBe(false);
    expect(
      isRegistrationErased({
        firstName: REDACTED_NAME,
        lastName: REDACTED_NAME,
        email: erasedEmail,
        phone: null,
        organization: undefined as unknown as null,
        jobTitle: null,
        xHandle: null,
        linkedinUrl: null,
        avatarUrl: null,
        emailVerifyTokenHash: null,
        phoneVerifyCodeHash: null,
        transferTokenHash: null,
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
    expect(values).toContain(legacyAnonymizeEmail('ada@example.com'));
    expect(subjectLedgerKey('ada@example.com')).toMatch(/^dsr1\.[0-9a-f]{64}$/);
    expect(subjectLedgerKey('ada@example.com')).toBe(subjectLedgerKey('  ADA@example.com '));
    expect(subjectLedgerKey('ada@example.com')).not.toContain('ada@example.com');
  });
});

describe('exportDataSubject', () => {
  it('seeds coverage only with CFP ids that still match the fixed subject identifiers', async () => {
    setIdentityProviderForTests(verifiedClerkProvider(() => ['user_subject']));
    const ownCfps = [
      { id: 'cfp_email', email: 'ada@example.com', clerkUserId: null },
      { id: 'cfp_clerk', email: 'alternate@example.com', clerkUserId: 'user_subject' },
    ];
    const db = createMockDb({ cfps: ownCfps });
    // Model a reassignment between the indexed lookup and reading the CFP row.
    db._onTx = (tx) => vi.mocked(tx.cfpSubmission.findMany).mockResolvedValueOnce([
      ...ownCfps,
      { id: 'cfp_moved', email: 'grace@example.com', clerkUserId: 'user_other' },
    ] as never);
    const exportCoverage = vi.spyOn(coverage, 'exportSubjectCoverage');
    try {
      const result = await exportDataSubject(db, ERASE_INPUT);
      expect(result.bundle.cfpSubmissions).toEqual(ownCfps);
      expect(result.json).not.toContain('cfp_moved');
      expect(result.json).not.toContain('grace@example.com');
      // No current model consumes the CFP anchor. Guard the real coverage
      // boundary so future dependent models cannot inherit a stale owner id.
      expect(exportCoverage).toHaveBeenCalledWith(db._lastClient, expect.objectContaining({
        cfpIds: ['cfp_email', 'cfp_clerk'],
      }));
    } finally {
      exportCoverage.mockRestore();
    }
  });

  it('drops related rows when a discovered registration has moved to another owner', async () => {
    const db = createMockDb({
      registrations: [makeReg()],
      virtuals: [{ id: 'moved_virtual', email: 'grace@example.com', registrationId: 'reg_subject' }],
      seats: [{ id: 'moved_seat', inviteEmail: 'grace@example.com', registrationId: 'reg_subject' }],
    });
    db._onTx = (tx) => {
      vi.mocked(tx.registration.findMany).mockResolvedValueOnce([makeReg({ email: 'grace@example.com', clerkUserId: 'user_other' })] as never);
    };
    const result = await exportDataSubject(db, ERASE_INPUT);
    expect(result.bundle.registrations).toEqual([]);
    expect(result.bundle.virtualRegistrations).toEqual([]);
    expect(result.bundle.groupSeats).toEqual([]);
  });

  it.each(['grace@example.com', ' ADA@EXAMPLE.COM '])('scopes nested order purchaser email %s to the subject', async (purchaserEmail) => {
    const orderDetails = {
      id: 'group_order', amountCents: 25000, currency: 'usd',
      paymentStatus: 'PAID', paymentMethod: 'INVOICE',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    const ticketOrder = { ...orderDetails, purchaserEmail };
    const registration = makeReg({ ticketOrderId: ticketOrder.id, ticketOrder });
    const db = createMockDb({ registrations: [registration] });
    const result = await exportDataSubject(db, ERASE_INPUT);
    expect(result.json).not.toContain('grace@example.com');
    expect(result.bundle.registrations).toEqual([{
      ...registration,
      ticketOrder: purchaserEmail === 'grace@example.com' ? orderDetails : ticketOrder,
    }]);
  });

  it('exports purchaser order data without a different billing party', async () => {
    const db = createMockDb({ orders: [{
      id: 'order', purchaserEmail: 'ada@example.com', purchaserFirstName: 'Ada',
      billingEmail: 'billing@example.com', billingContactName: 'Grace',
      billingAddress: 'Private street', billingCompany: 'Private company', taxId: 'private-tax',
    }] });
    const result = await exportDataSubject(db, ERASE_INPUT);
    expect(result.bundle.ticketOrders).toEqual([{
      id: 'order', purchaserEmail: 'ada@example.com', purchaserFirstName: 'Ada',
    }]);
    expect(result.json).not.toContain('billing@example.com');
    expect(result.json).not.toContain('Private street');
  });

  it.each([true, false])('preserves own billing data (also purchaser=%s)', async (purchaser) => {
    const order = {
      id: 'order', purchaserEmail: purchaser ? 'ada@example.com' : 'grace@example.com',
      purchaserFirstName: purchaser ? 'Ada' : 'Grace', billingEmail: 'ada@example.com',
      billingContactName: 'Ada', billingAddress: 'Own street', taxId: 'own-tax',
    };
    const db = createMockDb({ orders: [order] });
    const result = await exportDataSubject(db, ERASE_INPUT);
    expect(result.bundle.ticketOrders[0]).toMatchObject({
      billingEmail: 'ada@example.com', billingContactName: 'Ada', billingAddress: 'Own street', taxId: 'own-tax',
    });
    if (purchaser) expect(result.bundle.ticketOrders[0]).toEqual(order);
    else {
      expect(result.json).not.toContain('grace@example.com');
      expect(result.json).not.toContain('Grace');
    }
  });

  it('returns the subject registrations and NOT other subjects', async () => {
    const db = createMockDb({
      registrations: [makeReg(), makeOtherReg()],
      virtuals: [
        {
          id: 'virt_ada',
          email: 'ada@example.com',
          firstName: 'Ada',
          lastName: 'Lovelace',
          registrationId: 'reg_subject',
        },
        {
          id: 'virt_linked',
          email: 'work@other.com',
          firstName: 'Work',
          lastName: 'Box',
          registrationId: 'reg_subject',
        },
        {
          id: 'virt_grace',
          email: 'grace@example.com',
          firstName: 'Grace',
          lastName: 'Hopper',
          registrationId: 'reg_other',
        },
      ],
      seats: [
        {
          id: 'seat_ada',
          inviteEmail: 'ada@example.com',
          registrationId: 'reg_subject',
          claimToken: 'claim_ada',
        },
        {
          id: 'seat_guest',
          inviteEmail: 'guest@example.com',
          registrationId: 'reg_subject',
          claimToken: 'claim_guest',
        },
        {
          id: 'seat_grace',
          inviteEmail: 'grace@example.com',
          registrationId: 'reg_other',
          claimToken: 'claim_grace',
        },
      ],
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
    expect(
      (result.bundle.virtualRegistrations as Array<{ id: string }>).map((row) => row.id).sort(),
    ).toEqual(['virt_ada']);
    expect(
      (result.bundle.groupSeats as Array<{ id: string }>).map((row) => row.id).sort(),
    ).toEqual(['seat_ada']);
    expect(result.json).toContain('ada@example.com');
    expect(result.json).not.toContain('guest@example.com');
    expect(result.json).not.toContain('claim_guest');
    expect(result.json).not.toContain('grace@example.com');
    expect(result.csv).toContain('ada@example.com');
    expect(result.csv).not.toContain('grace@example.com');

    const request = db._state.requests[0];
    expect(request.type).toBe('EXPORT');
    expect(request.status).toBe('COMPLETED');
    expect(db._state.audits[0].action).toBe('data_subject.export');
  });
});

describe('fixed Clerk id and in-transaction ownership (#409)', () => {
  it('preserves enrichment when its contact moves to another person after discovery', async () => {
    const enrichment = {
      id: 'enrichment_move', contactId: 'contact_move', companyName: 'Navy',
      jobTitle: 'Admiral', linkedInUrl: 'https://example.com/grace',
      industry: 'Computing', raw: { biography: 'Grace biography' },
    };
    const db = createMockDb({ coverage: {
      crmContact: [
        { id: 'contact_move', email: 'ada@example.com', firstName: 'Ada' },
        { id: 'contact_keep', email: 'ada@example.com', firstName: 'Ada' },
      ],
      crmContactEnrichment: [enrichment, {
        id: 'enrichment_keep', contactId: 'contact_keep', companyName: 'Engines',
      }],
    } });
    const inner = vi.mocked(db.$transaction).getMockImplementation()!;
    vi.mocked(db.$transaction).mockImplementation(async (fn, options) => {
      const contact = db._state.coverage.get('crmContact')!.find((row) => row.id === 'contact_move')!;
      contact.email = 'grace@example.com';
      contact.firstName = 'Grace';
      return inner(fn, options);
    });
    const result = await eraseDataSubject(db, ERASE_INPUT);
    expect(result.status).toBe('COMPLETED');
    expect(db._state.coverage.get('crmContact')?.find((row) => row.id === 'contact_move'))
      .toEqual({ id: 'contact_move', email: 'grace@example.com', firstName: 'Grace' });
    expect(db._state.coverage.get('crmContactEnrichment')?.find((row) => row.id === 'enrichment_move'))
      .toEqual(enrichment);
    expect(db._state.coverage.get('crmContactEnrichment')?.find((row) => row.id === 'enrichment_keep'))
      .toMatchObject({ companyName: null });
  });

  it('verifies late answers on erased registrations and leaves no pending answers on rerun', async () => {
    const db = createMockDb({ registrations: [makeReg(), makeOtherReg()] });
    db._beforeCommit = (tables) => {
      tables.registrations[0].answers.push({
        ...makeReg().answers[0], id: 'late_answer', value: 'Private medical notes',
      });
    };
    await expect(eraseDataSubject(db, ERASE_INPUT)).resolves.toMatchObject({ status: 'COMPLETED' });
    expect(db._state.registrations[0].answers.map((answer) => answer.value)).toEqual(['[redacted]', '[redacted]']);
    expect(db._state.audits).toHaveLength(3);
    expect(db._state.registrations[1]).toEqual(makeOtherReg());
    await expect(eraseDataSubject(db, ERASE_INPUT)).resolves.toMatchObject({ status: 'COMPLETED', alreadyErased: true });
    expect(db._state.audits).toHaveLength(5);
    expect(db._state.registrations[0].answers.every((answer) => answer.value === '[redacted]')).toBe(true);
  });

  it.each(['user_subject', 'user_other'])('rewrites legacy receipts while preserving operator %s', async (actorId) => {
    setIdentityProviderForTests(verifiedClerkProvider(() => ['user_subject']));
    const receipt = { id: 'legacy_export', actorId, action: 'data_subject.export', diff: {
      subjectEmail: 'ada@example.com', note: 'Export for ADA@example.com',
      nested: ['ada@example.com', 'grace@example.com'], registrationIds: ['reg_subject'],
    } };
    const db = createMockDb({ registrations: [makeReg()], coverage: { auditLog: [receipt] } });
    await expect(eraseDataSubject(db, ERASE_INPUT)).resolves.toMatchObject({ status: 'COMPLETED' });
    const key = subjectLedgerKey('ada@example.com');
    expect(db._state.audits[0]).toEqual({ ...receipt, diff: {
      subjectEmail: key, note: `Export for ${key}`, nested: [key, 'grace@example.com'], registrationIds: ['reg_subject'],
    } });
    expect(db._state.requests[0].status).toBe('COMPLETED');
  });

  it('treats a late plaintext receipt as pending and rewrites it before completion', async () => {
    const db = createMockDb({ registrations: [makeReg()] });
    db._beforeCommit = (tables) => {
      tables.audits.push({ id: 'late_receipt', actorId: 'user_other', action: 'data_subject.export',
        diff: { subjectEmail: 'ada@example.com' } });
    };
    await expect(eraseDataSubject(db, ERASE_INPUT)).resolves.toMatchObject({ status: 'COMPLETED' });
    expect(db._state.audits.find((row) => row.id === 'late_receipt')).toMatchObject({
      actorId: 'user_other', diff: { subjectEmail: subjectLedgerKey('ada@example.com') },
    });
    expect(db._state.audits.filter((row) => row.action === 'data_subject.erasure')).toHaveLength(2);
  });

  it('completes self-erasure in one pass and preserves data-subject process receipts', async () => {
    setIdentityProviderForTests(verifiedClerkProvider(() => ['user_subject']));
    const receipt = { id: 'export_receipt', actorId: 'user_subject', action: 'data_subject.export', diff: { registrationIds: ['reg_subject'] } };
    const event = { id: 'process_event', actorId: 'user_subject', name: 'data_subject.erasure', payload: { registrationId: 'reg_subject' } };
    const db = createMockDb({ registrations: [makeReg()], coverage: { auditLog: [receipt], domainEvent: [event] } });
    await expect(eraseDataSubject(db, { ...ERASE_INPUT, requestedByClerkId: 'user_subject' })).resolves.toMatchObject({ status: 'COMPLETED' });
    expect(db._state.audits).toHaveLength(3);
    expect(db._state.audits[0]).toEqual(receipt);
    expect(db._state.audits[1]).toMatchObject({ actorId: 'user_subject', action: 'data_subject.erasure', diff: { registrationIds: ['reg_subject'] } });
    expect(db._state.coverage.get('domainEvent')).toEqual([event]);
  });

  it('discovers a late OWNED coverage row after the original write commits', async () => {
    const db = createMockDb({ registrations: [makeReg()] });
    db._beforeCommit = (tables, coverage) => {
      expect(tables.requests[0]?.status).toBe('PROCESSING');
      coverage.get('directoryProfile')!.push({
        id: 'late_directory', registrationId: 'reg_subject', bio: 'Private biography',
      });
    };
    const result = await eraseDataSubject(db, ERASE_INPUT);
    expect(result.status).toBe('COMPLETED');
    expect(result.coverageUpdated).toBeGreaterThan(0);
    expect(db._state.coverage.get('directoryProfile')?.[0]?.bio).toBe('[redacted]');
    expect(db._state.requests[0]?.status).toBe('COMPLETED');
  });

  it('keeps verified Clerk identifiers fixed across post-commit discovery', async () => {
    const lookup = vi.fn().mockReturnValueOnce(['user_subject']).mockReturnValue(['user_other']);
    setIdentityProviderForTests(verifiedClerkProvider(lookup));
    const db = createMockDb({ registrations: [makeReg(), makeOtherReg()] });
    db._beforeCommit = (tables) => {
      tables.registrations.push(makeReg({ id: 'late_clerk', email: 'different@example.com', answers: [] }));
    };
    const result = await eraseDataSubject(db, ERASE_INPUT);
    expect(result.registrationsUpdated).toBe(2);
    expect(db._state.registrations.find((row) => row.id === 'late_clerk')?.firstName).toBe(REDACTED_NAME);
    expect(db._state.registrations.find((row) => row.id === 'reg_other')?.firstName).toBe('Grace');
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('verifies rows inserted before commit (continuous=%s)', async (continuous) => {
    const db = createMockDb({ registrations: [makeReg()] });
    const inner = vi.mocked(db.$transaction).getMockImplementation()!;
    let inserted = 0;
    vi.mocked(db.$transaction).mockImplementation(async (fn, options) =>
      inner(async (tx) => {
        const result = await fn(tx);
        if (options?.isolationLevel === 'Serializable' && (continuous || inserted === 0)) {
          inserted++;
          // Inject after the id reads and writes, but before the transaction commits.
          db._beforeCommit = (tables) => {
            expect(tables.requests[0]?.status).toBe('PROCESSING');
            tables.registrations.push(makeReg({ id: `late_${inserted}`, answers: [] }));
          };
        }
        return result;
      }, options),
    );
    if (continuous) {
      await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toThrow(/Registration/);
      expect(db._state.requests[0]?.status).toBe('FAILED');
      expect(inserted).toBe(3);
      vi.mocked(db.$transaction).mockImplementation(inner);
      await expect(eraseDataSubject(db, ERASE_INPUT)).resolves.toMatchObject({ status: 'COMPLETED' });
    } else {
      await expect(eraseDataSubject(db, ERASE_INPUT)).resolves.toMatchObject({
        status: 'COMPLETED', registrationsUpdated: 2,
      });
    }
    expect(db._state.registrations.every((row) => row.firstName === REDACTED_NAME)).toBe(true);
  });

  it('exports and erases a registration with the verified Clerk id and a different email', async () => {
    setIdentityProviderForTests(
      verifiedClerkProvider((email) => (email === 'ada@example.com' ? ['user_ada'] : [])),
    );
    const db = createMockDb({
      registrations: [
        makeReg({
          id: 'reg_clerk_only',
          email: 'ada.other@example.com',
          clerkUserId: 'user_ada',
          firstName: 'Ada',
          lastName: 'Other',
          answers: [],
        }),
        makeOtherReg(),
      ],
    });

    const exported = await exportDataSubject(db, {
      subjectEmail: 'ada@example.com',
      requestedByClerkId: 'admin_1',
    });
    const exportedIds = (exported.bundle.registrations as Array<{ id: string }>).map(
      (row) => row.id,
    );
    expect(exportedIds).toEqual(['reg_clerk_only']);
    expect(exported.json).not.toContain('grace@example.com');

    const erased = await eraseDataSubject(db, ERASE_INPUT);
    expect(erased.registrationsUpdated).toBe(1);
    expect(db._state.registrations.find((row) => row.id === 'reg_clerk_only')).toMatchObject({
      firstName: REDACTED_NAME,
      lastName: REDACTED_NAME,
    });
    expect(
      isAnonymizedEmail(
        String(db._state.registrations.find((row) => row.id === 'reg_clerk_only')?.email),
      ),
    ).toBe(true);
    expect(db._state.registrations.find((row) => row.id === 'reg_other')).toMatchObject({
      firstName: 'Grace',
      email: 'grace@example.com',
    });
  });

  it.each(['ada@example.com', 'alternate@example.com'])('does not change a row or its dependent coverage reassigned between discovery and the transaction (retained email=%s)', async (email) => {
    setIdentityProviderForTests(verifiedClerkProvider(() => ['user_subject']));
    const movedProfile = {
      id: 'dir_move', registrationId: 'reg_move', bio: 'Transferred biography',
      interests: ['compilers'], photoUrl: 'https://example.com/moved.jpg',
    };
    const db = createMockDb({
      registrations: [
        makeReg({ id: 'reg_keep', email, clerkUserId: email === 'ada@example.com' ? null : 'user_subject', answers: [] }),
        makeReg({ id: 'reg_move', email: 'ada@example.com', firstName: 'Ada', answers: [] }),
      ],
      coverage: { directoryProfile: [
        { id: 'dir_keep', registrationId: 'reg_keep', bio: 'Subject biography' },
        movedProfile,
      ] },
    });
    const findMany = db.registration.findMany as unknown as {
      getMockImplementation: () =>
        | ((args?: { where?: unknown }) => Promise<readonly { id?: string }[]>)
        | undefined;
      mockImplementation: (
        fn: (args?: { where?: unknown }) => Promise<readonly { id?: string }[]>,
      ) => void;
    };
    const original = findMany.getMockImplementation();
    if (!original) throw new Error('registration.findMany has no implementation');
    let discovered = false;
    findMany.mockImplementation(async (args) => {
      const rows = await original(args);
      if (!discovered) {
        discovered = true;
        const moved = db._state.registrations.find((row) => row.id === 'reg_move');
        if (!moved) throw new Error('reg_move missing after discovery');
        moved.email = 'grace@example.com';
        moved.clerkUserId = 'user_grace';
        moved.firstName = 'Grace';
        moved.lastName = 'Hopper';
      }
      return rows;
    });

    const result = await eraseDataSubject(db, ERASE_INPUT);
    expect(result.registrationsUpdated).toBe(1);
    expect(db._state.registrations.find((row) => row.id === 'reg_keep')?.firstName).toBe(
      REDACTED_NAME,
    );
    expect(db._state.registrations.find((row) => row.id === 'reg_move')).toMatchObject({
      firstName: 'Grace',
      lastName: 'Hopper',
      email: 'grace@example.com',
      clerkUserId: 'user_grace',
    });
    expect(db._state.coverage.get('directoryProfile')?.find((row) => row.id === 'dir_move'))
      .toEqual(movedProfile);
    expect(db._state.coverage.get('directoryProfile')?.find((row) => row.id === 'dir_keep'))
      .toMatchObject({ bio: '[redacted]' });
  });
});

describe('eraseDataSubject', () => {
  it.each([
    ['purchaser', { purchaserLastName: 'Lovelace' }],
    ['billing', { billingAddress: '1 Private Street', taxId: 'PRIVATE-TAX' }],
    ['billing', { billingAddress: '1 Private Street' }],
    ['billing', { taxId: 'PRIVATE-TAX' }],
    ['billing', { billingCompany: 'Private Company' }],
  ] as const)('finishes partially erased %s order fields %j', async (side, residual) => {
    const purchaser = {
      purchaserEmail: anonymizeEmail('ada@example.com'),
      purchaserFirstName: REDACTED_NAME, purchaserLastName: REDACTED_NAME,
    };
    const billing = {
      billingEmail: anonymizeEmail('ada@example.com'), billingContactName: REDACTED_NAME,
      billingCompany: REDACTED_NAME, billingAddress: '[redacted]', taxId: null,
    };
    const erased = {
      id: 'partial_order', amountCents: 25000,
      ...(side === 'purchaser' ? purchaser : {
        purchaserEmail: 'grace@example.com', purchaserFirstName: 'Grace', purchaserLastName: 'Hopper',
      }),
      ...(side === 'billing' ? billing : {
        billingEmail: 'finance@example.com', billingContactName: 'Pat Finance',
        billingCompany: 'Company', billingAddress: 'Other street', taxId: 'OTHER-TAX',
      }),
    };
    const db = createMockDb({ orders: [{ ...erased, ...residual }] });
    const result = await eraseDataSubject(db, ERASE_INPUT);
    expect(db._state.orders).toEqual([erased]);
    expect(result.status).toBe('COMPLETED');
    expect(result.ticketOrdersUpdated).toBe(1);
    const again = await eraseDataSubject(db, ERASE_INPUT);
    expect(again.status).toBe('COMPLETED');
    expect(again.ticketOrdersUpdated).toBe(0);
    expect(db._state.orders).toEqual([erased]);
  });

  it.each(['purchaser', 'billing'] as const)('erases only the subject %s side of a shared order', async (side) => {
    const order = {
      id: 'shared_order',
      purchaserEmail: side === 'purchaser' ? 'ada@example.com' : 'grace@example.com',
      purchaserFirstName: side === 'purchaser' ? 'Ada' : 'Grace',
      purchaserLastName: side === 'purchaser' ? 'Lovelace' : 'Hopper',
      billingEmail: side === 'billing' ? 'ada@example.com' : 'finance@corp.com',
      billingContactName: side === 'billing' ? 'Ada Lovelace' : 'Pat Finance',
      billingCompany: 'Company', billingAddress: '1 Street', taxId: 'TAX-1',
      amountCents: 25000, currency: 'usd', paymentStatus: 'PAID',
    };
    const db = createMockDb({ orders: [order] });
    const result = await eraseDataSubject(db, ERASE_INPUT);
    expect(result.status).toBe('COMPLETED');
    expect(result.ticketOrdersUpdated).toBe(1);
    expect(db._state.orders[0]).toEqual({
      ...order,
      ...(side === 'purchaser' ? {
        purchaserEmail: anonymizeEmail('ada@example.com'),
        purchaserFirstName: REDACTED_NAME, purchaserLastName: REDACTED_NAME,
      } : {
        billingEmail: anonymizeEmail('ada@example.com'), billingContactName: REDACTED_NAME,
        billingCompany: REDACTED_NAME, billingAddress: '[redacted]', taxId: null,
      }),
    });
    const again = await eraseDataSubject(db, ERASE_INPUT);
    expect(again.status).toBe('COMPLETED');
    expect(again.ticketOrdersUpdated).toBe(0);
  });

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
    expect(updated.organization).toBeNull();
    expect(updated.jobTitle).toBeNull();
    expect(updated.xHandle).toBeNull();
    expect(updated.linkedinUrl).toBeNull();
    expect(updated.avatarUrl).toBeNull();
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

    const audit = db._state.audits[0];
    expect(audit.action).toBe('data_subject.erasure');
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
    expect(db._lastTx?.groupSeat?.updateMany?.mock.calls ?? []).toHaveLength(1);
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

  it('commits PROCESSING with erasure and COMPLETED only after empty verification', async () => {
    const db = createMockDb({ registrations: [makeReg()] });
    let statusInsideTx: unknown;
    const committedStatuses: unknown[] = [];
    let auditCountInsideTx = 0;
    let txOptions: { timeout?: number; maxWait?: number } | undefined;
    const innerTx = vi.mocked(db.$transaction).getMockImplementation()!;
    vi.mocked(db.$transaction).mockImplementation(async (fn, options) => {
      txOptions = options as { timeout?: number; maxWait?: number };
      const result = await innerTx(fn, options);
      statusInsideTx = db._state.requests[0]?.status;
      committedStatuses.push(statusInsideTx);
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
      isolationLevel: 'Serializable',
      timeout: ERASE_DATA_SUBJECT_TX_TIMEOUT_MS,
      maxWait: ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS,
    });
    expect(statusInsideTx).toBe('COMPLETED');
    expect(committedStatuses).toEqual(['PROCESSING', 'PROCESSING', 'COMPLETED']);
    expect(auditCountInsideTx).toBe(2);
    expect(db._lastTx).not.toBe(db);
    const completedOnTx = db._lastTx?.dataSubjectRequest.update.mock.calls.filter(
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
    expect(db._state.requests[0]?.status).toBe('COMPLETED');
    expect(db._state.audits[0]?.action).toBe('data_subject.erasure');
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
      },
    );

    await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toThrow('mid-erasure boom');

    expect(regRedactedWhenLaterStepRan).toBe(true);
    expect(outerClientStillOriginal).toBe(true);
    const rolledBack = db._state.registrations.find((r) => r.id === 'reg_subject')!;
    expect(rolledBack.firstName).toBe('Ada');
    expect(rolledBack.email).toBe('ada@example.com');
    expect(rolledBack.phone).toBe('+15551212');
    expect(db._state.requests[0]?.status).toBe('FAILED');
    expect(db._state.requests[0]?.notes).toMatch(/mid-erasure boom/);
    expect(db._state.audits).toHaveLength(0);
  });

  it('an audit-insert failure rolls back the COMPLETED receipt and every erasure write', async () => {
    const db = createMockDb({ registrations: [makeReg()] });
    db._throwNext('auditLog.create', new Error('audit boom'));

    await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toThrow('audit boom');
    const reg = db._state.registrations.find((r) => r.id === 'reg_subject')!;
    expect(reg.email).toBe('ada@example.com');
    expect(db._state.requests[0]?.status).toBe('FAILED');
    expect(db._state.audits).toHaveLength(0);
  });
});

describe('eraseDataSubject crash-resume (#1725)', () => {
  const WATCHDOG_NOW = new Date('2026-08-30T12:00:00.000Z');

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
    const requestUpdate = db.dataSubjectRequest.update as unknown as {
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
        outerUnchangedWhenScholarshipThrew = outer?.email === 'ada@example.com';
      },
    );

    await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toThrow(
      'simulated mid-transaction crash'
    );

    expect(registrationRedactedWhenScholarshipThrew).toBe(true);
    expect(outerUnchangedWhenScholarshipThrew).toBe(true);
    const rolledBackReg = db._state.registrations.find(
      (r) => r.id === 'reg_subject'
    )!;
    expect(isRegistrationErased(piiSnapshot(rolledBackReg))).toBe(false);
    expect(rolledBackReg.email).toBe('ada@example.com');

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
    expect(String(crashed.subjectEmail)).not.toContain('ada@example.com');
    expect(crashed.requestedAt).toBeInstanceOf(Date);
    expect(db._state.audits).toHaveLength(0);

    // Age past DSAR_STALE_PROCESSING_MS so the row matches the watchdog
    // query (status PROCESSING, requestedAt < cutoff). Then call the
    // same flagStaleProcessingDataSubjectRequests entry the watchdog
    // test file uses — do not re-implement the flip.
    crashed.updatedAt = crashed.requestedAt = new Date(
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
    expect(resumed.scholarshipApplicationsUpdated).toBe(1);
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
          organization: null,
          jobTitle: null,
          xHandle: null,
          linkedinUrl: null,
          avatarUrl: null,
          emailVerifyTokenHash: null,
          phoneVerifyCodeHash: null,
          transferTokenHash: null,
          emailVerifyExpiresAt: null, phoneVerifyExpiresAt: null, transferTokenExpiresAt: null,
        }),
      ],
    });

    const result = await eraseDataSubject(db, ERASE_INPUT);

    expect(result.status).toBe('COMPLETED');
    expect(result.alreadyErased).toBe(false);
    expect(db._state.registrations[0].answers[0].value).toBe('[redacted]');
    expect(result.registrationsUpdated).toBe(0);
    const reg = db._state.registrations.find((r) => r.id === 'reg_subject')!;
    expect(isRegistrationErased(piiSnapshot(reg))).toBe(true);
    expect(reg.email).toBe(erasedEmail);
  });

  it('clears leftover registration organization without rewriting the erased email', async () => {
    const erasedEmail = anonymizeEmail('ada@example.com');
    const db = createMockDb({
      registrations: [
        makeReg({
          firstName: REDACTED_NAME,
          lastName: REDACTED_NAME,
          email: erasedEmail,
          phone: null,
          organization: 'Analytical Engines',
          jobTitle: null,
          xHandle: null,
          linkedinUrl: null,
          avatarUrl: null,
          emailVerifyTokenHash: null,
          phoneVerifyCodeHash: null,
          transferTokenHash: null,
          emailVerifyExpiresAt: null, phoneVerifyExpiresAt: null, transferTokenExpiresAt: null,
        }),
      ],
    });

    const result = await eraseDataSubject(db, ERASE_INPUT);

    expect(result.status).toBe('COMPLETED');
    expect(result.alreadyErased).toBe(false);
    expect(result.registrationsUpdated).toBe(1);
    const reg = db._state.registrations.find((r) => r.id === 'reg_subject')!;
    expect(reg.email).toBe(erasedEmail);
    expect(reg.organization).toBeNull();
    expect(isRegistrationErased(piiSnapshot(reg))).toBe(true);

    const second = await eraseDataSubject(db, ERASE_INPUT);
    expect(second.alreadyErased).toBe(true);
    expect(second.registrationsUpdated).toBe(0);
    expect(db._state.registrations.find((r) => r.id === 'reg_subject')!.email).toBe(
      erasedEmail,
    );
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
  it('preserves profiles and grants when acceptance arrives after discovery', async () => {
    const profile = makeVolunteerProfile();
    const grant = makeVolunteerGrant();
    const db = createMockDb({ volunteerProfiles: [profile], volunteerBenefitGrants: [grant] });
    const inner = vi.mocked(db.$transaction).getMockImplementation()!;
    vi.mocked(db.$transaction).mockImplementation(async (fn, options) => {
      db._state.volunteerAcceptances.push(makeWaiverAcceptance());
      return inner(fn, options);
    });
    await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toThrow(/waiver/i);
    expect(db._state.volunteerProfiles[0]).toEqual(profile);
    expect(db._state.volunteerGrants[0]).toEqual(grant);
    expect(db._state.requests[0].status).toBe('FAILED');
  });

  it('exports a volunteer-only subject and keeps the registration CSV contract', async () => {
    const db = createMockDb({
      volunteerProfiles: [
        makeVolunteerProfile(),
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
      'vp_other_event',
      'vp_subject',
    ]);
    expect(profiles.some((profile) => profile.eventId === 'evt_2')).toBe(true);
    expect(JSON.stringify(bundle.volunteerBenefitGrants)).toContain(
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
    expect(acceptances).toHaveLength(1);
    expect(acceptances[0]).toMatchObject({
      typedName: 'Ada Lovelace',
      textSnapshot: 'I agree to the volunteer waiver snapshot.',
      textSha256: 'abc123snapshot',
      version: 2,
    });
    expect(result.json).toContain('I agree to the volunteer waiver snapshot.');
    expect(result.json).not.toContain('CATALOG WAIVER TEXT MUST NOT EXPORT');
    expect(result.json).not.toContain('UNRELATED WAIVER VERSION TEXT');
    expect(result.json).not.toContain('Grace Hopper');
    expect(result.json).not.toContain('Grace acceptance snapshot');
    const query = JSON.stringify(
      (db._lastClient!.volunteerProfile.findMany as unknown as { mock: { calls: unknown[][] } })
        .mock.calls[0]?.[0]
    );
    expect(query).toContain('emailNormalized');
    expect(query).toContain('startsWith');
    expect(query).not.toContain('contains');
    expect(query).not.toContain('statusUpdatedById');
    expect(query).not.toContain('fulfilledById');
    expect(db._state.requests[0]?.eventId).toBe('evt_label_only');
    expect(db._state.requests[0]?.status).toBe('COMPLETED');
    const diff = db._state.audits[0]?.diff as {
      volunteerProfileCount: number;
      volunteerWaiverAcceptanceCount: number;
    };
    expect(diff.volunteerProfileCount).toBe(2);
    expect(diff.volunteerWaiverAcceptanceCount).toBe(1);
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
    const erasureAudit = db._state.audits.find((row) => row.action === 'data_subject.erasure');
    expect((erasureAudit?.diff as { volunteerProfilesUpdated: number }).volunteerProfilesUpdated).toBe(1);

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
          organization: null,
          jobTitle: null,
          xHandle: null,
          linkedinUrl: null,
          avatarUrl: null,
          emailVerifyTokenHash: null,
          phoneVerifyCodeHash: null,
          transferTokenHash: null,
          emailVerifyExpiresAt: null, phoneVerifyExpiresAt: null, transferTokenExpiresAt: null,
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

  it('redacts a live CFP that shares the Clerk id when every registration is already erased', async () => {
    const erasedEmail = anonymizeEmail('ada@example.com');
    const db = createMockDb({
      registrations: [
        makeReg({
          firstName: REDACTED_NAME,
          lastName: REDACTED_NAME,
          email: erasedEmail,
          phone: null,
          organization: null,
          jobTitle: null,
          xHandle: null,
          linkedinUrl: null,
          avatarUrl: null,
          emailVerifyTokenHash: null,
          phoneVerifyCodeHash: null,
          transferTokenHash: null,
          emailVerifyExpiresAt: null, phoneVerifyExpiresAt: null, transferTokenExpiresAt: null,
        }),
      ],
      cfps: [
        {
          id: 'cfp_ada',
          email: 'ada@example.com',
          clerkUserId: 'user_subject',
          firstName: 'Ada',
          lastName: 'Lovelace',
          bio: 'Mathematician who wrote to Babbage',
          photoUrl: 'https://cdn.example/ada.png',
          organization: 'Engines',
          jobTitle: 'Analyst',
          linkedinUrl: 'https://linkedin.com/in/ada',
          xHandle: '@ada',
          youtubeUrl: null,
          websiteUrl: null,
          speakerNotes: 'call Ada',
          travelDetails: 'train',
          avNeeds: 'mic',
          shirtSize: 's',
        },
        {
          id: 'cfp_grace',
          email: 'grace@example.com',
          clerkUserId: 'user_other',
          firstName: 'Grace',
          lastName: 'Hopper',
          bio: 'keep grace',
          photoUrl: null,
          organization: 'Navy',
          jobTitle: 'Admiral',
          linkedinUrl: null,
          xHandle: null,
          youtubeUrl: null,
          websiteUrl: null,
          speakerNotes: null,
          travelDetails: null,
          avNeeds: null,
          shirtSize: null,
        },
      ],
    });

    const result = await eraseDataSubject(db, ERASE_INPUT);
    expect(result.registrationsUpdated).toBe(0);
    expect(result.cfpSubmissionsUpdated).toBe(1);
    expect(result.alreadyErased).toBe(false);
    const ada = db._state.cfps.find((row) => row.id === 'cfp_ada');
    expect(ada).toMatchObject({
      firstName: REDACTED_NAME,
      lastName: REDACTED_NAME,
      email: erasedEmail,
      bio: '[redacted]',
      photoUrl: null,
      organization: null,
      speakerNotes: null,
    });
    expect(db._state.cfps.find((row) => row.id === 'cfp_grace')).toMatchObject({
      firstName: 'Grace',
      email: 'grace@example.com',
      bio: 'keep grace',
    });
  });

  it('leaves an existing ledger row unchanged when erasure fails after discovery', async () => {
    const db = createMockDb({ registrations: [makeReg()] });
    db._state.requests.push({
      id: 'old_plain',
      subjectEmail: 'ada@example.com',
      status: 'COMPLETED',
      type: 'EXPORT',
    });
    db._throwNext('registration.updateMany', new Error('after discovery boom'));

    await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toThrow('after discovery boom');

    expect(db._state.requests.find((row) => row.id === 'old_plain')?.subjectEmail).toBe(
      'ada@example.com',
    );
    const failed = db._state.requests.find((row) => row.id !== 'old_plain');
    expect(failed?.status).toBe('FAILED');
    expect(failed?.type).toBe('ERASURE');
    expect(db._state.registrations[0]?.email).toBe('ada@example.com');
  });

  it('does not export or erase Grace when her Clerk id is only on Ada\'s consent row', async () => {
    const graceBio = 'Grace Hopper bio stays';
    const db = createMockDb({
      coverage: {
        attendeeConsent: [
          {
            id: 'con_ada',
            attendeeEmail: 'ada@example.com',
            clerkUserId: 'user_grace',
            sourceIp: '1.1.1.1',
            consentText: 'template stays',
          },
        ],
        userProfile: [
          {
            id: 'profile_grace',
            clerkUserId: 'user_grace',
            bio: graceBio,
            city: 'Arlington',
          },
        ],
      },
    });

    const exported = await exportDataSubject(db, {
      subjectEmail: 'ada@example.com',
      requestedByClerkId: 'admin_1',
    });
    const profiles = (exported.bundle.coverage.UserProfile ?? []) as Array<{ id: string }>;
    expect(profiles.map((row) => row.id)).toEqual([]);
    expect(JSON.stringify(exported.bundle)).not.toContain(graceBio);
    expect(JSON.stringify(exported.bundle)).not.toContain('user_grace');

    await eraseDataSubject(db, ERASE_INPUT);
    expect(db._state.coverage.get('userProfile')?.[0]).toMatchObject({
      id: 'profile_grace',
      clerkUserId: 'user_grace',
      bio: graceBio,
      city: 'Arlington',
    });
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
    expect(JSON.stringify(exported.bundle.volunteerWaiverAcceptances)).toContain(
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
      'volunteerProfile.update',
      new Error('volunteer update boom'),
      (txTables) => {
        const reg = txTables.registrations.find((row) => row.id === 'reg_subject');
        registrationRedactedInTx = reg?.email !== 'ada@example.com';
        const profile = txTables.volunteerProfiles.find((row) => row.id === 'vp_subject');
        profileStillLiveInTx = profile?.name === 'Ada Lovelace';
      },
    );

    await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toThrow('volunteer update boom');

    expect(registrationRedactedInTx).toBe(true);
    expect(profileStillLiveInTx).toBe(true);
    expect(db._state.registrations[0]?.email).toBe('ada@example.com');
    expect(db._state.registrations[0]?.firstName).toBe('Ada');
    expect(db._state.volunteerProfiles[0]?.email).toBe('ada@example.com');
    expect(db._state.volunteerProfiles[0]?.name).toBe('Ada Lovelace');
    expect(db._state.volunteerGrants[0]?.labelSnapshot).toBe(
      'Volunteer shirt for Ada Lovelace',
    );
    expect(db._state.requests[0]?.status).toBe('FAILED');
    expect(String(db._state.requests[0]?.notes)).toMatch(/volunteer update boom/);
    expect(db._state.audits).toHaveLength(0);
  });

  it('retries a serialization conflict once and anonymizes the profile one time', async () => {
    const db = createMockDb({
      volunteerProfiles: [makeVolunteerProfile()],
    });
    db._throwNext(
      'volunteerProfile.update',
      new Prisma.PrismaClientKnownRequestError('write conflict', {
        code: 'P2034',
        clientVersion: 'test',
      }),
    );

    const result = await eraseDataSubject(db, ERASE_INPUT);
    expect(result.status).toBe('COMPLETED');
    expect(result.alreadyErased).toBe(false);
    expect(result.volunteerProfilesUpdated).toBe(1);
    // Conflicted write, successful write, read snapshot, then verified completion.
    expect(vi.mocked(db.$transaction).mock.calls).toHaveLength(4);
    expect(vi.mocked(db.dataSubjectRequest.create).mock.calls).toHaveLength(1);
    expect(db._state.requests.filter((row) => row.status === 'COMPLETED')).toHaveLength(1);
    expect(db._state.requests.some((row) => row.status === 'FAILED')).toBe(false);
    expect(db._state.audits).toHaveLength(2);
    expect(db._state.volunteerProfiles[0]?.email).toBe(
      volunteerErasedAlias('ada@example.com', 'vp_subject'),
    );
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
    vi.mocked(db.$transaction).mockImplementation(async () => {
      throw conflict;
    });

    await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toBe(conflict);
    expect(vi.mocked(db.$transaction).mock.calls).toHaveLength(3);
    expect(db._state.volunteerProfiles[0]?.name).toBe('Ada Lovelace');
    expect(db._state.requests[0]?.status).toBe('FAILED');
    expect(String(db._state.requests[0]?.notes)).toMatch(/write conflict/);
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
    const legacy = legacyAnonymizeEmail('ada@example.com');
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
    expect(ids.sort()).toEqual(['vp_derived', 'vp_legacy', 'vp_live']);
    expect(JSON.stringify(exported.bundle)).not.toContain('Bad Suffix');
    expect(JSON.stringify(exported.bundle)).not.toContain('Wrong Domain');
    expect(JSON.stringify(exported.bundle)).not.toContain('Substring Only');
    expect(JSON.stringify(exported.bundle)).not.toContain('Longer Hash');
    expect(JSON.stringify(exported.bundle)).not.toContain('Grace Alias');
  });

  it('keeps an already-anonymized alias exact and does not rehash it', async () => {
    const derived = volunteerErasedAlias('ada@example.com', 'vp_derived');
    const sibling = volunteerErasedAlias('ada@example.com', 'vp_sibling');
    const legacy = legacyAnonymizeEmail('ada@example.com');
    const db = createMockDb({
      volunteerProfiles: [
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
    ).toEqual(['vp_derived']);
    const query = JSON.stringify(
      (db._lastClient!.volunteerProfile.findMany as unknown as { mock: { calls: unknown[][] } }).mock
        .calls[0]?.[0]
    );
    expect(query).not.toContain(anonymizeEmail(derived));
    expect(query).not.toContain('startsWith');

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
          emailVerifyExpiresAt: null, phoneVerifyExpiresAt: null, transferTokenExpiresAt: null,
          clerkUserId: 'user_ada',
          organization: null,
          jobTitle: null,
          xHandle: null,
          linkedinUrl: null,
          avatarUrl: null,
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
    const { db, adaErased, mixedCaseErased } = mixedDb();
    const adaAlias = volunteerErasedAlias('ada@example.com', 'vp_ada');
    const secondAlias = volunteerErasedAlias('ada@example.com', 'vp_second');
    const doneAlias = volunteerErasedAlias('ada@example.com', 'vp_done');

    const result = await eraseDataSubject(db, ERASE_INPUT);

    expect(result).toMatchObject({
      status: 'COMPLETED',
      alreadyErased: false,
      registrationsUpdated: 2,
      scholarshipApplicationsUpdated: 3,
      virtualRegistrationsUpdated: 2,
      ticketOrdersUpdated: 5,
      groupSeatsUpdated: 1,
      cfpSubmissionsUpdated: 2,
      speakerCommsUpdated: 4,
      volunteerProfilesUpdated: 2,
      volunteerBenefitGrantsUpdated: 3,
      anonymizedEmail: adaErased,
    });
    expect(db._state.requests[0]?.notes).toBe(
      'Erasure completed: anonymized 2 registration(s), 3 scholarship app(s), 2 virtual reg(s), 5 order(s), 2 CFP submission(s), 2 volunteer profile(s), 3 volunteer benefit grant(s).'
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
      organization: null,
      jobTitle: null,
      xHandle: null,
      linkedinUrl: null,
      avatarUrl: null,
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
      firstName: 'Work',
      lastName: 'Box',
      email: 'work@other.com',
    });
    expect(
      (regWork.answers as Array<{ value: unknown }>).map((answer) => answer.value)
    ).toEqual(['work-secret']);
    const regDone = byId(db._state.registrations, 'reg_done');
    expect(regDone).toMatchObject({
      email: adaErased,
      organization: null,
      jobTitle: null,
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
      email: mixedCaseErased,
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
      email: adaErased,
      organization: null,
      registrationId: 'reg_ada',
      eventId: 'evt_1',
    });
    expect(byId(db._state.virtuals, 'virt_linked')).toMatchObject({
      firstName: 'Work',
      lastName: 'Box',
      email: 'work@other.com',
      organization: 'Elsewhere',
      registrationId: 'reg_ada',
    });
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
    expect(byId(db._state.orders, 'ord_split')).toMatchObject({
      purchaserEmail: adaErased,
      billingEmail: 'finance@corp.com',
      billingCompany: 'Finance Co',
      billingContactName: 'Finance',
      billingAddress: '4 Street',
      taxId: 'TAX-4',
      amountCents: 300,
    });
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
      registrationId: 'reg_ada',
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
      firstName: 'Speaker',
      email: 'speaker@example.com',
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
    expect(db._lastTx?.dataSubjectRequest.update.mock.calls).toHaveLength(2);
    expect(db._lastTx?.auditLog.create.mock.calls).toHaveLength(2);
    expect(cloneSubjectRows(db)).toEqual(persisted);
    expect(String(db._state.requests[1]?.notes)).toMatch(/already anonymized/i);
  });

  it('writes each payload group once, with exactly that group\'s ids', async () => {
    const { db } = mixedDb();
    await eraseDataSubject(db, ERASE_INPUT);
    const groups = (model: string) => {
      const calls = db._lastTx?.[model]?.updateMany?.mock.calls ?? [];
      return calls
        .map((call) => {
          const ids = (call[0] as { where: { id: { in: string[] } } }).where.id.in;
          if (!Array.isArray(ids)) {
            throw new Error(`${model} updateMany where.id.in missing`);
          }
          return [...ids].sort();
        })
        .sort((left, right) => left.join().localeCompare(right.join()));
    };
    const dataFor = (model: string, id: string) => {
      const call = (db._lastTx?.[model]?.updateMany?.mock.calls ?? []).find((item) => {
        const ids = (item[0] as { where: { id: { in: string[] } } }).where.id.in;
        return ids.includes(id);
      });
      expect(call, `${model} group for ${id}`).toBeTruthy();
      return (call![0] as { data: Record<string, unknown> }).data;
    };

    expect(groups('registration')).toEqual([['reg_ada', 'reg_case']]);
    expect(dataFor('registration', 'reg_ada').email).toBe(
      anonymizeEmail('ada@example.com')
    );
    const answerCalls = db._lastTx?.registrationAnswer.updateMany.mock.calls ?? [];
    expect(answerCalls).toHaveLength(1);
    expect(
      [
        ...(
          answerCalls[0][0] as { where: { id: { in: string[] } } }
        ).where.id.in,
      ].sort()
    ).toEqual(['ans_ada', 'ans_case', 'ans_done']);

    expect(groups('scholarshipApplication')).toEqual([['sch_ada', 'sch_done'], ['sch_mixed']]);
    expect(dataFor('scholarshipApplication', 'sch_mixed').email).toBe(
      `Erased+${anonymizeEmail('ada@example.com')
        .slice('erased+'.length, anonymizeEmail('ada@example.com').indexOf('@'))
        .toUpperCase()}@erased.invalid`
    );
    expect(groups('virtualRegistration')).toEqual([['virt_ada', 'virt_done']]);
    expect(groups('ticketOrder')).toEqual([
      ['ord_blank_company'],
      ['ord_company', 'ord_done'],
      ['ord_null_company'],
      ['ord_split'],
    ]);
    expect(dataFor('ticketOrder', 'ord_blank_company').billingCompany).toBe('');
    expect(dataFor('ticketOrder', 'ord_null_company').billingCompany).toBeNull();
    expect(groups('groupSeat')).toEqual([['seat_ada']]);
    expect(groups('cfpSubmission')).toEqual([['cfp_ada', 'cfp_done']]);
    expect(groups('speakerComm')).toEqual([
      ['comm_blank_subject'],
      ['comm_done', 'comm_subject'],
      ['comm_null_subject'],
    ]);
    expect(dataFor('speakerComm', 'comm_subject').subject).toBe('[redacted]');
    expect(dataFor('speakerComm', 'comm_null_subject').subject).toBeNull();
    expect(dataFor('speakerComm', 'comm_blank_subject').subject).toBe('');
    expect(groups('volunteerBenefitGrant')).toEqual([
      ['grant_ada', 'grant_on_done', 'grant_second'],
    ]);

    const profileCalls = db._lastTx?.volunteerProfile.update.mock.calls ?? [];
    expect(profileCalls.map((call) => (call[0] as { where: { id: string } }).where.id).sort()).toEqual([
      'vp_ada',
      'vp_second',
    ]);
    expect(db._lastTx?.volunteerProfile.updateMany.mock.calls).toHaveLength(0);

    const banned = ['reg_grace', 'sch_grace', 'virt_grace', 'ord_grace', 'seat_grace', 'cfp_grace', 'comm_grace', 'grant_grace', 'reg_done'];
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

  it('uses the same number of tx writes for 1 row and for 500 rows', async () => {
    const expectedWrites = {
      'registration.updateMany': 1,
      'registrationAnswer.updateMany': 1,
      'scholarshipApplication.updateMany': 1,
      'virtualRegistration.updateMany': 1,
      'ticketOrder.updateMany': 1,
      'groupSeat.updateMany': 1,
      'cfpSubmission.updateMany': 1,
      'speakerComm.updateMany': 1,
      'dataSubjectRequest.update': 2,
      'auditLog.create': 2,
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
          // Request creation runs before the transaction. The tx object
          // reuses that outer mock, so its call count is not an in-tx write.
          if (model === 'dataSubjectRequest' && method === 'create') continue;
          const calls = tx[model]?.[method]?.mock.calls.length ?? 0;
          if (calls > 0) counts[`${model}.${method}`] = calls;
        }
      }
      return counts;
    };

    expect(histogram(small.db)).toEqual(expectedWrites);
    expect(histogram(large.db)).toEqual(expectedWrites);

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
      expect(regCall).toHaveLength(1);
      expect(
        [...(regCall[0][0] as { where: { id: { in: string[] } } }).where.id.in].sort()
      ).toEqual(regIds);
      const answerCall = db._lastTx?.registrationAnswer.updateMany.mock.calls ?? [];
      expect(
        [
          ...(
            answerCall[0][0] as { where: { id: { in: string[] } } }
          ).where.id.in,
        ].sort()
      ).toEqual(regIds.map((id) => id.replace(/^reg_/, 'ans_')));

      for (const [model, prefix] of [
        ['scholarshipApplication', 'sch'],
        ['virtualRegistration', 'virt'],
        ['ticketOrder', 'ord'],
        ['cfpSubmission', 'cfp'],
        ['speakerComm', 'comm'],
      ] as const) {
        const calls = db._lastTx?.[model]?.updateMany?.mock.calls ?? [];
        expect(calls, model).toHaveLength(1);
        const ids = [
          ...(calls[0][0] as { where: { id: { in: string[] } } }).where.id.in,
        ].sort();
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
      expect(db._lastTx?.groupSeat?.updateMany?.mock.calls ?? []).toHaveLength(1);
      expect(
        db._state.seats
          .filter((row) => row.id !== 'seat_grace')
          .every((row) => row.inviteEmail === adaErased)
      ).toBe(true);
      expect(db._state.cfps.find((row) => row.id === 'cfp_grace')?.bio).toBe('navy');
      expect(db._state.comms.find((row) => row.id === 'comm_grace')?.body).toBe(
        'other'
      );
      expect(
        db._state.virtuals.find((row) => row.id === 'virt_grace')?.organization
      ).toBe('Navy');
    }
  });

  it('keeps one volunteer update per profile while registrations share a payload', async () => {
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
    expect(db._lastTx?.registration.updateMany.mock.calls).toHaveLength(1);
    expect(db._lastTx?.volunteerProfile.update.mock.calls).toHaveLength(3);
    expect(db._lastTx?.volunteerProfile.updateMany.mock.calls).toHaveLength(0);
    const aliases = ['vp_a', 'vp_b', 'vp_c'].map(
      (id) => db._state.volunteerProfiles.find((row) => row.id === id)?.email
    );
    expect(new Set(aliases).size).toBe(3);
  });

  it('adds each updateMany count and refuses a write that does not report one', async () => {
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
    const inflated = await eraseDataSubject(counted, ERASE_INPUT);
    expect(inflated.registrationsUpdated).toBe(13);
    expect(counted._state.registrations.every((row) => row.email === anonymizeEmail('ada@example.com'))).toBe(true);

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
      /row count/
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

describe('erasure coverage wire-up', () => {
  it('erases CRM, consent, and activity through eraseDataSubject and exports them', async () => {
    const db = createMockDb({
      registrations: [makeReg()],
      coverage: {
        crmContact: [
          {
            id: 'crm_ada',
            email: 'ada@example.com',
            firstName: 'Ada',
            lastName: 'Lovelace',
            phone: '+15551212',
            companyName: 'Engines',
            jobTitle: 'Math',
            tags: ['vip'],
            roleHints: ['speaker'],
          },
          {
            id: 'crm_grace',
            email: 'grace@example.com',
            firstName: 'Grace',
            lastName: 'Hopper',
            phone: '+15559999',
            tags: [],
            roleHints: [],
          },
        ],
        crmContactLink: [
          { id: 'link_ada', contactId: 'crm_ada', subjectId: 'reg_subject' },
          { id: 'link_grace', contactId: 'crm_grace', subjectId: 'reg_other' },
        ],
        crmContactEnrichment: [
          {
            id: 'enr_ada',
            contactId: 'crm_ada',
            companyName: 'Engines',
            jobTitle: 'Math',
            linkedInUrl: 'https://linkedin.com/in/ada',
            companySize: '1-10',
            industry: 'Computing',
            raw: { email: 'ada@example.com' },
          },
          {
            id: 'enr_grace',
            contactId: 'crm_grace',
            companyName: 'Navy',
            jobTitle: 'Admiral',
            linkedInUrl: 'https://linkedin.com/in/grace',
            companySize: '1000',
            industry: 'Navy',
            raw: { email: 'grace@example.com' },
          },
        ],
        attendeeConsent: [
          {
            id: 'con_ada',
            attendeeEmail: 'Ada@Example.com',
            clerkUserId: 'user_subject',
            sourceIp: '1.1.1.1',
            consentText: 'template stays',
          },
          {
            id: 'con_grace',
            attendeeEmail: 'grace@example.com',
            clerkUserId: 'user_other',
            sourceIp: '2.2.2.2',
            consentText: 'template stays',
          },
        ],
        commPreference: [
          {
            id: 'pref_ada',
            email: 'ada@example.com',
            phone: '+15551212',
            firstName: 'Ada',
            lastName: 'Lovelace',
            clerkUserId: 'user_subject',
          },
        ],
        domainEvent: [
          {
            id: 'evt_ada',
            payload: { email: 'ada@example.com', summary: 'Ada Lovelace registered' },
            actorId: 'user_subject',
          },
          {
            id: 'evt_grace',
            payload: { email: 'grace@example.com', summary: 'Grace Hopper registered' },
            actorId: 'user_other',
          },
        ],
      },
    });
    db._state.requests.push({
      id: 'old_plain',
      subjectEmail: 'ada@example.com',
      status: 'COMPLETED',
      type: 'ERASURE',
    });

    const erased = await eraseDataSubject(db, ERASE_INPUT);
    expect(erased.coverageUpdated).toBeGreaterThan(0);
    const alias = anonymizeEmail('ada@example.com');
    const contacts = db._state.coverage.get('crmContact') ?? [];
    expect(contacts.find((row) => row.id === 'crm_ada')).toMatchObject({
      email: volunteerErasedAlias('ada@example.com', 'crm_ada'),
      firstName: REDACTED_NAME,
      lastName: REDACTED_NAME,
      phone: null,
      tags: [],
      roleHints: [],
    });
    expect(contacts.find((row) => row.id === 'crm_grace')).toMatchObject({
      email: 'grace@example.com',
      firstName: 'Grace',
    });
    const consent = db._state.coverage.get('attendeeConsent') ?? [];
    expect(consent.find((row) => row.id === 'con_ada')).toMatchObject({
      attendeeEmail: alias,
      sourceIp: null,
      consentText: 'template stays',
    });
    expect(consent.find((row) => row.id === 'con_grace')?.attendeeEmail).toBe(
      'grace@example.com',
    );
    const activity = db._state.coverage.get('domainEvent') ?? [];
    const adaEvent = activity.find((row) => row.id === 'evt_ada');
    expect(JSON.stringify(adaEvent?.payload)).toContain('ada@example.com');
    expect(adaEvent?.actorId).toBe('user_subject');
    const graceEvent = activity.find((row) => row.id === 'evt_grace');
    expect(JSON.stringify(graceEvent?.payload)).toContain('grace@example.com');
    expect(graceEvent?.actorId).toBe('user_other');
    expect(db._state.coverage.get('crmContactLink')?.find((row) => row.id === 'link_ada')?.contactId).toBe(
      'crm_ada',
    );
    const enrichment = db._state.coverage.get('crmContactEnrichment') ?? [];
    expect(enrichment.find((row) => row.id === 'enr_ada')).toMatchObject({
      companyName: null,
      jobTitle: null,
      linkedInUrl: null,
      industry: null,
    });
    expect(enrichment.find((row) => row.id === 'enr_grace')).toMatchObject({
      companyName: 'Navy',
      linkedInUrl: 'https://linkedin.com/in/grace',
    });
    expect(JSON.stringify(enrichment.find((row) => row.id === 'enr_ada')?.raw)).not.toContain(
      'ada@example.com',
    );
    const ledger = subjectLedgerKey('ada@example.com');
    expect(db._state.requests.find((row) => row.id === 'old_plain')?.subjectEmail).toBe(ledger);
    expect(db._state.requests.every((row) => row.subjectEmail === ledger)).toBe(true);
    expect(JSON.stringify(db._state.audits[0]?.diff)).not.toContain('ada@example.com');

    const again = await eraseDataSubject(db, ERASE_INPUT);
    expect(again.coverageUpdated).toBe(0);
    expect(again.alreadyErased).toBe(true);
    expect(contacts.find((row) => row.id === 'crm_ada')?.email).toBe(volunteerErasedAlias('ada@example.com', 'crm_ada'));

    const exported = await exportDataSubject(db, {
      subjectEmail: 'ada@example.com',
      requestedByClerkId: 'admin_1',
    });
    expect(exported.alreadyEmpty).toBe(false);
    expect(exported.bundle.subjectEmail).toBe('ada@example.com');
    expect(
      (exported.bundle.coverage.CrmContact as Array<{ id: string }>).map((row) => row.id),
    ).toEqual(['crm_ada']);
    expect(
      (exported.bundle.coverage.CrmContactLink as Array<{ id: string }>).map((row) => row.id),
    ).toEqual(['link_ada']);
    expect(
      (exported.bundle.coverage.CrmContactEnrichment as Array<{ id: string }>).map((row) => row.id),
    ).toEqual(['enr_ada']);
    expect(JSON.stringify(exported.bundle.coverage)).not.toContain('grace@example.com');
    expect(db._state.requests.at(-1)?.subjectEmail).toBe(ledger);
  });

  it('exports and erases a DirectoryProfile keyed only by the subject registration id', async () => {
    const graceBio = 'Grace writes about compilers';
    const db = createMockDb({
      registrations: [makeReg(), makeOtherReg()],
      coverage: {
        directoryProfile: [
          {
            id: 'dir_ada',
            registrationId: 'reg_subject',
            visible: true,
            bio: 'Ada writes about engines',
            interests: ['math'],
            photoUrl: 'https://cdn.example/ada.jpg',
            xHandle: 'ada',
            linkedinUrl: 'https://linkedin.com/in/ada',
            websiteUrl: 'https://ada.example',
            githubUrl: 'ada-gh',
          },
          {
            id: 'dir_grace',
            registrationId: 'reg_other',
            visible: true,
            bio: graceBio,
            interests: ['cobol'],
            photoUrl: 'https://cdn.example/grace.jpg',
            xHandle: 'grace',
            linkedinUrl: null,
            websiteUrl: null,
            githubUrl: null,
          },
        ],
      },
    });

    const exported = await exportDataSubject(db, {
      subjectEmail: 'ada@example.com',
      requestedByClerkId: 'admin_1',
    });
    const profiles = exported.bundle.coverage.DirectoryProfile as Array<{ id: string; bio: string }>;
    expect(profiles.map((row) => row.id)).toEqual(['dir_ada']);
    expect(profiles[0]?.bio).toBe('Ada writes about engines');
    expect(JSON.stringify(exported.bundle)).not.toContain(graceBio);
    expect(JSON.stringify(exported.bundle)).not.toContain('reg_other');

    const erased = await eraseDataSubject(db, ERASE_INPUT);
    expect(erased.coverageUpdated).toBeGreaterThan(0);
    const stored = db._state.coverage.get('directoryProfile') ?? [];
    expect(stored.find((row) => row.id === 'dir_ada')).toMatchObject({
      registrationId: 'reg_subject',
      bio: '[redacted]',
      interests: [],
      photoUrl: null,
      xHandle: null,
      linkedinUrl: null,
      websiteUrl: null,
      githubUrl: null,
    });
    expect(stored.find((row) => row.id === 'dir_grace')).toMatchObject({
      registrationId: 'reg_other',
      bio: graceBio,
      interests: ['cobol'],
      photoUrl: 'https://cdn.example/grace.jpg',
      xHandle: 'grace',
    });
  });

  it('refuses erasure when the key is missing and writes nothing', async () => {
    const previous = process.env.DATA_SUBJECT_ERASURE_KEY;
    delete process.env.DATA_SUBJECT_ERASURE_KEY;
    try {
      const db = createMockDb({
        registrations: [makeReg()],
        coverage: {
          crmContact: [
            {
              id: 'crm_ada',
              email: 'ada@example.com',
              firstName: 'Ada',
              lastName: 'Lovelace',
              phone: null,
              tags: [],
              roleHints: [],
            },
          ],
        },
      });
      await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toThrow(/DATA_SUBJECT_ERASURE_KEY/);
      expect(db.dataSubjectRequest.create).not.toHaveBeenCalled();
      expect(db._state.requests).toHaveLength(0);
      expect(db._state.registrations[0]?.email).toBe('ada@example.com');
      expect(db._state.coverage.get('crmContact')?.[0]?.email).toBe('ada@example.com');
    } finally {
      if (previous === undefined) delete process.env.DATA_SUBJECT_ERASURE_KEY;
      else process.env.DATA_SUBJECT_ERASURE_KEY = previous;
    }
  });
});


describe('round 20 phone-owned volunteer profiles', () => {
  const input = { subjectEmail: 'ada@example.com', subjectPhone: '+15551212', requestedByClerkId: 'admin', confirm: true as const };
  function fixture() {
    const own = makeVolunteerProfile({ email: 'alternate@example.com', emailNormalized: 'alternate@example.com', phone: '+1 (555) 1212' });
    const other = makeVolunteerProfile({ id: 'vp_other', email: 'grace@example.com', emailNormalized: 'grace@example.com', phone: '+15559999' });
    const db = createMockDb({ volunteerProfiles: [own, other] });
    // SQL lookup returns ids, and normal delegates perform the same id reread as production.
    Object.assign(db, { $queryRaw: async (query: { sql: string; values: string[][] }) => {
      if (!query.sql.includes('FROM "VolunteerProfile"')) return [];
      return db._state.volunteerProfiles.filter((row) => {
        if (query.sql.includes('regexp_replace')) return query.values[0]?.includes(String(row.phone ?? '').replace(/[^0-9]/g, ''));
        return query.values[0]?.includes(String(row.email).toLowerCase());
      }).map((row) => ({ id: row.id }));
    } });
    return { db, other };
  }
  it('exports the profile identified only by normalized request phone', async () => {
    const { db } = fixture();
    const result = await exportDataSubject(db as unknown as DataSubjectTransactionalDb, input);
    expect((result.bundle.volunteerProfiles as Array<{ id: string }>).map((row) => row.id)).toEqual(['vp_subject']);
  });
  it('erases the phone-only profile while preserving a different phone', async () => {
    const { db, other } = fixture();
    await eraseDataSubject(db as unknown as DataSubjectTransactionalDb, input);
    expect(db._state.volunteerProfiles.find((row) => row.id === 'vp_subject')).toMatchObject({
      name: REDACTED_NAME, phone: null, email: volunteerErasedAlias(input.subjectEmail, 'vp_subject'),
    });
    expect(db._state.volunteerProfiles.find((row) => row.id === 'vp_other')).toEqual(other);
  });
});

describe('completion checks every field cleared by the write', () => {
  it.each([
    ['scholarships', 'careerSituation', 'ScholarshipApplication'],
    ['cfps', 'bio', 'CfpSubmission'],
    ['virtuals', 'organization', 'VirtualRegistration'],
    ['comms', 'body', 'SpeakerComm'],
    ['comms', 'subject', 'SpeakerComm'],
  ] as const)('erases residual %s.%s and only then completes (%s)', async (table, field, _model) => {
    const alias = anonymizeEmail('ada@example.com');
    const row = { id: 'residual', email: alias, firstName: REDACTED_NAME, lastName: REDACTED_NAME,
      phone: null, recipientEmail: alias, recipientName: REDACTED_NAME, [field]: 'still personal' };
    const db = createMockDb({ [table]: [row] });
    await eraseDataSubject(db, ERASE_INPUT);
    expect(db._state[table][0][field]).not.toBe('still personal');
    expect(db._state.requests.at(-1)?.status).toBe('COMPLETED');
    const again = await eraseDataSubject(db, ERASE_INPUT);
    expect(again.alreadyErased).toBe(true);
  });
});

it('omits another invitee nested group seat while keeping the subject seat', async () => {
  const db = createMockDb({ registrations: [
    makeReg({ id: 'own', groupSeat: { id: 'seat_own', inviteEmail: 'ADA@example.com' } }),
    makeReg({ id: 'foreign', groupSeat: { id: 'seat_foreign', inviteEmail: 'grace@example.com' } }),
  ] });
  const result = await exportDataSubject(db, { subjectEmail: 'ada@example.com', requestedByClerkId: null });
  expect((result.bundle.registrations as Array<{ id: string; groupSeat: unknown }>).find((row) => row.id === 'own')?.groupSeat).toMatchObject({ id: 'seat_own' });
  expect((result.bundle.registrations as Array<{ id: string; groupSeat: unknown }>).find((row) => row.id === 'foreign')?.groupSeat).toBeNull();
});

it('preserves watchdog retirement and prevents a retired erasure from writing', async () => {
  const db = createMockDb({ registrations: [makeReg()] });
  const inner = vi.mocked(db.$transaction).getMockImplementation()!;
  let flagged = false;
  vi.mocked(db.$transaction).mockImplementation(async (fn, options) => {
    if (!flagged) {
      flagged = true;
      db._state.requests[0].status = 'FAILED';
      db._state.audits.push({ id: 'watchdog', action: 'data_subject.watchdog_failed',
        entityType: 'DataSubjectRequest', entityId: db._state.requests[0].id, diff: { to: 'FAILED' } });
    }
    return inner(fn, options);
  });
  await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toThrow(/claim.*retired/i);
  expect(db._state.requests[0].status).toBe('FAILED');
  expect(db._state.registrations[0]).toEqual(makeReg());
  expect(db._state.audits.map((row) => row.action)).toEqual(['data_subject.watchdog_failed']);
});

it('pending checks cover every field in every primary erasure payload', async () => {
  const { PRIMARY_ERASURE_DATA } = await import('../../src/lib/data-subject-rights/erasure-data');
  const { pendingTargets } = await import('../../src/lib/data-subject-rights/volunteers');
  const aliases = subjectEmailLookupValues('ada@example.com');
  const row = { id: 'guard', email: aliases[0]!, recipientEmail: aliases[0]!,
    subject: 'live', purchaserEmail: aliases[0]!, billingEmail: aliases[0]!,
    billingCompany: 'live', inviteEmail: aliases[0]! };
  const tables = { Registration: 'registrations', RegistrationAnswer: 'answers',
    ScholarshipApplication: 'scholarships', VirtualRegistration: 'virtuals',
    TicketOrder: 'orders', GroupSeat: 'seats', CfpSubmission: 'cfps', SpeakerComm: 'comms',
    VolunteerProfile: 'profiles', VolunteerBenefitGrant: 'grants' } as const;
  for (const [model, field] of Object.entries(tables)) {
    const factory = PRIMARY_ERASURE_DATA[model as keyof typeof PRIMARY_ERASURE_DATA];
    const data = ['VolunteerProfile', 'Registration', 'ScholarshipApplication'].includes(model)
      ? (factory as (value: typeof row, subjectEmail: string) => object)(row, 'ada@example.com')
      : (factory as (value: typeof row, emails: readonly string[]) => object)(row, aliases);
    const erased = { ...row, ...data };
    const check = (value: object) => {
      const targets = Object.fromEntries(Object.values(tables).map((key) => [key, key === field ? [value] : []]));
      return pendingTargets(targets as unknown as Parameters<typeof pendingTargets>[0], aliases)[model as keyof typeof tables];
    };
    expect(check(erased), model).toEqual([]);
    for (const [column, value] of Object.entries(data)) {
      const live = Array.isArray(value) ? ['personal'] : value === null ? 'personal' :
        column.toLowerCase().includes('email') ? 'ada@example.com' : 'personal';
      expect(check({ ...erased, [column]: live }), `${model}.${column}`).toEqual(['guard']);
    }
  }
});

describe.each(['Registration', 'ScholarshipApplication'] as const)('phone-only %s', (model) => {
  const input = { ...ERASE_INPUT, subjectPhone: '+15551212' };
  function fixture() {
    const own = model === 'Registration'
      ? makeReg({ email: 'alternate@example.com', clerkUserId: null, phone: '+1 (555) 1212' })
      : makeScholarship({ email: 'alternate@example.com', phone: '+1 (555) 1212' });
    const other = { ...own, id: 'other_phone', email: 'grace@example.com', phone: '+15559999', ...(model === 'Registration' ? { answers: [] } : {}) };
    const table: 'registrations' | 'scholarships' = model === 'Registration' ? 'registrations' : 'scholarships';
    const db = createMockDb({ [table]: [own, other] });
    Object.assign(db, { $queryRaw: async (query: { sql: string; values: string[][] }) => {
      if (!query.sql.includes(`FROM "${model}"`)) return [];
      return db._state[table].filter((row) => query.values[0]?.includes(
        query.sql.includes('regexp_replace') ? String(row.phone ?? '').replace(/[^0-9]/g, '') : String(row.email).toLowerCase(),
      )).map((row) => ({ id: row.id }));
    } });
    return { db, table: table as 'registrations' | 'scholarships', own, other };
  }
  it('exports the row matching only the supplied phone', async () => {
    const { db, own } = fixture();
    const result = await exportDataSubject(db, input);
    const rows = model === 'Registration' ? result.bundle.registrations : result.bundle.scholarshipApplications;
    expect((rows as Array<{ id: string }>).map((row) => row.id)).toEqual([own.id]);
  });
  it('repairs residual data on an email-only rerun after phone erasure', async () => {
    const { db, table, own, other } = fixture();
    await eraseDataSubject(db, input);
    const erased = db._state[table].find((row) => row.id === own.id)!;
    erased.organization = 'Reintroduced personal organization';
    await eraseDataSubject(db, ERASE_INPUT);
    expect(db._state[table].find((row) => row.id === own.id)?.organization).toBeNull();
    expect(db._state[table].find((row) => row.id === other.id)).toEqual(other);
  });
  it('erases only the row matching the supplied phone', async () => {
    const { db, table, own, other } = fixture();
    await eraseDataSubject(db, input);
    expect(db._state[table].find((row) => row.id === own.id)?.phone).toBeNull();
    expect(db._state[table].find((row) => row.id === other.id)).toEqual(other);
  });
});

it('records verified completion without claiming a watchdog failure happened', async () => {
  const db = createMockDb({ registrations: [makeReg()] });
  await eraseDataSubject(db, ERASE_INPUT);
  expect(db._state.audits).toContainEqual(expect.objectContaining({
    action: 'data_subject.erasure_verified', entityId: db._state.requests[0].id,
  }));
  expect(db._state.audits.some((row) => row.action === 'data_subject.watchdog_superseded')).toBe(false);
});


it('reports a speaker-communication-only export as populated', async () => {
  const db = createMockDb({ comms: [{ id: 'comm_only', recipientEmail: 'ada@example.com', subject: 'Hello', body: 'Ada message' }] });
  const result = await exportDataSubject(db, ERASE_INPUT);
  expect(result.bundle.speakerComms).toHaveLength(1);
  expect(result.alreadyEmpty).toBe(false);
});


it('resolves verified identity before acquiring the export snapshot connection', async () => {
  const db = createMockDb({ registrations: [makeReg()] });
  let lookups = 0;
  setIdentityProviderForTests(verifiedClerkProvider(() => {
    lookups++;
    expect(db.$transaction).not.toHaveBeenCalled();
    return ['user_subject'];
  }));
  const result = await exportDataSubject(db, ERASE_INPUT);
  expect(lookups).toBe(1);
  expect(result.bundle.subjectClerkUserIds).toEqual(['user_subject']);
  expect(result.bundle.registrations).toHaveLength(1);
});


describe('round 22 erasure regressions', () => {
  it('does not export or erase a foreign virtual attendee linked to an owned registration', async () => {
    const virtual = { id: 'foreign_virtual', email: 'grace@example.com', registrationId: 'reg_subject',
      firstName: 'Grace', lastName: 'Hopper', organization: 'Navy' };
    const db = createMockDb({ registrations: [makeReg()], virtuals: [virtual] });
    const exported = await exportDataSubject(db, ERASE_INPUT);
    expect(JSON.stringify(exported.bundle)).not.toContain('foreign_virtual');
    await eraseDataSubject(db, ERASE_INPUT);
    expect(db._state.virtuals).toEqual([virtual]);
  });

  it('rediscovers a late plaintext export ledger row before completing', async () => {
    const db = createMockDb({ registrations: [makeReg()] });
    db._beforeCommit = (tables) => {
      tables.requests.push({ id: 'legacy_export_late', subjectEmail: 'ada@example.com',
        type: 'EXPORT', status: 'PROCESSING', updatedAt: new Date('2026-01-01') });
    };
    await eraseDataSubject(db, ERASE_INPUT);
    expect(db._state.requests.find((row) => row.id === 'legacy_export_late')).toMatchObject({
      subjectEmail: subjectLedgerKey('ada@example.com'), updatedAt: new Date('2026-01-01'), status: 'PROCESSING',
    });
  });

  it('keeps late answers reachable after erasing a phone-only parent with an alternate alias', async () => {
    const db = createMockDb({ registrations: [makeReg({ email: anonymizeEmail('alternate@example.com'),
      clerkUserId: null, phone: '+15551212' })] });
    db._beforeCommit = (tables) => {
      tables.registrations[0].answers.push({ ...makeReg().answers[0], id: 'late_phone_answer', value: 'medical notes' });
    };
    await eraseDataSubject(db, { ...ERASE_INPUT, subjectPhone: '+15551212' });
    expect(db._state.registrations[0].answers.every((answer) => answer.value === '[redacted]')).toBe(true);
    expect(db._state.registrations[0].email).toBe(anonymizeEmail('ada@example.com'));
    db._state.registrations[0].answers[0].value = 'retry notes';
    await eraseDataSubject(db, ERASE_INPUT);
    expect(db._state.registrations[0].answers[0].value).toBe('[redacted]');
  });

  it('stops before writing when the erasure claim has been retired', async () => {
    const db = createMockDb({ registrations: [makeReg()] });
    const inner = vi.mocked(db.$transaction).getMockImplementation()!;
    vi.mocked(db.$transaction).mockImplementation(async (fn, options) => {
      Object.assign(db._state.requests[0], { status: 'FAILED', activeErasureKey: null });
      return inner(fn, options);
    });
    await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toThrow(/claim.*retired/i);
    expect(db._state.registrations[0]).toEqual(makeReg());
    expect(db._state.requests[0].status).toBe('FAILED');
    expect(db._state.audits).toEqual([]);
  });

  it('verifies primary, coverage, and ledger rows in one RepeatableRead snapshot', async () => {
    const db = createMockDb({ registrations: [makeReg()] });
    const inner = vi.mocked(db.$transaction).getMockImplementation()!;
    let snapshots = 0;
    vi.mocked(db.$transaction).mockImplementation(async (fn, options) => inner(async (tx) => {
      const result = await fn(tx);
      if (options?.isolationLevel === 'RepeatableRead') {
        snapshots++;
        expect(tx.registration.findMany).toHaveBeenCalled();
        expect(tx.dataSubjectRequest.findMany).toHaveBeenCalled();
        expect(tx.auditLog.findMany).toHaveBeenCalled();
        expect(tx.registration.updateMany).not.toHaveBeenCalled();
        expect(tx.dataSubjectRequest.update).not.toHaveBeenCalled();
      }
      return result;
    }, options));
    await eraseDataSubject(db, ERASE_INPUT);
    expect(snapshots).toBe(1);
  });
});


it('does not complete a claim retired after its verification snapshot', async () => {
  const db = createMockDb({ registrations: [makeReg()] });
  const inner = vi.mocked(db.$transaction).getMockImplementation()!;
  vi.mocked(db.$transaction).mockImplementation(async (fn, options) => {
    const result = await inner(fn, options);
    if (options?.isolationLevel === 'RepeatableRead') {
      Object.assign(db._state.requests[0], { status: 'FAILED', activeErasureKey: null });
    }
    return result;
  });
  await expect(eraseDataSubject(db, ERASE_INPUT)).rejects.toThrow(/claim.*retired/i);
  expect(db._state.requests[0].status).toBe('FAILED');
  expect(db._state.audits.some((row) => row.action === 'data_subject.erasure_verified')).toBe(false);
});
