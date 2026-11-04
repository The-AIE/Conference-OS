/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { organizerNotificationCandidatesQuery } from "./queries";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import {
  normalizeEmailSubject,
  prepareEmailContent,
} from "@/lib/email-content";
import { publicAppUrl } from "@/lib/public-app-url";
import { isResendConfigured, sendEmail } from "@/lib/resend";
import { createLogger } from "@/lib/logger";
import { isValidEmail } from "@/lib/input-security";
import {
  ORGANIZER_EMAIL_INTEGRATION_ID,
  parseOrganizerEmailSettings,
  type OrganizerEmailSettings,
} from "./settings";

const log = createLogger("organizer-email-notifications");
const OBSERVED = "organizer.email.observed";
const PENDING = "organizer.email.pending";
const CONFIRMED_STATUSES = [
  "CONFIRMED",
  "GROUP_RESERVED",
  "CHECKED_IN",
] as const;

type Kind = "registration" | "webinar" | "cfp";
type Candidate = {
  id: string;
  firstName: string;
  lastName: string;
  detail: string;
};
type EventContext = { id: string; slug: string; name: string };

const payloadSchema = z.object({
  kind: z.enum(["registration", "webinar", "cfp"]),
  sourceId: z.string(),
  recipient: z.string().refine(isValidEmail),
  enabledSince: z.string().datetime(),
  subject: z.string(),
  html: z.string(),
  text: z.string(),
  attempts: z.number().int().nonnegative(),
  nextAttemptAt: z.string().datetime(),
});

export function notificationMarkerId(kind: Kind, id: string): string {
  return `organizer-mail:${kind}:${id}`;
}

function deliveryId(marker: string, recipient: string): string {
  return `${marker}:${createHash("sha256").update(recipient).digest("hex").slice(0, 24)}`;
}

export function buildOrganizerNotificationEmail(
  event: EventContext,
  kind: Kind,
  candidate: Candidate,
) {
  const label =
    kind === "cfp"
      ? "New CFP submission"
      : kind === "webinar"
        ? "New webinar registration"
        : "New ticket registration";
  const section =
    kind === "cfp" ? "cfp" : kind === "webinar" ? "virtual" : "tickets";
  const url = publicAppUrl(
    `/organizer/events/${encodeURIComponent(event.slug)}/${section}`,
  );
  const text = [
    label,
    `Event: ${event.name}`,
    `Name: ${candidate.firstName} ${candidate.lastName}`.trim(),
    `${kind === "cfp" ? "Proposal" : kind === "webinar" ? "Session" : "Ticket"}: ${candidate.detail}`,
    `Reference: ${candidate.id}`,
    "",
    `View in ConferenceOS: ${url}`,
  ].join("\n");
  const body = prepareEmailContent(text, "plain");
  if (!body.ok) throw new Error("Could not render organizer notification");
  return {
    subject: normalizeEmailSubject(`${label}: ${event.name}`),
    html: body.html,
    text: body.text,
  };
}

export async function listOrganizerNotificationEvents(): Promise<string[]> {
  const rows = await prisma.eventIntegration.findMany({
    where: {
      integrationId: ORGANIZER_EMAIL_INTEGRATION_ID,
      enabled: true,
      event: { demoMode: false },
    },
    select: { eventId: true },
  });
  return rows.map((row) => row.eventId);
}

/** Source marker and recipient outbox records commit together, or neither does.
 * DomainEvent explicitly supports infra/outbox records outside the activity feed.
 */
export async function queueOrganizerNotifications(
  eventId: string,
  now = new Date(),
): Promise<number> {
  const integration = await prisma.eventIntegration.findUnique({
    where: {
      eventId_integrationId: {
        eventId,
        integrationId: ORGANIZER_EMAIL_INTEGRATION_ID,
      },
    },
    select: {
      enabled: true,
      config: true,
      event: { select: { id: true, slug: true, name: true, demoMode: true } },
    },
  });
  if (!integration?.enabled || integration.event.demoMode) return 0;
  const settings = parseOrganizerEmailSettings(integration.config);
  if (!settings.recipients.length) return 0;
  let queued = 0;
  for (const kind of ["registration", "webinar", "cfp"] as const) {
    const since = activeSince(settings, kind);
    if (!since) continue;
    for (const row of await prisma.$queryRaw<Candidate[]>(
      organizerNotificationCandidatesQuery(eventId, kind, since),
    )) {
      const marker = notificationMarkerId(kind, row.id);
      const email = buildOrganizerNotificationEmail(
        integration.event,
        kind,
        row,
      );
      queued += await prisma.$transaction(async (tx) => {
        const inserted = await tx.domainEvent.createMany({
          data: [
            {
              id: marker,
              eventId,
              name: OBSERVED,
              actorType: "SYSTEM",
              payload: { kind, sourceId: row.id },
              dispatchedAt: now,
            },
          ],
          skipDuplicates: true,
        });
        if (!inserted.count) return 0;
        const deliveries = await tx.domainEvent.createMany({
          data: settings.recipients.map((recipient) => ({
            id: deliveryId(marker, recipient),
            eventId,
            name: PENDING,
            actorType: "SYSTEM" as const,
            payload: {
              kind,
              sourceId: row.id,
              recipient,
              enabledSince: since,
              ...email,
              attempts: 0,
              nextAttemptAt: now.toISOString(),
            },
          })),
        });
        return deliveries.count;
      });
    }
  }
  return queued;
}

function activeSince(
  settings: OrganizerEmailSettings,
  kind: Kind,
): string | null {
  return kind === "cfp"
    ? settings.cfp
      ? settings.cfpSince
      : null
    : settings.registrations
      ? settings.registrationsSince
      : null;
}

export async function listPendingOrganizerNotifications(
  now = new Date(),
): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM "DomainEvent"
    WHERE name = ${PENDING} AND "dispatchedAt" IS NULL
      AND payload->>'nextAttemptAt' <= ${now.toISOString()}
    ORDER BY payload->>'nextAttemptAt', "createdAt", id LIMIT 100`);
  return rows.map((row) => row.id);
}

async function sourceExists(
  eventId: string,
  kind: Kind,
  sourceId: string,
): Promise<boolean> {
  if (kind === "registration")
    return Boolean(
      await prisma.registration.findFirst({
        where: {
          id: sourceId,
          eventId,
          status: { in: [...CONFIRMED_STATUSES] },
        },
        select: { id: true },
      }),
    );
  if (kind === "cfp")
    return Boolean(
      await prisma.cfpSubmission.findFirst({
        where: { id: sourceId, eventId },
        select: { id: true },
      }),
    );
  return Boolean(
    await prisma.virtualRegistration.findFirst({
      where: { id: sourceId, virtualSession: { session: { eventId } } },
      select: { id: true },
    }),
  );
}

/** Called by the globally serialized Inngest worker. Provider keys also protect
 * retries after a send succeeds but its receipt write fails (within Resend's
 * idempotency window). Completed rows remain durable across later polls.
 */
export async function deliverOrganizerNotification(
  id: string,
  now = new Date(),
): Promise<"sent" | "failed" | "skipped"> {
  const row = await prisma.domainEvent.findUnique({ where: { id } });
  if (!row || row.name !== PENDING || row.dispatchedAt || !row.eventId)
    return "skipped";
  const parsed = payloadSchema.safeParse(row.payload);
  if (!parsed.success) {
    log.error("Invalid organizer notification outbox record", undefined, {
      deliveryId: id,
    });
    await prisma.domainEvent.update({
      where: { id },
      data: { dispatchedAt: now },
    });
    return "skipped";
  }
  const payload = parsed.data;
  if (new Date(payload.nextAttemptAt) > now) return "skipped";
  const integration = await prisma.eventIntegration.findUnique({
    where: {
      eventId_integrationId: {
        eventId: row.eventId,
        integrationId: ORGANIZER_EMAIL_INTEGRATION_ID,
      },
    },
    select: {
      enabled: true,
      config: true,
      event: { select: { demoMode: true } },
    },
  });
  const settings = parseOrganizerEmailSettings(integration?.config);
  if (
    !integration?.enabled ||
    integration.event.demoMode ||
    activeSince(settings, payload.kind) !== payload.enabledSince ||
    !settings.recipients.includes(payload.recipient) ||
    !(await sourceExists(row.eventId, payload.kind, payload.sourceId))
  ) {
    await prisma.domainEvent.update({
      where: { id },
      data: { dispatchedAt: now },
    });
    return "skipped";
  }
  if (!isResendConfigured()) return "skipped";
  let success = false;
  try {
    const result = await sendEmail({
      to: payload.recipient,
      subject: payload.subject,
      html: payload.html,
      text: payload.text,
      idempotencyKey: id,
    });
    success = result.success;
  } catch (error) {
    log.error("Organizer email delivery failed", error, { deliveryId: id });
  }
  if (success) {
    await prisma.domainEvent.update({
      where: { id },
      data: { dispatchedAt: now },
    });
    return "sent";
  }
  const attempts = payload.attempts + 1;
  const delayMs = Math.min(
    60 * 60_000,
    60_000 * 2 ** Math.min(attempts - 1, 6),
  );
  await prisma.domainEvent.update({
    where: { id },
    data: {
      payload: {
        ...payload,
        attempts,
        nextAttemptAt: new Date(now.getTime() + delayMs).toISOString(),
      },
    },
  });
  return "failed";
}
