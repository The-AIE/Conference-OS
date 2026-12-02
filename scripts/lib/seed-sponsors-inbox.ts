/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1798 demo seed for the cross-event Sponsors inbox (#1745).
 *
 * The product helpers (`ensureDefaultSupportQueues`, `createCaseWithNumberRetry`,
 * `getSiteOrganizationId`) live in `server-only` modules that import `@/lib/db`.
 * Seed scripts must use `createPrismaClient()` instead — `@/lib/prisma-factory`
 * documents that pulling `src/lib/db.ts` into a one-shot Node process would
 * also drag `server-only` into a non-server context. This module therefore
 * reuses the same defaults, dual-write fields, and case-number retry algorithm
 * against the seed Prisma client.
 *
 * Operator-run only. Never execute against a real database from an agent.
 */

import type {
  CrmSubjectKind,
  Prisma,
  PrismaClient,
  SupportCasePriority,
} from "@prisma/client";
import { optionalSubjectKindWriteFields, subjectKindWriteFields } from "@/lib/crm/registry";
import {
  DEFAULT_SUPPORT_QUEUES,
  SPONSORS_QUEUE_SLUG,
} from "@/lib/support/defaults";
import { normalizeEmail } from "@/lib/support/parse";

const HELIOS_EMAIL = "sol@helios-dynamics.example.invalid";
const HELIOS_NAME = "Sol Helios";
const HELIOS_COMPANY = "Helios Dynamics";
const HELIOS_SUBJECT = "Booth placement question for AI Space Jam";
const HELIOS_INBOUND_MID = "seed-1798-asj-helios-booth@ai-space-jam.example.invalid";
const ASJ_SUPPORT_EMAIL = "sponsors@ai-space-jam.example.invalid";

const DEORBIT_EMAIL = "hello@deorbit-systems.example.invalid";
const DEORBIT_NAME = "Kai Morrow";
const DEORBIT_SUBJECT = "Post-event invoice follow-up";
const DEORBIT_INBOUND_MID = "seed-1798-os26-deorbit-invoice-in@orbital-summit-2026.example.invalid";
const DEORBIT_OUTBOUND_MID = "seed-1798-os26-deorbit-invoice-out@orbital-summit-2026.example.invalid";
const OS26_SUPPORT_EMAIL = "sponsors@orbital-summit.example.invalid";

/** Stable Message-ID so either event seeder can refresh the single holding row. */
export const SEED_UNROUTED_MESSAGE_ID =
  "seed-1798-unrouted-needs-event@conferenceos.example.invalid";
const UNROUTED_FROM_EMAIL = "rye@lumen-keel.example.invalid";
const UNROUTED_FROM_NAME = "Rye Calder";
const UNROUTED_TO_EMAIL = "sponsors@conferenceos.example.invalid";
const UNROUTED_SUBJECT = "Interested in sponsoring — which event should we join?";
const UNROUTED_REASON = "unroutable_needs_event";

const DEORBIT_INBOUND_AT = new Date("2026-03-18T14:22:00.000Z");
const DEORBIT_OUTBOUND_AT = new Date("2026-03-18T16:05:00.000Z");
const DEORBIT_RESOLVED_AT = new Date("2026-03-18T16:06:00.000Z");

type SeedPrisma = PrismaClient;

function isPrismaUniqueConflict(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === "object" &&
      "code" in err &&
      String((err as { code: unknown }).code) === "P2002",
  );
}

function splitContactName(name: string): { firstName: string; lastName: string } {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const firstName = parts[0] ?? name;
  const lastName = parts.slice(1).join(" ") || firstName;
  return { firstName, lastName };
}

/**
 * Seed-script twin of `ensureDefaultSupportQueues` in src/lib/support/queues.ts.
 * Idempotent; does not overwrite existing inboundAddress / slaMinutes; backfills
 * a NULL defaultPriority from DEFAULT_SUPPORT_QUEUES.
 */
async function ensureDefaultSupportQueues(
  prisma: SeedPrisma,
  eventId: string,
  options?: { eventSlug?: string | null },
): Promise<{ created: number; queues: { id: string; slug: string }[] }> {
  const domain =
    process.env.SUPPORT_INBOUND_DOMAIN?.trim().toLowerCase() || null;
  const eventSlug = options?.eventSlug?.trim().toLowerCase() || null;

  let created = 0;
  const queues: { id: string; slug: string }[] = [];

  for (const def of DEFAULT_SUPPORT_QUEUES) {
    const existing = await prisma.supportQueue.findUnique({
      where: { eventId_slug: { eventId, slug: def.slug } },
      select: { id: true, slug: true, defaultPriority: true },
    });
    if (existing) {
      if (def.defaultPriority && existing.defaultPriority == null) {
        await prisma.supportQueue.updateMany({
          where: { id: existing.id, defaultPriority: null },
          data: { defaultPriority: def.defaultPriority },
        });
      }
      queues.push({ id: existing.id, slug: existing.slug });
      continue;
    }

    let inboundAddress: string | null = null;
    if (domain && eventSlug) {
      inboundAddress = normalizeEmail(`${eventSlug}-${def.slug}@${domain}`);
    }

    const row = await prisma.supportQueue.create({
      data: {
        eventId,
        name: def.name,
        slug: def.slug,
        isDefault: def.isDefault,
        sortOrder: def.sortOrder,
        slaMinutes: def.slaMinutes,
        inboundAddress,
        defaultPriority: def.defaultPriority ?? null,
      },
      select: { id: true, slug: true },
    });
    created += 1;
    queues.push(row);
  }

  return { created, queues };
}

async function nextCaseNumber(prisma: SeedPrisma, eventId: string): Promise<number> {
  const agg = await prisma.supportCase.aggregate({
    where: { eventId },
    _max: { number: true },
  });
  return (agg._max.number ?? 0) + 1;
}

type CreateCaseInput = {
  eventId: string;
  queueId: string;
  subject: string;
  fromEmail: string;
  fromName: string | null;
  priority: SupportCasePriority;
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
    resendEmailId: string | null;
  };
};

/**
 * Seed-script twin of `createCaseWithNumberRetry` in src/lib/support/case-number.ts.
 * Per-event sequential numbering with retry-on-collision; never hand-rolled.
 */
async function createCaseWithNumberRetry(
  prisma: SeedPrisma,
  input: CreateCaseInput,
): Promise<{ id: string; number: number }> {
  const maxAttempts = 5;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const caseNumber = await nextCaseNumber(prisma, input.eventId);
    try {
      return await prisma.supportCase.create({
        data: {
          eventId: input.eventId,
          queueId: input.queueId,
          number: caseNumber,
          status: "OPEN",
          priority: input.priority,
          subject: input.subject,
          fromEmail: input.fromEmail,
          fromName: input.fromName,
          ...optionalSubjectKindWriteFields(input.subjectKind),
          subjectId: input.subjectId,
          messages: {
            create: {
              direction: "INBOUND",
              messageId: input.message.messageId,
              inReplyTo: input.message.inReplyTo,
              referencesHeader: input.message.referencesHeader,
              fromEmail: input.message.fromEmail,
              toEmails: input.message.toEmails,
              subject: input.message.subject,
              bodyText: input.message.bodyText,
              bodyHtmlSanitized: input.message.bodyHtmlSanitized,
              resendEmailId: input.message.resendEmailId,
            },
          },
        },
        select: { id: true, number: true },
      });
    } catch (err) {
      if (isPrismaUniqueConflict(err) && attempt < maxAttempts - 1) continue;
      throw err;
    }
  }
  throw new Error("failed to allocate support case number");
}

async function deleteSponsorsQueueCases(
  prisma: SeedPrisma,
  eventId: string,
): Promise<number> {
  const result = await prisma.supportCase.deleteMany({
    where: { eventId, queue: { slug: SPONSORS_QUEUE_SLUG } },
  });
  return result.count;
}

async function requireSponsorsQueue(
  prisma: SeedPrisma,
  eventId: string,
): Promise<{ id: string; defaultPriority: SupportCasePriority | null; inboundAddress: string | null }> {
  const queue = await prisma.supportQueue.findUnique({
    where: { eventId_slug: { eventId, slug: SPONSORS_QUEUE_SLUG } },
    select: { id: true, defaultPriority: true, inboundAddress: true },
  });
  if (!queue) {
    throw new Error(
      `Sponsors queue missing for event ${eventId} after ensureDefaultSupportQueues`,
    );
  }
  return queue;
}

async function upsertSponsorDealContactLink(
  prisma: SeedPrisma,
  input: {
    eventId: string;
    email: string;
    contactName: string;
    companyName: string;
    eventSponsorId: string;
  },
): Promise<void> {
  const org = await prisma.organization.findFirst({
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!org) {
    throw new Error(
      "Organization row is required to seed the unique-open-deal CrmContact/CrmContactLink. Run seed-organization first.",
    );
  }

  const email = normalizeEmail(input.email);
  if (!email) {
    throw new Error(`Invalid sponsor contact email: ${input.email}`);
  }
  const { firstName, lastName } = splitContactName(input.contactName);

  const existing = await prisma.crmContact.findUnique({
    where: { organizationId_email: { organizationId: org.id, email } },
    select: { id: true },
  });
  const contact =
    existing ??
    (await prisma.crmContact.create({
      data: {
        organizationId: org.id,
        email,
        firstName,
        lastName,
        companyName: input.companyName,
        source: "seed",
        roleHints: ["sponsor"],
      },
      select: { id: true },
    }));

  await prisma.crmContactLink.deleteMany({
    where: {
      contactId: contact.id,
      eventId: input.eventId,
      subjectKind: "EVENT_SPONSOR",
    },
  });
  await prisma.crmContactLink.create({
    data: {
      contactId: contact.id,
      eventId: input.eventId,
      ...subjectKindWriteFields("EVENT_SPONSOR"),
      subjectId: input.eventSponsorId,
    },
  });
}

/**
 * One unresolved UnroutedInboundEmail row for the "Needs event" triage list.
 * Same Message-ID from either event seeder so re-runs stay at exactly one row.
 */
export async function seedUnroutedNeedsEventEmail(prisma: SeedPrisma): Promise<void> {
  await prisma.unroutedInboundEmail.deleteMany({
    where: { messageId: { in: [SEED_UNROUTED_MESSAGE_ID, "seed-1798-unrouted-needs-event@conferenceos.demo"] } },
  });

  const rawPayload = {
    fromEmail: UNROUTED_FROM_EMAIL,
    fromName: UNROUTED_FROM_NAME,
    toEmails: [UNROUTED_TO_EMAIL],
    subject: UNROUTED_SUBJECT,
    bodyText:
      "Hello — Rye Calder at Lumen Keel. We would like to sponsor one of your upcoming conferences but the public site lists more than one event and this mailbox did not ask us to pick. Can you point us at the right prospectus and a human to talk booths with?",
    bodyHtmlSanitized: null,
    messageId: SEED_UNROUTED_MESSAGE_ID,
    inReplyTo: null,
    referencesHeader: null,
    resendEmailId: null,
  };

  await prisma.unroutedInboundEmail.create({
    data: {
      fromEmail: UNROUTED_FROM_EMAIL,
      toEmail: UNROUTED_TO_EMAIL,
      subject: UNROUTED_SUBJECT,
      messageId: SEED_UNROUTED_MESSAGE_ID,
      reason: UNROUTED_REASON,
      rawPayload: rawPayload as Prisma.InputJsonValue,
      resolvedAt: null,
      resolvedCaseId: null,
    },
  });
  console.log(
    `   + unrouted inbound ${UNROUTED_FROM_EMAIL} → ${UNROUTED_TO_EMAIL} (reason ${UNROUTED_REASON})`,
  );
}

export async function seedAiSpaceJamSponsorsInbox(
  prisma: SeedPrisma,
  eventId: string,
  eventSlug: string,
): Promise<void> {
  console.log("\n📥 Sponsors inbox (cross-event demo, #1798)…");

  const deleted = await deleteSponsorsQueueCases(prisma, eventId);
  console.log(`   sponsors-queue cases cleared: ${deleted}`);

  const ensured = await ensureDefaultSupportQueues(prisma, eventId, {
    eventSlug,
  });
  console.log(
    `   default support queues: ${ensured.queues.length} (${ensured.created} created)`,
  );
  const queue = await requireSponsorsQueue(prisma, eventId);

  const eventSponsor = await prisma.eventSponsor.findFirst({
    where: {
      eventId,
      sponsor: { contactEmail: HELIOS_EMAIL },
    },
    select: {
      id: true,
      paid: true,
      pipelineStage: true,
      sponsor: {
        select: {
          contactEmail: true,
          contactName: true,
          companyName: true,
        },
      },
    },
  });
  if (!eventSponsor) {
    throw new Error(
      `EventSponsor for ${HELIOS_EMAIL} not found on ${eventSlug}; sponsor block must run first.`,
    );
  }
  if (eventSponsor.paid || eventSponsor.pipelineStage === "PAID" || eventSponsor.pipelineStage === "LOST") {
    throw new Error(
      `Helios Dynamics EventSponsor ${eventSponsor.id} is not an open deal (paid=${eventSponsor.paid}, stage=${eventSponsor.pipelineStage}).`,
    );
  }

  await upsertSponsorDealContactLink(prisma, {
    eventId,
    email: HELIOS_EMAIL,
    contactName: eventSponsor.sponsor.contactName ?? HELIOS_NAME,
    companyName: eventSponsor.sponsor.companyName,
    eventSponsorId: eventSponsor.id,
  });

  const toEmails = [queue.inboundAddress ?? ASJ_SUPPORT_EMAIL];
  const created = await createCaseWithNumberRetry(prisma, {
    eventId,
    queueId: queue.id,
    subject: HELIOS_SUBJECT,
    fromEmail: HELIOS_EMAIL,
    fromName: HELIOS_NAME,
    priority: queue.defaultPriority ?? "HIGH",
    subjectKind: "EVENT_SPONSOR",
    subjectId: eventSponsor.id,
    message: {
      messageId: HELIOS_INBOUND_MID,
      inReplyTo: null,
      referencesHeader: null,
      fromEmail: HELIOS_EMAIL,
      toEmails,
      subject: HELIOS_SUBJECT,
      bodyText:
        "Hi team — Sol Helios at Helios Dynamics. We are locked in for Presenting and I want to confirm booth P2 sits on the keynote-hall side of the expo, not the loading-dock wall. Last year's power drop on that pad was 20A; we need 30A for the solar-array demo. Can you confirm placement and the drop before we ship crates?",
      bodyHtmlSanitized: null,
      resendEmailId: null,
    },
  });

  await prisma.supportCaseParticipant.upsert({
    where: { caseId_email: { caseId: created.id, email: HELIOS_EMAIL } },
    create: {
      caseId: created.id,
      email: HELIOS_EMAIL,
      name: HELIOS_NAME,
      source: "TO",
    },
    update: { name: HELIOS_NAME },
  });

  console.log(
    `   + OPEN [${created.number}] ${HELIOS_SUBJECT} ← ${HELIOS_EMAIL} (EVENT_SPONSOR ${eventSponsor.id})`,
  );

  await seedUnroutedNeedsEventEmail(prisma);
}

export async function seedOrbitalSummitSponsorsInbox(
  prisma: SeedPrisma,
  eventId: string,
  eventSlug: string,
): Promise<void> {
  console.log("\n📥 Sponsors inbox (cross-event demo, #1798)…");

  const deleted = await deleteSponsorsQueueCases(prisma, eventId);
  console.log(`   sponsors-queue cases cleared: ${deleted}`);

  const ensured = await ensureDefaultSupportQueues(prisma, eventId, {
    eventSlug,
  });
  console.log(
    `   default support queues: ${ensured.queues.length} (${ensured.created} created)`,
  );
  const queue = await requireSponsorsQueue(prisma, eventId);

  const eventSponsor = await prisma.eventSponsor.findFirst({
    where: {
      eventId,
      sponsor: { contactEmail: DEORBIT_EMAIL },
    },
    select: {
      id: true,
      sponsor: { select: { contactEmail: true, contactName: true } },
    },
  });
  if (!eventSponsor) {
    throw new Error(
      `EventSponsor for ${DEORBIT_EMAIL} not found on ${eventSlug}; sponsor block must run first.`,
    );
  }

  const toEmails = [queue.inboundAddress ?? OS26_SUPPORT_EMAIL];
  const created = await createCaseWithNumberRetry(prisma, {
    eventId,
    queueId: queue.id,
    subject: DEORBIT_SUBJECT,
    fromEmail: DEORBIT_EMAIL,
    fromName: DEORBIT_NAME,
    priority: queue.defaultPriority ?? "HIGH",
    subjectKind: "EVENT_SPONSOR",
    subjectId: eventSponsor.id,
    message: {
      messageId: DEORBIT_INBOUND_MID,
      inReplyTo: null,
      referencesHeader: null,
      fromEmail: DEORBIT_EMAIL,
      toEmails,
      subject: DEORBIT_SUBJECT,
      bodyText:
        "Hi — Kai Morrow at Deorbit Systems. Orbital Summit wrapped last week and our AP team still does not have the final Gold-tier invoice (booth C-02, including the lounge passes). Could you resend the PDF to this address? Happy to close it out this week.",
      bodyHtmlSanitized: null,
      resendEmailId: null,
    },
  });

  await prisma.supportCaseParticipant.upsert({
    where: { caseId_email: { caseId: created.id, email: DEORBIT_EMAIL } },
    create: {
      caseId: created.id,
      email: DEORBIT_EMAIL,
      name: DEORBIT_NAME,
      source: "TO",
    },
    update: { name: DEORBIT_NAME },
  });

  await prisma.supportCaseMessage.updateMany({
    where: { caseId: created.id, messageId: DEORBIT_INBOUND_MID },
    data: { createdAt: DEORBIT_INBOUND_AT },
  });

  await prisma.supportCaseMessage.create({
    data: {
      caseId: created.id,
      direction: "OUTBOUND",
      messageId: DEORBIT_OUTBOUND_MID,
      inReplyTo: DEORBIT_INBOUND_MID,
      referencesHeader: DEORBIT_INBOUND_MID,
      fromEmail: OS26_SUPPORT_EMAIL,
      toEmails: [DEORBIT_EMAIL],
      subject: `Re: ${DEORBIT_SUBJECT}`,
      bodyText:
        "Kai — invoice for Gold / booth C-02 is attached and copied to AP. Lounge passes were included in the original Gold package, so there is no extra line. Thanks for a smooth teardown; we will mark this resolved.",
      bodyHtmlSanitized: null,
      createdAt: DEORBIT_OUTBOUND_AT,
    },
  });

  await prisma.supportCase.update({
    where: { id: created.id },
    data: {
      status: "RESOLVED",
      resolvedAt: DEORBIT_RESOLVED_AT,
      firstResponseAt: DEORBIT_OUTBOUND_AT,
      createdAt: DEORBIT_INBOUND_AT,
    },
  });

  console.log(
    `   + RESOLVED [${created.number}] ${DEORBIT_SUBJECT} ← ${DEORBIT_EMAIL}`,
  );

  await seedUnroutedNeedsEventEmail(prisma);
}
