/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createLogger } from "@/lib/logger";
import "server-only";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  assertDatabaseUrlSafety,
  getCanonicalDatabaseUrl,
} from "@/lib/database-url";

const log = createLogger("lib-db");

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

/**
 * Safe cap used when `connection_limit` is present but unparseable.
 *
 * Presence of the param means some policy wanted a cap. If we cannot read the
 * value we must not fall through to `pg`'s default of 10 — against the Neon
 * pooler that is ten times the intended budget per Lambda, and the symptom is
 * connection exhaustion under event load rather than any error CI could catch.
 * One connection is the same value `resolvePrismaDatasourceUrl` applies to
 * pooler/Neon/Vercel hosts, so failing closed here matches the policy above.
 */
const SAFE_POOL_MAX = 1;

/**
 * Bound on BOTH waiting for a free connection and opening a new one.
 *
 * Prisma 6 had two separate knobs — `pool_timeout` (10s, error P2024) and
 * `connect_timeout` (5s, P1002). `pg-pool` collapses them into one
 * `connectionTimeoutMillis`, and when it is unset the pending queue is pushed
 * with no timer at all (pg-pool/index.js:206) — a request waits forever.
 *
 * 5s, not 10s: with `max: 1` the contention point is the queue, and a request
 * already waiting five seconds for the single connection will blow the
 * function deadline anyway. Failing fast yields "timeout exceeded when trying
 * to connect" in the logs instead of an opaque platform timeout.
 */
const POOL_CONNECTION_TIMEOUT_MS = 5_000;

/**
 * Parse `connection_limit` occurrences into a pool `max`, failing closed.
 *
 * Rejects anything that is not a plain positive integer: empty, `0`, negative,
 * whitespace, non-numeric, exponent form (`1e3` → 1000), and decimals (`2.7`).
 * Multiple occurrences must agree; `URLSearchParams.get()` silently returns the
 * first, so `?connection_limit=nope&connection_limit=1` previously uncapped the
 * pool entirely.
 */
function resolvePoolMax(limits: readonly string[]): number {
  const parsed = limits.map((raw) => {
    const value = raw.trim();
    if (!/^\d+$/.test(value)) return null;
    const n = Number.parseInt(value, 10);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  });

  if (parsed.some((n) => n === null)) {
    // Fail closed, but not silently: an operator typo or malformed value
    // here means the intended pool budget is unknown, and running at
    // SAFE_POOL_MAX instead is a real capacity change worth a log line —
    // the alternative (throwing) would take the app down entirely for a
    // misconfigured, non-security-relevant query param.
    log.error(`[prisma] connection_limit could not be parsed (raw values: ${JSON.stringify(
              limits
            )}); capping pool at ${SAFE_POOL_MAX} instead of the intended value. Fix the connection_limit query param.`);
    return SAFE_POOL_MAX;
  }
  const unique = new Set(parsed as number[]);
  if (unique.size !== 1) {
    log.error(`[prisma] connection_limit values disagree (${JSON.stringify(
              limits
            )}); capping pool at ${SAFE_POOL_MAX} instead of picking one. Remove the duplicate query param.`);
    return SAFE_POOL_MAX;
  }
  return parsed[0] as number;
}

/**
 * Translate the resolved URL into `pg` Pool options.
 *
 * `pgbouncer` and `connection_limit` are Prisma query-string flags, not libpq
 * ones. Prisma 7 talks to Postgres through the `pg` driver instead of its own
 * Rust engine, so those params no longer reach anything that reads them —
 * `connection_limit` has to become the pool's `max`, and both are stripped
 * from the string rather than handed to libpq as junk it would ignore.
 *
 * `resolvePrismaDatasourceUrl` above still owns the *policy* (which hosts get
 * capped, and at what); this only re-expresses that decision in the shape the
 * driver understands.
 */
export function toPgPoolConfig(
  resolved: string | undefined = resolvePrismaDatasourceUrl()
):
  | { connectionString: string; max?: number; connectionTimeoutMillis: number }
  | undefined {
  if (!resolved) return undefined;
  try {
    const url = new URL(resolved);
    const limits = url.searchParams.getAll("connection_limit");
    url.searchParams.delete("connection_limit");
    url.searchParams.delete("pgbouncer");

    return {
      connectionString: url.toString(),
      ...(limits.length > 0 ? { max: resolvePoolMax(limits) } : {}),
      connectionTimeoutMillis: POOL_CONNECTION_TIMEOUT_MS,
    };
  } catch {
    return {
      connectionString: resolved,
      connectionTimeoutMillis: POOL_CONNECTION_TIMEOUT_MS,
    };
  }
}

const poolConfig = toPgPoolConfig();

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    // Prisma 7 requires a driver adapter — the datasource block no longer
    // carries a url, so this is the only thing that knows where the database
    // is at runtime.
    adapter: new PrismaPg(poolConfig ?? { connectionString: "" }),
    log:
      process.env.NODE_ENV === "development"
        ? ["query", "error", "warn"]
        : ["error"],
  });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
