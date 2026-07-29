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
 * Never re-sends when csatToken already set.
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

  // Never re-send
  if (supportCase.csatToken || supportCase.csatSentAt) {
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

  const token = generateCsatToken();
  const now = new Date();
  await prisma.supportCase.update({
    where: { id: supportCase.id },
    data: { csatToken: token, csatSentAt: now },
  });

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
      return { sent: false, reason: 'send_failed' };
    }
    return { sent: true };
  } catch {
    return { sent: false, reason: 'send_error' };
  }
}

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

  const supportCase = await prisma.supportCase.findFirst({
    where: { csatToken: token },
    select: {
      id: true,
      csatRespondedAt: true,
      csatScore: true,
    },
  });
  if (!supportCase) return { ok: false, reason: 'not_found' };

  // Single-use: already responded
  if (supportCase.csatRespondedAt != null || supportCase.csatScore != null) {
    return { ok: true, alreadyResponded: true };
  }

  const comment =
    input.comment && input.comment.trim()
      ? input.comment.trim().slice(0, 2000)
      : null;

  // Invalidate token after use (set respondedAt; keep score)
  await prisma.supportCase.update({
    where: { id: supportCase.id },
    data: {
      csatScore: input.score,
      csatComment: comment,
      csatRespondedAt: new Date(),
      // Token kept for audit uniqueness; response fields mark single-use
    },
  });

  return { ok: true };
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
