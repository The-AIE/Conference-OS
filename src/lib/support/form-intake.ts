/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

import type { ContactCategory } from '@/lib/contact-form-core';
import { contactQueueSlug, contactSubject } from '@/lib/contact-form-core';
import { optionalSubjectKindWriteFields } from '@/lib/crm/registry';
import { prisma } from '@/lib/db';
import { resolveCrmLinkForSender } from '@/lib/support/crm-link';
import {
  ensureDefaultSupportQueues,
  getNewCasePriorityForQueue,
} from '@/lib/support/queues';

// `max(number) + 1` contenders shed one winner per round. Keep this above the
// public form's ordinary burst ceiling while still failing closed if a broken
// writer causes a persistent uniqueness conflict.
const MAX_CASE_NUMBER_ATTEMPTS = 64;
const MAX_QUEUE_SEED_ATTEMPTS = 6;

export type ContactFormIntakeInput = {
  eventId: string;
  eventSlug: string;
  orgName: string | null;
  submissionId: string;
  category: ContactCategory;
  visitorEmail: string;
  visitorName: string | null;
  message: string | null;
};

export type ContactFormIntakeResult =
  | {
      ok: true;
      created: boolean;
      caseId: string;
      caseNumber: number;
    }
  | { ok: false; reason: 'queue_unavailable' | 'idempotency_conflict' };

type ExistingSubmission = {
  caseId: string;
  direction: string;
  fromEmail: string;
  subject: string | null;
  bodyText: string | null;
  case: {
    id: string;
    eventId: string;
    number: number;
    subject: string;
    fromEmail: string;
    fromName: string | null;
  };
};

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

function normalizedNullable(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

/** Durable idempotency key stored in SupportCaseMessage.messageId. */
export function contactFormMessageId(submissionId: string): string {
  return `contact-form/${submissionId.trim().toLowerCase()}`;
}

function existingMatchesInput(
  existing: ExistingSubmission,
  input: ContactFormIntakeInput,
  subject: string,
): boolean {
  return (
    existing.direction === 'INBOUND' &&
    existing.case.eventId === input.eventId &&
    existing.case.subject === subject &&
    existing.subject === subject &&
    existing.case.fromEmail === input.visitorEmail &&
    existing.fromEmail === input.visitorEmail &&
    normalizedNullable(existing.case.fromName) ===
      normalizedNullable(input.visitorName) &&
    normalizedNullable(existing.bodyText) === normalizedNullable(input.message)
  );
}

async function findExistingSubmission(
  messageId: string,
): Promise<ExistingSubmission | null> {
  return prisma.supportCaseMessage.findUnique({
    where: { messageId },
    select: {
      caseId: true,
      direction: true,
      fromEmail: true,
      subject: true,
      bodyText: true,
      case: {
        select: {
          id: true,
          eventId: true,
          number: true,
          subject: true,
          fromEmail: true,
          fromName: true,
        },
      },
    },
  });
}

async function classifyExisting(
  messageId: string,
  input: ContactFormIntakeInput,
  subject: string,
): Promise<ContactFormIntakeResult | null> {
  const existing = await findExistingSubmission(messageId);
  if (!existing) return null;
  if (!existingMatchesInput(existing, input, subject)) {
    return { ok: false, reason: 'idempotency_conflict' };
  }
  return {
    ok: true,
    created: false,
    caseId: existing.case.id,
    caseNumber: existing.case.number,
  };
}

async function nextCaseNumber(eventId: string): Promise<number> {
  const aggregate = await prisma.supportCase.aggregate({
    where: { eventId },
    _max: { number: true },
  });
  return (aggregate._max.number ?? 0) + 1;
}

async function ensureContactQueues(eventId: string, eventSlug: string) {
  // The existing seeder is idempotent sequentially, but two first-ever form
  // submissions can both observe a missing queue and race its unique
  // (eventId, slug) create. Each P2002 means the other writer made progress;
  // retry so both requests reach the event-scoped lookup below.
  for (let attempt = 0; attempt < MAX_QUEUE_SEED_ATTEMPTS; attempt += 1) {
    try {
      await ensureDefaultSupportQueues(eventId, { eventSlug });
      return;
    } catch (error) {
      if (
        !isUniqueViolation(error) ||
        attempt === MAX_QUEUE_SEED_ATTEMPTS - 1
      ) {
        throw error;
      }
    }
  }
}

/**
 * Persist a public contact-form submission as one SupportCase plus its initial
 * SupportCaseMessage. The nested create is the atomic boundary; the globally
 * unique synthetic message id is the replay/concurrency guard.
 */
export async function persistContactFormIntake(
  input: ContactFormIntakeInput,
): Promise<ContactFormIntakeResult> {
  const subject = contactSubject({
    category: input.category,
    orgName: input.orgName,
  });
  const messageId = contactFormMessageId(input.submissionId);

  const replay = await classifyExisting(messageId, input, subject);
  if (replay) return replay;

  await ensureContactQueues(input.eventId, input.eventSlug);
  const queue = await prisma.supportQueue.findUnique({
    where: {
      eventId_slug: {
        eventId: input.eventId,
        slug: contactQueueSlug(input.category),
      },
    },
    select: { id: true },
  });
  if (!queue) return { ok: false, reason: 'queue_unavailable' };

  const [crm, priority] = await Promise.all([
    resolveCrmLinkForSender({
      eventId: input.eventId,
      fromEmail: input.visitorEmail,
    }),
    getNewCasePriorityForQueue(queue.id),
  ]);

  for (let attempt = 0; attempt < MAX_CASE_NUMBER_ATTEMPTS; attempt += 1) {
    const number = await nextCaseNumber(input.eventId);
    try {
      const created = await prisma.supportCase.create({
        data: {
          eventId: input.eventId,
          queueId: queue.id,
          number,
          status: 'OPEN',
          priority,
          subject,
          fromEmail: input.visitorEmail,
          fromName: input.visitorName,
          ...optionalSubjectKindWriteFields(crm?.subjectKind ?? null),
          subjectId: crm?.subjectId ?? null,
          messages: {
            create: {
              direction: 'INBOUND',
              messageId,
              fromEmail: input.visitorEmail,
              toEmails: [],
              subject,
              bodyText: input.message,
              bodyHtmlSanitized: null,
            },
          },
        },
        select: { id: true, number: true },
      });
      return {
        ok: true,
        created: true,
        caseId: created.id,
        caseNumber: created.number,
      };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;

      // A concurrent writer may have won the global message-id constraint.
      // Refetch it before treating P2002 as an event+number allocation race.
      const concurrentReplay = await classifyExisting(
        messageId,
        input,
        subject,
      );
      if (concurrentReplay) return concurrentReplay;
      if (attempt === MAX_CASE_NUMBER_ATTEMPTS - 1) throw error;
    }
  }

  throw new Error('failed to allocate support case number');
}
