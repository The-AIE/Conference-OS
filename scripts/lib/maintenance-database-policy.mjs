/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import fs from "node:fs";
import path from "node:path";
import { isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
const databaseUrlTlsAmbiguousCode = "DATABASE_URL_TLS_AMBIGUOUS";
const acceptedSslModes = new Set(["disable", "prefer", "require", "verify-ca", "verify-full"]);
const acceptedSslNegotiations = new Set(["postgres", "direct"]);
const tlsOverrideParameters = ["sslmode", "ssl", "sslcert", "sslkey", "sslpassword", "sslrootcert", "sslnegotiation", "sslaccept", "uselibpqcompat"];
/** @param {string} parameter
 * @returns {Error & { code: string }} */
function databaseUrlTlsAmbiguous(parameter) {
  return Object.assign(
    new Error(`DATABASE_URL TLS policy is ambiguous because of the ${parameter} parameter. Refusing to connect.`),
    { code: databaseUrlTlsAmbiguousCode },
  );
}
/** @param {string} host
 * @returns {string} */
function normalizedHost(host) { return host.replace(/^\[|\]$/g, "").toLowerCase(); }
/** @param {string} databaseUrl
 * @returns {URL} */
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
    if (parsed.searchParams.getAll(parameter).some((queryHost) => queryHost !== authorityHost)) {
      throw databaseUrlTlsAmbiguous(parameter);
    }
  }
  for (const parameter of ["ssl", "sslcert", "sslkey", "sslpassword"]) {
    if (parsed.searchParams.has(parameter)) throw databaseUrlTlsAmbiguous(parameter);
  }
  for (const [parameter, allowed] of [["sslaccept", ["strict"]], ["uselibpqcompat", ["false", "true"]]]) {
    const values = parsed.searchParams.getAll(parameter);
    if (values.length > 1 || (values.length && !allowed.includes(values[0]))) throw databaseUrlTlsAmbiguous(parameter);
  }
  // libpq compatibility may weaken require/prefer; only verify-full is unambiguous.
  if (parsed.searchParams.get("uselibpqcompat") === "true" && parsed.searchParams.get("sslmode") !== "verify-full") throw databaseUrlTlsAmbiguous("uselibpqcompat");
  const sslModes = parsed.searchParams.getAll("sslmode");
  if (sslModes.length > 1) throw databaseUrlTlsAmbiguous("sslmode");
  if (sslModes.length === 1 && !acceptedSslModes.has(sslModes[0].toLowerCase())) throw databaseUrlTlsAmbiguous("sslmode");
  const sslNegotiations = parsed.searchParams.getAll("sslnegotiation");
  if (
    sslNegotiations.length > 1
    || (sslNegotiations.length === 1 && !acceptedSslNegotiations.has(sslNegotiations[0]))
  ) {
    throw databaseUrlTlsAmbiguous("sslnegotiation");
  }
  return parsed;
}
/** @param {URL} parsed
 * @returns {false | import("node:tls").ConnectionOptions} */
function sslForParsedDatabaseUrl(parsed, verifyFull = false) {
  const host = normalizedHost(parsed.hostname);
  const sslmode = parsed.searchParams.get("sslmode")?.toLowerCase();
  if (!verifyFull && !sslmode && (host === "localhost" || host === "127.0.0.1" || host === "::1")) {
    return false;
  }
  if (!verifyFull && sslmode === "disable") return false;
  if (!verifyFull && sslmode === "verify-ca") {
    return {
      rejectUnauthorized: true,
      checkServerIdentity: () => undefined,
    };
  }
  // pg omits servername for IP literals; bind Node's identity check to the URL
  // host rather than letting TLS fall back to localhost on the existing socket.
  return {
    rejectUnauthorized: true,
    ...((verifyFull || isIP(host)) ? { checkServerIdentity: (_name, certificate) => checkServerIdentity(host, certificate) } : {}),
  };
}
/** @param {unknown} error
 * @returns {boolean} */
export function isDatabaseUrlTlsAmbiguous(error) {
  return typeof error === "object" && error !== null
    && "code" in error && error.code === databaseUrlTlsAmbiguousCode;
}
export function isDatabaseUrlTargetAmbiguous(error) { return error?.code === "DATABASE_URL_TARGET_AMBIGUOUS"; }
/**
 * Omitted modes keep loopback non-TLS and verify remote TLS identities.
 * Explicit prefer/require/verify-full verify certificates and DNS/IP identities,
 * like the application parser; verify-ca verifies only the certificate chain.
 * TLS selection only: no target defaults, environment checks or certificate I/O.
 * Connection-opening callers must use pgConfigForDatabaseUrl.
 * @param {string} databaseUrl
 * @returns {false | import("node:tls").ConnectionOptions}
 */
export function sslForDatabaseUrl(databaseUrl) {
  return sslForParsedDatabaseUrl(parsedTlsDatabaseUrl(databaseUrl));
}
/**
 * Build a pg configuration whose explicit TLS policy cannot be replaced when
 * pg 8 parses sslmode from the connection string after the other options.
 * @param {string} databaseUrl
 * @param {import("pg").ClientConfig} [options]
 * @param {{ verifyFull?: boolean }} [policy]
 * @returns {import("pg").ClientConfig & { connectionString: string }}
 */
export function pgConfigForDatabaseUrl(databaseUrl, options = {}, policy = {}) {
  const parsed = parsedTlsDatabaseUrl(databaseUrl);
  const ssl = sslForParsedDatabaseUrl(parsed, policy.verifyFull);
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
        ssl.ca = fs.readFileSync(sslrootcerts[0], "utf8");
      } catch {
        throw databaseUrlTlsAmbiguous("sslrootcert");
      }
    }
  }
  const urlSslNegotiation = parsed.searchParams.get("sslnegotiation");
  const sslnegotiation = urlSslNegotiation ?? (Object.hasOwn(process.env, "PGSSLNEGOTIATION")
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
  // Resolve authority and query credentials once, independently of driver dependencies.
  let target;
  const refuseTarget = () => Object.assign(new Error(
    "DATABASE_URL target is ambiguous. Use an explicit database path and consistent URL target fields without environment fallbacks. Refusing to connect.",
  ), { code: "DATABASE_URL_TARGET_AMBIGUOUS" });
  try {
    // pg uses the full path; Prisma uses its first segment. Never accept divergent identities.
    if (parsed.searchParams.has("database") || parsed.pathname.slice(1).includes("/")) throw refuseTarget();
    target = {
      host: normalizedHost(parsed.hostname), port: parsed.searchParams.get("port") || parsed.port,
      user: parsed.searchParams.get("user") || decodeURIComponent(parsed.username),
      password: parsed.searchParams.get("password") || decodeURIComponent(parsed.password),
      database: decodeURI(parsed.pathname.slice(1)),
    };
    if (!target.database || (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:")) throw refuseTarget();
    for (const field of ["user", "password", "port"]) {
      const values = parsed.searchParams.getAll(field);
      const authority = field === "port" ? parsed.port : decodeURIComponent(field === "user" ? parsed.username : parsed.password);
      if (values.length > 1 || (values.length && authority && values[0] !== authority)) throw refuseTarget();
    }
    // Reject environment fallbacks instead of pinning a different target from the app.
    for (const field of ["port", "database", "user"]) {
      if (!target[field] && process.env[`PG${field.toUpperCase()}`]) throw refuseTarget();
    }
    target.user ||= process.env.USER || process.env.USERNAME;
    target.port ||= "5432";
    if (!target.user || !/^\d+$/.test(target.port) || Number(target.port) < 1 || Number(target.port) > 65535) throw refuseTarget();
  } catch {
    throw refuseTarget();
  }
  for (const field of ["host", "hostaddr", "port", "user", "password"]) parsed.searchParams.delete(field);
  parsed.port = target.port;
  // Validate startup options before removing the URL override. Only a single
  // Neon endpoint routing selector is allowed; session switches fail closed.
  const urlOptions = parsed.searchParams.getAll("options");
  if (urlOptions.length > 1) throw refuseTarget();
  const startupValues = [...urlOptions, ...(options.options === undefined ? [] : [options.options])];
  let startupOptions = " ";
  for (const value of startupValues) {
    if (typeof value !== "string" || value.length > 1024) throw refuseTarget();
    const selector = value.trim();
    if (!selector) continue;
    if (!/^endpoint=ep-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(selector)) throw refuseTarget();
    if (startupOptions !== " " && startupOptions !== selector) throw refuseTarget();
    startupOptions = selector;
  }
  // pg treats empty options as permission to inherit PGOPTIONS. The explicit
  // non-empty field supplies only whitespace or the validated routing token.
  parsed.searchParams.delete("options");
  // Serialize decoded credentials once, without passing escapes through a URL
  // credential setter or retaining query fields that pg can reinterpret.
  const credentials = encodeURIComponent(target.user)
    + (target.password ? `:${encodeURIComponent(target.password)}` : "");
  const connectionString = `${parsed.protocol}//${credentials}@${parsed.host}${parsed.pathname}${parsed.search}`;
  return {
    ...options, connectionString, ssl, options: startupOptions,
    ...(sslnegotiation !== null ? { sslnegotiation } : {}),
  };
}
/** Translate the validated policy into Quaint's TLS dialect for every CLI call. */
export function prismaDatabaseUrl(databaseUrl) {
  const config = pgConfigForDatabaseUrl(databaseUrl);
  const original = new URL(databaseUrl);
  const parsed = new URL(config.connectionString);
  // Quaint receives a URL, so retain only the policy-validated routing token.
  if (config.options.trim()) parsed.searchParams.set("options", config.options);
  const mode = original.searchParams.get("sslmode")?.toLowerCase();
  const host = normalizedHost(parsed.hostname);
  if (mode === "verify-ca" || (config.ssl === false && !["localhost", "127.0.0.1", "::1"].includes(host))) {
    throw databaseUrlTlsAmbiguous("sslmode");
  }
  if (config.sslnegotiation === "direct") throw databaseUrlTlsAmbiguous("sslnegotiation");
  // pg decodes database names with decodeURI, Quaint with decodeURIComponent.
  // Refuse ambiguous targets instead of inspecting and mutating different databases.
  if (decodeURI(parsed.pathname) !== decodeURIComponent(parsed.pathname)) {
    throw Object.assign(new Error("DATABASE_URL target is ambiguous. Refusing to connect."), { code: "DATABASE_URL_TARGET_AMBIGUOUS" });
  }
  parsed.searchParams.set("sslmode", config.ssl === false ? "disable" : "require");
  parsed.searchParams.set("sslaccept", "strict");
  if (config.sslnegotiation) parsed.searchParams.set("sslnegotiation", config.sslnegotiation);
  const root = original.searchParams.get("sslrootcert");
  if (root && root !== "system") parsed.searchParams.set("sslcert", path.resolve(root));
  return parsed.toString();
}
const safeConnectionErrors = new WeakSet();
/** Only allowlisted codes and fixed categories survive, including in the cause. */
export function safeDatabaseConnectionError(error) {
  if (safeConnectionErrors.has(error)) return error;
  const categories = {
    authentication: ["28P01", "28000"], database_missing: ["3D000"],
    dns: ["ENOTFOUND", "EAI_AGAIN"], refused: ["ECONNREFUSED"],
    timeout: ["ETIMEDOUT"],
    tls: ["ERR_TLS_CERT_ALTNAME_INVALID", "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_SSL_WRONG_VERSION_NUMBER"],
    connection: ["ECONNRESET", "EPIPE"],
  };
  let category = Object.keys(categories).find(key => categories[key].includes(error?.code)) ?? "connection";
  if (/^(ERR_(TLS|SSL)_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_)/.test(error?.code ?? "")) category = "tls";
  if (error?.code === "DATABASE_TIMEOUT") category = "timeout";
  if (["timeout expired", "Connection terminated due to connection timeout"].includes(error?.message)) category = "timeout";
  const code = categories[category].includes(error?.code) ? error.code : `DATABASE_${category.toUpperCase()}`;
  const cause = Object.assign(new Error(`Database connection ${category}.`), { code, category });
  const safe = Object.assign(new Error(`Database maintenance connection failed (${category}; ${code}).`, { cause }), { code, category });
  safeConnectionErrors.add(safe);
  return safe;
}
