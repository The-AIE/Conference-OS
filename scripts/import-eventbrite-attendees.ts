/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * EventBrite bulk attendee import (#1142) — Phases 1–3.
 *
 * Usage:
 *   # Safe default: dry-run against a fixture (no network, no writes)
 *   npx tsx scripts/import-eventbrite-attendees.ts \
 *     --event all-things-ai-2025 \
 *     --fixture prisma/seed-data/eventbrite-attendees.fixture.json
 *
 *   # Dry-run against live EventBrite (read-only API; still no DB writes)
 *   EVENTBRITE_API_TOKEN=… npx tsx scripts/import-eventbrite-attendees.ts \
 *     --event all-things-ai-2025 \
 *     --eventbrite-event 123456789 \
 *     --dry-run
 *
 *   # Live write (nonprod only; protected hosts refused unless IMPORT_FORCE=1)
 *   EVENTBRITE_API_TOKEN=… npx tsx scripts/import-eventbrite-attendees.ts \
 *     --event all-things-ai-2025 \
 *     --eventbrite-event 123456789 \
 *     --live
 *
 * Safety:
 * - Dry-run is the default (pass --live to write).
 * - Live mode refuses Production Neon hosts (same marker as seed-demo)
 *   unless IMPORT_FORCE=1 or SEED_FORCE=1.
 * - Idempotent: skips by eventbriteAttendeeId and by (email, event).
 * - Live mode provisions/links a Clerk user per email via createOrLinkClerkUser
 *   (#1144) so Registration.clerkUserId stays non-null. Dry-run never calls
 *   Clerk's write API (createUser); it may read getUserList to report
 *   create vs link.
 * - Returning attendees claim ephemeral-owned rows on /profile or register
 *   when their verified Clerk email matches — see
 *   docs/runbooks/attendee-history-import.md (#1180 / #1144).
 *
 * Phase 4 (bulk TicketType import) is intentionally OUT of scope.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPrismaClient } from "@/lib/prisma-factory";
import {
  EventbriteClient,
  applyImport,
  assertLiveImportAllowed,
  formatImportSummary,
  planImport,
  resolveDryRunMode,
  resolveEventbriteToken,
  type EventbriteAttendee,
  type EventbriteOrder,
  type RegistrationWriteInput,
} from "@/lib/eventbrite";
import {
  IMPORTED_FROM_EVENTBRITE,
  createOrLinkClerkUser,
} from "@/lib/ephemeral-clerk-user";
import type { PrismaClient, RegistrationStatus } from "@prisma/client";

function usage(exitCode = 1): never {
  console.error(`
Usage:
  npx tsx scripts/import-eventbrite-attendees.ts --event <slug-or-id> [options]

Required:
  --event <slug|id>              ConferenceOS Event slug or id

Source (one of):
  --fixture <path>               JSON fixture { attendees, orders? }
  --eventbrite-event <ebId>      Live EventBrite event id (needs EVENTBRITE_API_TOKEN)

Mode:
  --dry-run                      Plan only (default)
  --live                         Write Registration rows (nonprod; force for prod)

Optional:
  --fallback-ticket-type <id>    TicketType id when ticket_class mapping misses
  --include-cancelled            Import cancelled/refunded attendees (default: skip)
  --fetch-orders                 Fetch order details for paid amounts (live source only)

Env:
  EVENTBRITE_API_TOKEN           EventBrite private/OAuth token (live source)
  DATABASE_URL                   Target database (live writes)
  CLERK_SECRET_KEY               Required for --live (ephemeral Clerk users)
  IMPORT_FORCE=1 | SEED_FORCE=1  Allow live write against protected hosts
`);
  process.exit(exitCode);
}

function getArg(argv: string[], name: string): string | undefined {
  const idx = argv.indexOf(name);
  if (idx === -1) return undefined;
  const value = argv[idx + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} requires a value`);
  }
  return value;
}

interface FixtureFile {
  attendees: EventbriteAttendee[];
  orders?: EventbriteOrder[];
  eventbriteEventId?: string;
}

function loadFixture(path: string): FixtureFile {
  const abs = resolve(process.cwd(), path);
  const raw = JSON.parse(readFileSync(abs, "utf8")) as FixtureFile;
  if (!Array.isArray(raw.attendees)) {
    throw new Error(`Fixture ${path} must contain an "attendees" array`);
  }
  return raw;
}

async function resolveEvent(
  prisma: PrismaClient,
  slugOrId: string,
): Promise<{ id: string; slug: string; name: string }> {
  const bySlug = await prisma.event.findUnique({
    where: { slug: slugOrId },
    select: { id: true, slug: true, name: true },
  });
  if (bySlug) return bySlug;
  const byId = await prisma.event.findUnique({
    where: { id: slugOrId },
    select: { id: true, slug: true, name: true },
  });
  if (byId) return byId;
  throw new Error(
    `Event not found for --event ${slugOrId}. Create the ConferenceOS event first.`,
  );
}

function statusFor(attendee: {
  cancelled: boolean;
  refunded: boolean;
  checkedIn: boolean;
}): RegistrationStatus {
  if (attendee.cancelled || attendee.refunded) return "CANCELLED";
  if (attendee.checkedIn) return "CHECKED_IN";
  return "CONFIRMED";
}

function createPrismaWriter(prisma: PrismaClient) {
  return {
    async createRegistration(input: RegistrationWriteInput) {
      const { attendee, eventId, ticketTypeId, clerkUserId, questionIdsByLabel } =
        input;

      const registration = await prisma.registration.create({
        data: {
          eventId,
          ticketTypeId,
          clerkUserId,
          firstName: attendee.firstName,
          lastName: attendee.lastName,
          email: attendee.email,
          organization: attendee.organization,
          jobTitle: attendee.jobTitle,
          phone: attendee.phone,
          eventbriteAttendeeId: attendee.eventbriteAttendeeId,
          eventbriteOrderId: attendee.eventbriteOrderId,
          eventbriteBarcode: attendee.eventbriteBarcode,
          registrationSource: "EVENTBRITE",
          paidAmountCents: attendee.paidAmountCents,
          checkInAt: attendee.checkInAt,
          status: statusFor(attendee),
          // Prefer EventBrite barcode as QR when present and unique-enough.
          ...(attendee.eventbriteBarcode
            ? { qrCode: `eb:${attendee.eventbriteBarcode}` }
            : {}),
        },
        select: { id: true },
      });

      for (const answer of attendee.answers) {
        const questionId =
          questionIdsByLabel.get(answer.questionLabel.trim().toLowerCase()) ??
          null;
        if (!questionId) continue;
        await prisma.registrationAnswer.upsert({
          where: {
            registrationId_questionId: {
              registrationId: registration.id,
              questionId,
            },
          },
          create: {
            registrationId: registration.id,
            questionId,
            value: answer.value as object,
          },
          update: {
            value: answer.value as object,
          },
        });
      }

      // Bump sold count when mapping to a real ticket type (best-effort).
      await prisma.ticketType.update({
        where: { id: ticketTypeId },
        data: { sold: { increment: 1 } },
      });

      return registration;
    },
  };
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    usage(0);
  }

  const eventRef = getArg(argv, "--event");
  if (!eventRef) {
    console.error("Missing required --event <slug-or-id>");
    usage(1);
  }

  const fixturePath = getArg(argv, "--fixture");
  const eventbriteEventId = getArg(argv, "--eventbrite-event");
  const fallbackTicketTypeId = getArg(argv, "--fallback-ticket-type") ?? null;
  const includeCancelled = argv.includes("--include-cancelled");
  const fetchOrders = argv.includes("--fetch-orders");

  let dryRunMode;
  try {
    dryRunMode = resolveDryRunMode(argv);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    return 1;
  }
  const { dryRun, explicit } = dryRunMode;

  if (!fixturePath && !eventbriteEventId) {
    console.error("Provide --fixture <path> or --eventbrite-event <id>");
    usage(1);
  }

  // Live-write guard before any DB work that could mutate.
  assertLiveImportAllowed({ dryRun, databaseUrl: process.env.DATABASE_URL });

  if (explicit === "default-dry-run") {
    console.log(
      "Mode: dry-run (default). Pass --live to write, or --dry-run to silence this note.",
    );
  } else {
    console.log(`Mode: ${dryRun ? "dry-run" : "LIVE"}`);
  }

  let attendees: EventbriteAttendee[] = [];
  const ordersById = new Map<string, EventbriteOrder>();

  if (fixturePath) {
    const fixture = loadFixture(fixturePath);
    attendees = fixture.attendees;
    for (const order of fixture.orders ?? []) {
      ordersById.set(String(order.id), order);
    }
    console.log(
      `Source: fixture ${fixturePath} (${attendees.length} attendees)`,
    );
  } else {
    const token = resolveEventbriteToken();
    if (!token) {
      console.error(
        "EVENTBRITE_API_TOKEN (or EVENTBRITE_OAUTH_TOKEN) is required for --eventbrite-event",
      );
      return 1;
    }
    const client = new EventbriteClient({ token });
    console.log(`Source: EventBrite event ${eventbriteEventId}`);
    attendees = await client.listEventAttendees(eventbriteEventId!);
    console.log(`  fetched ${attendees.length} attendees`);

    if (fetchOrders) {
      const orderIds = new Set(
        attendees
          .map((a) => a.order_id)
          .filter((id): id is string => Boolean(id))
          .map(String),
      );
      for (const orderId of orderIds) {
        try {
          const order = await client.getOrder(orderId);
          ordersById.set(orderId, order);
        } catch (err) {
          console.warn(
            `  warn: could not fetch order ${orderId}:`,
            err instanceof Error ? err.message : err,
          );
        }
      }
      console.log(`  fetched ${ordersById.size} orders`);
    }
  }

  // Planning against ticket types + existing regs requires DB read access.
  // Even dry-run needs the target event + mappings for a meaningful plan.
  if (!process.env.DATABASE_URL) {
    // Fixture-only plan path without DB: map nothing, report ticket errors.
    console.warn(
      "DATABASE_URL unset — planning without ticket/registration lookup " +
        "(all creates will error unless --fallback-ticket-type is set).",
    );
    const planned = planImport({
      attendees,
      ordersById,
      existingRegistrations: [],
      ticketTypes: [],
      fallbackTicketTypeId,
      skipCancelled: !includeCancelled,
    });
    const summary = await applyImport({
      eventId: "unknown",
      actions: planned.actions,
      questions: [],
      dryRun: true,
      writer: {
        async createRegistration() {
          throw new Error("unreachable in no-db path");
        },
      },
    });
    console.log(formatImportSummary(summary));
    if (planned.skippedMissingEmail > 0) {
      console.log(`  (skipped ${planned.skippedMissingEmail} with no email)`);
    }
    return summary.errors > 0 ? 2 : 0;
  }

  const prisma = createPrismaClient();
  try {
    const event = await resolveEvent(prisma, eventRef!);
    console.log(`Target event: ${event.slug} (${event.id}) — ${event.name}`);

    const [ticketTypes, existing, questions] = await Promise.all([
      prisma.ticketType.findMany({
        where: { eventId: event.id },
        select: {
          id: true,
          name: true,
          eventbriteTicketClassId: true,
        },
      }),
      prisma.registration.findMany({
        where: { eventId: event.id },
        select: {
          id: true,
          email: true,
          eventbriteAttendeeId: true,
        },
      }),
      prisma.registrationQuestion.findMany({
        where: { eventId: event.id, active: true },
        select: { id: true, label: true },
      }),
    ]);

    const planned = planImport({
      attendees,
      ordersById,
      existingRegistrations: existing,
      ticketTypes,
      fallbackTicketTypeId,
      skipCancelled: !includeCancelled,
    });

    const summary = await applyImport({
      eventId: event.id,
      actions: planned.actions,
      questions,
      dryRun,
      writer: createPrismaWriter(prisma),
      // #1144: live creates/links ephemeral Clerk users; dry-run is read-only plan.
      resolveClerkUser: async (attendee) => {
        const result = await createOrLinkClerkUser(
          attendee.email,
          attendee.firstName,
          attendee.lastName,
          {
            importedFrom: IMPORTED_FROM_EVENTBRITE,
            importedAt: new Date().toISOString(),
          },
          { dryRun: false },
        );
        return {
          clerkUserId: result.clerkUserId,
          outcome: result.outcome,
        };
      },
      planClerkUser: async (attendee) => {
        const result = await createOrLinkClerkUser(
          attendee.email,
          attendee.firstName,
          attendee.lastName,
          {
            importedFrom: IMPORTED_FROM_EVENTBRITE,
          },
          { dryRun: true },
        );
        return {
          clerkUserId: result.clerkUserId,
          outcome: result.outcome,
        };
      },
    });

    console.log(formatImportSummary(summary));
    if (planned.skippedMissingEmail > 0) {
      console.log(`  (skipped ${planned.skippedMissingEmail} with no email)`);
    }

    return summary.errors > 0 ? 2 : 0;
  } finally {
    await prisma.$disconnect();
  }
}

// Only auto-run when executed as the script entrypoint (not when unit-tested).
const isEntrypoint =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("import-eventbrite-attendees.ts") ||
    process.argv[1].endsWith("import-eventbrite-attendees.js"));

if (isEntrypoint) {
  main()
    .then((code) => {
      process.exit(code);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
