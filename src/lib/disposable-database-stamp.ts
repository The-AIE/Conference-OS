/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Disposable-database stamps (#45).
 *
 * Seed and purge scripts delete data, so they refuse any database the
 * strict host guard cannot prove is non-production. Instead of listing
 * "safe" hosts in code, an operator stamps a fresh, empty database with
 * `npm run db:stamp-disposable`. The stamp is one row recording the
 * connection target the database was stamped through.
 *
 * A stamp only counts when:
 * - the current DATABASE_URL is not a known production host and is not
 *   ambiguous (the relaxed host guard: protected set including
 *   PROTECTED_DATABASE_HOSTS, authority/driver disagreement, parse
 *   errors, unknown hostaddr), and
 * - the stamp's target equals the current URL's target.
 *
 * A stamp can never unlock a protected host, and a stamp copied to another
 * database (restore, Neon branch) names the old target and does not match.
 */

import { parse as parsePgConnectionString } from "pg-connection-string";
import {
  extractDatabaseConnectionTargets,
  isProductionDatabaseHost,
} from "@/lib/database-url";
import { normalizeDatabaseHost } from "@/lib/protected-database-hosts";

/** Primary key of the singleton stamp row. */
export const DISPOSABLE_STAMP_ID = "stamp";

/** One-line hint appended to destructive-script refusals. */
export const DISPOSABLE_STAMP_HINT =
  "To use a dev database you control, stamp it while it is still empty: " +
  "`npm run db:stamp-disposable` (see docs/user/self-hosting.md).";

/** Minimal Prisma surface the stamp helpers read and write through. */
export interface DisposableStampClient {
  disposableDatabaseStamp: {
    findUnique(args: {
      where: { id: string };
      select?: { target: true; stampedBy?: true; createdAt?: true };
    }): Promise<{ target: string; stampedBy?: string | null; createdAt?: Date } | null>;
  };
}

/**
 * The connection target a stamp binds to, or null when this URL may never
 * be stamped or matched: known production, protected, ambiguous,
 * unparseable, absent, or carrying a numeric `hostaddr` override.
 *
 * The target is `host:port/database` as the driver resolves them (query
 * `host=` and `port=` win, as in pg-connection-string; a missing database
 * falls back to the user name, as in pg), plus any Neon
 * `options=endpoint=` / `project=` selectors, normalized and sorted. The
 * database name is part of it so a dump restored into another database on
 * the same server does not carry a matching stamp.
 */
export function disposableStampTarget(
  databaseUrl: string | undefined,
): string | null {
  if (!databaseUrl || !String(databaseUrl).trim()) return null;
  if (isProductionDatabaseHost(databaseUrl, { requireProvenSafe: false })) {
    return null;
  }
  const targets = extractDatabaseConnectionTargets(databaseUrl);
  if (!targets || targets.parseError) return null;
  if (String(targets.hostaddr ?? "").trim()) return null;

  const host = normalizeDatabaseHost(
    String(targets.driverHost ?? "").trim() ||
      String(targets.authorityHost ?? "").trim(),
  );
  if (!host) return null;

  let port = "5432";
  let database = "";
  try {
    const parsed = parsePgConnectionString(String(databaseUrl));
    const rawPort = String(parsed.port ?? "").trim();
    if (rawPort) port = rawPort;
    database = String(parsed.database ?? "").trim() || String(parsed.user ?? "").trim();
  } catch {
    return null;
  }
  if (!/^\d{1,5}$/.test(port) || !database) return null;
  const base = `${host}:${port}/${database}`;

  const endpoints = new Set<string>();
  for (const raw of targets.neonEndpoints) {
    const trimmed = String(raw ?? "").trim();
    if (!trimmed) continue;
    const normalized = normalizeDatabaseHost(trimmed);
    if (normalized === null) return null;
    endpoints.add(normalized);
  }
  if (endpoints.size === 0) return base;
  return `${base}|${[...endpoints].sort().join(",")}`;
}

/**
 * The stamp row, or null when there is none or it cannot be read (for
 * example the migration has not been applied yet). Never throws: an
 * unreadable stamp is the same as no stamp, which keeps the guard closed.
 */
export async function readDisposableStamp(
  client: DisposableStampClient,
): Promise<{ target: string; stampedBy: string | null; createdAt: Date | null } | null> {
  try {
    const row = await client.disposableDatabaseStamp.findUnique({
      where: { id: DISPOSABLE_STAMP_ID },
      select: { target: true, stampedBy: true, createdAt: true },
    });
    if (!row || typeof row.target !== "string" || !row.target) return null;
    return {
      target: row.target,
      stampedBy: row.stampedBy ?? null,
      createdAt: row.createdAt ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * True when the database behind `databaseUrl` carries a stamp made through
 * this same connection target, and the target is not a known production
 * host. Used by destructive scripts after the strict host guard refuses.
 */
export async function isStampedDisposableDatabase(
  databaseUrl: string | undefined,
  client: DisposableStampClient | (() => DisposableStampClient),
): Promise<boolean> {
  const target = disposableStampTarget(databaseUrl);
  if (!target) return false;
  // A factory is only called past this point, so a refused production URL
  // never constructs (or connects) a client just to look for a stamp.
  const resolved = typeof client === "function" ? client() : client;
  const stamp = await readDisposableStamp(resolved);
  return stamp !== null && stamp.target === target;
}

/**
 * For a destructive script whose strict host guard has refused: true when
 * a matching stamp overrides that refusal. Says so on the log, so an
 * operator always sees why a wipe was allowed.
 */
export async function overriddenByDisposableStamp(
  databaseUrl: string | undefined,
  client: DisposableStampClient | (() => DisposableStampClient),
  log: (line: string) => void,
): Promise<boolean> {
  if (!(await isStampedDisposableDatabase(databaseUrl, client))) return false;
  log(
    "Proceeding: this database is stamped disposable " +
      "(check with `npm run db:stamp-disposable -- --status`).",
  );
  return true;
}
