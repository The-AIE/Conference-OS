/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * purge-ata-from-nonprod — remove the All Things AI events from a
 * NONPRODUCTION database.
 *
 * Why this exists rather than `purge:demo`:
 *
 *   purge:demo keys on `Event.demoMode`. On production that flag is correct —
 *   the ATA events are real, so they are flagged false. Nonprod holds a COPY
 *   of that data, where the same flag now means the opposite thing: the ATA
 *   events there are demo data, but still carry demoMode=false. Running
 *   purge:demo against nonprod would therefore delete the Space Jam demo event
 *   and KEEP the ATA one — exactly backwards.
 *
 *   So this deletes by explicit slug instead. Narrow, auditable, and it cannot
 *   be confused about which database it is looking at.
 *
 * Safety:
 *   1. DRY RUN by default. --apply is required to delete anything.
 *   2. Refuses every production host in PRODUCTION_HOST_MARKERS below — not
 *      overridable with SEED_FORCE, because there is no legitimate reason to
 *      run this against production. The ATA events there are the real event;
 *      deleting them is never right. That list is hardcoded here rather than
 *      read from config/protected-database-hosts.json, so it is only as good
 *      as its last edit — check it names your target before trusting it
 *      (#1268 migrates these guards to the canonical resolver).
 *   3. Deletes only the exact slugs listed below. No pattern matching, so a
 *      typo cannot widen the blast radius.
 *   4. Prints the target hostname and full row counts before acting.
 *
 * Usage:
 *   npm run purge:ata              # dry run
 *   npm run purge:ata -- --apply   # delete
 */

import { config as loadEnv } from "dotenv";
import { createPrismaClient } from "@/lib/prisma-factory";

loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

const prisma = createPrismaClient();

/** Exact slugs. Never a LIKE pattern. */
const ATA_SLUGS = [
  "all-things-ai-2026",
  "all-things-ai-2027",
  "all-things-open-ai-2025",
  "ai-forward-charlotte-2025",
] as const;

const PRODUCTION_HOST_MARKERS = [
  "ep-noisy-wildflower-amb4t05z",
  "quiet-dust-32833531",
  // ATA production — the database this script is most likely to be pointed
  // at by mistake, and the one whose rows it would delete. It was missing
  // here while the header above claimed the script "refuses any production
  // host" (#1257 review). Full migration to the canonical resolver in #1268.
  "ep-misty-poetry-awxezivj",
] as const;

function hostOf(databaseUrl: string | undefined): string {
  if (!databaseUrl) return "";
  try {
    return new URL(databaseUrl).hostname;
  } catch {
    return "";
  }
}

async function main() {
  const apply = process.argv.includes("--apply");
  const databaseUrl = process.env.DATABASE_URL;
  const host = hostOf(databaseUrl);

  console.log("");
  console.log("  Purge All Things AI from nonproduction");
  console.log("  ──────────────────────────────────────");
  console.log(`  target : ${host || "(DATABASE_URL not set)"}`);
  console.log(`  mode   : ${apply ? "APPLY (will delete)" : "dry run (no changes)"}`);
  console.log("");

  if (!databaseUrl) {
    console.error(
      "  DATABASE_URL is not set.\n\n" +
        "    vercel env pull .env.local --environment=development --yes\n"
    );
    process.exitCode = 1;
    return;
  }

  // Deliberately NOT overridable. This script must never touch production.
  if (PRODUCTION_HOST_MARKERS.some((m) => host.includes(m))) {
    console.error(
      "  REFUSED: this is a production host.\n\n" +
        "  On production the All Things AI events are the REAL event, not demo\n" +
        "  data. This script has no legitimate use there and does not honour\n" +
        "  SEED_FORCE.\n"
    );
    process.exitCode = 1;
    return;
  }

  const events = await prisma.event.findMany({
    where: { slug: { in: [...ATA_SLUGS] } },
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

  const survivors = await prisma.event.count({
    where: { slug: { notIn: [...ATA_SLUGS] } },
  });

  if (events.length === 0) {
    console.log("  No All Things AI events found. Nothing to do.");
    console.log(`  (${survivors} other event(s) present and untouched.)\n`);
    return;
  }

  console.log(`  Would delete ${events.length} event(s):`);
  let regs = 0;
  for (const e of events) {
    regs += e._count.registrations;
    console.log(
      `    - ${e.slug}  [${e.status}]  ${e._count.sessions} sessions, ` +
        `${e._count.tracks} tracks, ${e._count.sponsors} sponsors, ` +
        `${e._count.registrations} registrations`
    );
  }
  console.log("");
  console.log(`  Events that will NOT be touched: ${survivors}`);
  if (regs > 0) {
    console.log("");
    console.log(
      `  NOTE: ${regs} registration(s) will go with them. On nonproduction these\n` +
        "        are copies, but confirm you are not looking at the only copy."
    );
  }
  console.log("");

  if (!apply) {
    console.log("  Dry run — nothing deleted. Re-run with --apply.\n");
    return;
  }

  const result = await prisma.event.deleteMany({
    where: { id: { in: events.map((e) => e.id) }, slug: { in: [...ATA_SLUGS] } },
  });

  const remainingAta = await prisma.event.count({ where: { slug: { in: [...ATA_SLUGS] } } });
  const remainingOther = await prisma.event.count({ where: { slug: { notIn: [...ATA_SLUGS] } } });

  console.log(`  Deleted ${result.count} event(s).`);
  console.log(`  All Things AI events remaining : ${remainingAta}`);
  console.log(`  Other events remaining         : ${remainingOther}`);

  if (remainingOther !== survivors) {
    console.error(
      "\n  WARNING: the count of other events changed. Investigate before\n" +
        "  trusting this database.\n"
    );
    process.exitCode = 1;
    return;
  }
  console.log("\n  Done. Nonproduction now carries only demo data.\n");
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
