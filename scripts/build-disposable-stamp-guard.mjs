/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { X509Certificate } from "node:crypto";
import { checkServerIdentity } from "node:tls";
import { pgConfigForDatabaseUrl } from "./migration-ledger-renames.mjs";

// Only fixed errors cross the build boundary: no driver messages or values.
const messages = {
  STAMPED_DATABASE_REFUSAL: "Production database is stamped disposable. After owner approval, remove its stamp with DATABASE_URL=<target-database-url> npm run db:stamp-disposable -- --remove, or repoint Production to an unstamped database.",
  STAMP_CONNECTION_FAILED: "Database connection failed or closed.",
  STAMP_TIMEOUT: "Stamp read deadline or database timeout exceeded.",
  STAMP_AUTH_FAILED: "Database authentication failed.",
  STAMP_PERMISSION_DENIED: "Database permission denied.",
  STAMP_TLS_READ_FAILED: "TLS certificate verification or configuration failed; require sslmode=verify-full.",
  STAMP_PARAMETER_UNSUPPORTED: "Unsupported or repeated connection parameter.",
  DATABASE_URL_TARGET_AMBIGUOUS: "Database target or environment overrides are ambiguous.",
  STAMP_TABLE_MISSING: "Stamp table is missing and the database is not proven empty.",
  STAMP_CLIENT_LOAD_FAILED: "Disposable-stamp client could not be loaded.",
  STAMP_READ_FAILED: "Stamp read did not establish whether a stamp exists.",
};
function refusal(code) {
  return Object.assign(new Error(`[disposable-stamp] ${code}: Refusing build. ${messages[code]}`), { code });
}
function failureCode(error) {
  const cause = error?.meta?.driverAdapterError?.cause ?? error?.cause ?? error;
  const code = String(cause?.originalCode ?? cause?.code ?? error?.meta?.code ?? error?.code ?? "");
  if (Object.hasOwn(messages, code)) return code;
  if (code === "ERR_INVALID_URL") return "DATABASE_URL_TARGET_AMBIGUOUS";
  if (code === "DATABASE_URL_TLS_AMBIGUOUS" || code === "P1011" || /^(ERR_(TLS|SSL)_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_)/.test(code)
    || /Tls/.test(cause?.kind ?? "") || /^(self[- ]signed certificate|certificate |TLS |SSL |disconnected before secure TLS|The server does not support SSL)/i.test(cause?.message ?? "")) return "STAMP_TLS_READ_FAILED";
  if (["ETIMEDOUT", "57014", "P1002", "P1008"].includes(code)) return "STAMP_TIMEOUT";
  if (["28P01", "28000", "P1000"].includes(code)) return "STAMP_AUTH_FAILED";
  if (["42501", "P1010"].includes(code)) return "STAMP_PERMISSION_DENIED";
  if (["ECONNREFUSED", "ECONNRESET", "EPIPE", "ENOTFOUND", "P1001", "P1017"].includes(code)
    || cause?.kind === "ConnectionClosed" || /Connection terminated/.test(cause?.message ?? "")) return "STAMP_CONNECTION_FAILED";
  return "STAMP_READ_FAILED";
}
function missingTable(error) {
  const cause = error?.meta?.driverAdapterError?.cause;
  return [error?.code, error?.meta?.code, cause?.originalCode].some((code) => ["42P01", "P2021"].includes(code))
    || cause?.kind === "TableDoesNotExist";
}

export async function createDefaultStampClient(databaseUrl, options = {}) {
  try {
    // Production needs a self-contained URL shared by the app and Prisma CLI.
    if (Object.keys(process.env).some((name) => name.startsWith("PG"))
      || process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw refusal("DATABASE_URL_TARGET_AMBIGUOUS");
    const parsed = new URL(databaseUrl);
    const allowed = new Set(["sslmode", "sslrootcert", "sslnegotiation", "host", "hostaddr", "user", "port", "schema", "query_timeout", "statement_timeout"]);
    for (const key of parsed.searchParams.keys()) {
      if (!allowed.has(key)) throw refusal("STAMP_PARAMETER_UNSUPPORTED");
      if (parsed.searchParams.getAll(key).length !== 1) throw refusal(["host", "hostaddr", "user", "port"].includes(key) ? "DATABASE_URL_TARGET_AMBIGUOUS" : "STAMP_PARAMETER_UNSUPPORTED");
    }
    try {
      // pg uses decodeURI, Prisma CLI decodes reserved escapes as well. Never
      // stamp one database and let migrations inspect another encoded name.
      if (parsed.pathname.slice(1).includes("/") || decodeURI(parsed.pathname) !== decodeURIComponent(parsed.pathname)
        || (!parsed.username && !parsed.searchParams.get("user"))) throw refusal("DATABASE_URL_TARGET_AMBIGUOUS");
    } catch { throw refusal("DATABASE_URL_TARGET_AMBIGUOUS"); }
    if (parsed.searchParams.has("schema") && parsed.searchParams.get("schema") !== "public") throw refusal("DATABASE_URL_TARGET_AMBIGUOUS");
    if (parsed.searchParams.get("sslmode") !== "verify-full") throw refusal("STAMP_TLS_READ_FAILED");
    parsed.searchParams.delete("query_timeout"); parsed.searchParams.delete("statement_timeout");
    // The shared resolver uses the application's parser. Strict TLS also applies
    // to loopback production URLs; there is no local-host exemption.
    const { connectionString, ...config } = pgConfigForDatabaseUrl(parsed.toString(), {
      connectionTimeoutMillis: 10_000, statement_timeout: 10_000, query_timeout: 10_000,
    }, { verifyFull: true });
    const host = new URL(connectionString).hostname.replace(/^\[|\]$/g, "");
    // pg omits SNI for IP hosts. Pin identity checks to the actual target rather
    // than letting Node verify its default "localhost" on an existing socket.
    config.ssl.checkServerIdentity = (_servername, certificate) => checkServerIdentity(host, certificate);
    if (typeof config.ssl.ca === "string") {
      const certificates = config.ssl.ca.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
      if (!certificates?.length || config.ssl.ca.replace(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g, "").trim()) throw refusal("STAMP_TLS_READ_FAILED");
      try { certificates.forEach((pem) => new X509Certificate(pem)); }
      catch { throw refusal("STAMP_TLS_READ_FAILED"); }
    }
    let loadedModule;
    try { loadedModule = await (options.loadPrismaClient ?? (() => import("./lib/prisma-client.mjs")))(); }
    catch { throw refusal("STAMP_CLIENT_LOAD_FAILED"); }
    return loadedModule.createPrismaClient(connectionString, config);
  } catch (error) { throw refusal(failureCode(error)); }
}
async function withTimeout(operation, milliseconds) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(refusal("STAMP_TIMEOUT")), milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}
async function disposeClient(client) {
  try { await withTimeout(client.$disconnect(), 1_000); }
  catch { /* Cleanup cannot change a completed read or suppress its refusal. */ }
}

// Only a conclusive no-stamp result permits production. All other outcomes
// refuse here, before schema-diff, ledger work, or Next.js can run.
export async function assertProductionDatabaseNotStamped(databaseUrl, createClient = createDefaultStampClient) {
  let client;
  let finished = false;
  try {
    const stamp = await withTimeout((async () => {
      const created = await createClient(databaseUrl);
      if (finished) { await disposeClient(created); return; }
      client = created;
      await client.$connect();
      if (finished) return;
      try {
        return await client.disposableDatabaseStamp.findFirst({ select: { id: true } });
      } catch (error) {
        if (!missingTable(error)) throw error;
        if (finished) return;
        // pg_class sees tables even without SELECT privileges. Any user table,
        // including a migration ledger in any schema, disproves freshness.
        const rows = await client.$queryRaw`SELECT NOT EXISTS (
          SELECT 1 FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p', 'f')
            AND n.nspname <> 'information_schema'
            AND n.nspname !~ '^pg_'
        ) AS empty`;
        if (rows.length === 1 && rows[0].empty === true) return null;
        throw refusal("STAMP_TABLE_MISSING");
      }
    })(), 15_000);
    if (stamp !== null) throw refusal(stamp && typeof stamp === "object" ? "STAMPED_DATABASE_REFUSAL" : "STAMP_READ_FAILED");
    console.log("[disposable-stamp] Production database has no disposable stamp.");
  } catch (error) { throw refusal(failureCode(error)); }
  finally { finished = true; if (client) await disposeClient(client); }
}
