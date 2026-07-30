/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

/**
 * Build a PrismaClient for scripts, seeds, and tests.
 *
 * Prisma 7 dropped the Rust engine and with it the ability to read the
 * connection string from the schema — every client now needs a driver
 * adapter, so `new PrismaClient()` on its own can no longer connect. This is
 * the one place that boilerplate lives for one-shot Node processes.
 *
 * Deliberately NOT the app's client: `src/lib/db.ts` is `server-only`, caches
 * a singleton on globalThis, and caps the pool (`max`, `connectionTimeoutMillis`)
 * for the case that matters there — many serverless instances sharing a
 * database against the Neon pooler. A migration script or a Playwright
 * fixture is a single long-lived Node process instead, so it gets `pg`'s
 * defaults (`max: 10`, no connection timeout) via a bare `PrismaPg`
 * adapter — appropriate for one process, not the concurrency profile that
 * makes db.ts cap so aggressively. Importing db.ts here would also drag
 * `server-only` into contexts that are not the server.
 *
 * @param url Connection string. Defaults to DATABASE_URL. Pass it explicitly
 *            for scripts that copy between two databases.
 */
export function createPrismaClient(
  url: string | undefined = process.env.DATABASE_URL
): PrismaClient {
  if (!url) {
    throw new Error(
      "DATABASE_URL is not set. Prisma 7 needs a connection string to build a driver adapter."
    );
  }
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
}
