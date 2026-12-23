/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { normalizeActivityWrite, ACTIVITY_EVENT_NAMES } from "@/lib/activity-write";
import { notifyCfpStatusChange } from "@/lib/cfp-comms";
import { createLogger } from "@/lib/logger";

const log = createLogger("cfp-decision");

export type CfpDecision = "ACCEPTED" | "DECLINED" | "WAITLISTED";
export function isCfpDecision(status: string): status is CfpDecision {
  return (
    status === "ACCEPTED" || status === "DECLINED" || status === "WAITLISTED"
  );
}

/** Adapters authorize first; every transactional lookup remains bound to that event. */
export async function decideCfpSubmission(input: {
  eventId: string;
  submissionId: string;
  status: CfpDecision;
  actor: { actorType: "HUMAN" | "AGENT"; actorId: string };
  notify: boolean;
  audit?: (from: string) => Prisma.AuditLogCreateInput;
}) {
  const { submission, event, audit } = await prisma.$transaction(async (tx) => {
    // Lock before rereading: conflicting decisions must audit the committed predecessor.
    await tx.$queryRaw`SELECT id FROM "CfpSubmission" WHERE id = ${input.submissionId}
      AND "eventId" = ${input.eventId} FOR UPDATE`;
    const existing = await tx.cfpSubmission.findFirst({
      where: { id: input.submissionId, eventId: input.eventId },
      select: { status: true, event: { select: { name: true, slug: true } } },
    });
    if (!existing) throw new Error("CFP submission not found");
    const submission = await tx.cfpSubmission.update({
      where: { id: input.submissionId, eventId: input.eventId },
      data: { status: input.status, updatedAt: new Date() },
      select: {
        id: true,
        eventId: true,
        firstName: true,
        lastName: true,
        email: true,
        talkTitle: true,
        talkFormat: true,
        talkLevel: true,
        status: true,
        updatedAt: true,
      },
    });
    const activity = normalizeActivityWrite({
      eventId: input.eventId,
      name: ACTIVITY_EVENT_NAMES.cfpDecided,
      summary: submission.talkTitle
        ? `CFP ${input.status.toLowerCase()}: ${submission.talkTitle}`
        : `CFP ${input.status.toLowerCase()}`,
      subject: { kind: "cfp_submission", id: submission.id },
      fields: {
        email: submission.email,
        speakerName:
          `${submission.firstName} ${submission.lastName}`.trim() || null,
        talkTitle: submission.talkTitle,
        status: input.status,
      },
      ...input.actor,
      idempotencyKey: `${ACTIVITY_EVENT_NAMES.cfpDecided}:${submission.id}:${input.status}`,
    });
    if (!activity.ok) throw new Error("CFP activity unavailable");
    const row = activity.value;
    // ON CONFLICT preserves the original actor and does not abort a PostgreSQL transaction.
    await tx.domainEvent.createMany({
      data: {
        id: row.rowId!,
        eventId: row.eventId,
        name: row.name,
        payload: row.payload as Prisma.InputJsonValue,
        actorType: row.actorType,
        actorId: row.actorId,
        dispatchedAt: row.markDispatched ? new Date() : null,
      },
      skipDuplicates: true,
    });
    const audit = input.audit
      ? await tx.auditLog.create({ data: { ...input.audit(existing.status), actorType: input.actor.actorType, actorId: input.actor.actorId } })
      : null;
    return { submission, event: existing.event, audit };
  });

  // The decision and its initial audit commit before any provider I/O.
  const email = input.notify
    ? await notifyCfpStatusChange(
        {
          ...submission,
          submissionId: submission.id,
          eventSlug: event.slug,
          eventName: event.name,
        },
        input.status,
        { triggeredBy: input.actor.actorId },
      )
    : { emailed: false };
  if (audit && email.emailed) {
    try {
      await prisma.auditLog.update({
        where: { id: audit.id },
        data: {
          diff: { ...(audit.diff as Prisma.JsonObject), emailed: true },
        },
      });
    } catch {
      // The decision and delivery already committed; metadata failure must not invite a resend.
      log.error("Failed to update CFP decision audit metadata");
    }
  }
  return { submission, email };
}
