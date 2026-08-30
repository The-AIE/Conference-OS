/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

import type { Prisma } from '@prisma/client';
import type { CrmSubjectKind } from '@prisma/client';
import { prisma } from '@/lib/db';
import { optionalSubjectKindWriteFields } from '@/lib/crm/registry';
import type { StoredAttachmentRef } from '@/lib/support/attachments';
import type { SupportCasePriorityName } from '@/lib/support/workflow-config';

type DbClient = Prisma.TransactionClient | typeof prisma;

export function isPrismaUniqueConflict(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'code' in err &&
      String((err as { code: unknown }).code) === 'P2002',
  );
}

export async function nextCaseNumber(
  eventId: string,
  db: DbClient = prisma,
): Promise<number> {
  const agg = await db.supportCase.aggregate({
    where: { eventId },
    _max: { number: true },
  });
  return (agg._max.number ?? 0) + 1;
}

export type CreateCaseWithNumberInput = {
  eventId: string;
  queueId: string;
  subject: string;
  fromEmail: string;
  fromName: string | null;
  /** #1601: initial priority, resolved from the queue's defaultPriority. */
  priority: SupportCasePriorityName;
  subjectKind: CrmSubjectKind | null;
  subjectId: string | null;
  message: {
    messageId: string;
    inReplyTo: string | null;
    referencesHeader: string | null;
    fromEmail: string;
    toEmails: string[];
    subject: string;
    bodyText: string | null;
    bodyHtmlSanitized: string | null;
    attachmentsJson: StoredAttachmentRef[] | undefined;
    resendEmailId: string | null;
  };
};

/**
 * Single-attempt case insert at an already-chosen number. Callers that
 * need the insert to share a transaction with other writes (claim + link)
 * use this inside that transaction and retry the *entire* transaction on
 * P2002 — never this insert's retry loop against an aborted txn.
 */
export async function createCaseAtNumber(
  input: CreateCaseWithNumberInput,
  caseNumber: number,
  db: DbClient = prisma,
): Promise<{ id: string; number: number }> {
  return db.supportCase.create({
    data: {
      eventId: input.eventId,
      queueId: input.queueId,
      number: caseNumber,
      status: 'OPEN',
      priority: input.priority,
      subject: input.subject,
      fromEmail: input.fromEmail,
      fromName: input.fromName,
      ...optionalSubjectKindWriteFields(input.subjectKind),
      subjectId: input.subjectId,
      messages: {
        create: {
          direction: 'INBOUND',
          messageId: input.message.messageId,
          inReplyTo: input.message.inReplyTo,
          referencesHeader: input.message.referencesHeader,
          fromEmail: input.message.fromEmail,
          toEmails: input.message.toEmails,
          subject: input.message.subject,
          bodyText: input.message.bodyText,
          bodyHtmlSanitized: input.message.bodyHtmlSanitized,
          attachmentsJson: input.message.attachmentsJson,
          resendEmailId: input.message.resendEmailId,
        },
      },
    },
    select: { id: true, number: true },
  });
}

/**
 * Create a new case with retry on concurrent number collision (unique
 * eventId+number). Avoids TOCTOU gap between max()+1 and insert.
 *
 * Each attempt is its own statement against `db`. Do not wrap this retry
 * loop inside one interactive transaction that must also survive a P2002 —
 * a unique-constraint violation aborts the whole Postgres transaction, so
 * the next attempt in that same transaction can never succeed. Callers that
 * need atomicity around the create should retry the *entire* transaction.
 */
export async function createCaseWithNumberRetry(
  input: CreateCaseWithNumberInput,
  db: DbClient = prisma,
): Promise<{ id: string; number: number }> {
  const maxAttempts = 5;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const caseNumber = await nextCaseNumber(input.eventId, db);
    try {
      return await createCaseAtNumber(input, caseNumber, db);
    } catch (err) {
      if (isPrismaUniqueConflict(err) && attempt < maxAttempts - 1) continue;
      throw err;
    }
  }
  throw new Error('failed to allocate support case number');
}
