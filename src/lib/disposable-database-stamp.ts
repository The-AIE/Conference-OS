/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Allow destructive seed and purge scripts to recognize a fresh disposable database only when
 * its stamp matches the current connection target and the relaxed host guard finds no protected
 * host, authority/driver disagreement, parse error, or unknown hostaddr. Seed/purge otherwise
 * refuse any target the strict host guard cannot prove non-production; a matching stamp uses the
 * relaxed guard. A stamp cannot override PROTECTED_DATABASE_HOSTS or survive copying to a
 * different target, and operators create it with npm run db:stamp-disposable.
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
 * unparseable, absent, carrying a numeric `hostaddr` override, or naming
 * no database.
 *
 * The target is the JSON tuple `[host, port, database, selectors]` as the
 * driver resolves them: query `host=` and `port=` win, as in
 * pg-connection-string; a missing port falls back to `PGPORT` and then
 * 5432, as in pg; the database name is kept exactly as decoded (spaces and
 * all); Neon `options=endpoint=` / `project=` selectors are normalized and
 * sorted. JSON keeps the components apart, so no database name can forge a
 * selector. The URL must name its database: `pg` would otherwise fall back
 * to `PGDATABASE` or the user name, and a target that depends on the
 * environment could match a different database.
 */
export function disposableStampTarget(
  databaseUrl: string | undefined,
  env: Record<string, string | undefined> = process.env,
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

  let port: string;
  let database: string;
  try {
    const parsed = parsePgConnectionString(String(databaseUrl));
    port =
      String(parsed.port ?? "").trim() ||
      String(env.PGPORT ?? "").trim() ||
      "5432";
    database = parsed.database == null ? "" : String(parsed.database);
  } catch {
    return null;
  }
  if (!/^\d{1,5}$/.test(port) || database === "") return null;

  const selectors = new Set<string>();
  for (const raw of targets.neonEndpoints) {
    const trimmed = String(raw ?? "").trim();
    if (!trimmed) continue;
    const normalized = normalizeDatabaseHost(trimmed);
    if (normalized === null) return null;
    selectors.add(normalized);
  }
  return JSON.stringify([host, Number(port), database, [...selectors].sort()]);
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
