/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Production host guard for EventBrite import (same discipline as seed-demo).
 *
 * Live writes must never hit the Production Neon host by accident.
 * Dry-run is allowed against any host (no writes). Live requires either a
 * non-protected host or explicit SEED_FORCE=1 / IMPORT_FORCE=1.
 */

import { createLogger } from "@/lib/logger";
import {
  DEFAULT_PROTECTED_DATABASE_HOSTS,
  matchesProtectedDatabaseHost,
} from "@/lib/protected-database-hosts";

const log = createLogger("lib-eventbrite-guard");

export const PRODUCTION_HOST_MARKER: string =
  DEFAULT_PROTECTED_DATABASE_HOSTS[0];

/**
 * True when DATABASE_URL points at a protected host and no force override.
 * Pure — unit-tested.
 */
export function isForbiddenProductionHost(
  databaseUrl: string | undefined,
  force: string | undefined,
): boolean {
  if (!databaseUrl) return false;
  let host = "";
  try {
    host = new URL(databaseUrl).hostname;
  } catch {
    return false;
  }
  const forced = force === "1";
  return matchesProtectedDatabaseHost(host) && !forced;
}

/**
 * Resolve force flag: IMPORT_FORCE preferred, SEED_FORCE accepted for parity
 * with other import/seed scripts.
 */
export function resolveImportForce(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): string | undefined {
  if (env.IMPORT_FORCE != null && env.IMPORT_FORCE !== "") {
    return env.IMPORT_FORCE;
  }
  return env.SEED_FORCE;
}

/**
 * Refuse live imports against production unless force=1.
 * Dry-run always passes (no writes).
 */
export function assertLiveImportAllowed(
  options: {
    dryRun: boolean;
    databaseUrl?: string;
    force?: string;
    exitFn?: (code: number) => void;
  },
): void {
  if (options.dryRun) return;
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;
  const force = options.force ?? resolveImportForce();
  const exitFn = options.exitFn ?? ((code: number) => process.exit(code));

  if (isForbiddenProductionHost(databaseUrl, force)) {
    let host = "";
    try {
      host = new URL(databaseUrl || "").hostname;
    } catch {
      host = "(unparseable)";
    }
    log.error("\n🛑 Refusing live EventBrite import: DATABASE_URL points at a " +
              `protected host (${host}).\n` +
              "   Re-run with --dry-run (default), point DATABASE_URL at nonprod,\n" +
              "   or set IMPORT_FORCE=1 / SEED_FORCE=1 only when deliberately\n" +
              "   authorized to write Production.\n");
    exitFn(1);
  }
}
