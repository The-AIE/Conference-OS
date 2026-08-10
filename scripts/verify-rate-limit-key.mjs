/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1257 verification harness — run the real durable rate-limit upsert against
 * a live Postgres with both the old (NUL) and new (U+001F) key separators.
 *
 * NEVER point this at production: it writes probe rows. Usage:
 *   DATABASE_URL=<nonprod url> node scripts/verify-rate-limit-key.mjs
 */

import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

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
await prisma.$disconnect();

if (oldOk || !newOk) {
  console.error("VERIFICATION FAILED");
  process.exit(1);
}
console.log("VERIFIED: NUL key is rejected by Postgres, U+001F key round-trips");
