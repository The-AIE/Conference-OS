/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

import { randomBytes } from 'node:crypto';
import { prisma } from '@/lib/db';
import { publicAppUrl } from '@/lib/public-app-url';
import { isResendConfigured, sendEmail } from '@/lib/resend';
import { escapeHtml } from '@/lib/safe-html';
import { isAutomatedSenderAddress } from '@/lib/support/rules';
import { resolveQueueWorkflowConfig } from '@/lib/support/workflow-config';
import { loadWorkflowConfig } from '@/lib/support/workflows';

/** Scores: 3=great, 2=okay, 1=bad */
export const CSAT_SCORES = [1, 2, 3] as const;
export type CsatScore = (typeof CSAT_SCORES)[number];

export function isCsatScore(n: unknown): n is CsatScore {
  return n === 1 || n === 2 || n === 3;
}

/** Cryptographically unguessable single-use token (not cuid). */
export function generateCsatToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * On transition to RESOLVED: issue CSAT email once if queue has csatEnabled.
 * Never re-sends after csatSentAt is set (fully delivered).
 *
 * Persist-before-send: claim `csatToken` (pending, csatSentAt still null)
 * before calling Resend, then set `csatSentAt` only after success. That way:
 * - a crash between send and confirm still has the delivered token recorded
 * - a retry reuses the SAME token + Resend idempotency key/payload (avoids
 *   Resend 409 from minting a new token under the same per-case key)
 * - a failed send leaves the token pending so the next resolve retry can
 *   re-attempt delivery without minting a colliding token
 */
export async function maybeSendCsatOnResolve(input: {
  caseId: string;
  eventId: string;
}): Promise<{ sent: boolean; reason?: string }> {
  const supportCase = await prisma.supportCase.findFirst({
    where: { id: input.caseId, eventId: input.eventId },
    select: {
      id: true,
      number: true,
      subject: true,
      fromEmail: true,
      csatToken: true,
      csatSentAt: true,
      queue: { select: { id: true, slug: true, name: true } },
      event: {
        select: { id: true, slug: true, name: true, supportEmail: true },
      },
    },
  });
  if (!supportCase) return { sent: false, reason: 'case_not_found' };

  // Fully delivered — never re-send
  if (supportCase.csatSentAt) {
    return { sent: false, reason: 'already_sent' };
  }

  // Loop guard: automation senders
  if (isAutomatedSenderAddress(supportCase.fromEmail)) {
    return { sent: false, reason: 'automation_sender' };
  }

  const config = await loadWorkflowConfig(input.eventId);
  const queueCfg = resolveQueueWorkflowConfig({
    config,
    queueSlug: supportCase.queue.slug,
    eventSupportEmail: supportCase.event.supportEmail,
  });

  // Default OFF until Mark enables
  if (!queueCfg.csatEnabled) {
    return { sent: false, reason: 'csat_disabled' };
  }

  if (!isResendConfigured()) {
    return { sent: false, reason: 'resend_unconfigured' };
  }

  // Reuse a pending token (csatToken set, csatSentAt null) so retries keep
  // the same email body / Resend idempotency payload. Otherwise claim a new one.
  let token = supportCase.csatToken;
  if (!token) {
    token = generateCsatToken();
    const claimed = await prisma.supportCase.updateMany({
      where: {
        id: supportCase.id,
        csatToken: null,
        csatSentAt: null,
      },
      data: {
        csatToken: token,
        // csatSentAt left null → pending-send until Resend succeeds
      },
    });
    if (claimed.count === 0) {
      // Concurrent claim won: re-read and either reuse their pending token
      // or bail if they already confirmed send.
      const raced = await prisma.supportCase.findFirst({
        where: { id: supportCase.id },
        select: { csatToken: true, csatSentAt: true },
      });
      if (!raced?.csatToken || raced.csatSentAt) {
        return { sent: false, reason: 'already_sent' };
      }
      token = raced.csatToken;
    }
  }

  const caseToken = `[CASE-${supportCase.number}]`;
  const base = publicAppUrl(`/api/support/csat/${token}`);
  const great = `${base}?score=3`;
  const okay = `${base}?score=2`;
  const bad = `${base}?score=1`;
  const comment = publicAppUrl(`/support/csat/${token}`);

  const text = [
    `How was your support experience for ${caseToken}?`,
    '',
    `Great: ${great}`,
    `Okay: ${okay}`,
    `Bad: ${bad}`,
    '',
    `Optional comment: ${comment}`,
  ].join('\n');

  const html = `<p>How was your support experience for <strong>${escapeHtml(caseToken)}</strong>?</p>
<p>
  <a href="${escapeHtml(great)}" style="margin-right:12px">Great</a>
  <a href="${escapeHtml(okay)}" style="margin-right:12px">Okay</a>
  <a href="${escapeHtml(bad)}">Bad</a>
</p>
<p><a href="${escapeHtml(comment)}">Add an optional comment</a></p>`;

  try {
    const result = await sendEmail({
      to: supportCase.fromEmail,
      subject: `How did we do? ${caseToken}`,
      html,
      text,
      idempotencyKey: `support-csat-${supportCase.id}`,
    });
    if (!result.success) {
      // Token stays pending so a retry reuses the same payload
      return { sent: false, reason: 'send_failed' };
    }
  } catch {
    return { sent: false, reason: 'send_error' };
  }

  // Confirm delivery: set csatSentAt only after Resend success. Idempotent if
  // a concurrent handler already confirmed.
  const confirmed = await prisma.supportCase.updateMany({
    where: {
      id: supportCase.id,
      csatToken: token,
      csatSentAt: null,
    },
    data: {
      csatSentAt: new Date(),
    },
  });
  if (confirmed.count === 0) {
    // Another worker confirmed first — still a successful delivery path
    return { sent: true };
  }

  return { sent: true };
}

/**
 * Record a CSAT response with atomic single-use redeem.
 *
 * Uses conditional updateMany (WHERE token + still unconsumed) so concurrent
 * POSTs cannot both pass a find-then-update check and overwrite each other.
 */
export async function recordCsatResponse(input: {
  token: string;
  score: CsatScore;
  comment?: string | null;
}): Promise<
  | { ok: true; alreadyResponded?: boolean }
  | { ok: false; reason: string }
> {
  const token = input.token.trim();
  if (!token || token.length < 20) {
    return { ok: false, reason: 'invalid_token' };
  }

  const comment =
    input.comment && input.comment.trim()
      ? input.comment.trim().slice(0, 2000)
      : null;

  const redeemed = await prisma.supportCase.updateMany({
    where: {
      csatToken: token,
      csatRespondedAt: null,
      csatScore: null,
    },
    data: {
      csatScore: input.score,
      csatComment: comment,
      csatRespondedAt: new Date(),
      // Token kept for audit uniqueness; response fields mark single-use
    },
  });

  if (redeemed.count === 1) {
    return { ok: true };
  }

  // count === 0: not found, or already consumed by a concurrent request
  const existing = await prisma.supportCase.findFirst({
    where: { csatToken: token },
    select: {
      csatRespondedAt: true,
      csatScore: true,
    },
  });
  if (!existing) return { ok: false, reason: 'not_found' };

  // Already responded (including lost race): idempotent success
  if (existing.csatRespondedAt != null || existing.csatScore != null) {
    return { ok: true, alreadyResponded: true };
  }

  // Token exists but neither response fields nor update matched — treat as
  // not redeemable (should be rare; e.g. partial/legacy rows).
  return { ok: false, reason: 'not_found' };
}

export type CsatRollupRow = {
  key: string;
  label: string;
  responses: number;
  totalResolved: number;
  responseRate: number;
  averageScore: number | null;
};

/**
 * Simple CSAT rollup by queue or assignee for one event.
 */
export async function loadCsatRollup(
  eventId: string,
): Promise<{ byQueue: CsatRollupRow[]; byAssignee: CsatRollupRow[] }> {
  const cases = await prisma.supportCase.findMany({
    where: {
      eventId,
      OR: [
        { status: { in: ['RESOLVED', 'CLOSED'] } },
        { csatSentAt: { not: null } },
      ],
    },
    select: {
      assigneeClerkId: true,
      csatScore: true,
      csatRespondedAt: true,
      csatSentAt: true,
      queue: { select: { name: true, slug: true } },
    },
    take: 2000,
  });

  const queueMap = new Map<
    string,
    { label: string; responses: number; sent: number; scoreSum: number }
  >();
  const assigneeMap = new Map<
    string,
    { label: string; responses: number; sent: number; scoreSum: number }
  >();

  for (const c of cases) {
    const qKey = c.queue.slug;
    const q = queueMap.get(qKey) ?? {
      label: c.queue.name,
      responses: 0,
      sent: 0,
      scoreSum: 0,
    };
    if (c.csatSentAt) q.sent += 1;
    if (c.csatScore != null && c.csatRespondedAt) {
      q.responses += 1;
      q.scoreSum += c.csatScore;
    }
    queueMap.set(qKey, q);

    const aKey = c.assigneeClerkId ?? 'unassigned';
    const a = assigneeMap.get(aKey) ?? {
      label: c.assigneeClerkId ?? 'Unassigned',
      responses: 0,
      sent: 0,
      scoreSum: 0,
    };
    if (c.csatSentAt) a.sent += 1;
    if (c.csatScore != null && c.csatRespondedAt) {
      a.responses += 1;
      a.scoreSum += c.csatScore;
    }
    assigneeMap.set(aKey, a);
  }

  const toRows = (
    map: Map<
      string,
      { label: string; responses: number; sent: number; scoreSum: number }
    >,
  ): CsatRollupRow[] =>
    [...map.entries()].map(([key, v]) => ({
      key,
      label: v.label,
      responses: v.responses,
      totalResolved: v.sent,
      responseRate: v.sent > 0 ? v.responses / v.sent : 0,
      averageScore: v.responses > 0 ? v.scoreSum / v.responses : null,
    }));

  return {
    byQueue: toRows(queueMap),
    byAssignee: toRows(assigneeMap),
  };
}
