/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "dotenv/config";
import { defineConfig } from "prisma/config";

/**
 * Prisma 7 moved CLI database configuration out of `schema.prisma` — the
 * `url` / `directUrl` fields in the datasource block are gone, and this file
 * is where the CLI (migrate, db push, studio, seed) now reads them from.
 *
 * This governs the **CLI only**. Runtime connections come from the driver
 * adapter built in `src/lib/db.ts`, which is also where the Neon pooler
 * rules (`pgbouncer`, `connection_limit`) are applied. Two different paths
 * to the same database on purpose: migrations want a direct connection,
 * serverless request handlers want the pooled one.
 *
 * DATABASE_URL stays the single canonical source (issue #229) — the safety
 * assertions in src/lib/database-url.ts still gate the runtime path.
 */
/**
 * The datasource is attached only when DATABASE_URL is actually present.
 *
 * `prisma generate` runs from `postinstall` — in CI's quality job, and in
 * Vercel's install step — where no database is configured and none is needed
 * to emit a client. Prisma's `env()` helper throws on a missing variable, so
 * using it here would fail every install that has no database. Omitting the
 * key instead lets `generate` succeed, while commands that genuinely need a
 * connection (migrate, db push, studio) still fail with Prisma's own message.
 */
const databaseUrl = process.env.DATABASE_URL;
/**
 * Dedicated shadow database for CLI diff (`prisma migrate diff
 * --to-migrations`). Must NEVER be inferred from DATABASE_URL — without
 * this, Prisma/Neon creates and drops a shadow database using the
 * production-branch credentials. The production-migrate apply script
 * refuses `--to-migrations` when this is absent.
 */
const shadowDatabaseUrl = process.env.SHADOW_DATABASE_URL;

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  ...(databaseUrl
    ? {
        datasource: {
          url: databaseUrl,
          ...(shadowDatabaseUrl ? { shadowDatabaseUrl } : {}),
        },
      }
    : {}),
});
