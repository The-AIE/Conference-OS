/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Prisma identifies an applied migration by directory name. Two volunteer
 * migrations were renamed in place; the SQL bytes did not change. A database
 * that recorded the old names would treat the new directories as pending and
 * re-apply non-idempotent SQL (CREATE TYPE / CREATE TABLE / CREATE UNIQUE
 * INDEX / ADD CONSTRAINT).
 *
 * This preflight rewrites only `_prisma_migrations.migration_name` for those
 * two pairs, and only when the old name is present and the new name is not.
 * Checksums are not edited: the file bytes are identical, so the stored
 * checksum already matches. Remove this module once no database still carries
 * the old names.
 */

import { readFileSync } from "node:fs";
import pg from "pg";
import { parse as parsePgConnectionString } from "pg-connection-string";
import { redactDatabaseCredentials } from "./schema-diff-guard.mjs";

/** @type {readonly { from: string, to: string }[]} */
export const RENAMES = Object.freeze([
  Object.freeze({
    from: "20261114213200_volunteer_interest_program",
    to: "20261105193300_volunteer_interest_program",
  }),
  Object.freeze({
    from: "20261114213300_volunteer_same_event_constraints",
    to: "20261105200345_volunteer_same_event_constraints",
  }),
]);

const TABLE_EXISTS_SQL =
  "SELECT to_regclass('public._prisma_migrations') AS rel";

const LOCK_SQL = `SELECT migration_name
FROM "_prisma_migrations"
WHERE migration_name = $1 OR migration_name = $2
FOR UPDATE`;

const RENAME_SQL = `UPDATE "_prisma_migrations"
SET migration_name = $1
WHERE migration_name = $2`;

const databaseUrlTlsAmbiguousCode = "DATABASE_URL_TLS_AMBIGUOUS";
const acceptedSslModes = new Set(["disable", "prefer", "require", "verify-ca", "verify-full"]);
const acceptedSslNegotiations = new Set(["postgres", "direct"]);
const tlsOverrideParameters = ["sslmode", "ssl", "sslcert", "sslkey", "sslpassword", "sslrootcert", "sslnegotiation"];

/**
 * @param {string} parameter
 * @returns {Error & { code: string }}
 */
function databaseUrlTlsAmbiguous(parameter) {
  return Object.assign(
    new Error(
      `DATABASE_URL TLS policy is ambiguous because of the ${parameter} parameter. Refusing to connect.`,
    ),
    { code: databaseUrlTlsAmbiguousCode },
  );
}

/**
 * @param {string} host
 * @returns {string}
 */
function normalizedHost(host) {
  return host.replace(/^\[|\]$/g, "").toLowerCase();
}

/**
 * @param {string} databaseUrl
 * @returns {URL}
 */
function parsedTlsDatabaseUrl(databaseUrl) {
  let parsed;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    const query = databaseUrl.includes("?")
      ? new URLSearchParams(databaseUrl.slice(databaseUrl.indexOf("?") + 1))
      : new URLSearchParams();
    if (query.has("host")) throw databaseUrlTlsAmbiguous("host");
    if (query.has("hostaddr")) throw databaseUrlTlsAmbiguous("hostaddr");
    if (Object.hasOwn(process.env, "PGHOST")) throw databaseUrlTlsAmbiguous("PGHOST");
    if (Object.hasOwn(process.env, "PGHOSTADDR")) throw databaseUrlTlsAmbiguous("PGHOSTADDR");
    throw databaseUrlTlsAmbiguous("hostname");
  }

  let decodedAuthorityHostname;
  try {
    decodedAuthorityHostname = decodeURIComponent(parsed.hostname);
  } catch {
    throw databaseUrlTlsAmbiguous("hostname");
  }
  if (decodedAuthorityHostname !== parsed.hostname) {
    throw databaseUrlTlsAmbiguous("hostname");
  }

  const authorityHost = normalizedHost(parsed.hostname);
  if (authorityHost.length === 0) {
    if (parsed.searchParams.has("host")) throw databaseUrlTlsAmbiguous("host");
    if (parsed.searchParams.has("hostaddr")) throw databaseUrlTlsAmbiguous("hostaddr");
    if (Object.hasOwn(process.env, "PGHOST")) throw databaseUrlTlsAmbiguous("PGHOST");
    if (Object.hasOwn(process.env, "PGHOSTADDR")) throw databaseUrlTlsAmbiguous("PGHOSTADDR");
    throw databaseUrlTlsAmbiguous("hostname");
  }

  for (const parameter of ["host", "hostaddr"]) {
    if (
      parsed.searchParams
        .getAll(parameter)
        .some((queryHost) => queryHost !== authorityHost)
    ) {
      throw databaseUrlTlsAmbiguous(parameter);
    }
  }

  for (const parameter of ["ssl", "sslcert", "sslkey", "sslpassword"]) {
    if (parsed.searchParams.has(parameter)) throw databaseUrlTlsAmbiguous(parameter);
  }

  const sslModes = parsed.searchParams.getAll("sslmode");
  if (sslModes.length > 1) throw databaseUrlTlsAmbiguous("sslmode");
  if (
    sslModes.length === 1
    && !acceptedSslModes.has(sslModes[0].toLowerCase())
  ) {
    throw databaseUrlTlsAmbiguous("sslmode");
  }

  const sslNegotiations = parsed.searchParams.getAll("sslnegotiation");
  if (
    sslNegotiations.length > 1
    || (sslNegotiations.length === 1 && !acceptedSslNegotiations.has(sslNegotiations[0]))
  ) {
    throw databaseUrlTlsAmbiguous("sslnegotiation");
  }

  return parsed;
}

/**
 * @param {URL} parsed
 * @returns {false | import("node:tls").ConnectionOptions}
 */
function sslForParsedDatabaseUrl(parsed) {
  const host = normalizedHost(parsed.hostname);
  const sslmode = parsed.searchParams.get("sslmode")?.toLowerCase();
  if (!sslmode && (host === "localhost" || host === "127.0.0.1" || host === "::1")) {
    return false;
  }
  if (sslmode === "disable") return false;
  if (sslmode === "verify-ca") {
    return {
      rejectUnauthorized: true,
      checkServerIdentity: () => undefined,
    };
  }
  if (["prefer", "require", "verify-full"].includes(sslmode)) return { rejectUnauthorized: true };
  return { rejectUnauthorized: false };
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
export function isDatabaseUrlTlsAmbiguous(error) {
  return (
    typeof error === "object"
    && error !== null
    && "code" in error
    && error.code === databaseUrlTlsAmbiguousCode
  );
}

export function isDatabaseUrlTargetAmbiguous(error) {
  return error?.code === "DATABASE_URL_TARGET_AMBIGUOUS";
}

/**
 * One log line per row actually renamed. Logged only after COMMIT, so a
 * later pair that fails closed does not report a rename that was rolled back.
 *
 * @param {string} from
 * @param {string} to
 * @returns {string}
 */
export function ledgerRenameLogLine(from, to) {
  return `[schema] Renamed _prisma_migrations migration_name from ${from} to ${to}.`;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function errorText(value) {
  if (value instanceof Error) return value.message;
  return String(value);
}

/**
 * @param {{ query: (sql: string, params?: readonly unknown[]) => Promise<{ rows?: readonly { migration_name?: string, rel?: unknown }[], rowCount?: number | null }> }} client
 * @param {{ log?: (line: string) => void }} [options]
 * @returns {Promise<{ from: string, to: string }[]>}
 */
export async function applyLedgerRenames(client, options = {}) {
  if (client === null || client === undefined || typeof client.query !== "function") {
    throw new Error("applyLedgerRenames requires a client with query().");
  }
  const log = options.log ?? ((line) => console.log(line));

  await client.query("BEGIN");
  try {
    const exists = await client.query(TABLE_EXISTS_SQL);
    const existsRows = exists.rows ?? [];
    if (existsRows.length !== 1 || !("rel" in existsRows[0])) {
      throw new Error(
        "Migration ledger rename preflight could not tell whether _prisma_migrations exists. Refusing to continue."
      );
    }
    if (existsRows[0].rel === null || existsRows[0].rel === undefined) {
      await client.query("ROLLBACK");
      return [];
    }

    /** @type {{ from: string, to: string }[]} */
    const renamed = [];
    for (const pair of RENAMES) {
      const found = await client.query(LOCK_SQL, [pair.from, pair.to]);
      const names = (found.rows ?? []).map((row) => {
        if (typeof row.migration_name !== "string" || row.migration_name.length === 0) {
          throw new Error(
            "Migration ledger rename preflight read a _prisma_migrations row with no migration_name. Refusing to continue."
          );
        }
        return row.migration_name;
      });
      const fromCount = names.filter((name) => name === pair.from).length;
      const toCount = names.filter((name) => name === pair.to).length;
      if (fromCount > 0 && toCount > 0) {
        throw new Error(
          `Refusing to rename _prisma_migrations row "${pair.from}" to "${pair.to}": both names are already recorded. Deploy would re-apply one of them. Resolve the duplicate ledger rows before deploying.`
        );
      }
      if (fromCount > 1) {
        throw new Error(
          `Refusing to rename _prisma_migrations row "${pair.from}" to "${pair.to}": ${fromCount} rows are named "${pair.from}". Expected exactly one.`
        );
      }
      if (fromCount === 1 && toCount === 0) {
        const updated = await client.query(RENAME_SQL, [pair.to, pair.from]);
        if (updated.rowCount !== 1) {
          throw new Error(
            `Refusing to rename _prisma_migrations row "${pair.from}" to "${pair.to}": expected to update 1 row, updated ${String(updated.rowCount)}.`
          );
        }
        renamed.push({ from: pair.from, to: pair.to });
      }
    }

    await client.query("COMMIT");
    for (const pair of renamed) {
      log(ledgerRenameLogLine(pair.from, pair.to));
    }
    return renamed;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      throw new Error(
        `${errorText(error)} (rollback also failed: ${errorText(rollbackError)})`
      );
    }
    throw error;
  }
}

/**
 * Omitted modes keep loopback non-TLS and remote TLS without verification.
 * Explicit prefer/require/verify-full verify certificates and DNS hostnames,
 * like the application parser; verify-ca verifies only the certificate chain.
 *
 * @param {string} databaseUrl
 * @returns {false | import("node:tls").ConnectionOptions}
 */
export function sslForDatabaseUrl(databaseUrl) {
  return sslForParsedDatabaseUrl(parsedTlsDatabaseUrl(databaseUrl));
}

/**
 * Build a pg configuration whose explicit TLS policy cannot be replaced when
 * pg 8 parses sslmode from the connection string after the other options.
 *
 * @param {string} databaseUrl
 * @param {import("pg").ClientConfig} [options]
 * @param {{ verifyFull?: boolean }} [policy]
 * @returns {import("pg").ClientConfig & { connectionString: string }}
 */
export function pgConfigForDatabaseUrl(databaseUrl, options = {}, policy = {}) {
  const parsed = parsedTlsDatabaseUrl(databaseUrl);
  const ssl = policy.verifyFull ? { rejectUnauthorized: true } : sslForParsedDatabaseUrl(parsed);
  const sslrootcerts = parsed.searchParams.getAll("sslrootcert");
  if (sslrootcerts.length > 1) throw databaseUrlTlsAmbiguous("sslrootcert");
  if (sslrootcerts.length === 1) {
    const sslmode = parsed.searchParams.get("sslmode")?.toLowerCase();
    if (
      ssl === false
      || (sslmode !== "verify-ca" && sslmode !== "verify-full")
    ) {
      throw databaseUrlTlsAmbiguous("sslrootcert");
    }
    if (sslrootcerts[0] !== "system") {
      try {
        ssl.ca = readFileSync(sslrootcerts[0], "utf8");
      } catch {
        throw databaseUrlTlsAmbiguous("sslrootcert");
      }
    }
  }
  const urlSslNegotiation = parsed.searchParams.get("sslnegotiation");
  const sslnegotiation = urlSslNegotiation
    ?? (Object.hasOwn(process.env, "PGSSLNEGOTIATION")
      ? process.env.PGSSLNEGOTIATION
      : null);
  if (
    (sslnegotiation !== null && !acceptedSslNegotiations.has(sslnegotiation))
    || (sslnegotiation === "direct" && ssl === false)
  ) {
    throw databaseUrlTlsAmbiguous("sslnegotiation");
  }
  for (const parameter of tlsOverrideParameters) {
    parsed.searchParams.delete(parameter);
  }
  // The application and PrismaPg use pg-connection-string. Resolve its target once,
  // after removing TLS parameters that can read files or replace our TLS policy.
  let target;
  const refuseTarget = () => Object.assign(new Error(
    "DATABASE_URL target is ambiguous. Use an explicit database path and consistent URL target fields without environment fallbacks. Refusing to connect.",
  ), { code: "DATABASE_URL_TARGET_AMBIGUOUS" });
  try {
    target = parsePgConnectionString(parsed.toString());
    if (!target.database || (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:")) throw refuseTarget();
    for (const field of ["user", "port"]) {
      const values = parsed.searchParams.getAll(field);
      const authority = field === "user" ? decodeURIComponent(parsed.username) : parsed.port;
      if (values.length > 1 || (values.length && authority && values[0] !== authority)) throw refuseTarget();
    }
    // Reject environment fallbacks instead of pinning a different target from the app.
    for (const field of ["host", "port", "database", "user"]) {
      if (!target[field] && process.env[`PG${field.toUpperCase()}`]) throw refuseTarget();
    }
    target.user ||= pg.defaults.user;
    target.port ||= String(pg.defaults.port);
    if (!target.user || !/^\d+$/.test(target.port) || Number(target.port) < 1 || Number(target.port) > 65535) throw refuseTarget();
  } catch {
    throw refuseTarget();
  }
  for (const field of ["host", "port", "user"]) parsed.searchParams.delete(field);
  parsed.port = target.port;
  parsed.username = encodeURIComponent(target.user);

  return {
    ...options, connectionString: parsed.toString(), ssl,
    ...(sslnegotiation !== null ? { sslnegotiation } : {}),
  };
}

/**
 * @param {string} databaseUrl
 * @param {{
 *   log?: (line: string) => void,
 *   Client?: new (config: { connectionString: string, ssl: false | import("node:tls").ConnectionOptions, connectionTimeoutMillis: number }) => {
 *     connect: () => Promise<void>,
 *     query: (sql: string, params?: readonly unknown[]) => Promise<{ rows?: readonly { migration_name?: string, rel?: unknown }[], rowCount?: number | null }>,
 *     end: () => Promise<void>,
 *   },
 * }} [options]
 * @returns {Promise<{ from: string, to: string }[]>}
 */
export async function connectAndApplyLedgerRenames(databaseUrl, options = {}) {
  if (typeof databaseUrl !== "string" || databaseUrl.length === 0) {
    throw new Error("connectAndApplyLedgerRenames requires a database URL.");
  }
  const ClientImpl = options.Client ?? pg.Client;
  const client = new ClientImpl(pgConfigForDatabaseUrl(databaseUrl, {
    connectionTimeoutMillis: 10_000,
  }));
  try {
    await client.connect();
    return await applyLedgerRenames(client, options);
  } catch (error) {
    throw new Error(
      `Migration ledger rename preflight failed: ${redactDatabaseCredentials(errorText(error), databaseUrl)}`
    );
  } finally {
    if (typeof client.end === "function") {
      try {
        await client.end();
      } catch {
        // The connect/apply error is the one the caller needs.
      }
    }
  }
}
