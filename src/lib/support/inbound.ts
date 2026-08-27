/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createLogger } from "@/lib/logger";
import 'server-only';

/**
 * Support-desk inbound pipeline (#877).
 *
 * Flow:
 *   webhook (email.received)
 *     → verify / parse metadata
 *     → dedupe by RFC 5322 Message-ID (UNIQUE)
 *     → fetch body + headers from Resend Receiving API
 *     → sanitize HTML (security boundary)
 *     → thread-match (In-Reply-To / References / [CASE-nnn]);
 *       reopen RESOLVED → OPEN on reply
 *     → if new case: routing rules → fallback General
 *     → CRM auto-link (fromEmail → CrmContact → subject)
 *     → attachments → UploadThing by URL (no blobs in Postgres)
 *     → persist SupportCase + SupportCaseMessage
 *     → emit `support/case.inbound` for workflows (#879) — best-effort
 *
 * Out of scope here: UI (#878), AI triage.
 */

import { Resend } from 'resend';
import { inngest } from '@/inngest/client';
import { prisma } from '@/lib/db';
import type { CrmSubjectKind } from '@prisma/client';
import { optionalSubjectKindWriteFields } from '@/lib/crm/registry';
import { SUPPORT_CASE_INBOUND } from '@/lib/support/events';
import {
  listResendAttachmentDownloads,
  storeInboundAttachments,
  type StoredAttachmentRef,
} from '@/lib/support/attachments';
import { resolveCrmLinkForSender } from '@/lib/support/crm-link';
import { decideMessageIdDedupe } from '@/lib/support/dedupe';
import {
  getDefaultSupportQueueId,
  ensureDefaultSupportQueues,
  getNewCasePriorityForQueue,
} from '@/lib/support/queues';
import {
  getHeader,
  normalizeAddressList,
  normalizeEmail,
  normalizeMessageId,
  parseFromHeader,
} from '@/lib/support/parse';
import {
  matchQueueByInboundAddress,
  selectRoutingQueue,
  type RoutingRuleInput,
} from '@/lib/support/routing';
import {
  clampInboundText,
  sanitizeInboundEmailHtml,
} from '@/lib/support/sanitize';
import {
  collectThreadMessageIds,
  extractCaseNumberFromSubject,
  reopenStatusOnInboundReply,
  shouldReopenOnInboundReply,
} from '@/lib/support/thread';
import type { SupportCasePriorityName } from '@/lib/support/workflow-config';

const log = createLogger("lib-support-inbound");

export type InboundReceivedPayload = {
  type: string;
  data: {
    email_id: string;
    from: string;
    to?: string[];
    cc?: string[];
    bcc?: string[];
    received_for?: string[];
    message_id?: string;
    subject?: string;
    attachments?: Array<{ id: string }>;
  };
};

export type ProcessInboundResult =
  | {
      ok: true;
      outcome:
        | 'created'
        | 'appended'
        | 'duplicate'
        | 'ignored_type'
        | 'unroutable';
      caseId?: string;
      caseNumber?: number;
      messageId?: string;
      reason?: string;
    }
  | { ok: false; error: string; status?: number };

function getResendClient(): Resend | null {
  const key = process.env.RESEND_API_KEY?.trim();
  if (!key) return null;
  return new Resend(key);
}

async function nextCaseNumber(eventId: string): Promise<number> {
  const agg = await prisma.supportCase.aggregate({
    where: { eventId },
    _max: { number: true },
  });
  return (agg._max.number ?? 0) + 1;
}

/**
 * Create a new case with retry on concurrent number collision (unique
 * eventId+number). Avoids TOCTOU gap between max()+1 and insert.
 */
async function createCaseWithNumberRetry(input: {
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
    resendEmailId: string;
  };
}): Promise<{ id: string; number: number }> {
  const maxAttempts = 5;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const caseNumber = await nextCaseNumber(input.eventId);
    try {
      return await prisma.supportCase.create({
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
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code: unknown }).code)
          : '';
      if (code === 'P2002' && attempt < maxAttempts - 1) continue;
      throw err;
    }
  }
  throw new Error('failed to allocate support case number');
}

async function findCaseByThread(input: {
  eventId: string | null;
  messageIds: string[];
  caseNumber: number | null;
}): Promise<{ id: string; eventId: string; status: string; number: number } | null> {
  if (input.messageIds.length > 0) {
    const msg = await prisma.supportCaseMessage.findFirst({
      where: {
        messageId: { in: input.messageIds },
        ...(input.eventId ? { case: { eventId: input.eventId } } : {}),
      },
      select: {
        case: {
          select: { id: true, eventId: true, status: true, number: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (msg?.case) {
      return {
        id: msg.case.id,
        eventId: msg.case.eventId,
        status: msg.case.status,
        number: msg.case.number,
      };
    }
  }

  if (input.caseNumber != null && input.eventId) {
    const c = await prisma.supportCase.findUnique({
      where: {
        eventId_number: {
          eventId: input.eventId,
          number: input.caseNumber,
        },
      },
      select: { id: true, eventId: true, status: true, number: true },
    });
    if (c) {
      return {
        id: c.id,
        eventId: c.eventId,
        status: c.status,
        number: c.number,
      };
    }
  }

  return null;
}

async function resolveEventAndQueue(input: {
  toAddresses: string[];
  fromEmail: string | null;
  subject: string | null;
}): Promise<{
  eventId: string;
  queueId: string;
  via: string;
} | null> {
  // 1) Exact queue inboundAddress match (also yields eventId).
  const queues = await prisma.supportQueue.findMany({
    where: { inboundAddress: { not: null } },
    select: { id: true, eventId: true, inboundAddress: true },
  });
  const byAddr = matchQueueByInboundAddress(queues, input.toAddresses);
  if (byAddr) {
    return {
      eventId: byAddr.eventId,
      queueId: byAddr.id,
      via: 'inbound_address',
    };
  }

  // 2) TO_ADDRESS routing rules across events (first match by priority).
  const toRules = await prisma.queueRoutingRule.findMany({
    where: { enabled: true, matchKind: 'TO_ADDRESS' },
    orderBy: [{ priority: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      eventId: true,
      queueId: true,
      matchKind: true,
      matchValue: true,
      priority: true,
      enabled: true,
    },
  });
  for (const rule of toRules) {
    const decision = selectRoutingQueue(
      [rule as RoutingRuleInput],
      {
        toAddresses: input.toAddresses,
        fromEmail: input.fromEmail,
        subject: input.subject,
      },
      null
    );
    if (decision.kind === 'rule') {
      return {
        eventId: rule.eventId,
        queueId: decision.queueId,
        via: 'to_address_rule',
      };
    }
  }

  // 3) Single-event deployments: if exactly one event has a default queue.
  const defaults = await prisma.supportQueue.findMany({
    where: { isDefault: true },
    select: { id: true, eventId: true },
    take: 3,
  });
  if (defaults.length === 1) {
    return {
      eventId: defaults[0].eventId,
      queueId: defaults[0].id,
      via: 'sole_default_queue',
    };
  }

  return null;
}

/**
 * Process a verified Resend email.received payload end-to-end.
 */
export async function processInboundEmail(
  event: InboundReceivedPayload
): Promise<ProcessInboundResult> {
  if (event.type !== 'email.received') {
    return { ok: true, outcome: 'ignored_type' };
  }

  const data = event.data;
  if (!data?.email_id) {
    return { ok: false, error: 'missing email_id', status: 400 };
  }

  // Prefer webhook message_id; body fetch may refine headers.
  let rawMessageId = data.message_id ?? null;
  const fromParsed = parseFromHeader(data.from);
  const toAddresses = normalizeAddressList([
    ...(data.to ?? []),
    ...(data.received_for ?? []),
    ...(data.cc ?? []),
  ]);

  // Early dedupe when message_id present on webhook (most common).
  if (rawMessageId) {
    const early = normalizeMessageId(rawMessageId);
    if (early) {
      const existing = await prisma.supportCaseMessage.findUnique({
        where: { messageId: early },
        select: { id: true, caseId: true },
      });
      const decision = decideMessageIdDedupe({
        rawMessageId: early,
        alreadyStored: Boolean(existing),
      });
      if (decision.action === 'skip_duplicate') {
        return {
          ok: true,
          outcome: 'duplicate',
          messageId: decision.messageId,
          caseId: existing?.caseId,
        };
      }
      if (decision.action === 'reject') {
        return { ok: false, error: 'missing_message_id', status: 400 };
      }
    }
  }

  const resend = getResendClient();
  if (!resend) {
    return { ok: false, error: 'RESEND_API_KEY not configured', status: 503 };
  }

  const { data: received, error: recvErr } =
    await resend.emails.receiving.get(data.email_id, { html_format: 'cid' });
  if (recvErr || !received) {
    return {
      ok: false,
      error: recvErr?.message ?? 'failed to fetch received email',
      status: 502,
    };
  }

  rawMessageId = received.message_id || rawMessageId;
  const dedupeKey = normalizeMessageId(rawMessageId);
  if (!dedupeKey) {
    return { ok: false, error: 'missing_message_id', status: 400 };
  }

  const existingMsg = await prisma.supportCaseMessage.findUnique({
    where: { messageId: dedupeKey },
    select: { id: true, caseId: true },
  });
  if (existingMsg) {
    return {
      ok: true,
      outcome: 'duplicate',
      messageId: dedupeKey,
      caseId: existingMsg.caseId,
    };
  }

  const subject = received.subject ?? data.subject ?? '(no subject)';
  const bodyText = clampInboundText(received.text);
  // SECURITY: always sanitize before store / admin render.
  const bodyHtmlSanitized = sanitizeInboundEmailHtml(received.html) || null;

  const headers = received.headers ?? null;
  const inReplyTo = getHeader(headers, 'in-reply-to');
  const references = getHeader(headers, 'references');
  const threadIds = collectThreadMessageIds({
    inReplyTo,
    references,
  });
  const caseNumberToken = extractCaseNumberFromSubject(subject);

  const fromEmail =
    normalizeEmail(received.from) ||
    fromParsed.email ||
    normalizeEmail(data.from);
  if (!fromEmail) {
    return { ok: false, error: 'missing from email', status: 400 };
  }
  const fromName = fromParsed.name;
  const allTo = normalizeAddressList([
    ...toAddresses,
    ...(received.to ?? []),
    ...(received.received_for ?? []),
  ]);

  // Thread match may resolve event without address routing.
  let matched = await findCaseByThread({
    eventId: null,
    messageIds: threadIds,
    caseNumber: caseNumberToken,
  });

  let eventId: string;
  let queueId: string | null = null;
  let outcome: 'created' | 'appended' = 'created';

  if (matched) {
    eventId = matched.eventId;
    outcome = 'appended';
    if (shouldReopenOnInboundReply(matched.status)) {
      await prisma.supportCase.update({
        where: { id: matched.id },
        data: {
          status: reopenStatusOnInboundReply(),
          resolvedAt: null,
        },
      });
    }
  } else {
    const routed = await resolveEventAndQueue({
      toAddresses: allTo,
      fromEmail,
      subject,
    });
    if (!routed) {
      return {
        ok: true,
        outcome: 'unroutable',
        reason: 'no matching queue or sole default event',
        messageId: dedupeKey,
      };
    }
    eventId = routed.eventId;
    queueId = routed.queueId;

    // Ensure defaults exist so General fallback is available for rule path.
    await ensureDefaultSupportQueues(eventId);

    // Re-run full rule set for this event (may override address-picked queue
    // when a higher-priority from_domain / subject rule exists).
    const rules = await prisma.queueRoutingRule.findMany({
      where: { eventId, enabled: true },
      orderBy: [{ priority: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        queueId: true,
        matchKind: true,
        matchValue: true,
        priority: true,
        enabled: true,
      },
    });
    const fallbackId =
      (await getDefaultSupportQueueId(eventId)) ?? queueId;
    const decision = selectRoutingQueue(
      rules as RoutingRuleInput[],
      { toAddresses: allTo, fromEmail, subject },
      fallbackId
    );
    if (decision.kind === 'rule' || decision.kind === 'fallback') {
      queueId = decision.queueId;
    }
    if (!queueId) {
      return {
        ok: true,
        outcome: 'unroutable',
        reason: 'no queue after routing',
        messageId: dedupeKey,
      };
    }

    // Case-number token without thread id: attach if same event.
    if (caseNumberToken != null) {
      matched = await findCaseByThread({
        eventId,
        messageIds: [],
        caseNumber: caseNumberToken,
      });
      if (matched) {
        outcome = 'appended';
        if (shouldReopenOnInboundReply(matched.status)) {
          await prisma.supportCase.update({
            where: { id: matched.id },
            data: {
              status: reopenStatusOnInboundReply(),
              resolvedAt: null,
            },
          });
        }
      }
    }
  }

  // Attachments: Resend signed URL → UploadThing → URL refs only.
  let attachmentsJson: StoredAttachmentRef[] = [];
  try {
    const metas = await listResendAttachmentDownloads({
      resend,
      emailId: data.email_id,
    });
    attachmentsJson = await storeInboundAttachments(metas);
  } catch (err) {
    log.error('support inbound attachment pipeline failed', err instanceof Error ? err.name : 'unknown');
  }

  let caseId: string;
  let caseNumber: number;
  let resolvedQueueId: string | null = queueId;

  if (matched) {
    caseId = matched.id;
    caseNumber = matched.number;
    await prisma.supportCaseMessage.create({
      data: {
        caseId,
        direction: 'INBOUND',
        messageId: dedupeKey,
        inReplyTo: inReplyTo ? normalizeMessageId(inReplyTo) : null,
        referencesHeader: references?.slice(0, 4000) ?? null,
        fromEmail,
        toEmails: allTo,
        subject,
        bodyText,
        bodyHtmlSanitized,
        attachmentsJson:
          attachmentsJson.length > 0 ? attachmentsJson : undefined,
        resendEmailId: data.email_id,
      },
    });
    const updated = await prisma.supportCase.update({
      where: { id: caseId },
      data: { updatedAt: new Date() },
      select: { queueId: true },
    });
    resolvedQueueId = updated.queueId;
  } else {
    if (!queueId) {
      return {
        ok: true,
        outcome: 'unroutable',
        reason: 'missing queue for new case',
        messageId: dedupeKey,
      };
    }

    const crm = await resolveCrmLinkForSender({ eventId, fromEmail });
    // #1601: resolve INITIAL priority from the final routed queue's
    // defaultPriority (e.g. Sponsors → HIGH). Single read at the point of
    // creation — deliberately not threaded through every routing branch
    // above (inbound-address match / to_address rule / sole-default-queue /
    // full rule re-run) since they all converge on this one `queueId` before
    // a case is ever created; one read here is simpler and cannot drift from
    // whichever path actually won.
    const priority = await getNewCasePriorityForQueue(queueId);
    const created = await createCaseWithNumberRetry({
      eventId,
      queueId,
      subject,
      fromEmail,
      fromName,
      priority,
      subjectKind: crm?.subjectKind ?? null,
      subjectId: crm?.subjectId ?? null,
      message: {
        messageId: dedupeKey,
        inReplyTo: inReplyTo ? normalizeMessageId(inReplyTo) : null,
        referencesHeader: references?.slice(0, 4000) ?? null,
        fromEmail,
        toEmails: allTo,
        subject,
        bodyText,
        bodyHtmlSanitized,
        attachmentsJson:
          attachmentsJson.length > 0 ? attachmentsJson : undefined,
        resendEmailId: data.email_id,
      },
    });
    caseId = created.id;
    caseNumber = created.number;
    resolvedQueueId = queueId;
  }

  // #892: upsert participants from From / To / Cc (never queue inbound / automation)
  // #924: also honor RFC 3834 Auto-Submitted / Precedence / etc. via the same
  // isAutoGeneratedByHeaders helper auto-ack uses (no duplicate header logic).
  try {
    const queueRows = await prisma.supportQueue.findMany({
      where: { eventId },
      select: { inboundAddress: true },
    });
    const eventRow = await prisma.event.findUnique({
      where: { id: eventId },
      select: { supportEmail: true },
    });
    const exclude = [
      ...queueRows.map((q) => q.inboundAddress),
      eventRow?.supportEmail,
    ];
    // Same header map shape as auto-ack eligibility (rules.ts).
    const participantHeaders = {
      autoSubmitted: getHeader(headers, 'auto-submitted'),
      precedence: getHeader(headers, 'precedence'),
      xAutoResponseSuppress: getHeader(headers, 'x-auto-response-suppress'),
      xAutoreply:
        getHeader(headers, 'x-autoreply') ||
        getHeader(headers, 'x-autorespond'),
      listId: getHeader(headers, 'list-id'),
    };
    const { collectParticipantCandidates, upsertCaseParticipants } =
      await import('@/lib/support/participants');
    const candidates = collectParticipantCandidates({
      from: data.from ?? fromEmail,
      to: data.to ?? [],
      cc: data.cc ?? [],
      excludeEmails: exclude,
      headers: participantHeaders,
    });
    if (candidates.length > 0) {
      await upsertCaseParticipants({ caseId, candidates });
    }
    // New inbound clears snooze so the case reappears in the default queue
    await prisma.supportCase.update({
      where: { id: caseId },
      data: { snoozedUntil: null },
    });
  } catch (err) {
    log.error('support participant upsert failed', err instanceof Error ? err.message : 'unknown');
  }

  // #879: fan out workflows (notify / auto-ack / keywords). Best-effort —
  // never fail the inbound accept path if Inngest is unreachable.
  if (resolvedQueueId) {
    try {
      const autoSubmitted = getHeader(headers, 'auto-submitted');
      const precedence = getHeader(headers, 'precedence');
      const xAutoResponseSuppress = getHeader(
        headers,
        'x-auto-response-suppress'
      );
      const xAutoreply =
        getHeader(headers, 'x-autoreply') ||
        getHeader(headers, 'x-autorespond');
      const listId = getHeader(headers, 'list-id');

      await inngest.send({
        name: SUPPORT_CASE_INBOUND,
        data: {
          eventId,
          caseId,
          caseNumber,
          queueId: resolvedQueueId,
          isNewCase: outcome === 'created',
          fromEmail,
          fromName,
          subject,
          bodyText: bodyText?.slice(0, 4000) ?? null,
          messageId: dedupeKey,
          headers: {
            autoSubmitted,
            precedence,
            xAutoResponseSuppress,
            xAutoreply,
            listId,
          },
          workflowIdempotencyKey: `${caseId}:${dedupeKey}`,
        },
      });
    } catch (err) {
      log.error('support inbound workflow emit failed', err instanceof Error ? err.name : 'unknown');
    }
  }

  return {
    ok: true,
    outcome,
    caseId,
    caseNumber,
    messageId: dedupeKey,
  };
}
