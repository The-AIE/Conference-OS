/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/*
 * sync-meetup-recordings — run the Meetup-recordings ingestion by hand.
 *
 * Same code path as the daily Vercel Cron (/api/meetup/recordings-sync):
 * backfill the reviewed seed (prisma/seed-data/meetup-recordings.json), then
 * add new public YouTube channel videos that match an ONLINE Meetup event.
 * Create-only and keyed by youtubeId, so re-running it is safe.
 *
 * Dry run by default: fetches, matches and prints the plan, writes nothing.
 *
 * Usage:
 *   npm run sync:meetup-recordings                 # dry run against DATABASE_URL
 *   npm run sync:meetup-recordings -- --apply      # write
 *   npm run sync:meetup-recordings -- --seed-only  # no network: seed backfill only
 *
 * A protected Production database host is refused unless SEED_FORCE=1 is set
 * (the same override the other seeders use). That run is the owner's call.
 */

import { config as loadEnv } from "dotenv";
import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "@/lib/prisma-factory";
import {
  createMissingRecordingEvents,
  describeError,
  MEETUP_RECORDINGS_SEED,
  syncMeetupRecordings,
} from "@/lib/meetup-recordings";
import { matchesProtectedDatabaseHost } from "../src/lib/protected-database-hosts";
import { isMainModule } from "./lib/is-main.mjs";

export function parseArgs(argv: readonly string[]): { apply: boolean; seedOnly: boolean } {
  let apply = false;
  let seedOnly = false;
  for (const arg of argv) {
    if (arg === "--apply") apply = true;
    else if (arg === "--dry-run") apply = false;
    else if (arg === "--seed-only") seedOnly = true;
    else throw new Error(`unknown argument ${arg}`);
  }
  return { apply, seedOnly };
}

export function isRefusedProductionTarget(
  databaseUrl: string | undefined,
  seedForce: string | undefined,
): boolean {
  if (!databaseUrl) return false;
  let host = "";
  try {
    host = new URL(databaseUrl).hostname;
  } catch {
    return false;
  }
  return matchesProtectedDatabaseHost(host) && seedForce !== "1";
}

export async function main(argv = process.argv.slice(2), env = process.env): Promise<number> {
  const { apply, seedOnly } = parseArgs(argv);
  if (!env.DATABASE_URL) {
    console.error("DATABASE_URL is not set.");
    return 2;
  }
  if (apply && isRefusedProductionTarget(env.DATABASE_URL, env.SEED_FORCE)) {
    console.error(
      "Refusing to write: DATABASE_URL is a protected Production host. " +
        "Run with --dry-run, or set SEED_FORCE=1 deliberately (owner decision).",
    );
    return 1;
  }

  const db = createPrismaClient(env.DATABASE_URL) as PrismaClient;
  try {
    const dryRun = !apply;
    const result = seedOnly
      ? {
          dryRun,
          backfilled: (await createMissingRecordingEvents(MEETUP_RECORDINGS_SEED, { db, dryRun })).created,
          added: [],
          unmatched: [],
        }
      : await syncMeetupRecordings({ db, dryRun });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (err) {
    // Code + safe details only — never upstream bodies.
    console.error(JSON.stringify({ error: "Meetup recordings sync failed", ...describeError(err) }));
    return 1;
  } finally {
    await db.$disconnect();
  }
}

if (isMainModule(import.meta.url)) {
  loadEnv({ path: ".env.local" });
  loadEnv({ path: ".env" });
  main().then((code) => {
    process.exitCode = code;
  });
}
