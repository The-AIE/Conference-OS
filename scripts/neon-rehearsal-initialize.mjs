/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Initialize one fresh rehearsal child from the trusted checkout.
 *
 * The callee source runs this file from the trusted checkout after
 * `npm ci --ignore-scripts`, on the child the resources CLI already
 * identified. The caller pin stays at the reviewed SHA until a separate
 * pin update. The shared parent is never reset.
 *
 * Identity uses the real git HEAD and the canonical
 * `extractDatabaseConnectionTargets` parser. Tests may replace the SQL
 * executor (`runReset`, `readLedger`, `runDrift`). They must not replace
 * git or that parser. Those executors run only after migration SQL, the
 * lock, `prisma/schema.prisma`, and the Prisma config file match the
 * blobs in that HEAD. An unchanged HEAD string is not a bytes binding.
 *
 * Prisma 7.10.1 `migrate reset --force` replays prisma/migrations. This
 * module does not pass a skip-seed flag, applies schema only through
 * migrate reset, and does not set a Prisma AI consent variable. Prisma 7
 * reset does not invoke the configured seed.
 *
 * A passing unit test is not a live Neon proof.
 */

import { resolveOperatorIdentifiers } from "./lib/operator-identifiers.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { parse as parsePgConnectionString } from "pg-connection-string";

import { isMainModule } from "./lib/is-main.mjs";
import { extractDatabaseConnectionTargets, productionFingerprintsForGuard } from "./database-env-guard.mjs";
import {
  REHEARSAL_DATABASE_NAME,
  REHEARSAL_PARENT_BRANCH_NAME,
  REHEARSAL_ROLE_NAME,
  assertSelectedRehearsalProject,
} from "./neon-rehearsal-cow-guard.mjs";
import { isLocalDatabaseHost, matchesProtectedDatabaseHost, normalizeDatabaseHost } from "./protected-database-hosts.mjs";
import { redactDatabaseCredentials } from "./schema-diff-guard.mjs";

export const PRISMA_VERSION = "7.10.1";

/** Exact argv after the prisma binary. No skip-seed flag exists on this path. */
export const PRISMA_MIGRATE_RESET_ARGS = Object.freeze(["migrate", "reset", "--force"]);

export const PRISMA_DRIFT_ARGS = Object.freeze([
  "migrate",
  "diff",
  "--from-config-datasource",
  "--to-schema",
  "prisma/schema.prisma",
  "--exit-code",
  "--script",
]);

const SCHEMA_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TLS_QUERY_KEYS = new Set(["sslmode", "sslaccept", "uselibpqcompat"]);
const ACCEPTED_SSLMODE = new Set(["require", "verify-ca", "verify-full"]);

const FORBIDDEN_ENV = /^(NEON_API_KEY|PGPASSWORD|PRISMA_.*CONSENT.*|CHECKPOINT_DISABLE|PRISMA_HIDE_UPDATE_MESSAGE)$/i;

const MANIFEST_KEYS = ["projectId", "parent", "child", "endpoint", "workflowSha", "context"];
const CONTEXT_KEYS = ["eventName", "repository", "workflowRef", "workflowSha", "prNumber", "runId", "jobId"];

/** Same regular-blob mode the rollback gate requires for migration bytes. */
const GIT_MODE_REGULAR_BLOB = "100644";
const GIT_OID_RE = /^[0-9a-f]{40}$/;
const GIT_ZERO_OID = "0000000000000000000000000000000000000000";
const MIGRATION_SQL_RE = /^prisma\/migrations\/([0-9]{14}_[A-Za-z0-9_]+)\/migration\.sql$/;
const LOCK_PATH = "prisma/migrations/migration_lock.toml";
const SCHEMA_PATH = "prisma/schema.prisma";
const MIGRATIONS_TREE = "prisma/migrations";

/**
 * Attributes that make `git checkout` materialize different bytes than the
 * stored blob. `whitespace` and diff/merge attributes do not, so they are
 * not in this list. Only `unspecified` is safe, matching the rollback gate.
 */
const CONVERSION_ATTRS = Object.freeze([
  "ident",
  "filter",
  "text",
  "eol",
  "crlf",
  "working-tree-encoding",
]);

/**
 * Files Prisma 7.10.1 can load as the CLI config before migrate reset.
 * Order is the installed client's search set: `@prisma/config` prisma7
 * names, then c12 (`name: "prisma"`) bases with the c12 extension list.
 * An untracked higher-priority file is the file reset would actually load.
 */
const PRISMA7_CONFIG_EXTENSIONS = Object.freeze([".js", ".ts", ".mjs", ".cjs", ".mts", ".cts"]);
const C12_CONFIG_EXTENSIONS = Object.freeze([
  ".js", ".ts", ".mjs", ".cjs", ".mts", ".cts",
  ".json", ".jsonc", ".json5", ".yaml", ".yml", ".toml",
]);
const C12_CONFIG_BASES = Object.freeze([
  "prisma.config",
  ".config/prisma",
  ".config/prisma.config",
]);
const CONFIG_CANDIDATES = Object.freeze(buildConfigCandidates());
const CONFIG_CANDIDATE_SET = new Set(CONFIG_CANDIDATES);

function buildConfigCandidates() {
  const out = [];
  for (const ext of PRISMA7_CONFIG_EXTENSIONS) {
    out.push(`prisma7.config${ext}`);
    out.push(`.config/prisma7${ext}`);
  }
  for (const base of C12_CONFIG_BASES) {
    for (const suffix of ["", "/index"]) {
      for (const ext of C12_CONFIG_EXTENSIONS) {
        out.push(`${base}${suffix}${ext}`);
      }
    }
  }
  return out;
}

/**
 * @param {string} message
 * @param {string} [databaseUrl]
 */
export function sanitizeInitializerError(message, databaseUrl) {
  const raw = String(message ?? "");
  const redacted = databaseUrl
    ? redactDatabaseCredentials(raw, databaseUrl)
    : raw;
  return redacted
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "[REDACTED_DATABASE_URL]")
    .replace(/\bNEON_API_KEY\b\s*[:=]\s*\S+/gi, "NEON_API_KEY=[REDACTED]")
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

/**
 * @param {string} message
 * @param {string} [databaseUrl]
 */
function fail(message, databaseUrl) {
  throw new Error(sanitizeInitializerError(message, databaseUrl));
}

/**
 * @param {unknown} env
 */
export function assertNoInitializerApiKey(env) {
  if (!env || typeof env !== "object") return;
  for (const [key, value] of Object.entries(/** @type {Record<string, unknown>} */ (env))) {
    if (key === "NEON_API_KEY" && value != null && String(value) !== "") {
      throw new Error("NEON_API_KEY is not allowed in the initializer environment");
    }
  }
}

/**
 * @param {string} cwd
 * @returns {string}
 */
export function readGitHead(cwd) {
  let sha = "";
  try {
    sha = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    throw new Error("unable to read git HEAD");
  }
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error("git HEAD is not a 40-hex commit");
  }
  return sha;
}

/**
 * @param {unknown} manifest
 * @param {unknown} context
 * @param {string} head
 * @param {unknown} installMap
 */
export function assertManifestMatchesHead(manifest, context, head, installMap) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("manifest is malformed");
  }
  const keys = Object.keys(manifest).sort();
  if (keys.join() !== [...MANIFEST_KEYS].sort().join()) {
    throw new Error("manifest keys are not the non-secret set");
  }
  const row = /** @type {Record<string, unknown>} */ (manifest);
  if (row.workflowSha !== head) {
    throw new Error("git HEAD does not equal the trusted workflow SHA");
  }
  if (!context || typeof context !== "object") {
    throw new Error("workflow context is missing");
  }
  const live = /** @type {Record<string, unknown>} */ (context);
  if (String(live.workflowSha ?? "") !== head) {
    throw new Error("workflow context SHA does not equal git HEAD");
  }
  const manifestContext = row.context;
  if (!manifestContext || typeof manifestContext !== "object") {
    throw new Error("manifest context is malformed");
  }
  const ctxKeys = Object.keys(manifestContext).sort();
  if (ctxKeys.join() !== [...CONTEXT_KEYS].sort().join()) {
    throw new Error("manifest context keys are not the trusted set");
  }
  const stored = /** @type {Record<string, unknown>} */ (manifestContext);
  if (stored.workflowSha !== head) {
    throw new Error("manifest context SHA does not equal git HEAD");
  }
  for (const key of ["eventName", "repository", "workflowRef", "prNumber", "runId", "jobId"]) {
    if (String(stored[key] ?? "") !== String(live[key] ?? "")) {
      throw new Error(`manifest context ${key} does not match the workflow`);
    }
  }
  const parent = /** @type {{ id?: unknown, name?: unknown }} */ (row.parent);
  const child = /** @type {{ id?: unknown, name?: unknown }} */ (row.child);
  const endpoint = /** @type {{ id?: unknown, host?: unknown }} */ (row.endpoint);
  if (parent?.name !== REHEARSAL_PARENT_BRANCH_NAME || typeof parent.id !== "string" || !parent.id) {
    throw new Error("manifest parent is malformed");
  }
  if (typeof child?.id !== "string" || !child.id || typeof child.name !== "string" || !child.name) {
    throw new Error("manifest child is malformed");
  }
  if (child.id === parent.id) {
    throw new Error("manifest child id equals the parent id");
  }
  if (typeof endpoint?.id !== "string" || !endpoint.id || typeof endpoint?.host !== "string" || !endpoint.host) {
    throw new Error("manifest endpoint is malformed");
  }
  if (String(endpoint.host).includes("://") || String(endpoint.host).includes("@")) {
    throw new Error("manifest endpoint host is malformed");
  }
  assertSelectedRehearsalProject(row.projectId, installMap);
}

/**
 * Bind the child URI with the canonical parser. Authority host and driver
 * host must both equal the manifest endpoint host. hostaddr, a query-host
 * redirect, a multi-host value, a foreign endpoint or project selector, a
 * production fingerprint, the wrong role or database, and localhost fail
 * closed. There is no skip switch.
 *
 * @param {string} databaseUrl
 * @param {{ endpoint: { id: string, host: string }, projectId: string }} manifest
 */
export function assertChildDatabaseIdentity(databaseUrl, manifest) {
  const targets = extractDatabaseConnectionTargets(databaseUrl);
  if (!targets || targets.parseError) {
    throw new Error("database URL is malformed");
  }
  const authority = normalizeDatabaseHost(targets.authorityHost);
  const driver = normalizeDatabaseHost(targets.driverHost);
  if (!authority || !driver) {
    throw new Error("database URL is missing a host");
  }
  if (authority !== driver) {
    throw new Error("authority host and driver host disagree");
  }
  if (isLocalDatabaseHost(targets.authorityHost) || isLocalDatabaseHost(targets.driverHost)) {
    throw new Error("localhost is not a rehearsal child");
  }
  const attested = normalizeDatabaseHost(manifest.endpoint.host);
  if (!attested || authority !== attested || driver !== attested) {
    throw new Error("database host does not match the attested endpoint host");
  }
  if (String(targets.hostaddr ?? "").trim() !== "") {
    throw new Error("hostaddr is not allowed");
  }
  if (String(targets.authorityHost).includes(",") || String(targets.driverHost).includes(",")) {
    throw new Error("multi-host connection string");
  }

  let parsed;
  try {
    parsed = parsePgConnectionString(String(databaseUrl));
  } catch {
    throw new Error("database URL is malformed");
  }
  const selectorSet = new Set(targets.neonEndpoints.map((value) => String(value)));
  const endpointSelectors = [];
  const projectSelectors = [];
  const options = parsed?.options == null ? "" : String(parsed.options);
  const re = /(?:endpoint|project)=([^\s,]+)/gi;
  let match = re.exec(options);
  while (match) {
    const raw = match[0];
    const value = String(match[1] ?? "").trim();
    if (raw.toLowerCase().startsWith("endpoint=")) endpointSelectors.push(value);
    else projectSelectors.push(value);
    match = re.exec(options);
  }
  const split = [...endpointSelectors, ...projectSelectors];
  if (split.length !== selectorSet.size || split.some((value) => !selectorSet.has(value))) {
    throw new Error("endpoint selector parse disagrees with the canonical parser");
  }
  for (const value of endpointSelectors) {
    if (value !== manifest.endpoint.id) {
      throw new Error("foreign endpoint or project selector");
    }
  }
  for (const value of projectSelectors) {
    if (value !== manifest.projectId) {
      throw new Error("foreign endpoint or project selector");
    }
  }
  for (const value of selectorSet) {
    if (value !== manifest.endpoint.id && value !== manifest.projectId) {
      throw new Error("foreign endpoint or project selector");
    }
  }

  const fingerprints = productionFingerprintsForGuard();
  const candidates = [targets.authorityHost, targets.driverHost, targets.hostaddr, ...targets.neonEndpoints];
  for (const candidate of candidates) {
    if (matchesProtectedDatabaseHost(String(candidate ?? ""), fingerprints)) {
      throw new Error("production fingerprint");
    }
  }
  if (matchesProtectedDatabaseHost(manifest.endpoint.host, fingerprints) || matchesProtectedDatabaseHost(manifest.endpoint.id, fingerprints)) {
    throw new Error("production fingerprint");
  }

  let authorityUrl;
  try {
    authorityUrl = new URL(String(databaseUrl));
  } catch {
    throw new Error("database URL is malformed");
  }
  // pg-connection-string prefers a `user` query parameter over the authority.
  // Prisma's connector uses the authority username. Both must be the role.
  // URL.username keeps percent-encoding; decode once, the same way pg does.
  let authorityRole = authorityUrl.username;
  try {
    authorityRole = decodeURIComponent(authorityUrl.username);
  } catch {
    throw new Error("database role is not neondb_owner");
  }
  if (authorityRole !== REHEARSAL_ROLE_NAME) {
    throw new Error("database role is not neondb_owner");
  }
  for (const [key, value] of authorityUrl.searchParams) {
    if (key.toLowerCase() === "user" && value !== REHEARSAL_ROLE_NAME) {
      throw new Error("database role is not neondb_owner");
    }
  }
  const role = String(parsed?.user ?? "");
  const database = String(parsed?.database ?? "");
  if (role !== REHEARSAL_ROLE_NAME) {
    throw new Error("database role is not neondb_owner");
  }
  if (database !== REHEARSAL_DATABASE_NAME) {
    throw new Error("database name is not neondb");
  }
  rehearsalLedgerSchema(databaseUrl);
  sealChildDatabaseUrls(databaseUrl);
}

/**
 * Prisma names its schema with the `schema` query parameter and defaults
 * to public. Distinct values make pg (last wins) and Prisma (first wins)
 * disagree, so the ledger would not describe the reset schema.
 * @param {string} databaseUrl
 * @returns {string}
 */
function rehearsalLedgerSchema(databaseUrl) {
  let parsed;
  try {
    parsed = new URL(String(databaseUrl));
  } catch {
    throw new Error("database schema is not a single rehearsal schema");
  }
  const names = [];
  for (const [key, value] of parsed.searchParams) {
    if (key.toLowerCase() === "schema") names.push(value);
  }
  if (names.length === 0) return "public";
  const name = names[0];
  if (!SCHEMA_NAME_RE.test(name) || names.some((value) => value !== name)) {
    throw new Error("database schema is not a single rehearsal schema");
  }
  return name;
}

/**
 * Schema engine d1b3f377 (Prisma 7.10.1) honors only `disable`, `prefer`,
 * and `require`. `verify-full` stays at Quaint's default `Prefer`, which
 * continues without TLS when the server declines it. `sslaccept=strict` is
 * the switch that rejects invalid certificates. `pg` does not read
 * `sslaccept`; without `uselibpqcompat`, `verify-full` is its certificate
 * and hostname check, and `require` is not that contract. The two clients
 * therefore get different query strings. Authority bytes and non-TLS query
 * pairs stay as given.
 * @param {string} databaseUrl
 * @returns {{ prisma: string, pg: string }}
 */
function sealChildDatabaseUrls(databaseUrl) {
  const original = String(databaseUrl);
  let parsed;
  try {
    parsed = new URL(original);
  } catch {
    throw new Error("database URL does not require certificate validation");
  }
  const modes = [];
  const accepts = [];
  let libpq = false;
  for (const [key, value] of parsed.searchParams) {
    const name = key.toLowerCase();
    if (name === "sslmode") modes.push(value.toLowerCase());
    else if (name === "sslaccept") accepts.push(value.toLowerCase());
    else if (name === "uselibpqcompat") libpq = true;
  }
  if (modes.length === 0 || modes.some((mode) => !ACCEPTED_SSLMODE.has(mode))) {
    throw new Error("database URL does not require certificate validation");
  }
  if (accepts.some((value) => value !== "strict") || libpq) {
    throw new Error("database URL does not require certificate validation");
  }
  const hashAt = original.indexOf("#");
  const end = hashAt === -1 ? original.length : hashAt;
  const queryAt = original.indexOf("?");
  const base = queryAt === -1 || queryAt > end ? original.slice(0, end) : original.slice(0, queryAt);
  const query = queryAt === -1 || queryAt > end ? "" : original.slice(queryAt + 1, end);
  const kept = [];
  for (const part of query.split("&")) {
    if (part === "") continue;
    const eq = part.indexOf("=");
    const rawKey = eq === -1 ? part : part.slice(0, eq);
    let key = rawKey;
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, "%20"));
    } catch {
      throw new Error("database URL does not require certificate validation");
    }
    if (TLS_QUERY_KEYS.has(key.toLowerCase())) continue;
    kept.push(part);
  }
  return {
    prisma: `${base}?${[...kept, "sslmode=require", "sslaccept=strict"].join("&")}`,
    pg: `${base}?${[...kept, "sslmode=verify-full"].join("&")}`,
  };
}

/**
 * @param {string} schema
 */
function ledgerSelect(schema) {
  return `
SELECT migration_name, checksum, finished_at, rolled_back_at
FROM "${schema}"."_prisma_migrations"
ORDER BY migration_name
`;
}

/**
 * A relative checkout is resolved once. Empty stays empty so the ledger
 * loader can still refuse it instead of silently using process.cwd().
 * @param {string | undefined} cwd
 */
function canonicalCheckoutCwd(cwd) {
  if (typeof cwd !== "string" || cwd.trim() === "") return cwd;
  return resolve(cwd.trim());
}

/**
 * @param {Buffer | string} contents
 * @returns {string}
 */
export function migrationSqlChecksum(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

/**
 * @param {string} cwd
 * @param {string[]} args
 * @returns {Buffer}
 */
function gitBytes(cwd, args) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "buffer",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch {
    throw new Error("unable to read trusted HEAD reset inputs");
  }
}

/**
 * @param {string} cwd
 * @returns {{ mode: string, type: string, oid: string, path: string }[]}
 */
function readHeadResetRecords(cwd) {
  const raw = gitBytes(cwd, [
    "ls-tree",
    "-r",
    "-z",
    "HEAD",
    "--",
    MIGRATIONS_TREE,
    SCHEMA_PATH,
    ...CONFIG_CANDIDATES,
  ]);
  const records = [];
  for (const record of raw.toString("utf8").split("\0")) {
    if (record === "") continue;
    const tab = record.indexOf("\t");
    if (tab < 0) throw new Error("unable to read trusted HEAD reset inputs");
    const meta = record.slice(0, tab).split(" ");
    const path = record.slice(tab + 1);
    if (meta.length !== 3 || path === "") {
      throw new Error("unable to read trusted HEAD reset inputs");
    }
    records.push({ mode: meta[0], type: meta[1], oid: meta[2], path });
  }
  return records;
}

/**
 * @param {string} cwd
 * @param {string} oid
 * @returns {Buffer}
 */
function readTrustedBlob(cwd, oid) {
  if (!GIT_OID_RE.test(oid) || oid === GIT_ZERO_OID) {
    throw new Error("unable to read trusted HEAD reset inputs");
  }
  return gitBytes(cwd, ["cat-file", "blob", oid]);
}

/**
 * @param {{ mode: string, type: string, oid: string, path: string }} rec
 */
function assertHeadBlob(rec) {
  if (rec.path.startsWith("/") || rec.path.includes("\\") || rec.path.split("/").includes("..")) {
    throw new Error("reset input path is malformed");
  }
  if (rec.type !== "blob" || rec.mode !== GIT_MODE_REGULAR_BLOB) {
    throw new Error(`reset input is not a regular blob ${rec.path}`);
  }
  if (!GIT_OID_RE.test(rec.oid) || rec.oid === GIT_ZERO_OID) {
    throw new Error(`reset input is not a regular blob ${rec.path}`);
  }
}

/**
 * lstat each component. Do not follow a symlink out of the checkout.
 * @param {string} cwd
 * @param {string} rel
 * @returns {{ missing?: boolean, symlink?: boolean, nonregular?: boolean, at: string }}
 */
function inspectRelative(cwd, rel) {
  const root = resolve(cwd);
  let current = root;
  const parts = rel.split("/");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part || part === "." || part === "..") {
      throw new Error("reset input path is malformed");
    }
    current = join(current, part);
    const at = parts.slice(0, i + 1).join("/");
    let st;
    try {
      st = lstatSync(current);
    } catch (err) {
      if (err && /** @type {{ code?: string }} */ (err).code === "ENOENT") {
        return { missing: true, at };
      }
      throw new Error(`unable to inspect reset input ${rel}`);
    }
    if (st.isSymbolicLink()) return { symlink: true, at };
    const last = i === parts.length - 1;
    if (!last && !st.isDirectory()) return { nonregular: true, at };
    if (last && !st.isFile()) return { nonregular: true, at };
  }
  const resolved = resolve(current);
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  if (resolved !== root && !resolved.startsWith(prefix)) {
    throw new Error("reset input path is malformed");
  }
  return { at: rel };
}

/**
 * @param {string} cwd
 * @param {string} rel
 */
function assertNoConversionAttrs(cwd, rel) {
  let stdout = "";
  try {
    stdout = execFileSync("git", [
      "--attr-source=HEAD",
      "check-attr",
      ...CONVERSION_ATTRS,
      "--",
      rel,
    ], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    throw new Error(`unable to read trusted HEAD attributes for ${rel}`);
  }
  const lines = String(stdout).split("\n").filter((line) => line.length > 0);
  if (lines.length !== CONVERSION_ATTRS.length) {
    throw new Error(`unable to read trusted HEAD attributes for ${rel}`);
  }
  for (const attr of CONVERSION_ATTRS) {
    const marker = `: ${attr}: `;
    const line = lines.find((item) => item.lastIndexOf(marker) >= 0);
    if (!line) {
      throw new Error(`unable to read trusted HEAD attributes for ${rel}`);
    }
    const value = line.slice(line.lastIndexOf(marker) + marker.length).trim();
    if (value !== "unspecified") {
      throw new Error(`reset input has a working-tree attribute ${rel}: ${attr}`);
    }
  }
}

/**
 * @param {string} cwd
 * @param {{ path: string, oid: string }} rec
 */
function assertWorktreeMatchesBlob(cwd, rec) {
  const found = inspectRelative(cwd, rec.path);
  if (found.missing) throw new Error(`reset input is missing from the worktree ${rec.path}`);
  if (found.symlink) throw new Error(`reset input is a symlink ${found.at}`);
  if (found.nonregular) throw new Error(`reset input is not a regular file ${found.at}`);
  const actual = gitBytes(cwd, ["hash-object", "--no-filters", "--", rec.path]).toString("utf8").trim();
  if (!GIT_OID_RE.test(actual) || actual !== rec.oid) {
    throw new Error(`reset input differs from trusted HEAD ${rec.path}`);
  }
  assertNoConversionAttrs(cwd, rec.path);
}

/**
 * @param {string} cwd
 * @param {Set<string>} migrationNames
 */
function assertNoExtraMigrationInputs(cwd, migrationNames) {
  const allowedDirs = new Set([MIGRATIONS_TREE]);
  const allowedFiles = new Set([LOCK_PATH]);
  for (const name of migrationNames) {
    allowedDirs.add(`${MIGRATIONS_TREE}/${name}`);
    allowedFiles.add(`${MIGRATIONS_TREE}/${name}/migration.sql`);
  }
  walk(MIGRATIONS_TREE);

  /**
   * @param {string} rel
   */
  function walk(rel) {
    const abs = join(cwd, rel);
    const names = readdirSync(abs).slice().sort();
    for (const name of names) {
      const child = `${rel}/${name}`;
      const st = lstatSync(join(abs, name));
      if (st.isSymbolicLink()) {
        throw new Error(`reset input is a symlink ${child}`);
      }
      if (st.isDirectory()) {
        if (!allowedDirs.has(child)) {
          throw new Error(`reset input is not in trusted HEAD ${child}`);
        }
        walk(child);
        continue;
      }
      if (!st.isFile()) {
        throw new Error(`reset input is not a regular file ${child}`);
      }
      if (!allowedFiles.has(child)) {
        throw new Error(`reset input is not in trusted HEAD ${child}`);
      }
    }
  }
}

/**
 * @param {string} cwd
 * @param {Set<string>} boundPaths
 */
function assertNoExtraConfigCandidates(cwd, boundPaths) {
  for (const rel of CONFIG_CANDIDATES) {
    if (boundPaths.has(rel)) continue;
    const found = inspectRelative(cwd, rel);
    if (found.missing) continue;
    if (found.symlink) throw new Error(`reset input is a symlink ${found.at}`);
    if (found.nonregular) throw new Error(`reset input is not a regular file ${found.at}`);
    throw new Error(`reset input is not in trusted HEAD ${rel}`);
  }
}

/**
 * Names and checksums come from `git cat-file` of HEAD. The worktree that
 * `migrate reset` reads must be those same regular files, with no extra
 * migration input and no conversion attribute. This refuses the dirty tree.
 * It does not edit the checkout or the ledger.
 * @param {string} cwd
 * @returns {{ name: string, checksum: string }[]}
 */
function bindTrustedResetInputs(cwd) {
  const migrations = [];
  /** @type {{ mode: string, type: string, oid: string, path: string }[]} */
  const bound = [];
  let sawLock = false;
  let sawSchema = false;
  for (const rec of readHeadResetRecords(cwd)) {
    assertHeadBlob(rec);
    if (rec.path === LOCK_PATH) {
      sawLock = true;
      bound.push(rec);
      continue;
    }
    if (rec.path === SCHEMA_PATH) {
      sawSchema = true;
      bound.push(rec);
      continue;
    }
    if (CONFIG_CANDIDATE_SET.has(rec.path)) {
      bound.push(rec);
      continue;
    }
    const match = MIGRATION_SQL_RE.exec(rec.path);
    if (!match) {
      throw new Error(`unclassifiable reset input ${rec.path}`);
    }
    const bytes = readTrustedBlob(cwd, rec.oid);
    migrations.push({ name: match[1], checksum: migrationSqlChecksum(bytes) });
    bound.push(rec);
  }
  if (migrations.length === 0) {
    throw new Error("trusted migration set is empty");
  }
  if (!sawLock) throw new Error(`trusted reset input is missing from HEAD ${LOCK_PATH}`);
  if (!sawSchema) throw new Error(`trusted reset input is missing from HEAD ${SCHEMA_PATH}`);
  if (!bound.some((rec) => CONFIG_CANDIDATE_SET.has(rec.path))) {
    throw new Error("trusted reset input is missing from HEAD prisma config");
  }
  const names = new Set();
  for (const entry of migrations) {
    if (names.has(entry.name)) {
      throw new Error(`trusted migration ${entry.name} is duplicated`);
    }
    names.add(entry.name);
  }
  migrations.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  bound.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  for (const rec of bound) {
    assertWorktreeMatchesBlob(cwd, rec);
  }
  assertNoExtraMigrationInputs(cwd, names);
  assertNoExtraConfigCandidates(cwd, new Set(bound.map((rec) => rec.path)));
  return migrations;
}

/**
 * SHA-256 of migration.sql bytes in a directory. This is not the rehearsal
 * oracle. `initializeRehearsalChild` checksums HEAD blobs via
 * `bindTrustedResetInputs` and never reads this mutable tree.
 *
 * @param {string} migrationsDir
 * @returns {{ name: string, checksum: string }[]}
 */
export function loadTrustedMigrationChecksums(migrationsDir) {
  const entries = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (entries.length === 0) {
    throw new Error("trusted migration directory is empty");
  }
  return entries.map((name) => {
    const sqlPath = join(migrationsDir, name, "migration.sql");
    let bytes;
    try {
      bytes = readFileSync(sqlPath);
    } catch {
      throw new Error(`trusted migration ${name} is missing migration.sql`);
    }
    return { name, checksum: migrationSqlChecksum(bytes) };
  });
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isPresentTimestamp(value) {
  if (value == null || value === "") return false;
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  return typeof value === "string" || typeof value === "number";
}

/**
 * Bidirectional name set plus checksum equality. Any unfinished or rolled
 * back row fails, including when the finished names would otherwise match.
 *
 * @param {unknown} rows
 * @param {{ name: string, checksum: string }[]} trusted
 */
export function assertBidirectionalMigrationLedger(rows, trusted) {
  if (!Array.isArray(rows)) {
    throw new Error("migration ledger is malformed");
  }
  if (!Array.isArray(trusted) || trusted.length === 0) {
    throw new Error("trusted migration set is empty");
  }
  const trustedByName = new Map();
  for (const entry of trusted) {
    if (!entry || typeof entry.name !== "string" || !/^[0-9a-f]{64}$/i.test(entry.checksum)) {
      throw new Error("trusted migration set is malformed");
    }
    if (trustedByName.has(entry.name)) {
      throw new Error(`trusted migration ${entry.name} is duplicated`);
    }
    trustedByName.set(entry.name, entry.checksum.toLowerCase());
  }
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row !== "object") {
      throw new Error("migration ledger is malformed");
    }
    const record = /** @type {Record<string, unknown>} */ (row);
    const name = String(record.migration_name ?? "");
    if (!name) throw new Error("migration ledger is malformed");
    if (seen.has(name)) throw new Error(`migration ledger has an extra row ${name}`);
    seen.add(name);
    if (isPresentTimestamp(record.rolled_back_at)) {
      throw new Error(`migration row is rolled back ${name}`);
    }
    if (!isPresentTimestamp(record.finished_at)) {
      throw new Error(`migration row is not finished ${name}`);
    }
    const checksum = String(record.checksum ?? "");
    if (!/^[0-9a-f]{64}$/i.test(checksum)) {
      throw new Error(`migration checksum mismatch ${name}`);
    }
    if (!trustedByName.has(name)) {
      throw new Error(`migration ledger has an extra row ${name}`);
    }
    if (trustedByName.get(name) !== checksum.toLowerCase()) {
      throw new Error(`migration checksum mismatch ${name}`);
    }
  }
  for (const name of trustedByName.keys()) {
    if (!seen.has(name)) {
      throw new Error(`migration ledger is missing ${name}`);
    }
  }
}

/**
 * @param {{
 *   databaseUrl: string,
 *   env?: Record<string, string | undefined> | NodeJS.ProcessEnv,
 *   cwd: string,
 *   prismaBin?: string,
 * }} input
 */
export function buildPrismaResetInvocation(input) {
  assertNoInitializerApiKey(input.env ?? {});
  /** @type {Record<string, string>} */
  const env = {};
  for (const [key, value] of Object.entries(input.env ?? {})) {
    if (value == null) continue;
    if (FORBIDDEN_ENV.test(key)) continue;
    if (key === "DATABASE_URL") continue;
    env[key] = String(value);
  }
  env.DATABASE_URL = String(input.databaseUrl);
  if (Object.hasOwn(env, "NEON_API_KEY")) {
    throw new Error("NEON_API_KEY is not allowed in the initializer environment");
  }
  const args = [...PRISMA_MIGRATE_RESET_ARGS];
  if (args.includes("--skip-seed") || args.includes("push") || args.includes("db")) {
    throw new Error("prisma reset argv is not the trusted replay command");
  }
  return {
    command: input.prismaBin ?? "prisma",
    args,
    cwd: input.cwd,
    env,
  };
}

/**
 * @param {string} cwd
 */
export function readInstalledPrismaVersion(cwd) {
  const root = canonicalCheckoutCwd(cwd);
  const pkg = JSON.parse(readFileSync(join(root, "node_modules/prisma/package.json"), "utf8"));
  const version = String(pkg.version ?? "");
  if (version !== PRISMA_VERSION) {
    throw new Error(`installed prisma is ${version}, expected ${PRISMA_VERSION}`);
  }
  return version;
}

/**
 * Resolve `pg` from the trusted checkout only. `createRequire` is anchored
 * at that directory's package.json. An empty cwd is refused. There is no
 * fallback to `process.cwd()`.
 * @param {string} databaseUrl
 * @param {string} cwd
 */
export async function readPrismaMigrationLedger(databaseUrl, cwd) {
  const root = typeof cwd === "string" ? cwd.trim() : "";
  if (root === "") {
    throw new Error("trusted checkout cwd is required");
  }
  const absolute = resolve(root);
  const sealedUrl = sealChildDatabaseUrls(databaseUrl).pg;
  const sql = ledgerSelect(rehearsalLedgerSchema(sealedUrl));
  const require = createRequire(join(absolute, "package.json"));
  const pg = require("pg");
  const client = new pg.Client({ connectionString: sealedUrl });
  await client.connect();
  try {
    const result = await client.query(sql);
    return result.rows;
  } finally {
    await client.end();
  }
}

/**
 * @param {{ command: string, args: string[], cwd: string, env: Record<string, string> }} invocation
 * @param {string} databaseUrl
 */
function spawnPrisma(invocation, databaseUrl) {
  try {
    return execFileSync(process.execPath, [invocation.command, ...invocation.args], {
      cwd: invocation.cwd,
      env: invocation.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const stderr = /** @type {{ stderr?: string, stdout?: string }} */ (err).stderr ?? "";
    const stdout = /** @type {{ stdout?: string }} */ (err).stdout ?? "";
    const message = err instanceof Error ? err.message : String(err);
    fail(sanitizeInitializerError(`${message}\n${stderr}\n${stdout}`, databaseUrl), databaseUrl);
  }
}

/**
 * @param {{
 *   cwd: string,
 *   databaseUrl: string,
 *   manifest: Record<string, unknown>,
 *   context: Record<string, unknown>,
 *   installMap: unknown,
 *   env?: Record<string, string | undefined> | NodeJS.ProcessEnv,
 *   runReset?: (invocation: { command: string, args: readonly string[], cwd: string, env: Record<string, string> }) => Promise<{ ok?: boolean }> | { ok?: boolean },
 *   readLedger?: () => Promise<unknown> | unknown,
 *   runDrift?: () => Promise<{ ok?: boolean, empty?: boolean }> | { ok?: boolean, empty?: boolean },
 *   prismaBin?: string,
 * }} options
 * @returns {Promise<{ ok: true, steps: string[], workflowSha: string, projectId: string, childId: string, migrationCount: number, checksumSet: { name: string, checksum: string }[], driftEmpty: true }>}
 */
export async function initializeRehearsalChild(options) {
  const databaseUrl = String(options?.databaseUrl ?? "");
  const checkout = canonicalCheckoutCwd(options?.cwd);
  const steps = [];
  try {
    assertNoInitializerApiKey(options?.env ?? {});
    const head = readGitHead(checkout);
    if (!options?.manifest || typeof options.manifest !== "object") {
      throw new Error("manifest is malformed");
    }
    const manifest = /** @type {Record<string, unknown>} */ (options.manifest);
    assertManifestMatchesHead(manifest, options.context, head, options.installMap);
    assertChildDatabaseIdentity(databaseUrl, {
      endpoint: /** @type {{ id: string, host: string }} */ (manifest.endpoint),
      projectId: String(manifest.projectId),
    });
    const sealed = sealChildDatabaseUrls(databaseUrl);
    steps.push("identity");

    // Before any reset, ledger, or drift callback. Injected executors share
    // this gate. `trustedMigrations` and `migrationsDir` are not an oracle.
    const trusted = bindTrustedResetInputs(checkout);

    if (!options.runReset) {
      readInstalledPrismaVersion(checkout);
    }
    const invocation = buildPrismaResetInvocation({
      databaseUrl: sealed.prisma,
      env: options.env,
      cwd: checkout,
      prismaBin: options.prismaBin,
    });
    steps.push("reset");
    const resetResult = options.runReset
      ? await options.runReset(invocation)
      : await runDefaultReset(invocation, sealed.prisma);
    if (!resetResult || resetResult.ok !== true) {
      throw new Error("prisma migrate reset failed");
    }

    steps.push("ledger");
    const rows = options.readLedger
      ? await options.readLedger()
      : await readPrismaMigrationLedger(databaseUrl, checkout);
    assertBidirectionalMigrationLedger(rows, trusted);

    steps.push("drift");
    const drift = options.runDrift
      ? await options.runDrift()
      : await runDefaultDrift(checkout, invocation.env, sealed.prisma);
    if (!drift || drift.ok !== true || drift.empty !== true) {
      throw new Error("schema drift is not empty");
    }

    return {
      ok: true,
      steps,
      workflowSha: head,
      projectId: String(manifest.projectId),
      childId: String(/** @type {{ id: string }} */ (manifest.child).id),
      migrationCount: Array.isArray(rows) ? rows.length : 0,
      checksumSet: trusted.map((entry) => ({ name: entry.name, checksum: entry.checksum })),
      driftEmpty: true,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(sanitizeInitializerError(message, databaseUrl));
  }
}

/**
 * @param {{ command: string, args: readonly string[], cwd: string, env: Record<string, string> }} invocation
 * @param {string} databaseUrl
 */
async function runDefaultReset(invocation, databaseUrl) {
  const bin = join(invocation.cwd, "node_modules/prisma/build/index.js");
  spawnPrisma({ ...invocation, command: bin, args: [...invocation.args] }, databaseUrl);
  return { ok: true };
}

/**
 * Prisma 7.10.1 `migrate diff --script --exit-code` prints this single
 * comment and exits 0 when the database matches the schema. Blank stdout
 * is not that result. Exit 2 (real SQL) and exit 1 (error) still throw
 * from spawnPrisma before this comparison.
 */
const PRISMA_ZERO_DRIFT_LINE = "-- This is an empty migration.";

/**
 * @param {unknown} stdout
 * @returns {boolean}
 */
function isPinnedPrismaZeroDriftScript(stdout) {
  const lines = String(stdout ?? "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.length === 1 && lines[0] === PRISMA_ZERO_DRIFT_LINE;
}

/**
 * @param {string} cwd
 * @param {Record<string, string>} env
 * @param {string} databaseUrl
 */
async function runDefaultDrift(cwd, env, databaseUrl) {
  const bin = join(cwd, "node_modules/prisma/build/index.js");
  const stdout = spawnPrisma({
    command: bin,
    args: [...PRISMA_DRIFT_ARGS],
    cwd,
    env,
  }, databaseUrl);
  return { ok: true, empty: isPinnedPrismaZeroDriftScript(stdout) };
}

/** Ordered phases the production CLI requires before any publication. */
export const INIT_PHASES = Object.freeze(["identity", "reset", "ledger", "drift"]);

const INIT_CONTEXT_ENV = Object.freeze([
  ["eventName", "EVENT_NAME"],
  ["repository", "REPOSITORY"],
  ["workflowRef", "WORKFLOW_REF"],
  ["workflowSha", "WORKFLOW_SHA"],
  ["prNumber", "PR_NUMBER"],
  ["runId", "RUN_ID"],
  ["jobId", "JOB_ID"],
]);

const INIT_OVERRIDE_ENV = Object.freeze([
  "NEON_API",
  "NEON_API_ORIGIN",
  "NEON_API_BASE",
  "NEON_API_URL",
  "NEON_FETCH",
  "REHEARSAL_TEST_MODE",
  "REHEARSAL_SKIP_INIT",
  "SKIP_NEON",
  "PGPASSWORD",
  "REHEARSAL_INIT_CWD",
]);

const CONSENT_ENV = /^PRISMA_.*CONSENT.*/i;

/**
 * The process that reaches `initializeRehearsalChild` must already be
 * key-free. This does not build a sanitized copy of an environment that
 * still holds the key.
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 */
export function assertInitializerProcessEnv(env) {
  assertNoInitializerApiKey(env);
  const record = /** @type {Record<string, string | undefined>} */ (env);
  for (const key of INIT_OVERRIDE_ENV) {
    if (record[key] != null && String(record[key]) !== "") {
      throw new Error("initializer process rejects an API key or override");
    }
  }
  for (const key of Object.keys(record)) {
    if (record[key] == null || String(record[key]) === "") continue;
    if (CONSENT_ENV.test(key) || key === "CHECKPOINT_DISABLE") {
      throw new Error("initializer process rejects an AI consent override");
    }
  }
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @param {string} key
 */
function requireInitializerEnv(env, key) {
  const value = /** @type {Record<string, string | undefined>} */ (env)[key];
  if (typeof value !== "string" || value === "") {
    throw new Error(`${key} is missing`);
  }
  return value;
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 */
export function contextFromProcessEnv(env) {
  /** @type {Record<string, string>} */
  const context = {};
  for (const [field, name] of INIT_CONTEXT_ENV) {
    context[field] = requireInitializerEnv(env, name);
  }
  return context;
}

/**
 * @param {string} path
 * @param {string} label
 */
function readJsonObject(path, label) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error(`${label} is missing`);
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${label} is malformed`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} is malformed`);
  }
  return /** @type {Record<string, unknown>} */ (value);
}

/**
 * @param {unknown} value
 */
function assertReceiptNotSecretShaped(value) {
  const json = JSON.stringify(value);
  if (/postgres(?:ql)?:\/\//i.test(json) || /NEON_API_KEY/i.test(json) || /Bearer\s+\S+/i.test(json)) {
    throw new Error("initializer receipt contains a secret-shaped value");
  }
}

/**
 * @param {unknown} checksumSet
 * @param {number} migrationCount
 */
function assertChecksumSet(checksumSet, migrationCount) {
  if (!Array.isArray(checksumSet) || checksumSet.length !== migrationCount || migrationCount < 1) {
    throw new Error("initializer checksum set does not match the ledger count");
  }
  for (const entry of checksumSet) {
    if (!entry || typeof entry !== "object") {
      throw new Error("initializer checksum set is malformed");
    }
    const row = /** @type {{ name?: unknown, checksum?: unknown }} */ (entry);
    if (typeof row.name !== "string" || row.name === "") {
      throw new Error("initializer checksum set is malformed");
    }
    if (typeof row.checksum !== "string" || !/^[0-9a-f]{64}$/i.test(row.checksum)) {
      throw new Error("initializer checksum set is malformed");
    }
  }
}

/**
 * Production entry. `hooks` exists so tests can observe the call. The
 * shipping process calls this with `process.env` and no hooks, which
 * awaits `initializeRehearsalChild` and does not pass reset, ledger, or
 * drift callbacks.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @param {{
 *   cwd?: string,
 *   initialize?: typeof initializeRehearsalChild,
 * }} [hooks]
 */
export async function runInitializerCli(env, hooks = {}) {
  assertInitializerProcessEnv(env);
  const receiptPath = requireInitializerEnv(env, "INIT_RECEIPT_PATH");
  const cwd = typeof hooks.cwd === "string" ? hooks.cwd : process.cwd();
  const manifest = readJsonObject(requireInitializerEnv(env, "REHEARSAL_MANIFEST_PATH"), "manifest");
  const context = contextFromProcessEnv(env);
  const installMap = resolveOperatorIdentifiers(readJsonObject(join(cwd, "config/install-database-map.json"), "trusted install map"), env);
  const databaseUrl = requireInitializerEnv(env, "DATABASE_URL");
  const initialize = hooks.initialize ?? initializeRehearsalChild;
  let result;
  try {
    result = await initialize({
      cwd,
      databaseUrl,
      manifest,
      context,
      installMap,
      env,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "initializer failed";
    throw new Error(sanitizeInitializerError(message, databaseUrl));
  }
  if (!result || result.ok !== true) {
    throw new Error("initializer did not succeed");
  }
  const steps = Array.isArray(result.steps) ? result.steps : [];
  if (steps.length !== INIT_PHASES.length || steps.some((step, index) => step !== INIT_PHASES[index])) {
    throw new Error("initializer phases are not the trusted order");
  }
  if (result.workflowSha !== context.workflowSha) {
    throw new Error("initializer workflow SHA does not match the process context");
  }
  const migrationCount = Number(result.migrationCount);
  assertChecksumSet(result.checksumSet, migrationCount);
  const receipt = {
    phase: "initialize",
    ok: true,
    workflowSha: result.workflowSha,
    context,
    steps,
    migrationCount,
    checksumSet: result.checksumSet.map((entry) => ({
      name: entry.name,
      checksum: entry.checksum.toLowerCase(),
    })),
    driftEmpty: result.driftEmpty === true,
    capture: false,
    publicationPresent: false,
  };
  if (receipt.driftEmpty !== true) {
    throw new Error("initializer drift is not empty");
  }
  assertReceiptNotSecretShaped(receipt);
  mkdirSync(dirname(receiptPath), { recursive: true });
  writeFileSync(receiptPath, `${JSON.stringify(receipt)}\n`, { encoding: "utf8" });
  console.log(
    `rehearsal-phase=initialize workflowSha=${receipt.workflowSha} migrationCount=${receipt.migrationCount} driftEmpty=true capture=false publicationPresent=false`,
  );
  return receipt;
}

if (isMainModule(import.meta.url)) {
  runInitializerCli(process.env).catch((err) => {
    const message = sanitizeInitializerError(
      err instanceof Error ? err.message : "initializer failed",
      process.env.DATABASE_URL,
    );
    console.error(`::error::${message}`);
    process.exitCode = 1;
  });
}
