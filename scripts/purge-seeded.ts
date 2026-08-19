/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * purge-seeded — remove rows created by a named seed batch (#1364).
 *
 * Companion to list-seeded.ts. Event.demoMode already marks whole demo
 * events and scripts/purge-demo-data.ts already purges by it; this script
 * deletes *row-level* seed provenance inside an event, including a real
 * event that is not demoMode.
 *
 * Safety posture, strongest to weakest (matched to purge-demo-data.ts):
 *
 *   1. DRY RUN BY DEFAULT. Without `--apply` nothing is deleted; it prints
 *      exactly what would go. Destructive-by-accident is not possible.
 *   2. Refuses every protected production host (canonical list) unless
 *      SEED_FORCE=1, matching scripts/seed-demo.ts. Same escape hatch, no
 *      weaker.
 *   3. Never deletes by slug, name, or date — only by `seedBatch` equal to
 *      the caller-supplied batch id. A typo cannot widen the blast radius
 *      onto unmarked (null) rows: SQL NULL never equals a string, and the
 *      where-clause also asserts `seedBatch IS NOT NULL`.
 *   4. Aborts if the deletion set is empty but the caller asked to apply,
 *      rather than silently succeeding.
 *   5. Prints the target host before doing anything, so the operator can see
 *      which database they are about to change.
 *
 * Usage:
 *   npm run purge:seeded -- --event <slug> --batch <id>            # dry run
 *   npm run purge:seeded -- --event <slug> --batch <id> --apply    # delete
 */

import { createPrismaClient } from "@/lib/prisma-factory";
import { isProductionDatabaseHost } from "./database-env-guard.mjs";
import {
  argvFlagValue,
  isApplyRequested,
  seedBatchEqualsWhere,
} from "./seed-batch";
import {
  collectSeededRows,
  describeTarget,
  type ListSeededDb,
  type SeededRow,
} from "./list-seeded";

let _prisma: ReturnType<typeof createPrismaClient> | undefined;
const db = () => (_prisma ??= createPrismaClient());

/**
 * True when DATABASE_URL points at a production host (canonical protected
 * list via isProductionDatabaseHost) and SEED_FORCE is not exactly "1".
 * Pure — no side effects, so it is unit-testable.
 */
export function isForbiddenProductionHost(
  databaseUrl: string | undefined,
  seedForce: string | undefined
): boolean {
  return isProductionDatabaseHost(databaseUrl) && seedForce !== "1";
}

export type PurgeSeededArgs = {
  apply: boolean;
  eventSlug?: string;
  batchId?: string;
};

export function parsePurgeSeededArgs(argv: readonly string[]): PurgeSeededArgs {
  return {
    apply: isApplyRequested(argv),
    eventSlug: argvFlagValue(argv, "--event"),
    batchId: argvFlagValue(argv, "--batch"),
  };
}

export const PURGE_SEEDED_USAGE =
  "Usage: npx tsx scripts/purge-seeded.ts --event <slug> --batch <id> [--apply]";

export function validatePurgeSeededArgs(args: PurgeSeededArgs): string | null {
  if (!args.eventSlug || !args.batchId) return PURGE_SEEDED_USAGE;
  return null;
}

/**
 * The delete where-clause. Always keyed by the exact batch id AND
 * `seedBatch IS NOT NULL`. Never slug/name/date. Never null.
 */
export function purgeSeededWhere(batchId: string): {
  seedBatch: string;
  NOT: { seedBatch: null };
} {
  return seedBatchEqualsWhere(batchId);
}

export type PurgeSeededDb = ListSeededDb & {
  event: ListSeededDb["event"] & {
    deleteMany: (args: unknown) => Promise<{ count: number }>;
  };
  session: ListSeededDb["session"] & {
    deleteMany: (args: unknown) => Promise<{ count: number }>;
  };
  sessionSpeaker: ListSeededDb["sessionSpeaker"] & {
    deleteMany: (args: unknown) => Promise<{ count: number }>;
  };
  ticketType: ListSeededDb["ticketType"] & {
    deleteMany: (args: unknown) => Promise<{ count: number }>;
  };
  sponsor: ListSeededDb["sponsor"] & {
    deleteMany: (args: unknown) => Promise<{ count: number }>;
  };
  faqItem: ListSeededDb["faqItem"] & {
    deleteMany: (args: unknown) => Promise<{ count: number }>;
  };
};

export type PurgeSeededResult = {
  exitCode: number;
  applied: boolean;
  deleted: Record<string, number>;
  rows: SeededRow[];
  message: string;
};

function idsOf(rows: SeededRow[], model: SeededRow["model"]): string[] {
  return rows.filter((r) => r.model === model).map((r) => r.id);
}

export async function runPurgeSeeded(options: {
  apply: boolean;
  eventSlug: string;
  batchId: string;
  databaseUrl?: string;
  seedForce?: string;
  db: PurgeSeededDb;
}): Promise<PurgeSeededResult> {
  const emptyDeleted = {
    Event: 0,
    Session: 0,
    SessionSpeaker: 0,
    TicketType: 0,
    Sponsor: 0,
    FaqItem: 0,
  };

  if (options.apply && isForbiddenProductionHost(options.databaseUrl, options.seedForce)) {
    return {
      exitCode: 1,
      applied: false,
      deleted: emptyDeleted,
      rows: [],
      message:
        "REFUSED: --apply against a production host.\n" +
        "  Re-run without --apply to inspect it safely, point DATABASE_URL at a\n" +
        "  dev/staging branch, or set SEED_FORCE=1 to override (only when you\n" +
        "  genuinely intend to purge seeded rows from production).",
    };
  }

  const event = await options.db.event.findUnique({
    where: { slug: options.eventSlug },
    select: { id: true, slug: true },
  });
  if (!event) {
    return {
      exitCode: 1,
      applied: false,
      deleted: emptyDeleted,
      rows: [],
      message: `Event not found: ${options.eventSlug}`,
    };
  }

  const rows = await collectSeededRows(options.db, {
    eventId: event.id,
    eventSlug: event.slug,
    batchId: options.batchId,
  });

  if (rows.length === 0) {
    return {
      exitCode: options.apply ? 1 : 0,
      applied: false,
      deleted: emptyDeleted,
      rows,
      message: options.apply
        ? "APPLY aborted: deletion set is empty. Nothing matched this event+batch."
        : "No seeded rows matched this event+batch. Nothing to purge.",
    };
  }

  if (!options.apply) {
    return {
      exitCode: 0,
      applied: false,
      deleted: emptyDeleted,
      rows,
      message: "Dry run — nothing was deleted. Re-run with --apply to actually remove these rows.",
    };
  }

  const where = purgeSeededWhere(options.batchId);
  const speakerIds = idsOf(rows, "SessionSpeaker");
  const sessionIds = idsOf(rows, "Session");
  const faqIds = idsOf(rows, "FaqItem");
  const ticketIds = idsOf(rows, "TicketType");
  const sponsorIds = idsOf(rows, "Sponsor");
  const eventIds = idsOf(rows, "Event");

  // Child-ish models first so a later Event delete is not required for
  // seeded rows that live inside a real (unmarked) event.
  const speakers = speakerIds.length
    ? await options.db.sessionSpeaker.deleteMany({
        where: { id: { in: speakerIds }, ...where },
      })
    : { count: 0 };
  const sessions = sessionIds.length
    ? await options.db.session.deleteMany({
        where: { id: { in: sessionIds }, ...where },
      })
    : { count: 0 };
  const faqs = faqIds.length
    ? await options.db.faqItem.deleteMany({
        where: { id: { in: faqIds }, ...where },
      })
    : { count: 0 };
  const tickets = ticketIds.length
    ? await options.db.ticketType.deleteMany({
        where: { id: { in: ticketIds }, ...where },
      })
    : { count: 0 };
  const sponsors = sponsorIds.length
    ? await options.db.sponsor.deleteMany({
        where: { id: { in: sponsorIds }, ...where },
      })
    : { count: 0 };
  const events = eventIds.length
    ? await options.db.event.deleteMany({
        where: { id: { in: eventIds }, ...where },
      })
    : { count: 0 };

  return {
    exitCode: 0,
    applied: true,
    deleted: {
      Event: events.count,
      Session: sessions.count,
      SessionSpeaker: speakers.count,
      TicketType: tickets.count,
      Sponsor: sponsors.count,
      FaqItem: faqs.count,
    },
    rows,
    message: "Seeded rows purged.",
  };
}

async function main() {
  const args = parsePurgeSeededArgs(process.argv.slice(2));
  const databaseUrl = process.env.DATABASE_URL;

  console.log("");
  console.log("  ConferenceOS — purge seeded rows");
  console.log("  ────────────────────────────────");
  console.log(`  target database : ${describeTarget(databaseUrl)}`);
  console.log(
    `  mode            : ${args.apply ? "APPLY (will delete)" : "dry run (no changes)"}`
  );
  console.log(`  event           : ${args.eventSlug ?? "(missing --event)"}`);
  console.log(`  batch           : ${args.batchId ?? "(missing --batch)"}`);
  console.log("");

  const usage = validatePurgeSeededArgs(args);
  if (usage) {
    console.error(`  ${usage}\n`);
    process.exitCode = 1;
    return;
  }

  const result = await runPurgeSeeded({
    apply: args.apply,
    eventSlug: args.eventSlug!,
    batchId: args.batchId!,
    databaseUrl,
    seedForce: process.env.SEED_FORCE,
    db: db() as unknown as PurgeSeededDb,
  });

  if (result.message.startsWith("REFUSED") || result.exitCode === 1) {
    console.error(`  ${result.message}\n`);
    process.exitCode = result.exitCode;
    return;
  }

  if (result.rows.length > 0) {
    const byModel = new Map<string, number>();
    for (const row of result.rows) {
      byModel.set(row.model, (byModel.get(row.model) ?? 0) + 1);
    }
    console.log(`  Seeded rows in scope (${result.rows.length}):`);
    for (const [model, n] of [...byModel.entries()].sort()) {
      console.log(`    - ${model}: ${n}`);
    }
    console.log("");
  }

  if (result.applied) {
    console.log("  Deleted:");
    for (const [model, n] of Object.entries(result.deleted)) {
      console.log(`    - ${model}: ${n}`);
    }
    console.log("");
  }

  console.log(`  ${result.message}\n`);
  process.exitCode = result.exitCode;
}

const invoked = process.argv[1] ?? "";
if (/purge-seeded\.(ts|js|mjs|cjs)$/.test(invoked)) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await _prisma?.$disconnect();
    });
}
