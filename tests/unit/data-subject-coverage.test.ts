/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';

import {
  anonymizeEmail,
  claimSubjectLedger,
  isAnonymizedEmail,
  legacyAnonymizeEmail,
  normalizeSubjectEmail,
} from '../../src/lib/data-subject-rights/alias';
import {
  eraseSubjectCoverage,
  exportSubjectCoverage,
  type CoverageContext,
} from '../../src/lib/data-subject-rights/coverage';
import {
  COVERAGE_MODELS,
  type CoverageModel,
} from '../../src/lib/data-subject-rights/coverage-models';
import { REDACTED_NAME } from '../../src/lib/data-subject-rights/subject';

const ADA = 'ada@example.com';
const GRACE = 'grace@example.com';

const ANCHOR: Record<string, string> = {
  registration: 'anchor_registration',
  clerk: 'anchor_clerk',
  contact: 'anchor_contact',
  cfp: 'anchor_cfp',
  volunteer: 'anchor_volunteer',
  chat: 'anchor_chat',
  case: 'anchor_case',
  subject: 'anchor_contact',
};

const CTX: CoverageContext = {
  subjectEmail: ADA,
  registrationIds: [ANCHOR.registration!],
  clerkIds: [ANCHOR.clerk!],
  cfpIds: [ANCHOR.cfp!],
  volunteerIds: [ANCHOR.volunteer!],
  phones: ['+15551212'],
};

type Row = Record<string, unknown> & { id: string };

function clauseMatches(row: Row, clause: Record<string, unknown>): boolean {
  return Object.entries(clause).every(([key, spec]) => {
    const value = row[key];
    if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
      const check = spec as { equals?: unknown; in?: string[]; has?: unknown };
      if ('equals' in check) {
        return typeof value === 'string' && value.toLowerCase() === String(check.equals).toLowerCase();
      }
      if ('in' in check) return typeof value === 'string' && (check.in ?? []).includes(value);
      if ('has' in check) return Array.isArray(value) && value.includes(check.has);
      return false;
    }
    return value === spec;
  });
}

function page(rows: Row[], args: { where?: unknown; take?: number; cursor?: { id?: string }; skip?: number }) {
  let matched = rows;
  const where = args.where as { OR?: Array<Record<string, unknown>> } | undefined;
  if (where?.OR) {
    matched = rows.filter((row) => where.OR!.some((clause) => clauseMatches(row, clause)));
  }
  matched = [...matched].sort((a, b) => a.id.localeCompare(b.id));
  if (args.cursor?.id) {
    const index = matched.findIndex((row) => row.id === args.cursor?.id);
    matched = matched.slice(index + 1);
  }
  return matched.slice(0, args.take ?? matched.length);
}

function dbFor(seed: Record<string, Row[]>) {
  const tables = new Map<string, Row[]>();
  const calls = new Map<string, number>();
  for (const spec of COVERAGE_MODELS) {
    tables.set(spec.delegate, (seed[spec.delegate] ?? []).map((row) => ({ ...row })));
  }
  const db: Record<string, unknown> = {};
  for (const [name, rows] of tables) {
    db[name] = {
      findMany: async (args: { where?: unknown; take?: number; cursor?: { id?: string } }) => {
        calls.set(name, (calls.get(name) ?? 0) + 1);
        return page(rows, args);
      },
      updateMany: async ({ where, data }: { where: { id: { in: string[] } }; data: Row }) => {
        const ids = new Set(where.id.in);
        let count = 0;
        for (let index = 0; index < rows.length; index += 1) {
          if (ids.has(rows[index]!.id)) {
            rows[index] = { ...rows[index]!, ...data };
            count += 1;
          }
        }
        return { count };
      },
    };
  }
  return { db, tables, calls };
}

function fill(spec: CoverageModel, who: 'ada' | 'grace'): Row {
  const email = who === 'ada' ? ADA : GRACE;
  const row: Row = { id: `${spec.delegate}_${who}` };
  for (const field of spec.email ?? []) row[field] = email;
  for (const field of spec.emailList ?? []) row[field] = [email, 'other@example.com'];
  for (const [field, anchor, kindField, kindValue] of spec.id ?? []) {
    row[field] = who === 'ada' ? ANCHOR[anchor] : `other_${anchor}`;
    if (kindField && kindValue) row[kindField] = kindValue;
  }
  for (const [key, op] of Object.entries(spec.redact)) {
    if (row[key] !== undefined) continue;
    if (key === 'actorId') {
      row[key] = who === 'ada' ? ANCHOR.clerk : 'other_clerk';
      continue;
    }
    if (op === 'aliasAny') row[key] = email;
    else if (op === 'name') row[key] = who === 'ada' ? 'Ada Lovelace' : 'Grace Hopper';
    else if (op === 'text') row[key] = who === 'ada' ? 'notes about Ada' : 'notes about Grace';
    else if (op === 'null' || op === 'token') row[key] = `live-${who}`;
    else if (op === 'empty') row[key] = ['tag'];
    else if (op === 'off') row[key] = true;
    else if (op === 'json') row[key] = { email, note: who === 'ada' ? 'Ada Lovelace' : 'Grace Hopper' };
    else if (op === 'alias') row[key] = email;
    else if (op === 'emails') row[key] = [email, 'other@example.com'];
  }
  if (spec.scan) {
    const jsonKey = Object.entries(spec.redact).find(([, op]) => op === 'json')?.[0] ?? 'payload';
    row[jsonKey] = { email, note: who === 'ada' ? 'Ada Lovelace' : 'Grace Hopper' };
  }
  return row;
}

function parents(spec: CoverageModel): Record<string, Row[]> {
  const anchors = new Set((spec.id ?? []).map(([, anchor]) => anchor));
  const extra: Record<string, Row[]> = {};
  if ((anchors.has('contact') || anchors.has('subject')) && spec.delegate !== 'crmContact') {
    extra.crmContact = [
      {
        id: ANCHOR.contact!,
        email: ADA,
        firstName: 'Ada',
        lastName: 'Lovelace',
        phone: null,
        tags: [],
        roleHints: [],
      },
    ];
  }
  if (anchors.has('chat') && spec.delegate !== 'supportChat') {
    extra.supportChat = [{ id: ANCHOR.chat!, visitorEmail: ADA, visitorName: 'Ada Lovelace' }];
  }
  if (anchors.has('case') && spec.delegate !== 'supportCase') {
    extra.supportCase = [
      {
        id: ANCHOR.case!,
        fromEmail: ADA,
        fromName: 'Ada Lovelace',
        subject: 'hello',
        csatComment: null,
      },
    ];
  }
  return extra;
}

function changed(spec: CoverageModel, before: Row, after: Row): boolean {
  const alias = anonymizeEmail(ADA);
  for (const [key, op] of Object.entries(spec.redact)) {
    const value = after[key];
    if (op === 'alias' || op === 'aliasAny') {
      const original = before[key];
      if (typeof original === 'string' && original.length > 0) {
        if (isAnonymizedEmail(original)) {
          if (value !== normalizeSubjectEmail(original)) return false;
        } else if (op === 'aliasAny' || original.toLowerCase() === ADA) {
          if (value !== alias) return false;
        }
      }
    } else if (op === 'name' && typeof before[key] === 'string' && before[key] !== '') {
      if (value !== REDACTED_NAME) return false;
    } else if (op === 'text' && typeof before[key] === 'string' && before[key] !== '') {
      if (value !== '[redacted]') return false;
    } else if (op === 'null' && before[key] != null && value !== null) return false;
    else if (op === 'empty' && JSON.stringify(value) !== '[]') return false;
    else if (op === 'token') {
      if (typeof value !== 'string' || !/^erased\.[0-9a-f]{64}$/.test(value)) return false;
      if (value === before[key]) return false;
    }
    else if (op === 'off' && value !== false) return false;
    else if (op === 'json') {
      const blob = JSON.stringify(value);
      if (blob.includes(ADA)) return false;
    } else if (op === 'emails') {
      const blob = JSON.stringify(value);
      if (blob.includes(ADA)) return false;
      if (typeof before[key] !== 'string' && !blob.includes('other@example.com')) return false;
    }
  }
  return Object.keys(spec.redact).length > 0;
}

describe('subject coverage engine', () => {
  it('redacts each inventoried model, leaves the neighbor, and is idempotent', async () => {
    expect(COVERAGE_MODELS.length).toBeGreaterThan(10);
    for (const spec of COVERAGE_MODELS) {
      const subject = fill(spec, 'ada');
      const other = fill(spec, 'grace');
      const seed = { ...parents(spec), [spec.delegate]: [subject, other] };
      const { db, tables } = dbFor(seed);
      const beforeOther = JSON.stringify(other);
      const exported = await exportSubjectCoverage(db, CTX);
      const exportedIds = (exported[spec.model] ?? []).map((row) => row.id);
      expect(exportedIds, spec.model).toContain(subject.id);
      expect(exportedIds, spec.model).not.toContain(other.id);
      const updated = await eraseSubjectCoverage(db, CTX);
      const rows = tables.get(spec.delegate) ?? [];
      const ada = rows.find((row) => row.id === subject.id)!;
      const grace = rows.find((row) => row.id === other.id)!;
      expect(JSON.stringify(grace), spec.model).toBe(beforeOther);
      if (Object.keys(spec.redact).length === 0) {
        expect(JSON.stringify(ada), spec.model).toBe(JSON.stringify(subject));
        expect(updated, spec.model).toBeGreaterThanOrEqual(0);
      } else {
        expect(changed(spec, subject, ada), spec.model).toBe(true);
        expect(updated, spec.model).toBeGreaterThan(0);
      }
      expect(await eraseSubjectCoverage(db, CTX), spec.model).toBe(0);
      expect(JSON.stringify(rows.find((row) => row.id === subject.id)), spec.model).toBe(
        JSON.stringify(ada),
      );
    }
  });

  it('keeps an unsalted alias in place and still finds it', async () => {
    const legacy = legacyAnonymizeEmail(ADA);
    const { db, tables } = dbFor({
      crmContact: [
        {
          id: 'crm_legacy',
          email: legacy,
          firstName: 'Ada',
          lastName: 'Lovelace',
          phone: null,
          tags: [],
          roleHints: [],
        },
      ],
    });
    const exported = await exportSubjectCoverage(db, CTX);
    expect(exported.CrmContact?.map((row) => row.id)).toEqual(['crm_legacy']);
    await eraseSubjectCoverage(db, CTX);
    expect(tables.get('crmContact')?.[0]?.email).toBe(legacy);
    expect(tables.get('crmContact')?.[0]?.firstName).toBe(REDACTED_NAME);
    expect(await eraseSubjectCoverage(db, CTX)).toBe(0);
    expect(tables.get('crmContact')?.[0]?.email).toBe(legacy);
  });

  it('throws when the key is missing before it reads a table', async () => {
    const previous = process.env.DATA_SUBJECT_ERASURE_KEY;
    delete process.env.DATA_SUBJECT_ERASURE_KEY;
    try {
      const { db, tables, calls } = dbFor({
        crmContact: [
          {
            id: 'crm_ada',
            email: ADA,
            firstName: 'Ada',
            lastName: 'Lovelace',
            phone: null,
            tags: [],
            roleHints: [],
          },
        ],
      });
      await expect(eraseSubjectCoverage(db, CTX)).rejects.toThrow(/DATA_SUBJECT_ERASURE_KEY/);
      expect(calls.get('crmContact') ?? 0).toBe(0);
      expect(tables.get('crmContact')?.[0]?.email).toBe(ADA);
    } finally {
      if (previous === undefined) delete process.env.DATA_SUBJECT_ERASURE_KEY;
      else process.env.DATA_SUBJECT_ERASURE_KEY = previous;
    }
  });

  it('throws when a delegate, a page, or a write count cannot be evaluated', async () => {
    const { db, tables } = dbFor({
      crmContact: [
        {
          id: 'crm_ada',
          email: ADA,
          firstName: 'Ada',
          lastName: 'Lovelace',
          phone: null,
          tags: [],
          roleHints: [],
        },
      ],
    });
    const broken = { ...db, event: { findMany: async () => [] } };
    await expect(eraseSubjectCoverage(broken, CTX)).rejects.toThrow(/cannot write event/);
    expect(tables.get('crmContact')?.[0]?.email).toBe(ADA);

    const lying = {
      ...db,
      crmContact: {
        findMany: async () => ({ not: 'a list' }),
        updateMany: async () => ({ count: 1 }),
      },
    };
    await expect(eraseSubjectCoverage(lying, CTX)).rejects.toThrow(/did not return a list/);

    const repeated = {
      ...db,
      crmContact: {
        findMany: async () => [
          { id: 'crm_ada', email: ADA, firstName: 'Ada', lastName: 'Lovelace', phone: null, tags: [], roleHints: [] },
          { id: 'crm_ada', email: ADA, firstName: 'Ada', lastName: 'Lovelace', phone: null, tags: [], roleHints: [] },
        ],
        updateMany: async () => ({ count: 1 }),
      },
    };
    await expect(eraseSubjectCoverage(repeated, CTX)).rejects.toThrow(/repeated id/);

    const short = {
      ...db,
      crmContact: {
        findMany: dbFor({}).db.crmContact
          ? (db as { crmContact: { findMany: (args: unknown) => Promise<unknown> } }).crmContact.findMany
          : async () => [],
        updateMany: async () => ({ count: 0 }),
      },
    };
    // Use the real finder so the row is selected, then lie about the count.
    const real = dbFor({
      crmContact: [
        {
          id: 'crm_ada',
          email: ADA,
          firstName: 'Ada',
          lastName: 'Lovelace',
          phone: null,
          tags: [],
          roleHints: [],
        },
      ],
    });
    (real.db.crmContact as { updateMany: () => Promise<{ count: number }> }).updateMany =
      async () => ({ count: 0 });
    await expect(eraseSubjectCoverage(real.db, CTX)).rejects.toThrow(/wrote 0 of/);
    expect(short).toBeTruthy();
  });

  it('throws when an export query returns a stranger', async () => {
    const { db } = dbFor({});
    (db.crmContact as { findMany: () => Promise<Row[]> }).findMany = async () => [
      {
        id: 'crm_ada',
        email: ADA,
        firstName: 'Ada',
        lastName: 'Lovelace',
        phone: null,
        tags: [],
        roleHints: [],
      },
      {
        id: 'crm_stranger',
        email: 'stranger@example.com',
        firstName: 'Stranger',
        lastName: 'Danger',
        phone: null,
        tags: [],
        roleHints: [],
      },
    ];
    await expect(exportSubjectCoverage(db, CTX)).rejects.toThrow(/not this subject/);
  });

  it('refuses to treat a broken ledger read as an empty history', async () => {
    await expect(
      claimSubjectLedger(
        { dataSubjectRequest: { findMany: async () => ({}) as never } },
        ADA,
      ),
    ).rejects.toThrow(/did not return a list/);
    await expect(
      claimSubjectLedger(
        {
          dataSubjectRequest: {
            findMany: async () => [{ subjectEmail: ADA }] as never,
          },
        },
        ADA,
      ),
    ).rejects.toThrow(/no id/);
    await expect(
      claimSubjectLedger(
        {
          dataSubjectRequest: {
            findMany: async () => [
              { id: 'old', subjectEmail: ADA, status: 'COMPLETED', type: 'ERASURE' },
            ],
          },
        },
        ADA,
      ),
    ).rejects.toThrow(/cannot rewrite/);
    const rows = await claimSubjectLedger(
      { dataSubjectRequest: { findMany: async () => [] } },
      ADA,
    );
    expect(rows).toEqual([]);
  });

  it('does not export or erase a row that mentions only Ada by name', async () => {
    const { db, tables } = dbFor({
      broadcast: [
        {
          id: 'broadcast_ada_name',
          audience: null,
          body: { note: 'Ada' },
          smsBody: null,
        },
      ],
      domainEvent: [
        {
          id: 'evt_ada_name',
          payload: { note: 'Ada' },
          actorId: null,
        },
      ],
      auditLog: [
        {
          id: 'audit_ada_name',
          diff: { note: 'Ada' },
          actorId: null,
        },
      ],
      supportCaseParticipant: [
        {
          id: 'part_name_only',
          email: 'citation@example.com',
          name: 'Ada',
          caseId: 'case_unrelated',
        },
      ],
    });
    const before = JSON.stringify({
      broadcast: tables.get('broadcast'),
      domainEvent: tables.get('domainEvent'),
      auditLog: tables.get('auditLog'),
      supportCaseParticipant: tables.get('supportCaseParticipant'),
    });
    const exported = await exportSubjectCoverage(db, CTX);
    expect(exported.Broadcast ?? []).toEqual([]);
    expect(exported.DomainEvent ?? []).toEqual([]);
    expect(exported.AuditLog ?? []).toEqual([]);
    expect(exported.SupportCaseParticipant ?? []).toEqual([]);
    expect(JSON.stringify(exported)).not.toContain('Ada');
    await eraseSubjectCoverage(db, CTX);
    expect(
      JSON.stringify({
        broadcast: tables.get('broadcast'),
        domainEvent: tables.get('domainEvent'),
        auditLog: tables.get('auditLog'),
        supportCaseParticipant: tables.get('supportCaseParticipant'),
      }),
    ).toBe(before);
  });

  it('leaves a name inside a matched payload and still replaces the subject email', async () => {
    const { db, tables } = dbFor({
      broadcast: [
        {
          id: 'broadcast_ada',
          audience: {
            email: ADA,
            firstName: 'Ada',
            lastName: 'Lovelace',
          },
          body: { file: 'Ada-Lovelace-CV.pdf', note: 'Ada' },
          smsBody: null,
        },
      ],
    });
    await eraseSubjectCoverage(db, CTX);
    const row = tables.get('broadcast')?.[0];
    const audience = row?.audience as { email: string; firstName: string; lastName: string };
    const body = row?.body as { file: string; note: string };
    expect(audience.email).toBe(anonymizeEmail(ADA));
    expect(audience.firstName).toBe('Ada');
    expect(audience.lastName).toBe('Lovelace');
    expect(body.file).toBe('Ada-Lovelace-CV.pdf');
    expect(body.note).toBe('Ada');
  });

  it('exports and erases only the shared-case rows tied to Ada by an exact identifier', async () => {
    const { db, tables } = dbFor({
      supportCase: [
        {
          id: ANCHOR.case!,
          fromEmail: ADA,
          fromName: 'Ada Lovelace',
          subject: 'shared case',
          csatComment: null,
        },
      ],
      supportCaseParticipant: [
        {
          id: 'part_ada',
          caseId: ANCHOR.case!,
          email: ADA,
          name: 'Ada Lovelace',
        },
        {
          id: 'part_grace',
          caseId: ANCHOR.case!,
          email: GRACE,
          name: 'Grace Hopper',
        },
      ],
    });
    const graceBefore = JSON.stringify(
      tables.get('supportCaseParticipant')?.find((row) => row.id === 'part_grace'),
    );
    const exported = await exportSubjectCoverage(db, CTX);
    expect((exported.SupportCaseParticipant ?? []).map((row) => row.id)).toEqual(['part_ada']);
    expect((exported.SupportCase ?? []).map((row) => row.id)).toEqual([ANCHOR.case]);
    const exportBlob = JSON.stringify(exported);
    expect(exportBlob).not.toContain(GRACE);
    expect(exportBlob).not.toContain('Grace Hopper');
    expect(exportBlob).toContain('Ada Lovelace');
    await eraseSubjectCoverage(db, CTX);
    expect(
      JSON.stringify(tables.get('supportCaseParticipant')?.find((row) => row.id === 'part_grace')),
    ).toBe(graceBefore);
    expect(tables.get('supportCaseParticipant')?.find((row) => row.id === 'part_ada')).toMatchObject({
      email: anonymizeEmail(ADA),
      name: REDACTED_NAME,
    });
    expect(tables.get('supportCase')?.find((row) => row.id === ANCHOR.case)).toMatchObject({
      fromEmail: anonymizeEmail(ADA),
      fromName: REDACTED_NAME,
    });
  });

  it('does not export or erase a message or note that Grace wrote on Ada\'s case', async () => {
    const graceMessage = {
      id: 'msg_grace',
      caseId: ANCHOR.case!,
      fromEmail: GRACE,
      toEmails: [ADA],
      subject: 'Grace wrote this',
      bodyText: 'Grace message body',
      bodyHtmlSanitized: '<p>Grace message body</p>',
      attachmentsJson: { filename: 'grace-only.txt' },
    };
    const graceNote = {
      id: 'note_grace',
      caseId: ANCHOR.case!,
      authorClerkId: 'clerk_grace',
      bodyMarkdown: 'Grace note body',
      mentionedClerkIds: [ANCHOR.clerk!],
    };
    const adaMessage = {
      id: 'msg_ada',
      caseId: ANCHOR.case!,
      fromEmail: ADA,
      toEmails: [GRACE],
      subject: 'Ada wrote this',
      bodyText: 'Ada message body',
      bodyHtmlSanitized: '<p>Ada message body</p>',
      attachmentsJson: null,
    };
    const adaNote = {
      id: 'note_ada',
      caseId: ANCHOR.case!,
      authorClerkId: ANCHOR.clerk!,
      bodyMarkdown: 'Ada note body',
      mentionedClerkIds: [],
    };
    const { db, tables } = dbFor({
      supportCase: [
        {
          id: ANCHOR.case!,
          fromEmail: ADA,
          fromName: 'Ada Lovelace',
          subject: 'shared case',
          csatComment: null,
        },
      ],
      supportCaseMessage: [adaMessage, graceMessage],
      supportCaseNote: [adaNote, graceNote],
    });
    const graceMessageBefore = JSON.stringify(
      tables.get('supportCaseMessage')?.find((row) => row.id === 'msg_grace'),
    );
    const graceNoteBefore = JSON.stringify(
      tables.get('supportCaseNote')?.find((row) => row.id === 'note_grace'),
    );

    const exported = await exportSubjectCoverage(db, CTX);
    expect((exported.SupportCaseMessage ?? []).map((row) => row.id)).toEqual(['msg_ada']);
    expect((exported.SupportCaseNote ?? []).map((row) => row.id)).toEqual(['note_ada']);
    const exportBlob = JSON.stringify(exported);
    expect(exportBlob).not.toContain('Grace message body');
    expect(exportBlob).not.toContain('Grace note body');
    expect(exportBlob).not.toContain('grace-only.txt');
    expect(exportBlob).not.toContain(GRACE);
    expect(exportBlob).toContain('Ada message body');

    await eraseSubjectCoverage(db, CTX);
    expect(tables.get('supportCaseMessage')?.map((row) => row.id).sort()).toEqual([
      'msg_ada',
      'msg_grace',
    ]);
    expect(tables.get('supportCaseNote')?.map((row) => row.id).sort()).toEqual([
      'note_ada',
      'note_grace',
    ]);
    expect(
      JSON.stringify(tables.get('supportCaseMessage')?.find((row) => row.id === 'msg_grace')),
    ).toBe(graceMessageBefore);
    expect(
      JSON.stringify(tables.get('supportCaseNote')?.find((row) => row.id === 'note_grace')),
    ).toBe(graceNoteBefore);
    expect(tables.get('supportCaseMessage')?.find((row) => row.id === 'msg_ada')).toMatchObject({
      fromEmail: anonymizeEmail(ADA),
      subject: '[redacted]',
      bodyText: '[redacted]',
      bodyHtmlSanitized: '[redacted]',
    });
    expect(tables.get('supportCaseNote')?.find((row) => row.id === 'note_ada')).toMatchObject({
      authorClerkId: ANCHOR.clerk,
      bodyMarkdown: '[redacted]',
    });
  });

  it('erasing Ada leaves Grace\'s copy of a two-person AttendeeMessage body intact', async () => {
    const sentAt = '2026-03-01T00:00:00.000Z';
    const receivedAt = '2026-03-02T00:00:00.000Z';
    const graceMessage = {
      id: 'am_grace',
      fromRegistrationId: 'reg_grace',
      toRegistrationId: ANCHOR.registration!,
      body: 'Grace attendee message',
      status: 'DELIVERED',
      createdAt: receivedAt,
      updatedAt: receivedAt,
      deliveredAt: receivedAt,
    };
    const adaMessage = {
      id: 'am_ada',
      fromRegistrationId: ANCHOR.registration!,
      toRegistrationId: 'reg_grace',
      body: 'Ada attendee message',
      status: 'DELIVERED',
      createdAt: sentAt,
      updatedAt: sentAt,
      deliveredAt: sentAt,
    };
    const { db, tables } = dbFor({
      attendeeMessage: [adaMessage, graceMessage],
    });
    const graceBefore = JSON.stringify(
      tables.get('attendeeMessage')?.find((row) => row.id === 'am_grace'),
    );
    const adaBefore = JSON.stringify(
      tables.get('attendeeMessage')?.find((row) => row.id === 'am_ada'),
    );
    const exported = await exportSubjectCoverage(db, CTX);
    const messages = exported.AttendeeMessage ?? [];
    expect(messages.map((row) => row.id).sort()).toEqual(['am_ada', 'am_grace']);
    expect(messages.find((row) => row.id === 'am_ada')).toMatchObject({
      direction: 'sent',
      body: 'Ada attendee message',
      createdAt: sentAt,
      status: 'DELIVERED',
    });
    const received = messages.find((row) => row.id === 'am_grace');
    expect(received).toMatchObject({
      direction: 'received',
      createdAt: receivedAt,
      deliveredAt: receivedAt,
      status: 'DELIVERED',
    });
    expect(received).not.toHaveProperty('body');
    const exportBlob = JSON.stringify(exported);
    expect(exportBlob).not.toContain('Grace attendee message');
    expect(exportBlob).not.toContain('reg_grace');
    expect(exportBlob).toContain('Ada attendee message');
    await eraseSubjectCoverage(db, CTX);
    expect(JSON.stringify(tables.get('attendeeMessage')?.find((row) => row.id === 'am_grace'))).toBe(
      graceBefore,
    );
    expect(JSON.stringify(tables.get('attendeeMessage')?.find((row) => row.id === 'am_ada'))).toBe(
      adaBefore,
    );
    expect(tables.get('attendeeMessage')?.find((row) => row.id === 'am_ada')?.body).toBe(
      'Ada attendee message',
    );
    expect(tables.get('attendeeMessage')?.find((row) => row.id === 'am_grace')?.body).toBe(
      'Grace attendee message',
    );
  });

  it('does not clear a shared inbound subject when either mailbox is erased', async () => {
    const row = {
      id: 'inbound_shared',
      fromEmail: GRACE,
      toEmail: ADA,
      subject: 'Grace wrote this subject',
      rawPayload: { from: GRACE, note: 'Grace Hopper' },
    };
    const { db, tables } = dbFor({ unroutedInboundEmail: [row] });
    const before = JSON.stringify(tables.get('unroutedInboundEmail')?.[0]);
    const exported = await exportSubjectCoverage(db, CTX);
    const exportedRow = exported.UnroutedInboundEmail?.[0];
    expect(exportedRow?.toEmail).toBe(ADA);
    expect(exportedRow?.fromEmail).toBe('[other person]');
    expect(exportedRow?.subject).toBe('[other person]');
    expect(JSON.stringify(exportedRow)).not.toContain('Grace');
    await eraseSubjectCoverage(db, CTX);
    const stored = tables.get('unroutedInboundEmail')?.[0];
    expect(stored?.subject).toBe('Grace wrote this subject');
    expect(stored?.fromEmail).toBe(GRACE);
    expect(stored?.toEmail).toBe(anonymizeEmail(ADA));
    expect(JSON.stringify(stored?.rawPayload)).toBe(JSON.stringify(row.rawPayload));
    expect(before).toContain('Grace wrote this subject');
  });

  it('omits unchanged JSON nulls from the erasure write', async () => {
    const writes: Array<Record<string, unknown>> = [];
    const { db, tables } = dbFor({
      crmContact: [
        {
          id: ANCHOR.contact!,
          email: ADA,
          firstName: 'Ada',
          lastName: 'Lovelace',
          phone: null,
          tags: [],
          roleHints: [],
        },
      ],
      crmContactEnrichment: [
        {
          id: 'enr_ada',
          contactId: ANCHOR.contact!,
          companyName: 'Engines',
          jobTitle: null,
          linkedInUrl: null,
          companySize: null,
          industry: null,
          raw: null,
        },
      ],
    });
    const enrichment = db.crmContactEnrichment as {
      updateMany: (args: { where: { id: { in: string[] } }; data: Record<string, unknown> }) => Promise<{ count: number }>;
    };
    const real = enrichment.updateMany.bind(enrichment);
    enrichment.updateMany = async (args) => {
      writes.push(args.data);
      return real(args);
    };
    await eraseSubjectCoverage(db, CTX);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toEqual({ companyName: null });
    expect(tables.get('crmContactEnrichment')?.[0]?.companyName).toBeNull();
    expect(tables.get('crmContactEnrichment')?.[0]?.raw).toBeNull();
  });

  it('replaces capability tokens with an unguessable value and keeps it', async () => {
    const { db, tables } = dbFor({
      groupOrder: [
        {
          id: 'go_ada',
          purchaserEmail: ADA,
          purchaserFirstName: 'Ada',
          purchaserLastName: 'Lovelace',
          accessToken: 'secret-ada',
        },
        {
          id: 'go_ada_2',
          purchaserEmail: ADA,
          purchaserFirstName: 'Ada',
          purchaserLastName: 'Lovelace',
          accessToken: 'secret-ada-2',
        },
        {
          id: 'go_grace',
          purchaserEmail: GRACE,
          purchaserFirstName: 'Grace',
          purchaserLastName: 'Hopper',
          accessToken: 'secret-grace',
        },
      ],
    });
    await eraseSubjectCoverage(db, CTX);
    const rows = tables.get('groupOrder') ?? [];
    const ada = rows.find((row) => row.id === 'go_ada');
    const ada2 = rows.find((row) => row.id === 'go_ada_2');
    const grace = rows.find((row) => row.id === 'go_grace');
    expect(ada?.accessToken).toMatch(/^erased\.[0-9a-f]{64}$/);
    expect(ada2?.accessToken).toMatch(/^erased\.[0-9a-f]{64}$/);
    expect(ada?.accessToken).not.toBe(ada2?.accessToken);
    expect(String(ada?.accessToken)).not.toContain('go_ada');
    expect(ada?.accessToken).not.toBe('erased:go_ada');
    expect(grace?.accessToken).toBe('secret-grace');
    const kept = ada?.accessToken;
    expect(await eraseSubjectCoverage(db, CTX)).toBe(0);
    expect(tables.get('groupOrder')?.find((row) => row.id === 'go_ada')?.accessToken).toBe(kept);
  });

  it('clears a directory interest list instead of leaving the array', async () => {
    const { db, tables } = dbFor({
      directoryProfile: [
        {
          id: 'dir_ada',
          registrationId: ANCHOR.registration!,
          bio: 'Analyst',
          interests: ['cryptography', 'Ada Lovelace'],
          photoUrl: null,
          xHandle: null,
          linkedinUrl: null,
          websiteUrl: null,
          githubUrl: null,
        },
      ],
    });
    await eraseSubjectCoverage(db, CTX);
    expect(tables.get('directoryProfile')?.[0]?.interests).toEqual([]);
    expect(JSON.stringify(tables.get('directoryProfile')?.[0]?.interests)).not.toContain('Ada');
  });

  it('redacts bug-report title and urls, and message attachment names', async () => {
    const { db, tables } = dbFor({
      bugReport: [
        {
          id: 'bug_ada',
          reporterEmail: ADA,
          reporterName: 'Ada Lovelace',
          reporterClerkId: ANCHOR.clerk!,
          description: 'the form failed',
          title: 'Ada Lovelace crash',
          pageUrl: `https://example.com/${ADA}/register`,
          screenshotUrl: `https://cdn.example/${ADA}/shot.png`,
          pageContext: { email: ADA },
        },
      ],
      supportCase: [
        {
          id: ANCHOR.case!,
          fromEmail: ADA,
          fromName: 'Ada Lovelace',
          subject: 'help',
          csatComment: null,
        },
      ],
      supportCaseMessage: [
        {
          id: 'msg_ada',
          caseId: ANCHOR.case!,
          fromEmail: ADA,
          toEmails: [GRACE],
          subject: 'Ada Lovelace',
          bodyText: 'see attached',
          bodyHtmlSanitized: '<p>Ada Lovelace</p>',
          attachmentsJson: [
            {
              filename: 'Ada-Lovelace-CV.pdf',
              url: `https://cdn.example/${ADA}/cv.pdf`,
            },
          ],
        },
      ],
    });
    await eraseSubjectCoverage(db, CTX);
    const bug = tables.get('bugReport')?.[0];
    expect(bug?.title).toBe('[redacted]');
    expect(bug?.pageUrl).toBeNull();
    expect(bug?.screenshotUrl).toBeNull();
    expect(JSON.stringify(bug)).not.toContain(ADA);
    const message = tables.get('supportCaseMessage')?.[0];
    const attachments = JSON.stringify(message?.attachmentsJson);
    expect(attachments).not.toContain(ADA);
    expect(attachments).toContain('Ada-Lovelace-CV.pdf');
  });

  it('loads CRM notes by subject kind and registration id', async () => {
    const { db, tables } = dbFor({
      crmContact: [
        {
          id: ANCHOR.contact!,
          email: ADA,
          firstName: 'Ada',
          lastName: 'Lovelace',
          phone: null,
          tags: [],
          roleHints: [],
        },
      ],
      crmNote: [
        {
          id: 'note_reg',
          subjectKind: 'REGISTRATION',
          subjectId: ANCHOR.registration!,
          body: 'registration secret',
        },
        {
          id: 'note_other_reg',
          subjectKind: 'REGISTRATION',
          subjectId: 'other_registration',
          body: 'someone else',
        },
        {
          id: 'note_confused',
          subjectKind: 'PARTNER',
          subjectId: ANCHOR.registration!,
          body: 'same id, different kind',
        },
        {
          id: 'note_partner',
          subjectKind: 'PARTNER',
          subjectId: ANCHOR.contact!,
          body: 'partner secret',
        },
      ],
    });
    const exported = await exportSubjectCoverage(db, CTX);
    const ids = (exported.CrmNote ?? []).map((row) => row.id).sort();
    expect(ids).toEqual(['note_partner', 'note_reg']);
    await eraseSubjectCoverage(db, CTX);
    const notes = tables.get('crmNote') ?? [];
    expect(notes.find((row) => row.id === 'note_reg')?.body).toBe('[redacted]');
    expect(notes.find((row) => row.id === 'note_partner')?.body).toBe('[redacted]');
    expect(notes.find((row) => row.id === 'note_other_reg')?.body).toBe('someone else');
    expect(notes.find((row) => row.id === 'note_confused')?.body).toBe('same id, different kind');
  });

  it('loads consent by Clerk id and aliases the stored address', async () => {
    const { db, tables } = dbFor({
      attendeeConsent: [
        {
          id: 'con_old',
          attendeeEmail: 'old-ada@example.com',
          clerkUserId: ANCHOR.clerk!,
          sourceIp: '9.9.9.9',
          consentText: 'template stays',
        },
        {
          id: 'con_grace',
          attendeeEmail: GRACE,
          clerkUserId: 'other_clerk',
          sourceIp: '8.8.8.8',
          consentText: 'template stays',
        },
      ],
    });
    const exported = await exportSubjectCoverage(db, CTX);
    expect((exported.AttendeeConsent ?? []).map((row) => row.id)).toEqual(['con_old']);
    await eraseSubjectCoverage(db, CTX);
    expect(tables.get('attendeeConsent')?.find((row) => row.id === 'con_old')).toMatchObject({
      attendeeEmail: anonymizeEmail(ADA),
      clerkUserId: null,
      sourceIp: null,
      consentText: 'template stays',
    });
    expect(tables.get('attendeeConsent')?.find((row) => row.id === 'con_grace')?.attendeeEmail).toBe(
      GRACE,
    );
  });
});

const LATER_PHONE = '+15557654321';
const PREVIOUS_MAILBOX = 'previous@example.com';
const SUPERSTRING_MAILBOX = 'old-ada@example.com';
const NEIGHBOR_MAILBOX = 'not-ada@example.com';

type CoverageRun = {
  models?: readonly CoverageModel[];
  passCap?: number;
};

function runOptions(options?: CoverageRun): CoverageRun | undefined {
  return options;
}

function laterPhoneSeed(): Record<string, Row[]> {
  return {
    broadcast: [
      {
        id: 'broadcast_phone',
        audience: null,
        body: { note: LATER_PHONE },
        smsBody: null,
      },
      {
        id: 'broadcast_other',
        audience: null,
        body: { note: '+15550000000' },
        smsBody: null,
      },
    ],
    crmContact: [
      {
        id: 'crm_later_phone',
        email: ADA,
        firstName: 'Ada',
        lastName: 'Lovelace',
        phone: LATER_PHONE,
        tags: [],
        roleHints: [],
      },
    ],
  };
}

function consentEventSeed(): Record<string, Row[]> {
  return {
    attendeeConsent: [
      {
        id: 'con_previous',
        attendeeEmail: PREVIOUS_MAILBOX,
        clerkUserId: ANCHOR.clerk!,
        sourceIp: '9.9.9.9',
      },
    ],
    domainEvent: [
      {
        id: 'evt_previous',
        payload: { note: `mailbox ${PREVIOUS_MAILBOX}` },
        actorId: 'staff_actor',
      },
      {
        id: 'evt_grace',
        payload: { note: `mailbox ${GRACE}` },
        actorId: 'staff_actor',
      },
    ],
  };
}

function noInitialPhone(): CoverageContext {
  return { ...CTX, phones: [] };
}

function catalogIndex(delegate: string): number {
  const index = COVERAGE_MODELS.findIndex((spec) => spec.delegate === delegate);
  if (index < 0) throw new Error(`catalog is missing ${delegate}`);
  return index;
}

function shuffleCatalog(seed: number): CoverageModel[] {
  const order = [...COVERAGE_MODELS];
  let state = seed >>> 0;
  for (let index = order.length - 1; index > 0; index -= 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const swap = state % (index + 1);
    const current = order[index]!;
    order[index] = order[swap]!;
    order[swap] = current;
  }
  return order;
}

function reversedDependencyOrder(): CoverageModel[] {
  for (let seed = 1; seed < 5000; seed += 1) {
    const order = shuffleCatalog(seed);
    const broadcast = order.findIndex((spec) => spec.delegate === 'broadcast');
    const contact = order.findIndex((spec) => spec.delegate === 'crmContact');
    const event = order.findIndex((spec) => spec.delegate === 'domainEvent');
    const consent = order.findIndex((spec) => spec.delegate === 'attendeeConsent');
    if (broadcast > contact && event < consent) return order;
  }
  throw new Error('no shuffled catalog put the dependent models first');
}

describe('identifier discovery is a fixed point before export or erasure', () => {
  it('exports and erases a broadcast that holds only a phone learned from a later contact', async () => {
    expect(catalogIndex('broadcast')).toBeLessThan(catalogIndex('crmContact'));
    const ctx = noInitialPhone();
    const { db, tables } = dbFor(laterPhoneSeed());
    const exported = await exportSubjectCoverage(db, ctx, runOptions());
    const ids = (exported.Broadcast ?? []).map((row) => row.id);
    expect(ids).toContain('broadcast_phone');
    expect(ids).not.toContain('broadcast_other');
    await eraseSubjectCoverage(db, ctx, runOptions());
    const phoneBody = JSON.stringify(
      tables.get('broadcast')?.find((row) => row.id === 'broadcast_phone')?.body,
    );
    expect(phoneBody).not.toContain(LATER_PHONE);
    expect(phoneBody).toContain('[redacted]');
    expect(
      JSON.stringify(tables.get('broadcast')?.find((row) => row.id === 'broadcast_other')?.body),
    ).toContain('+15550000000');
    expect(tables.get('crmContact')?.[0]?.phone).toBeNull();
  });

  it('redacts a domain event that holds only an older consent address', async () => {
    const { db, tables } = dbFor(consentEventSeed());
    const exported = await exportSubjectCoverage(db, CTX, runOptions());
    const ids = (exported.DomainEvent ?? []).map((row) => row.id);
    expect(ids).toContain('evt_previous');
    expect(ids).not.toContain('evt_grace');
    await eraseSubjectCoverage(db, CTX, runOptions());
    const note = JSON.stringify(
      tables.get('domainEvent')?.find((row) => row.id === 'evt_previous')?.payload,
    );
    expect(note).not.toContain(PREVIOUS_MAILBOX);
    expect(note).toContain(anonymizeEmail(ADA));
    expect(
      JSON.stringify(tables.get('domainEvent')?.find((row) => row.id === 'evt_grace')?.payload),
    ).toContain(GRACE);
  });

  it('replaces a superstring address in full and leaves a longer neighbor address', async () => {
    const { db, tables } = dbFor({
      attendeeConsent: [
        {
          id: 'con_super',
          attendeeEmail: SUPERSTRING_MAILBOX,
          clerkUserId: ANCHOR.clerk!,
          sourceIp: null,
        },
      ],
      domainEvent: [
        {
          id: 'evt_super',
          payload: {
            note: `from ${SUPERSTRING_MAILBOX} and ${ADA} but not ${NEIGHBOR_MAILBOX}`,
          },
          actorId: null,
        },
      ],
    });
    await eraseSubjectCoverage(db, CTX, runOptions());
    const payload = tables.get('domainEvent')?.find((row) => row.id === 'evt_super')?.payload as {
      note?: string;
    };
    const alias = anonymizeEmail(ADA);
    expect(payload.note).toBe(`from ${alias} and ${alias} but not ${NEIGHBOR_MAILBOX}`);
  });

  it('matches export and erasure when the catalog order is shuffled', async () => {
    const ctx = noInitialPhone();
    const shuffled = reversedDependencyOrder();
    expect(shuffled.map((spec) => spec.delegate).join('\n')).not.toBe(
      COVERAGE_MODELS.map((spec) => spec.delegate).join('\n'),
    );

    async function snapshot(models: readonly CoverageModel[]) {
      const { db, tables } = dbFor({
        ...laterPhoneSeed(),
        ...consentEventSeed(),
      });
      (db.event as { findMany: () => Promise<unknown> }).findMany = async () => {
        throw new Error('event is outside this catalog run');
      };
      const needed = models.filter((spec) =>
        ['broadcast', 'crmContact', 'attendeeConsent', 'domainEvent'].includes(spec.delegate),
      );
      const exported = await exportSubjectCoverage(db, ctx, { models: needed });
      await eraseSubjectCoverage(db, ctx, { models: needed });
      return {
        broadcasts: (exported.Broadcast ?? []).map((row) => row.id).sort(),
        events: (exported.DomainEvent ?? []).map((row) => row.id).sort(),
        phoneNote: JSON.stringify(
          tables.get('broadcast')?.find((row) => row.id === 'broadcast_phone')?.body,
        ),
        otherNote: JSON.stringify(
          tables.get('broadcast')?.find((row) => row.id === 'broadcast_other')?.body,
        ),
        previousNote: JSON.stringify(
          tables.get('domainEvent')?.find((row) => row.id === 'evt_previous')?.payload,
        ),
        graceNote: JSON.stringify(
          tables.get('domainEvent')?.find((row) => row.id === 'evt_grace')?.payload,
        ),
        phone: tables.get('crmContact')?.[0]?.phone,
        consent: tables.get('attendeeConsent')?.[0]?.attendeeEmail,
      };
    }

    const forward = [...COVERAGE_MODELS];
    const natural = await snapshot(forward);
    const mixed = await snapshot(shuffled);
    expect(mixed).toEqual(natural);
    expect(natural.broadcasts).toContain('broadcast_phone');
    expect(natural.events).toEqual(['evt_previous']);
    expect(natural.phoneNote).not.toContain(LATER_PHONE);
    expect(natural.previousNote).not.toContain(PREVIOUS_MAILBOX);
    expect(natural.previousNote).toContain(anonymizeEmail(ADA));
    expect(natural.graceNote).toContain(GRACE);
    expect(natural.otherNote).toContain('+15550000000');
    expect(natural.phone).toBeNull();
    expect(natural.consent).toBe(anonymizeEmail(ADA));
  });

  it('fails closed when identifier discovery exceeds the pass cap', async () => {
    const ctx = noInitialPhone();
    const { db, tables } = dbFor(laterPhoneSeed());
    let writes = 0;
    for (const name of Object.keys(db)) {
      const delegate = db[name] as {
        updateMany?: (args: { where: { id: { in: string[] } }; data: Row }) => Promise<{ count: number }>;
      };
      if (typeof delegate.updateMany !== 'function') continue;
      const updateMany = delegate.updateMany.bind(delegate);
      delegate.updateMany = async (args) => {
        writes += 1;
        return updateMany(args);
      };
    }
    await expect(eraseSubjectCoverage(db, ctx, { passCap: 1 })).rejects.toThrow(
      /did not finish within 1 passes/,
    );
    expect(writes).toBe(0);
    expect(JSON.stringify(tables.get('broadcast')?.[0]?.body)).toContain(LATER_PHONE);
    expect(tables.get('crmContact')?.[0]?.phone).toBe(LATER_PHONE);
    await expect(exportSubjectCoverage(db, ctx, { passCap: 1 })).rejects.toThrow(
      /refusing to export or erase/,
    );
  });
});

const OTHER_ADDRESSES = [
  'not-ada@example.com',
  'ada@example.com.evil',
  'xada@example.com',
] as const;

function scannedNote(note: string, id: string): Record<string, Row[]> {
  return {
    broadcast: [{ id: `broadcast_${id}`, audience: null, body: { note }, smsBody: null }],
    domainEvent: [{ id: `evt_${id}`, payload: { note }, actorId: null }],
    auditLog: [{ id: `audit_${id}`, diff: { note }, ip: null, actorId: null }],
  };
}

describe('scanned identifiers match only as whole tokens', () => {
  it('does not export or erase a row that only contains a different address', async () => {
    for (const mailbox of OTHER_ADDRESSES) {
      const slug = mailbox.replace(/[^a-z]+/g, '_');
      const { db, tables } = dbFor(scannedNote(mailbox, slug));
      const exported = await exportSubjectCoverage(db, CTX);
      expect(exported.Broadcast ?? [], mailbox).toEqual([]);
      expect(exported.DomainEvent ?? [], mailbox).toEqual([]);
      expect(exported.AuditLog ?? [], mailbox).toEqual([]);
      await eraseSubjectCoverage(db, CTX);
      expect(tables.get('broadcast')?.[0]?.body, mailbox).toEqual({ note: mailbox });
      expect(tables.get('domainEvent')?.[0]?.payload, mailbox).toEqual({ note: mailbox });
      expect(tables.get('auditLog')?.[0]?.diff, mailbox).toEqual({ note: mailbox });
    }
  });

  it('exports and redacts an address when both sides are outside an address token', async () => {
    const alias = anonymizeEmail(ADA);
    const positives = [
      { note: '"ada@example.com"', expectNote: `"${alias}"` },
      { note: '<ADA@example.com>', expectNote: `<${alias}>` },
      { note: 'to: ada@example.com,', expectNote: `to: ${alias},` },
    ];
    for (const [index, item] of positives.entries()) {
      const { db, tables } = dbFor(scannedNote(item.note, `pos_${index}`));
      const exported = await exportSubjectCoverage(db, CTX);
      expect((exported.Broadcast ?? []).map((row) => row.id), item.note).toEqual([
        `broadcast_pos_${index}`,
      ]);
      expect((exported.DomainEvent ?? []).map((row) => row.id), item.note).toEqual([
        `evt_pos_${index}`,
      ]);
      expect((exported.AuditLog ?? []).map((row) => row.id), item.note).toEqual([
        `audit_pos_${index}`,
      ]);
      await eraseSubjectCoverage(db, CTX);
      expect((tables.get('broadcast')?.[0]?.body as { note?: string }).note, item.note).toBe(
        item.expectNote,
      );
      expect((tables.get('domainEvent')?.[0]?.payload as { note?: string }).note, item.note).toBe(
        item.expectNote,
      );
      expect((tables.get('auditLog')?.[0]?.diff as { note?: string }).note, item.note).toBe(
        item.expectNote,
      );
    }
  });

  it('does not export or erase a longer number that contains the subject phone digits', async () => {
    const longer = ['+15551212999', '15551212999', '1 (555) 121-2999'];
    for (const [index, note] of longer.entries()) {
      const { db, tables } = dbFor(scannedNote(note, `long_phone_${index}`));
      const exported = await exportSubjectCoverage(db, CTX);
      expect(exported.Broadcast ?? [], note).toEqual([]);
      expect(exported.DomainEvent ?? [], note).toEqual([]);
      expect(exported.AuditLog ?? [], note).toEqual([]);
      await eraseSubjectCoverage(db, CTX);
      expect(tables.get('broadcast')?.[0]?.body, note).toEqual({ note });
      expect(tables.get('domainEvent')?.[0]?.payload, note).toEqual({ note });
      expect(tables.get('auditLog')?.[0]?.diff, note).toEqual({ note });
    }
  });

  it('redacts only the subject address when a payload also names someone else', async () => {
    const alias = anonymizeEmail(ADA);
    const note =
      'to: ada@example.com, cc: not-ada@example.com; see ada@example.com.evil and xada@example.com';
    const { db, tables } = dbFor({
      broadcast: [
        {
          id: 'broadcast_both',
          audience: null,
          body: {
            subject: ADA,
            other: 'not-ada@example.com',
            evil: 'ada@example.com.evil',
            glued: 'xada@example.com',
            note,
          },
          smsBody: null,
        },
      ],
      domainEvent: [
        {
          id: 'evt_both',
          payload: { note },
          actorId: null,
        },
      ],
    });
    const exported = await exportSubjectCoverage(db, CTX);
    expect((exported.Broadcast ?? []).map((row) => row.id)).toEqual(['broadcast_both']);
    expect((exported.DomainEvent ?? []).map((row) => row.id)).toEqual(['evt_both']);
    await eraseSubjectCoverage(db, CTX);
    expect(tables.get('broadcast')?.[0]?.body).toEqual({
      subject: alias,
      other: 'not-ada@example.com',
      evil: 'ada@example.com.evil',
      glued: 'xada@example.com',
      note: `to: ${alias}, cc: not-ada@example.com; see ada@example.com.evil and xada@example.com`,
    });
    expect((tables.get('domainEvent')?.[0]?.payload as { note?: string }).note).toBe(
      `to: ${alias}, cc: not-ada@example.com; see ada@example.com.evil and xada@example.com`,
    );
  });

  it('learns a phone from a later contact and matches that digit sequence as a whole number', async () => {
    const ctx = noInitialPhone();
    const { db, tables } = dbFor({
      broadcast: [
        {
          id: 'broadcast_formatted',
          audience: null,
          body: { note: 'call 1 (555) 121-2 now' },
          smsBody: null,
        },
        {
          id: 'broadcast_beside',
          audience: null,
          body: { note: 'ref 999 call +15551212 thanks' },
          smsBody: null,
        },
        {
          id: 'broadcast_longer',
          audience: null,
          body: { note: '+15551212999' },
          smsBody: null,
        },
      ],
      crmContact: [
        {
          id: 'crm_phone',
          email: ADA,
          firstName: 'Ada',
          lastName: 'Lovelace',
          phone: '+15551212',
          tags: [],
          roleHints: [],
        },
      ],
    });
    const exported = await exportSubjectCoverage(db, ctx);
    expect((exported.Broadcast ?? []).map((row) => row.id).sort()).toEqual([
      'broadcast_beside',
      'broadcast_formatted',
    ]);
    await eraseSubjectCoverage(db, ctx);
    expect(tables.get('broadcast')?.find((row) => row.id === 'broadcast_formatted')?.body).toEqual({
      note: 'call [redacted] now',
    });
    expect(tables.get('broadcast')?.find((row) => row.id === 'broadcast_beside')?.body).toEqual({
      note: 'ref 999 call [redacted] thanks',
    });
    expect(tables.get('broadcast')?.find((row) => row.id === 'broadcast_longer')?.body).toEqual({
      note: '+15551212999',
    });
  });
});

describe('DSAR export drops secrets and other people', () => {
  it('keeps Ada fields, omits secrets, and replaces another person\'s email', async () => {
    const { db, tables } = dbFor({
      pushSubscription: [
        {
          id: 'push_ada',
          email: ADA,
          endpoint: 'https://push.example/endpoint-secret',
          p256dh: 'p256dh-key-material',
          auth: 'auth-secret-material',
          registrationId: ANCHOR.registration,
          userAgent: 'AdaBrowser',
        },
      ],
      directoryConnectToken: [
        {
          id: 'connect_ada',
          registrationId: ANCHOR.registration,
          token: 'magic-link-claim-token',
          active: true,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      cfpReviewer: [
        {
          id: 'reviewer_ada',
          email: ADA,
          name: 'Ada Lovelace',
          status: 'ACTIVE',
          inviteTokenJti: 'magic-link-jti-value',
        },
      ],
      mediaRegistration: [
        {
          id: 'media_ada',
          email: ADA,
          firstName: 'Ada',
          lastName: 'Lovelace',
          outlet: 'Analytical Engines',
          roleTitle: 'Correspondent',
          coverageIntent: 'computing',
          datesAttending: 'Day 1',
          status: 'SUBMITTED',
          accessToken: 'press-kit-token',
        },
      ],
      auditLog: [
        {
          id: 'audit_both',
          actorType: 'HUMAN',
          actorId: 'staff_other',
          action: 'registration.updated',
          entityType: 'Registration',
          entityId: 'reg_other_internal',
          ip: '9.9.9.9',
          createdAt: '2026-02-02T00:00:00.000Z',
          diff: {
            email: ADA,
            firstName: 'Ada',
            lastName: 'Lovelace',
            otherEmail: GRACE,
            otherName: 'Grace Hopper',
            note: 'Ada Lovelace met Grace Hopper',
          },
        },
      ],
      domainEvent: [
        {
          id: 'evt_both',
          name: 'registration.updated',
          actorType: 'HUMAN',
          actorId: 'staff_other',
          createdAt: '2026-02-03T00:00:00.000Z',
          payload: {
            email: ADA,
            name: 'Ada Lovelace',
            guestEmail: GRACE,
            guestName: 'Grace Hopper',
            note: `Ada Lovelace wrote ${ADA} and invited Grace Hopper at ${GRACE}`,
          },
        },
      ],
    });
    const exported = await exportSubjectCoverage(db, CTX);
    const blob = JSON.stringify(exported);
    expect(blob).not.toContain('p256dh-key-material');
    expect(blob).not.toContain('auth-secret-material');
    expect(blob).not.toContain('https://push.example/endpoint-secret');
    expect(blob).not.toContain('magic-link-claim-token');
    expect(blob).not.toContain('magic-link-jti-value');
    expect(blob).not.toContain('press-kit-token');
    expect(blob).not.toContain(GRACE);
    expect(blob).not.toContain('Grace Hopper');
    expect(blob).not.toContain('staff_other');
    expect(blob).not.toContain('9.9.9.9');
    expect(exported.MediaRegistration?.[0]).toMatchObject({
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: ADA,
    });
    expect(exported.PushSubscription?.[0]?.email).toBe(ADA);
    expect(exported.PushSubscription?.[0]?.userAgent).toBe('AdaBrowser');
    expect(exported.DirectoryConnectToken?.[0]?.active).toBe(true);
    expect(exported.CfpReviewer?.[0]).toMatchObject({ email: ADA, name: 'Ada Lovelace' });
    expect(exported.AuditLog?.[0]).toMatchObject({
      action: 'registration.updated',
      createdAt: '2026-02-02T00:00:00.000Z',
    });
    const auditDiff = JSON.stringify(exported.AuditLog?.[0]?.diff);
    expect(auditDiff).toContain(ADA);
    expect(auditDiff).not.toContain('Grace');
    expect(auditDiff).not.toContain('Ada Lovelace');
    expect(auditDiff).not.toContain('Lovelace');
    expect(auditDiff).not.toContain('met Grace');
    expect(auditDiff).not.toContain('staff_other');
    expect(sharedPayloadLeaves(exported.AuditLog?.[0]?.diff)).toEqual([]);
    expect(exported.DomainEvent?.[0]).toMatchObject({ name: 'registration.updated' });
    const eventPayload = JSON.stringify(exported.DomainEvent?.[0]?.payload);
    expect(eventPayload).toContain(ADA);
    expect(eventPayload).not.toContain('Grace');
    expect(eventPayload).not.toContain('Ada Lovelace');
    expect(sharedPayloadLeaves(exported.DomainEvent?.[0]?.payload)).toEqual([]);
    expect(blob).not.toContain('Grace Hopper');
    expect(blob).not.toContain(GRACE);
    expect(blob).toContain('[other person]');
    await eraseSubjectCoverage(db, CTX);
    const stored = JSON.stringify({
      diff: tables.get('auditLog')?.[0]?.diff,
      payload: tables.get('domainEvent')?.[0]?.payload,
    });
    expect(stored).toContain('Grace Hopper');
    expect(stored).toContain('Ada Lovelace');
    expect(stored).not.toContain(ADA);
  });
});

/**
 * Multi-party container foreign keys. An id selector whose field is one of
 * these matches every participant on that container. Owner and author keys
 * (authorClerkId, authorId, fromEmail, registrationId, clerkUserId, contactId,
 * submissionId) are not in this list. chatId is not in this list: SupportChat
 * has one visitorEmail, and that chat id is the visitor's own record.
 * A field that only adds a prefix (supportCaseId) is the same key.
 */
const SHARED_CONTAINER_FIELDS = [
  'caseId',
  'threadId',
  'conversationId',
  'groupOrderId',
  'broadcastId',
] as const;

function sharedContainerOnlyField(field: string): string | null {
  for (const name of SHARED_CONTAINER_FIELDS) {
    if (field === name) return name;
    const suffix = name.charAt(0).toUpperCase() + name.slice(1);
    if (field.length > name.length && field.endsWith(suffix)) return name;
  }
  return null;
}

function sharedContainerOnlySelector(spec: CoverageModel): string | null {
  for (const [field] of spec.id ?? []) {
    const hit = sharedContainerOnlyField(field);
    if (hit) return `${field} matches ${hit}`;
  }
  return null;
}

/**
 * Selecting the other person and then clearing shared content deletes their copy.
 * toEmails still must not select a message someone else wrote. toRegistrationId
 * may select a shared AttendeeMessage only when erasure does not clear the body.
 */
const OTHER_PARTICIPANT_EMAILS = ['toEmails'] as const;

function clearsSharedBody(spec: CoverageModel): boolean {
  return spec.redact.body === 'text' || spec.redact.bodyText === 'text' || spec.redact.content === 'text';
}

function otherParticipantSelector(spec: CoverageModel): string | null {
  for (const [field] of spec.id ?? []) {
    if (field === 'toRegistrationId' && clearsSharedBody(spec)) {
      return `${field} clears shared body`;
    }
  }
  for (const field of spec.emailList ?? []) {
    if ((OTHER_PARTICIPANT_EMAILS as readonly string[]).includes(field)) {
      return `${field} matches ${field}`;
    }
  }
  return null;
}

/** Context keys a shared payload may keep. Names are not in this set. */
function sharedContextKey(key: string): boolean {
  if (key === 'type' || key === 'action' || key === 'kind' || key === 'status' || key === 'channel') {
    return true;
  }
  if (key === 'actorType' || key === 'entityType' || key === 'timestamp' || key === 'date') return true;
  return /At$/.test(key) || /Date$/.test(key);
}

function sharedPayloadLeaves(value: unknown, key: string | null = null): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => sharedPayloadLeaves(item, null));
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(([child, item]) =>
      sharedPayloadLeaves(item, child),
    );
  }
  if (typeof value !== 'string') return [];
  if (value === '[other person]' || value === ADA) return [];
  if (key && sharedContextKey(key)) return [];
  if (Object.values(ANCHOR).includes(value)) return [];
  return [`${key ?? '(leaf)'}=${value}`];
}

describe('coverage catalog shared-container selectors', () => {
  it('fails if a selector uses only a shared-container foreign key', () => {
    expect([...SHARED_CONTAINER_FIELDS]).toEqual([
      'caseId',
      'threadId',
      'conversationId',
      'groupOrderId',
      'broadcastId',
    ]);
    const checked = SHARED_CONTAINER_FIELDS.join(', ');
    for (const field of SHARED_CONTAINER_FIELDS) {
      expect(
        sharedContainerOnlySelector({
          delegate: 'example',
          model: 'Example',
          id: [[field, 'case']],
          redact: {},
          exportFields: ['id'],
        }),
        field,
      ).toBe(`${field} matches ${field}`);
    }
    expect(
      sharedContainerOnlySelector({
        delegate: 'example',
        model: 'Example',
        id: [['supportCaseId', 'case']],
        redact: {},
        exportFields: ['id'],
      }),
    ).toBe('supportCaseId matches caseId');
    expect(
      sharedContainerOnlySelector({
        delegate: 'supportCaseNote',
        model: 'SupportCaseNote',
        email: ['fromEmail'],
        id: [['authorClerkId', 'clerk']],
        redact: {},
        exportFields: ['id'],
      }),
    ).toBeNull();
    for (const spec of COVERAGE_MODELS) {
      expect(sharedContainerOnlySelector(spec), `${spec.model} checked ${checked}`).toBeNull();
    }
  });

  it('fails if a selector clears another participant\'s shared body', () => {
    expect([...OTHER_PARTICIPANT_EMAILS]).toEqual(['toEmails']);
    expect(
      otherParticipantSelector({
        delegate: 'attendeeMessage',
        model: 'AttendeeMessage',
        id: [['toRegistrationId', 'registration']],
        redact: { body: 'text' },
        exportFields: ['id'],
      }),
    ).toBe('toRegistrationId clears shared body');
    expect(
      otherParticipantSelector({
        delegate: 'attendeeMessage',
        model: 'AttendeeMessage',
        id: [['toRegistrationId', 'registration']],
        redact: {},
        exportFields: ['id'],
      }),
    ).toBeNull();
    expect(
      otherParticipantSelector({
        delegate: 'supportCaseMessage',
        model: 'SupportCaseMessage',
        emailList: ['toEmails'],
        redact: {},
        exportFields: ['id'],
      }),
    ).toBe('toEmails matches toEmails');
    expect(
      otherParticipantSelector({
        delegate: 'attendeeMessage',
        model: 'AttendeeMessage',
        id: [['fromRegistrationId', 'registration']],
        redact: {},
        exportFields: ['id'],
      }),
    ).toBeNull();
    const attendee = COVERAGE_MODELS.find((spec) => spec.model === 'AttendeeMessage');
    expect(attendee?.id).toEqual([
      ['fromRegistrationId', 'registration'],
      ['toRegistrationId', 'registration'],
    ]);
    expect(attendee?.redact.body).toBeUndefined();
    for (const spec of COVERAGE_MODELS) {
      expect(otherParticipantSelector(spec), spec.model).toBeNull();
    }
  });
});
