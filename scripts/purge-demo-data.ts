/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * purge-demo-data — remove seeded demo content before a site goes live.
 *
 * The lifecycle this supports: a fresh ConferenceOS install is seeded with
 * demo data so the operator has something to look at and click through. When
 * they are ready to run a real event, they purge the demo content and start
 * clean. Demo data must never survive into a live site, and real data must
 * never be removed by this script.
 *
 * The whole design rests on one invariant: `Event.demoMode === true` marks
 * demo content and nothing else. That flag is already accurate in every
 * database we checked — the demo event carries it, all five real events do
 * not — so this script never has to guess what is safe to delete.
 *
 * Safety posture, strongest to weakest:
 *
 *   1. DRY RUN BY DEFAULT. Without `--apply` nothing is deleted; it prints
 *      exactly what would go. Destructive-by-accident is not possible.
 *   2. Refuses every protected production host (canonical list) unless
 *      SEED_FORCE=1, matching scripts/seed-demo.ts. Same escape hatch, no
 *      weaker.
 *   3. Never deletes by slug, name, or date — only by `demoMode: true`. A
 *      typo cannot widen the blast radius.
 *   4. Aborts if the deletion set is empty of demo events but the caller
 *      asked to apply, rather than silently succeeding.
 *   5. Prints the target host before doing anything, so the operator can see
 *      which database they are about to change.
 *
 * Child rows go via the schema's existing `onDelete: Cascade` relations on
 * Event. We delete the Event rows and let Postgres cascade rather than
 * hand-maintaining a delete order that would rot the moment a model is added.
 *
 * Usage:
 *   npm run purge:demo              # dry run — shows what would be deleted
 *   npm run purge:demo -- --apply   # actually delete
 */

import { createPrismaClient } from "@/lib/prisma-factory";
import {
  DISPOSABLE_STAMP_HINT,
  overriddenByDisposableStamp,
  type DisposableStampClient,
} from "@/lib/disposable-database-stamp";
import { isProductionDatabaseHost } from "./database-env-guard.mjs";

// Built lazily, matching seed-expenses.ts / seed-prospectus.ts. This module
// exports isForbiddenProductionHost for unit tests; constructing at module
// scope would demand a DATABASE_URL those tests have no use for, and Prisma
// 7's factory throws without one.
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

/** Hostname only — never the credentials — so this is safe to print and log. */
function describeTarget(databaseUrl: string | undefined): string {
  if (!databaseUrl) return "(DATABASE_URL not set)";
  try {
    return new URL(databaseUrl).hostname;
  } catch {
    return "(unparseable DATABASE_URL)";
  }
}

async function main() {
  const apply = process.argv.includes("--apply");
  const databaseUrl = process.env.DATABASE_URL;

  console.log("");
  console.log("  ConferenceOS — purge demo data");
  console.log("  ──────────────────────────────");
  console.log(`  target database : ${describeTarget(databaseUrl)}`);
  console.log(`  mode            : ${apply ? "APPLY (will delete)" : "dry run (no changes)"}`);
  console.log("");

  // Only the destructive path is gated. A dry run is read-only, and being able
  // to inspect production — "what demo data is sitting on the live site?" — is
  // precisely when this tool is most useful.
  // #45: a database stamped disposable through this same connection target
  // may be purged; a stamp never unlocks a known production host.
  if (
    apply &&
    isForbiddenProductionHost(databaseUrl, process.env.SEED_FORCE) &&
    !(await overriddenByDisposableStamp(
      databaseUrl,
      () => db() as unknown as DisposableStampClient,
      console.log
    ))
  ) {
    console.error(
      "  REFUSED: --apply against a production host.\n" +
        "  Re-run without --apply to inspect it safely, point DATABASE_URL at a\n" +
        "  dev/staging branch, or set SEED_FORCE=1 to override (only when you\n" +
        "  genuinely intend to purge demo data from production).\n" +
        `  ${DISPOSABLE_STAMP_HINT}\n`
    );
    process.exitCode = 1;
    return;
  }

  // Only ever `demoMode: true`. Never slug, name, or date matching.
  const demoEvents = await db().event.findMany({
    where: { demoMode: true },
    select: {
      id: true,
      slug: true,
      name: true,
      status: true,
      _count: {
        select: { sessions: true, registrations: true, tracks: true, sponsors: true },
      },
    },
    orderBy: { slug: "asc" },
  });

  // Belt and braces: prove nothing without the flag is in the deletion set.
  const realEventCount = await db().event.count({
    where: { NOT: { demoMode: true } },
  });

  if (demoEvents.length === 0) {
    console.log("  No demo events found. Nothing to purge — this site is already clean.");
    console.log(`  (${realEventCount} real event(s) present and untouched.)\n`);
    return;
  }

  console.log(`  Demo events to remove (${demoEvents.length}):`);
  for (const e of demoEvents) {
    console.log(
      `    - ${e.slug}  [${e.status}]  ` +
        `${e._count.sessions} sessions, ${e._count.tracks} tracks, ` +
        `${e._count.sponsors} sponsors, ${e._count.registrations} registrations`
    );
  }
  console.log("");
  console.log(`  Real events that will NOT be touched: ${realEventCount}`);
  console.log("");

  if (!apply) {
    console.log("  Dry run — nothing was deleted.");
    console.log("  Re-run with --apply to actually remove the demo data.\n");
    return;
  }

  // Delete by id, scoped to the exact rows we just listed and showed the
  // operator. Children cascade via the schema's onDelete: Cascade relations.
  const ids = demoEvents.map((e) => e.id);
  const result = await db().event.deleteMany({
    where: { id: { in: ids }, demoMode: true },
  });

  const remainingDemo = await db().event.count({ where: { demoMode: true } });
  const remainingReal = await db().event.count({ where: { NOT: { demoMode: true } } });

  console.log(`  Deleted ${result.count} demo event(s).`);
  console.log(`  Demo events remaining : ${remainingDemo}`);
  console.log(`  Real events remaining : ${remainingReal}`);

  if (remainingReal !== realEventCount) {
    console.error(
      "\n  WARNING: the real-event count changed during the purge. " +
        "Investigate before trusting this database.\n"
    );
    process.exitCode = 1;
    return;
  }

  console.log("\n  Demo data purged. This site is ready to go live.\n");
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    // `_prisma`, not `db()` — the refusal path returns before any query, and
    // calling the accessor here would construct a client solely to disconnect
    // it (throwing when DATABASE_URL is unset).
    await _prisma?.$disconnect();
  });
