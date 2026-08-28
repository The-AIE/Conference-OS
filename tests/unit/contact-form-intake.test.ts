/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  aggregate: vi.fn(),
  createCase: vi.fn(),
  findMessage: vi.fn(),
  findQueue: vi.fn(),
  ensureDefaultQueues: vi.fn(),
  getPriority: vi.fn(),
  resolveCrm: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    supportCase: {
      aggregate: mocks.aggregate,
      create: mocks.createCase,
    },
    supportCaseMessage: { findUnique: mocks.findMessage },
    supportQueue: { findUnique: mocks.findQueue },
  },
}));

vi.mock('@/lib/support/queues', () => ({
  ensureDefaultSupportQueues: mocks.ensureDefaultQueues,
  getNewCasePriorityForQueue: mocks.getPriority,
}));

vi.mock('@/lib/support/crm-link', () => ({
  resolveCrmLinkForSender: mocks.resolveCrm,
}));

import type { ContactCategory } from '@/lib/contact-form-core';
import {
  contactFormMessageId,
  persistContactFormIntake,
  type ContactFormIntakeInput,
} from '@/lib/support/form-intake';

type StoredCase = {
  id: string;
  eventId: string;
  queueId: string;
  number: number;
  status: string;
  subject: string;
  fromEmail: string;
  fromName: string | null;
  priority: string;
  subjectKind?: string | null;
  subjectKindKey?: string | null;
  subjectId?: string | null;
};

type StoredMessage = {
  caseId: string;
  direction: string;
  messageId: string;
  fromEmail: string;
  subject: string | null;
  bodyText: string | null;
};

let cases: StoredCase[];
let messages: StoredMessage[];
let queues: Array<{ id: string; eventId: string; slug: string }>;
let createCaseImpl: (args: {
  data: {
    eventId: string;
    queueId: string;
    number: number;
    status: string;
    priority: string;
    subject: string;
    fromEmail: string;
    fromName: string | null;
    subjectKind?: string | null;
    subjectKindKey?: string | null;
    subjectId?: string | null;
    messages: { create: Omit<StoredMessage, 'caseId'> };
  };
}) => Promise<{ id: string; number: number }>;

function uniqueViolation(): Error & { code: string } {
  return Object.assign(new Error('Unique constraint'), { code: 'P2002' });
}

function baseInput(
  overrides: Partial<ContactFormIntakeInput> = {},
): ContactFormIntakeInput {
  return {
    eventId: 'event-featured',
    eventSlug: 'featured-event',
    orgName: 'Example Org',
    submissionId: '550e8400-e29b-41d4-a716-446655440000',
    category: 'Sponsor',
    visitorEmail: 'ada@example.com',
    visitorName: 'Ada',
    message: 'We would like to sponsor.',
    ...overrides,
  };
}

describe('persistContactFormIntake (#1216)', () => {
  beforeEach(() => {
    cases = [];
    messages = [];
    queues = [
      { id: 'featured-sponsors', eventId: 'event-featured', slug: 'sponsors' },
      { id: 'featured-speakers', eventId: 'event-featured', slug: 'speakers' },
      { id: 'featured-partners', eventId: 'event-featured', slug: 'partners' },
      { id: 'featured-general', eventId: 'event-featured', slug: 'general' },
      { id: 'other-sponsors', eventId: 'event-other', slug: 'sponsors' },
    ];

    mocks.aggregate.mockReset();
    mocks.createCase.mockReset();
    mocks.findMessage.mockReset();
    mocks.findQueue.mockReset();
    mocks.ensureDefaultQueues.mockReset();
    mocks.getPriority.mockReset();
    mocks.resolveCrm.mockReset();

    mocks.aggregate.mockImplementation(async ({ where: { eventId } }) => ({
      _max: {
        number:
          cases
            .filter((row) => row.eventId === eventId)
            .reduce((max, row) => Math.max(max, row.number), 0) || null,
      },
    }));
    mocks.findQueue.mockImplementation(async ({ where: { eventId_slug } }) => {
      const row = queues.find(
        (candidate) =>
          candidate.eventId === eventId_slug.eventId &&
          candidate.slug === eventId_slug.slug,
      );
      return row ? { id: row.id } : null;
    });
    mocks.findMessage.mockImplementation(async ({ where: { messageId } }) => {
      const message = messages.find((row) => row.messageId === messageId);
      if (!message) return null;
      const supportCase = cases.find((row) => row.id === message.caseId);
      if (!supportCase) return null;
      return {
        caseId: message.caseId,
        direction: message.direction,
        fromEmail: message.fromEmail,
        subject: message.subject,
        bodyText: message.bodyText,
        case: {
          id: supportCase.id,
          eventId: supportCase.eventId,
          number: supportCase.number,
          subject: supportCase.subject,
          fromEmail: supportCase.fromEmail,
          fromName: supportCase.fromName,
        },
      };
    });

    createCaseImpl = async ({ data }) => {
      const message = data.messages.create as StoredMessage;
      if (
        messages.some((row) => row.messageId === message.messageId) ||
        cases.some(
          (row) => row.eventId === data.eventId && row.number === data.number,
        )
      ) {
        throw uniqueViolation();
      }
      const row: StoredCase = {
        id: `case-${cases.length + 1}`,
        eventId: data.eventId,
        queueId: data.queueId,
        number: data.number,
        status: data.status,
        subject: data.subject,
        fromEmail: data.fromEmail,
        fromName: data.fromName,
        priority: data.priority,
        subjectKind: data.subjectKind,
        subjectKindKey: data.subjectKindKey,
        subjectId: data.subjectId,
      };
      cases.push(row);
      messages.push({ ...message, caseId: row.id });
      return { id: row.id, number: row.number };
    };
    mocks.createCase.mockImplementation(createCaseImpl);
    mocks.ensureDefaultQueues.mockResolvedValue({ created: 0, queues: [] });
    mocks.getPriority.mockResolvedValue('HIGH');
    mocks.resolveCrm.mockResolvedValue(null);
  });

  it.each<[ContactCategory, string]>([
    ['Sponsor', 'featured-sponsors'],
    ['Speak', 'featured-speakers'],
    ['Partner', 'featured-partners'],
    ['Volunteer', 'featured-general'],
    ['General', 'featured-general'],
  ])(
    'persists %s into only the featured-event queue',
    async (category, queueId) => {
      const submissionId = crypto.randomUUID();
      const result = await persistContactFormIntake(
        baseInput({ category, submissionId }),
      );

      expect(result).toEqual({
        ok: true,
        created: true,
        caseId: 'case-1',
        caseNumber: 1,
      });
      expect(cases).toHaveLength(1);
      expect(messages).toHaveLength(1);
      expect(cases[0]).toMatchObject({
        eventId: 'event-featured',
        queueId,
        status: 'OPEN',
        priority: 'HIGH',
        fromEmail: 'ada@example.com',
      });
      expect(messages[0]).toMatchObject({
        caseId: 'case-1',
        direction: 'INBOUND',
        messageId: contactFormMessageId(submissionId),
      });
      expect(mocks.ensureDefaultQueues).toHaveBeenCalledWith('event-featured', {
        eventSlug: 'featured-event',
      });
    },
  );

  it('attaches the existing CRM subject without creating CRM or deal rows', async () => {
    mocks.resolveCrm.mockResolvedValue({
      contactId: 'contact-1',
      subjectKind: 'EVENT_SPONSOR',
      subjectId: 'sponsor-1',
    });

    await persistContactFormIntake(baseInput());

    expect(cases[0]).toMatchObject({
      subjectKind: 'EVENT_SPONSOR',
      subjectKindKey: 'event_sponsor',
      subjectId: 'sponsor-1',
    });
  });

  it('keeps an unknown sender or contact-without-link unlinked', async () => {
    mocks.resolveCrm.mockResolvedValue(null);

    await persistContactFormIntake(baseInput());

    expect(mocks.resolveCrm).toHaveBeenCalledWith({
      eventId: 'event-featured',
      fromEmail: 'ada@example.com',
    });
    expect(cases[0]).toMatchObject({
      subjectKind: null,
      subjectKindKey: null,
      subjectId: null,
    });
  });

  it('sequential replay returns the original case and creates no second row', async () => {
    const first = await persistContactFormIntake(baseInput());
    const replay = await persistContactFormIntake(baseInput());

    expect(first).toMatchObject({ ok: true, created: true });
    expect(replay).toEqual({
      ok: true,
      created: false,
      caseId: 'case-1',
      caseNumber: 1,
    });
    expect(cases).toHaveLength(1);
    expect(messages).toHaveLength(1);
  });

  it('concurrent replay converges after the message-id P2002 loser refetches', async () => {
    const [first, second] = await Promise.all([
      persistContactFormIntake(baseInput()),
      persistContactFormIntake(baseInput()),
    ]);

    expect([first, second]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ok: true, created: true, caseId: 'case-1' }),
        expect.objectContaining({ ok: true, created: false, caseId: 'case-1' }),
      ]),
    );
    expect(cases).toHaveLength(1);
    expect(messages).toHaveLength(1);
  });

  it('retries a case-number collision when no matching message exists', async () => {
    mocks.createCase
      .mockRejectedValueOnce(uniqueViolation())
      .mockImplementation(createCaseImpl);

    const result = await persistContactFormIntake(baseInput());

    expect(result).toMatchObject({ ok: true, created: true });
    expect(mocks.createCase).toHaveBeenCalledTimes(2);
    expect(cases).toHaveLength(1);
    expect(messages).toHaveLength(1);
  });

  it('retries a concurrent default-queue seed uniqueness race', async () => {
    mocks.ensureDefaultQueues
      .mockRejectedValueOnce(uniqueViolation())
      .mockResolvedValueOnce({ created: 0, queues: [] });

    const result = await persistContactFormIntake(baseInput());

    expect(result).toMatchObject({ ok: true, created: true });
    expect(mocks.ensureDefaultQueues).toHaveBeenCalledTimes(2);
    expect(cases).toHaveLength(1);
  });

  it('rejects changed payload or featured event without exposing or writing a case', async () => {
    await persistContactFormIntake(baseInput());

    const changedBody = await persistContactFormIntake(
      baseInput({ message: 'Different content' }),
    );
    const changedEvent = await persistContactFormIntake(
      baseInput({ eventId: 'event-other', eventSlug: 'other-event' }),
    );

    expect(changedBody).toEqual({
      ok: false,
      reason: 'idempotency_conflict',
    });
    expect(changedEvent).toEqual({
      ok: false,
      reason: 'idempotency_conflict',
    });
    expect(cases).toHaveLength(1);
    expect(messages).toHaveLength(1);
  });

  it('fails closed when the mapped event queue is unavailable', async () => {
    queues = queues.filter((row) => row.slug !== 'partners');

    const result = await persistContactFormIntake(
      baseInput({ category: 'Partner' }),
    );

    expect(result).toEqual({ ok: false, reason: 'queue_unavailable' });
    expect(cases).toHaveLength(0);
    expect(messages).toHaveLength(0);
  });
});
