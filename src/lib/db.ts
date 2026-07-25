/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";
import { PrismaClient } from "@prisma/client";
import {
  assertDatabaseUrlSafety,
  getCanonicalDatabaseUrl,
} from "@/lib/database-url";

// Fail fast on TLS gaps (#503), legacy-alias-only env (#229), and
// Production host leaking into non-Production Vercel envs (#229 / #88).
// Escape hatches: ALLOW_INSECURE_DATABASE_URL=1,
// ALLOW_PRODUCTION_DATABASE_URL=1 (never on Preview/Dev).
assertDatabaseUrlSafety();

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

/**
 * Neon + Vercel serverless: each function instance must not open a large
 * Postgres pool. Prefer the Neon **pooled** (`-pooler`) host and cap Prisma
 * at one connection per client when the operator did not set limits.
 *
 * Docs: docs/runbooks/query-indexes.md and docs/DEPLOYMENT.md.
 * Canonical source is unprefixed DATABASE_URL only (issue #229).
 */
export function resolvePrismaDatasourceUrl(
  raw: string | undefined = getCanonicalDatabaseUrl()
): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    const isNeon = host.includes("neon.tech") || host.includes("neon.");
    const isPooler =
      host.includes("-pooler") ||
      url.searchParams.get("pgbouncer") === "true";

    if (isPooler && !url.searchParams.has("pgbouncer")) {
      // Prisma needs this flag when talking through PgBouncer transaction mode.
      url.searchParams.set("pgbouncer", "true");
    }

    if (!url.searchParams.has("connection_limit")) {
      // Serverless / Neon pooler: one connection per PrismaClient instance.
      // Long-lived local non-pooler Postgres can still override via URL params.
      if (isPooler || isNeon || process.env.VERCEL === "1") {
        url.searchParams.set("connection_limit", "1");
      }
    }

    return url.toString();
  } catch {
    return raw;
  }
}

const datasourceUrl = resolvePrismaDatasourceUrl();

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    ...(datasourceUrl
      ? { datasources: { db: { url: datasourceUrl } } }
      : {}),
    log:
      process.env.NODE_ENV === "development"
        ? ["query", "error", "warn"]
        : ["error"],
  });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
