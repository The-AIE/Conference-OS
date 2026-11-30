/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1257 verification harness — run the real durable rate-limit upsert against
 * a live Postgres with both the old (NUL) and new (U+001F) key separators.
 *
 * NEVER point this at production: it writes probe rows, and it deliberately
 * submits a NUL byte. Usage:
 *   RATE_LIMIT_VERIFY_NONPROD=1 DATABASE_URL=<nonprod url> \
 *     node scripts/verify-rate-limit-key.mjs
 */

import { createPrismaClient } from "./lib/prisma-client.mjs";
import { tsImport } from "tsx/esm/api";
import { isMainModule } from "./lib/is-main.mjs";
import { isProductionDatabaseHost } from "./database-env-guard.mjs";

export async function main(createClient = createPrismaClient) {
  // Executable guard, not just a comment (#1257 review). Three independent
  // refusals: an explicit opt-in, a hard stop on any production runtime, and —
  // because a laptop has no VERCEL_ENV — a check of the URL's own host against
  // the repository's protected-host list.
  if (process.env.RATE_LIMIT_VERIFY_NONPROD !== "1") {
    console.error(
      "Refusing to run: set RATE_LIMIT_VERIFY_NONPROD=1 and point DATABASE_URL at a nonprod database."
    );
    return 1;
  }

  if (
    process.env.VERCEL_ENV === "production" ||
    process.env.NEXT_PUBLIC_APP_ENV === "production"
  ) {
    console.error("Refusing to run against a production runtime.");
    return 1;
  }

  if (!process.env.DATABASE_URL) {
    console.error("Refusing to run: DATABASE_URL is not set.");
    return 1;
  }

  let prisma;
  try {
    if (isProductionDatabaseHost(process.env.DATABASE_URL)) {
      const { overriddenByDisposableStamp } = await tsImport(
        "../src/lib/disposable-database-stamp.ts",
        import.meta.url,
      );
      if (!(await overriddenByDisposableStamp(
        process.env.DATABASE_URL,
        () => (prisma ??= createClient()),
        console.log,
      ))) {
        console.error("Refusing to run: DATABASE_URL is not proven disposable.");
        return 1;
      }
    }
    prisma ??= createClient();

    /**
     * Last line of defence, independent of any host list: a database holding
     * product rows is not a scratch database, whatever its hostname. The
     * protected-host config only knows the hosts someone remembered to add.
     */
    async function assertNotAProductDatabase() {
      const rows = await prisma.$queryRaw`SELECT COUNT(*)::int AS n FROM "Event"`;
      const events = Number(rows[0]?.n ?? 0);
      if (events > 0 && process.env.RATE_LIMIT_VERIFY_SEEDED_DB !== "1") {
        console.error(
          `Refusing to run: target database holds ${events} Event rows, so it is not a scratch database.\n` +
            "If this really is a disposable nonprod clone, re-run with RATE_LIMIT_VERIFY_SEEDED_DB=1."
        );
        return false;
      }
      return true;
    }

    if (!(await assertNotAProductDatabase())) return 1;

    async function dbHit(id) {
      const now = Date.now();
      const resetAtDate = new Date(now + 60_000);
      const nowDate = new Date(now);

      const rows = await prisma.$queryRaw`
        INSERT INTO "RateLimitBucket" ("id", "count", "resetAt", "updatedAt")
        VALUES (${id}, 1, ${resetAtDate}, NOW())
        ON CONFLICT ("id") DO UPDATE SET
          "count" = CASE
            WHEN "RateLimitBucket"."resetAt" <= ${nowDate} THEN 1
            ELSE "RateLimitBucket"."count" + 1
          END,
          "resetAt" = CASE
            WHEN "RateLimitBucket"."resetAt" <= ${nowDate} THEN ${resetAtDate}
            ELSE "RateLimitBucket"."resetAt"
          END,
          "updatedAt" = NOW()
        RETURNING "count", "resetAt"
      `;
      return rows[0];
    }

    async function attempt(label, id) {
      try {
        const row = await dbHit(id);
        console.log(`${label}: OK count=${row.count}`);
        return true;
      } catch (err) {
        console.log(`${label}: THREW ${String(err.message).split("\n")[0]}`);
        return false;
      }
    }

    const subject = "203.0.113.9";
    const oldKey = `public:probe${String.fromCharCode(0)}${subject}`;
    const newKey = `public:probe${String.fromCharCode(31)}${subject}`;

    const oldOk = await attempt("old separator (NUL)   ", oldKey);
    const newOk = await attempt("new separator (U+001F)", newKey);

    await prisma.$executeRaw`DELETE FROM "RateLimitBucket" WHERE "id" = ${newKey}`;

    if (oldOk || !newOk) {
      console.error("VERIFICATION FAILED");
      return 1;
    }
    console.log("VERIFIED: NUL key is rejected by Postgres, U+001F key round-trips");

    return 0;
  } finally {
    await prisma?.$disconnect();
  }
}

if (isMainModule(import.meta.url)) {
  process.exitCode = await main();
}
