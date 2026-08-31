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
 *     → thread-match (In-Reply-To / References message-id; existing thread
 *       always wins, including after a cross-event transfer);
 *       reopen RESOLVED → OPEN on reply
 *     → if new case: #1745 ordered routing (plus-tag, unique open deal,
 *       inboundAddress, TO_ADDRESS rules, org sponsorship-inbox event,
 *       single current/upcoming) else fail-closed UnroutedInboundEmail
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
import { SUPPORT_CASE_INBOUND } from '@/lib/support/events';
import {
  listResendAttachmentDownloads,
  storeInboundAttachments,
  type StoredAttachmentRef,
} from '@/lib/support/attachments';
import { createCaseWithNumberRetry } from '@/lib/support/case-number';
import {
  resolveEventAndQueue,
  SPONSORS_LOCKED_ROUTE_VIAS,
  type NewMailRouteVia,
} from '@/lib/support/cross-event-routing';
import { resolveCrmLinkForSender } from '@/lib/support/crm-link';
import { decideMessageIdDedupe } from '@/lib/support/dedupe';
import {
  getDefaultSupportQueueId,
  ensureDefaultSupportQueues,
  getNewCasePriorityForQueue,
} from '@/lib/support/queues';
import {
  getHeader,
  inboundRoutingAddresses,
  normalizeAddressList,
  normalizeEmail,
  normalizeMessageId,
  parseFromHeader,
} from '@/lib/support/parse';
import {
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
import {
  findUnroutedByMessageId,
  holdUnroutedInboundEmail,
} from '@/lib/support/unrouted-inbound';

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
      unroutedId?: string;
    }
  | { ok: false; error: string; status?: number };

function getResendClient(): Resend | null {
  const key = process.env.RESEND_API_KEY?.trim();
  if (!key) return null;
  return new Resend(key);
}

export async function findCaseByThread(input: {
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

async function duplicateFromUnrouted(
  messageId: string,
): Promise<ProcessInboundResult | null> {
  const held = await findUnroutedByMessageId(messageId);
  if (!held) return null;
  return {
    ok: true,
    outcome: 'duplicate',
    messageId: held.messageId,
    caseId: held.resolvedCaseId ?? undefined,
    unroutedId: held.id,
  };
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
  // Routing uses To + received_for only. CC is attacker-controlled and must
  // not participate in plus-tag / inboundAddress / TO_ADDRESS matching.
  const toAddresses = inboundRoutingAddresses({
    to: data.to,
    received_for: data.received_for,
  });

  // Early dedupe when message_id present on webhook (most common).
  if (rawMessageId) {
    const early = normalizeMessageId(rawMessageId);
    if (early) {
      const existing = await prisma.supportCaseMessage.findUnique({
        where: { messageId: early },
        select: { id: true, caseId: true },
      });
      const heldDup = existing ? null : await duplicateFromUnrouted(early);
      if (heldDup) return heldDup;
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
  const heldDup = await duplicateFromUnrouted(dedupeKey);
  if (heldDup) return heldDup;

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
  const allTo = inboundRoutingAddresses({
    to: [...toAddresses, ...(received.to ?? [])],
    received_for: received.received_for,
  });
  const storedToEmails = normalizeAddressList([
    ...allTo,
    ...(data.cc ?? []),
  ]);

  // #1745: existing-thread evidence always wins, by In-Reply-To / References
  // / stored message-id only. Do not re-parse a stale [CASE-n] token here —
  // after a cross-event transfer the old number would point at the wrong
  // event (or a different case). Same-event [CASE-n] attach still runs below
  // once routing has picked an event.
  let matched = await findCaseByThread({
    eventId: null,
    messageIds: threadIds,
    caseNumber: null,
  });

  let eventId: string;
  let queueId: string | null = null;
  let outcome: 'created' | 'appended' = 'created';
  let routedVia: NewMailRouteVia | null = null;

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
      eventId = '';
      routedVia = null;
    } else {
      eventId = routed.eventId;
      queueId = routed.queueId;
      routedVia = routed.via;

      // Ensure defaults exist so General fallback is available for rule path.
      await ensureDefaultSupportQueues(eventId);

      // Re-run full rule set for this event (may override address-picked queue
      // when a higher-priority from_domain / subject rule exists). Skip when
      // a #1745 Sponsors-locked tier already chose the Sponsors queue.
      if (!SPONSORS_LOCKED_ROUTE_VIAS.has(routedVia)) {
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
      }
      if (!queueId) {
        eventId = '';
        routedVia = null;
      }

      // Case-number token without thread id: attach if same event.
      if (eventId && caseNumberToken != null) {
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

  if (!matched && !eventId) {
    const held = await holdUnroutedInboundEmail({
      fromEmail,
      toEmail: allTo[0] ?? '',
      subject,
      messageId: dedupeKey,
      reason: 'unroutable_needs_event',
      payload: {
        fromEmail,
        fromName,
        toEmails: storedToEmails,
        subject,
        bodyText,
        bodyHtmlSanitized,
        messageId: dedupeKey,
        inReplyTo: inReplyTo ? normalizeMessageId(inReplyTo) : null,
        referencesHeader: references?.slice(0, 4000) ?? null,
        attachmentsJson:
          attachmentsJson.length > 0 ? attachmentsJson : undefined,
        resendEmailId: data.email_id,
        webhook: event,
      },
    });
    return {
      ok: true,
      outcome: 'unroutable',
      messageId: dedupeKey,
      reason: held.outcome === 'held' ? held.reason : 'unroutable_needs_event',
      unroutedId: held.id || undefined,
      caseId: held.outcome === 'duplicate' ? held.caseId ?? undefined : undefined,
    };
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
        toEmails: storedToEmails,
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
    // above (plus-tag / unique-deal / inbound-address match / to_address
    // rule / org default / single upcoming / full rule re-run) since they all
    // converge on this one `queueId` before a case is ever created; one
    // read here is simpler and cannot drift from whichever path actually won.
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
        toEmails: storedToEmails,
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
