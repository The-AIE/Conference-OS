#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Executed-rollback stage for the Neon schema rehearsal (#1417).
 *
 * The rehearsal job already proves a PR's migrations APPLY. This helper
 * proves they can be UNDONE on the same throwaway COW branch:
 *
 *   capture  — snapshot the live schema BEFORE `prisma migrate deploy`
 *              and record the applied set from `_prisma_migrations`
 *   rollback — reverse-diff back to that snapshot, execute, fail if the
 *              post-rollback catalog/SQL dump does not match, if captured
 *              pending is non-empty while nothing executed, if the
 *              observed `_prisma_migrations` delta is non-empty while
 *              nothing executed, or if that delta does not cover captured
 *              pending; evidence names that delta (post-apply − pre-apply)
 *
 * Rollback mechanism: `prisma migrate diff --from-config-datasource
 * --to-schema <captured pre-apply.prisma> --script`, then `prisma db
 * execute`. No per-migration `down.sql`. Historical migrations without a
 * down script are irrelevant because only the live-DB → pre-apply delta
 * is reversed.
 *
 * `_prisma_migrations` is never dropped or rewritten by the generated
 * SQL (those statements are stripped). The branch is deleted by the
 * workflow's existing `if: always()` step regardless of this helper's
 * exit code.
 *
 * Usage:
 *   node scripts/neon-rehearsal-rollback.mjs capture --dir /tmp/rehearsal-rollback
 *   node scripts/neon-rehearsal-rollback.mjs rollback --dir /tmp/rehearsal-rollback
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import {
  redactDatabaseCredentials,
  splitSqlStatements,
} from "./schema-diff-guard.mjs";

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

const DEFAULT_DIR = "/tmp/rehearsal-rollback";

const PRISMA_BIN = path.join(
  repositoryRoot,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "prisma.cmd" : "prisma"
);

export const EVIDENCE_BEGIN = "NEON_REHEARSAL_ROLLBACK_BEGIN";
export const EVIDENCE_END = "NEON_REHEARSAL_ROLLBACK_END";

export const CATALOG_COLUMNS_SQL = `
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  a.attname AS column_name,
  a.attnum AS ordinal_position,
  pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type,
  a.attnotnull AS not_null,
  pg_get_expr(ad.adbin, ad.adrelid) AS column_default
FROM pg_attribute a
JOIN pg_class c ON a.attrelid = c.oid
JOIN pg_namespace n ON c.relnamespace = n.oid
LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
WHERE a.attnum > 0
  AND NOT a.attisdropped
  AND c.relkind IN ('r', 'p')
  AND n.nspname = 'public'
  AND c.relname <> '_prisma_migrations'
ORDER BY n.nspname, c.relname, a.attname
`.trim();

export const CATALOG_INDEXES_SQL = `
SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename <> '_prisma_migrations'
ORDER BY 1, 2
`.trim();

export const CATALOG_ENUMS_SQL = `
SELECT t.typname AS name, e.enumlabel AS label, e.enumsortorder AS sort_order
FROM pg_type t
JOIN pg_enum e ON t.oid = e.enumtypid
JOIN pg_namespace n ON t.typnamespace = n.oid
WHERE n.nspname = 'public'
ORDER BY 1, 3, 2
`.trim();

export const CATALOG_FUNCTIONS_SQL = `
SELECT p.proname AS name, pg_get_functiondef(p.oid) AS def
FROM pg_proc p
JOIN pg_namespace n ON p.pronamespace = n.oid
WHERE n.nspname = 'public'
  AND p.prokind = 'f'
ORDER BY 1, 2
`.trim();

export const CATALOG_CHECKS_SQL = `
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  con.conname AS constraint_name,
  pg_get_constraintdef(con.oid) AS definition
FROM pg_constraint con
JOIN pg_class c ON con.conrelid = c.oid
JOIN pg_namespace n ON c.relnamespace = n.oid
WHERE con.contype = 'c'
  AND n.nspname = 'public'
  AND c.relname <> '_prisma_migrations'
ORDER BY 1, 2, 3
`.trim();

export const CATALOG_TRIGGERS_SQL = `
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  t.tgname AS trigger_name,
  pg_get_triggerdef(t.oid) AS definition
FROM pg_trigger t
JOIN pg_class c ON t.tgrelid = c.oid
JOIN pg_namespace n ON c.relnamespace = n.oid
WHERE NOT t.tgisinternal
  AND n.nspname = 'public'
  AND c.relname <> '_prisma_migrations'
ORDER BY 1, 2, 3
`.trim();

export const CATALOG_VIEWS_SQL = `
SELECT
  n.nspname AS schema_name,
  c.relname AS view_name,
  c.relkind AS kind,
  pg_get_viewdef(c.oid, true) AS definition
FROM pg_class c
JOIN pg_namespace n ON c.relnamespace = n.oid
WHERE c.relkind IN ('v', 'm')
  AND n.nspname = 'public'
ORDER BY 1, 2
`.trim();

export const PRISMA_MIGRATIONS_EXISTS_SQL = `
SELECT 1
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name = '_prisma_migrations'
LIMIT 1
`.trim();

export const APPLIED_MIGRATIONS_SQL = `
SELECT migration_name, finished_at, rolled_back_at, started_at
FROM "_prisma_migrations"
WHERE finished_at IS NOT NULL
  AND rolled_back_at IS NULL
ORDER BY started_at ASC, migration_name ASC
`.trim();

const DEFAULT_MIGRATIONS_DIR = path.join(
  repositoryRoot,
  "prisma",
  "migrations"
);

/**
 * @param {string[]} argv
 * @returns {{ command: string, dir: string, help: boolean }}
 */
export function parseArgs(argv) {
  const out = { command: "", dir: DEFAULT_DIR, help: false };
  const args = [...argv];
  if (args[0] && !args[0].startsWith("-")) {
    out.command = args.shift() ?? "";
  }
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--dir") out.dir = String(args[++i] ?? "");
    else if (a.startsWith("--dir=")) out.dir = a.slice("--dir=".length);
    else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  if (!out.dir) throw new Error("--dir must not be empty");
  return out;
}

/**
 * True when Prisma's reverse-diff is a comment-only / empty script.
 * @param {string} sql
 */
export function isEmptyRollbackScript(sql) {
  const stripped = String(sql ?? "")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^\s*--.*$/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return stripped.length === 0;
}

/**
 * @param {string} sql
 */
export function normalizeSchemaSql(sql) {
  const body = String(sql ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
  return body.length === 0 ? "" : `${body}\n`;
}

/**
 * Line-oriented compare used for evidence. Not a minimal unified diff —
 * it names every mismatched line so a reviewer can quote the failure.
 * @param {string} before
 * @param {string} after
 * @param {{ maxLines?: number }} [opts]
 */
export function diffSchemaSql(before, after, opts = {}) {
  const maxLines = opts.maxLines ?? 80;
  const a = normalizeSchemaSql(before).split("\n");
  const b = normalizeSchemaSql(after).split("\n");
  if (normalizeSchemaSql(before) === normalizeSchemaSql(after)) {
    return { equal: true, changedLines: 0, unified: "" };
  }
  const lines = [];
  const max = Math.max(a.length, b.length);
  let changedLines = 0;
  for (let i = 0; i < max; i++) {
    if (a[i] === b[i]) continue;
    changedLines += 1;
    if (lines.length >= maxLines) continue;
    if (a[i] !== undefined) lines.push(`- ${a[i]}`);
    if (b[i] !== undefined) lines.push(`+ ${b[i]}`);
  }
  return { equal: false, changedLines, unified: lines.join("\n") };
}

/**
 * @param {string} statusOutput
 * @returns {string[]}
 */
export function parsePendingMigrations(statusOutput) {
  const text = String(statusOutput ?? "");
  const match = text.match(
    /Following migrations? have not yet been applied:\s*([\s\S]*?)(?:\n\s*\n|To apply|$)/i
  );
  if (!match) return [];
  return match[1]
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[0-9A-Za-z][0-9A-Za-z_-]*$/.test(line));
}

const MIGRATION_NAME_RE = /^[0-9A-Za-z][0-9A-Za-z_-]*$/;

/**
 * Extract applied migration names from `_prisma_migrations` rows (`pg`
 * returns Date objects for timestamptz columns). Malformed rows fail
 * closed — they are never silently dropped into an empty list.
 * @param {unknown} rows
 * @returns {string[]}
 */
export function appliedNamesFromRows(rows) {
  if (!Array.isArray(rows)) {
    throw new Error(
      "_prisma_migrations applied-set query returned a non-array — fail closed (not treating as empty pending)"
    );
  }
  const names = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") {
      throw new Error(
        "malformed _prisma_migrations row — fail closed (not treating as empty pending)"
      );
    }
    const name = row.migration_name;
    if (typeof name !== "string" || !MIGRATION_NAME_RE.test(name)) {
      throw new Error(
        `malformed _prisma_migrations.migration_name ${JSON.stringify(name)} — fail closed (not treating as empty pending)`
      );
    }
    names.push(name);
  }
  return names;
}

/**
 * Names present in `after` that are not in `before`, preserving `after`
 * order and de-duplicating. Used both for (filesystem − applied) at
 * capture and for (post-apply − pre-apply) at rollback.
 * @param {string[]} before
 * @param {string[]} after
 * @returns {string[]}
 */
export function newlyAppliedMigrationNames(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after)) {
    throw new Error(
      "applied-migration snapshots must be arrays — fail closed (not treating as empty pending)"
    );
  }
  const seen = new Set(before);
  const added = [];
  for (const name of after) {
    if (typeof name !== "string" || !name) {
      throw new Error(
        "applied-migration snapshot contains a non-string name — fail closed (not treating as empty pending)"
      );
    }
    if (seen.has(name)) continue;
    added.push(name);
    seen.add(name);
  }
  return added;
}

/**
 * Directory names under prisma/migrations that contain migration.sql.
 * @param {string} migrationsDir
 * @param {{ readdirSync: Function, readFileSync: Function }} [fsModule]
 * @returns {string[]}
 */
export function listFilesystemMigrationNames(migrationsDir, fsModule = fs) {
  let entries;
  try {
    entries = fsModule.readdirSync(migrationsDir, { withFileTypes: true });
  } catch (error) {
    throw new Error(
      `cannot read migrations directory ${migrationsDir} — fail closed (not treating as empty pending): ${safeErrorText(error)}`
    );
  }
  const names = [];
  for (const entry of entries) {
    const name = typeof entry === "string" ? entry : entry?.name;
    if (!name || name === "migration_lock.toml") continue;
    const isDirectory =
      typeof entry === "string"
        ? true
        : typeof entry?.isDirectory === "function"
          ? entry.isDirectory()
          : false;
    if (!isDirectory) continue;
    if (!MIGRATION_NAME_RE.test(name)) continue;
    try {
      fsModule.readFileSync(path.join(migrationsDir, name, "migration.sql"));
    } catch (error) {
      // ENOENT: this directory is not a Prisma migration (deploy will not
      // apply it). Any other error means the file may exist and be
      // applyable — "unknown" must not look like "not pending".
      const code =
        error && typeof error === "object" && "code" in error
          ? error.code
          : undefined;
      if (code === "ENOENT") continue;
      throw new Error(
        `cannot read ${path.join(migrationsDir, name, "migration.sql")} — fail closed (not treating as empty pending): ${safeErrorText(error)}`
      );
    }
    names.push(String(name));
  }
  names.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return names;
}

/**
 * @param {(sql: string) => Promise<{ rows: unknown[] }>} query
 * @param {string} [databaseUrl]
 * @returns {Promise<string[]>}
 */
export async function readAppliedMigrationNames(query, databaseUrl = "") {
  if (typeof query !== "function") {
    throw new Error(
      "cannot determine applied/pending set without a database query — fail closed (not treating as empty pending)"
    );
  }
  let exists;
  try {
    exists = await query(PRISMA_MIGRATIONS_EXISTS_SQL);
  } catch (error) {
    throw new Error(
      `_prisma_migrations existence probe failed — fail closed (not treating as empty pending): ${safeErrorText(
        error,
        databaseUrl
      )}`
    );
  }
  if (!exists || !Array.isArray(exists.rows)) {
    throw new Error(
      "_prisma_migrations existence probe returned a malformed result — fail closed (not treating as empty pending)"
    );
  }
  if (!exists.rows.length) {
    throw new Error(
      "_prisma_migrations table is missing — cannot determine applied/pending set (fail closed; (none) must mean none, never unknown)"
    );
  }
  let applied;
  try {
    applied = await query(APPLIED_MIGRATIONS_SQL);
  } catch (error) {
    throw new Error(
      `_prisma_migrations applied-set query failed — fail closed (not treating as empty pending): ${safeErrorText(
        error,
        databaseUrl
      )}`
    );
  }
  return appliedNamesFromRows(applied?.rows);
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string[]}
 */
function requireNameArray(value, label) {
  if (!Array.isArray(value)) {
    throw new Error(`${label} is not an array`);
  }
  for (const name of value) {
    if (typeof name !== "string" || !name) {
      throw new Error(
        `${label} contains a non-string migration name — fail closed (not treating as empty pending)`
      );
    }
  }
  return value;
}

/**
 * Strip any generated statement that touches Prisma's history table so a
 * reverse-diff that introspects the live DB cannot drop it.
 * @param {string} sql
 * @returns {{ sql: string, stripped: string[] }}
 */
export function sanitizeRollbackSql(sql) {
  const statements = splitSqlStatements(sql);
  if (statements === null) {
    throw new Error(
      "unparseable rollback SQL (unterminated dollar-quote) — fail closed"
    );
  }
  const kept = [];
  const stripped = [];
  for (const statement of statements) {
    if (/_prisma_migrations/i.test(statement)) {
      stripped.push(statement.trim());
      continue;
    }
    if (statement.trim()) kept.push(statement.trim());
  }
  return {
    sql: kept.length > 0 ? `${kept.join(";\n\n")};\n` : "",
    stripped,
  };
}

/**
 * @param {{
 *   migrations?: string[],
 *   durationMs: number,
 *   result: "PASS" | "FAIL" | "SKIP",
 *   error?: string,
 *   diffSummary?: string,
 * }} input
 */
export function formatEvidence(input) {
  const migrations = input.migrations ?? [];
  const lines = [
    EVIDENCE_BEGIN,
    `NEON_REHEARSAL_ROLLBACK_MIGRATIONS=${migrations.join(",") || "(none)"}`,
    `NEON_REHEARSAL_ROLLBACK_COUNT=${migrations.length}`,
    `NEON_REHEARSAL_ROLLBACK_DURATION_MS=${input.durationMs}`,
    `NEON_REHEARSAL_ROLLBACK_RESULT=${input.result}`,
  ];
  if (input.error) {
    lines.push(`NEON_REHEARSAL_ROLLBACK_ERROR=${input.error}`);
  }
  if (input.diffSummary) {
    lines.push("NEON_REHEARSAL_ROLLBACK_DIFF_BEGIN");
    // Prefix every body line so PR-controlled schema/catalog text cannot
    // forge an evidence key. Anchored greps on ^NEON_REHEARSAL_ROLLBACK_
    // must only match helper-emitted keys, never a crafted diff line.
    for (const line of String(input.diffSummary)
      .replace(/\r\n/g, "\n")
      .split("\n")) {
      lines.push(`  ${line}`);
    }
    lines.push("NEON_REHEARSAL_ROLLBACK_DIFF_END");
  }
  lines.push(EVIDENCE_END);
  return `${lines.join("\n")}\n`;
}

/**
 * @param {unknown} value
 * @param {string} [databaseUrl]
 */
export function safeErrorText(value, databaseUrl = "") {
  let text = String(value ?? "");
  if (databaseUrl) {
    text = redactDatabaseCredentials(text, databaseUrl);
  }
  text = text.replace(
    /(?:postgres(?:ql)?|neon):\/\/[^\s"'\\]+/gi,
    "[redacted-connection-string]"
  );
  text = text.replace(
    /(?:password|pwd)=([^\s&]+)/gi,
    "password=[redacted]"
  );
  return text;
}

/**
 * @param {string} databaseUrl
 * @returns {false | { rejectUnauthorized: boolean }}
 */
export function sslForUrl(databaseUrl) {
  try {
    const parsed = new URL(databaseUrl);
    const host = parsed.hostname;
    if (host === "localhost" || host === "127.0.0.1") return false;
    const sslMode = parsed.searchParams.get("sslmode");
    if (sslMode === "disable") return false;
    return { rejectUnauthorized: false };
  } catch {
    return false;
  }
}

/**
 * @param {string} text
 */
export function assertPrismaSchema(text) {
  if (!/^\s*(generator|datasource|model|enum)\b/m.test(String(text ?? ""))) {
    throw new Error(
      "prisma db pull --print did not emit a Prisma schema (stdout was empty or not a datamodel)"
    );
  }
}

/**
 * Supplemental pg catalog used because Prisma `migrate diff` does not
 * represent CHECK constraints, triggers, or views. Still not a full-schema
 * fingerprint: RLS policies, extensions, grants, comments, and non-public
 * objects are out of scope.
 *
 * @param {{ query: (sql: string) => Promise<{ rows: unknown[] }> }} client
 */
export async function captureCatalog(client) {
  // Sequential on purpose: a single `pg` Client cannot pipeline queries
  // (pg@9 removes the deprecated overlapping-query path).
  const columns = await client.query(CATALOG_COLUMNS_SQL);
  const indexes = await client.query(CATALOG_INDEXES_SQL);
  const enums = await client.query(CATALOG_ENUMS_SQL);
  const functions = await client.query(CATALOG_FUNCTIONS_SQL);
  const checks = await client.query(CATALOG_CHECKS_SQL);
  const triggers = await client.query(CATALOG_TRIGGERS_SQL);
  const views = await client.query(CATALOG_VIEWS_SQL);
  return {
    columns: columns.rows,
    indexes: indexes.rows,
    enums: enums.rows,
    functions: functions.rows,
    checks: checks.rows,
    triggers: triggers.rows,
    views: views.rows,
  };
}

/**
 * @param {unknown} before
 * @param {unknown} after
 */
export function diffCatalogs(before, after) {
  const left = stableStringify(before);
  const right = stableStringify(after);
  if (left === right) return { equal: true, unified: "" };
  const leftLines = left.split("\n");
  const rightLines = right.split("\n");
  const lines = [];
  const max = Math.max(leftLines.length, rightLines.length);
  for (let i = 0; i < max && lines.length < 80; i++) {
    if (leftLines[i] === rightLines[i]) continue;
    if (leftLines[i] !== undefined) lines.push(`- ${leftLines[i]}`);
    if (rightLines[i] !== undefined) lines.push(`+ ${rightLines[i]}`);
  }
  return { equal: false, unified: lines.join("\n") };
}

/**
 * @param {unknown} value
 */
export function stableStringify(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * @typedef {{ stdout: string, stderr: string, status: number }} PrismaRunResult
 * @typedef {(args: string[], opts?: { allowFailure?: boolean }) => PrismaRunResult} PrismaRunner
 */

/**
 * @param {{
 *   prismaBin?: string,
 *   cwd?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   spawnImpl?: typeof spawnSync,
 * }} [opts]
 * @returns {PrismaRunner}
 */
export function createPrismaRunner(opts = {}) {
  const prismaBin = opts.prismaBin ?? PRISMA_BIN;
  const cwd = opts.cwd ?? repositoryRoot;
  const env = opts.env ?? process.env;
  const spawnImpl = opts.spawnImpl ?? spawnSync;
  return function runPrisma(args, { allowFailure = false } = {}) {
    const result = spawnImpl(prismaBin, args, {
      cwd,
      encoding: "utf8",
      env,
      maxBuffer: 20 * 1024 * 1024,
    });
    const stdout = String(result.stdout ?? "");
    const stderr = String(result.stderr ?? "");
    if (result.status !== 0 && !allowFailure) {
      throw new Error(
        safeErrorText(
          `prisma ${args.join(" ")} failed (exit ${result.status}): ${stderr || stdout}`,
          env.DATABASE_URL ?? ""
        )
      );
    }
    return { stdout, stderr, status: result.status ?? 1 };
  };
}

/**
 * @param {string} databaseUrl
 * @param {{ ClientImpl?: typeof pg.Client }} [opts]
 */
export function createPgClient(databaseUrl, opts = {}) {
  const ClientImpl = opts.ClientImpl ?? pg.Client;
  return new ClientImpl({
    connectionString: databaseUrl,
    ssl: sslForUrl(databaseUrl),
  });
}

function requireDatabaseUrl(env) {
  const databaseUrl = env.DATABASE_URL ?? "";
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is required (the rehearsal job sets this from the Neon COW branch; the value is never logged)"
    );
  }
  return databaseUrl;
}

function writeJson(fsModule, filePath, value) {
  fsModule.writeFileSync(filePath, stableStringify(value), "utf8");
}

function readJson(fsModule, filePath) {
  return JSON.parse(fsModule.readFileSync(filePath, "utf8"));
}

function ensureDir(fsModule, dir) {
  fsModule.mkdirSync(dir, { recursive: true });
}

/**
 * @param {{
 *   dir: string,
 *   runPrisma?: PrismaRunner,
 *   query?: (sql: string) => Promise<{ rows: unknown[] }>,
 *   fsModule?: typeof fs,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   log?: (msg: string) => void,
 *   migrationsDir?: string,
 * }} input
 */
export async function runCapture(input) {
  const env = input.env ?? process.env;
  requireDatabaseUrl(env);
  const fsModule = input.fsModule ?? fs;
  const log = input.log ?? console.log;
  const runPrisma = input.runPrisma ?? createPrismaRunner({ env });
  const dir = input.dir;
  ensureDir(fsModule, dir);

  log("NEON_REHEARSAL_ROLLBACK_CAPTURE_BEGIN");

  const pull = runPrisma(["db", "pull", "--print"]);
  assertPrismaSchema(pull.stdout);
  fsModule.writeFileSync(
    path.join(dir, "pre-apply.prisma"),
    pull.stdout,
    "utf8"
  );

  const dump = runPrisma([
    "migrate",
    "diff",
    "--from-empty",
    "--to-config-datasource",
    "--script",
  ]);
  fsModule.writeFileSync(
    path.join(dir, "pre-apply-schema.sql"),
    normalizeSchemaSql(dump.stdout),
    "utf8"
  );

  // Applied/pending comes from `_prisma_migrations` + the filesystem,
  // never from `prisma migrate status`. CLI scrape + allowFailure used
  // to emit CAPTURE_PENDING=(none) for a 24-migration round trip (#1434).
  const applied = await readAppliedMigrationNames(
    input.query,
    env.DATABASE_URL ?? ""
  );
  const filesystem = listFilesystemMigrationNames(
    input.migrationsDir ?? DEFAULT_MIGRATIONS_DIR,
    fsModule
  );
  const pending = newlyAppliedMigrationNames(applied, filesystem);
  writeJson(fsModule, path.join(dir, "applied-migrations.json"), applied);
  writeJson(fsModule, path.join(dir, "pending-migrations.json"), pending);

  const catalog = await captureCatalog({ query: input.query });
  writeJson(fsModule, path.join(dir, "pre-apply-catalog.json"), catalog);

  log(`NEON_REHEARSAL_ROLLBACK_CAPTURE_APPLIED=${applied.length}`);
  log(`NEON_REHEARSAL_ROLLBACK_CAPTURE_PENDING=${pending.join(",") || "(none)"}`);
  log("NEON_REHEARSAL_ROLLBACK_CAPTURE_END");
  return { dir, pending, applied };
}

/**
 * @param {{
 *   dir: string,
 *   runPrisma?: PrismaRunner,
 *   query?: (sql: string) => Promise<{ rows: unknown[] }>,
 *   fsModule?: typeof fs,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   log?: (msg: string) => void,
 *   now?: () => number,
 *   stepSummaryPath?: string,
 * }} input
 */
export async function runRollback(input) {
  const env = input.env ?? process.env;
  requireDatabaseUrl(env);
  const fsModule = input.fsModule ?? fs;
  const log = input.log ?? console.log;
  const runPrisma = input.runPrisma ?? createPrismaRunner({ env });
  const now = input.now ?? Date.now;
  const dir = input.dir;
  const started = now();

  const preApplyPrisma = path.join(dir, "pre-apply.prisma");
  const preApplySqlPath = path.join(dir, "pre-apply-schema.sql");
  const appliedPath = path.join(dir, "applied-migrations.json");
  if (!fsModule.existsSync(preApplyPrisma) || !fsModule.existsSync(preApplySqlPath)) {
    throw new Error(
      `capture artifacts missing under ${dir} — the capture step must run before apply`
    );
  }
  if (!fsModule.existsSync(appliedPath)) {
    throw new Error(
      `applied-migrations.json missing under ${dir} — capture must snapshot _prisma_migrations before apply (fail closed; (none) must mean none, never unknown)`
    );
  }
  const captureApplied = requireNameArray(
    readJson(fsModule, appliedPath),
    "applied-migrations.json"
  );

  const pendingPath = path.join(dir, "pending-migrations.json");
  if (!fsModule.existsSync(pendingPath)) {
    throw new Error(
      `pending-migrations.json missing under ${dir} — capture must snapshot the pending set before apply (fail closed; (none) must mean none, never unknown)`
    );
  }
  let capturedPendingRaw;
  try {
    capturedPendingRaw = readJson(fsModule, pendingPath);
  } catch (error) {
    throw new Error(
      `pending-migrations.json is malformed under ${dir} — fail closed (not treating as empty pending): ${safeErrorText(error)}`
    );
  }
  const capturedPending = requireNameArray(
    capturedPendingRaw,
    "pending-migrations.json"
  );

  // Post-apply set: rollback SQL strips `_prisma_migrations` statements, so
  // the table still holds every migration `migrate deploy` recorded.
  const liveApplied = await readAppliedMigrationNames(
    input.query,
    env.DATABASE_URL ?? ""
  );
  const migrations = newlyAppliedMigrationNames(captureApplied, liveApplied);

  const generated = runPrisma([
    "migrate",
    "diff",
    "--from-config-datasource",
    "--to-schema",
    preApplyPrisma,
    "--script",
  ]);
  const sanitized = sanitizeRollbackSql(generated.stdout);
  fsModule.writeFileSync(path.join(dir, "rollback.sql"), sanitized.sql, "utf8");
  if (sanitized.stripped.length > 0) {
    writeJson(
      fsModule,
      path.join(dir, "rollback-stripped.json"),
      sanitized.stripped
    );
    log(
      `NEON_REHEARSAL_ROLLBACK_STRIPPED=${sanitized.stripped.length} statement(s) referencing _prisma_migrations`
    );
  }

  const executed = !isEmptyRollbackScript(sanitized.sql);
  if (executed) {
    runPrisma(["db", "execute", "--file", path.join(dir, "rollback.sql")]);
  } else {
    log("NEON_REHEARSAL_ROLLBACK_SQL_EMPTY — nothing to execute");
  }

  const postDump = runPrisma([
    "migrate",
    "diff",
    "--from-empty",
    "--to-config-datasource",
    "--script",
  ]);
  fsModule.writeFileSync(
    path.join(dir, "post-rollback-schema.sql"),
    normalizeSchemaSql(postDump.stdout),
    "utf8"
  );

  const preSql = fsModule.readFileSync(preApplySqlPath, "utf8");
  const sqlDiff = diffSchemaSql(preSql, postDump.stdout);

  let catalogDiff = { equal: true, unified: "" };
  const preCatalogPath = path.join(dir, "pre-apply-catalog.json");
  if (input.query) {
    if (!fsModule.existsSync(preCatalogPath)) {
      throw new Error(
        `pre-apply-catalog.json missing under ${dir} — catalog comparison cannot run without a capture-time baseline`
      );
    }
    const postCatalog = await captureCatalog({ query: input.query });
    writeJson(fsModule, path.join(dir, "post-rollback-catalog.json"), postCatalog);
    catalogDiff = diffCatalogs(readJson(fsModule, preCatalogPath), postCatalog);
  }

  const durationMs = now() - started;
  const mismatches = [];
  if (!sqlDiff.equal) mismatches.push("prisma-sql-dump");
  if (!catalogDiff.equal) mismatches.push("pg-catalog");

  // PASS is reserved for a rollback that was actually executed and then
  // verified. An empty reverse-diff with a matching dump is SKIP, never
  // PASS — grepping RESULT=PASS must not match a run that undid nothing.
  // COUNT=0 is also forbidden on an executed rollback: that was the
  // production evidence lie (#1434) where a 24-migration round trip
  // certified as MIGRATIONS=(none) COUNT=0 RESULT=PASS.
  // SKIP is only a verified no-op when capture recorded an empty pending
  // set AND the observed `_prisma_migrations` delta is empty. A non-empty
  // captured pending list with nothing executed is the #1434 hole
  // relabeled SKIP (#1436) and is FAIL. A non-empty delta with nothing
  // executed is the same hole when capture under-reported (#1438) and is
  // FAIL. The observed delta must also cover every captured pending name.
  const uncoveredPending = capturedPending.filter(
    (name) => !migrations.includes(name)
  );
  let result;
  let error;
  if (mismatches.length > 0) {
    result = "FAIL";
    error = `post-rollback schema does not match pre-apply (${mismatches.join(", ")})`;
  } else if (executed && migrations.length === 0) {
    result = "FAIL";
    error =
      "executed rollback SQL but the _prisma_migrations delta is empty — COUNT=0 cannot coexist with an executed rollback ((none) must mean none, never unknown)";
  } else if (!executed && capturedPending.length > 0) {
    result = "FAIL";
    error =
      `captured pending set is non-empty (${capturedPending.length}) but rollback SQL was not executed — RESULT=SKIP is not a verified undo when pending migrations were recorded`;
  } else if (uncoveredPending.length > 0) {
    result = "FAIL";
    error =
      `observed _prisma_migrations delta does not cover the captured pending set (missing ${uncoveredPending.join(",")})`;
  } else if (!executed && migrations.length > 0) {
    result = "FAIL";
    error =
      `observed _prisma_migrations delta is non-empty (${migrations.length}) but rollback SQL was not executed — RESULT=SKIP is not a verified undo when the _prisma_migrations delta is non-empty`;
  } else if (!executed) {
    result = "SKIP";
  } else {
    result = "PASS";
  }
  const diffParts = [];
  if (!sqlDiff.equal) {
    diffParts.push("prisma-sql-dump:");
    diffParts.push(sqlDiff.unified);
  }
  if (!catalogDiff.equal) {
    diffParts.push("pg-catalog:");
    diffParts.push(catalogDiff.unified);
  }

  const evidence = formatEvidence({
    migrations,
    durationMs,
    result,
    error,
    diffSummary: diffParts.join("\n") || undefined,
  });
  fsModule.writeFileSync(path.join(dir, "evidence.txt"), evidence, "utf8");
  log(evidence.trimEnd());

  const summaryPath = input.stepSummaryPath ?? env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    fsModule.appendFileSync(
      summaryPath,
      `\n## Neon rehearsal rollback (#1417)\n\n\`\`\`\n${evidence}\`\`\`\n`,
      "utf8"
    );
  }

  if (result === "FAIL") {
    const err = new Error(error ?? "rollback verification failed");
    err.evidence = evidence;
    throw err;
  }
  return { result, durationMs, migrations, evidence };
}

function usage() {
  return `Usage:
  node scripts/neon-rehearsal-rollback.mjs capture --dir /tmp/rehearsal-rollback
  node scripts/neon-rehearsal-rollback.mjs rollback --dir /tmp/rehearsal-rollback

capture must run on the Neon COW branch BEFORE prisma migrate deploy.
rollback must run AFTER unit tests and BEFORE the always() branch delete.
`;
}

/**
 * @param {string[]} argv
 * @param {{
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   fsModule?: typeof fs,
 *   runPrisma?: PrismaRunner,
 *   connect?: (url: string) => Promise<{ query: Function, end: () => Promise<void> }>,
 *   log?: (msg: string) => void,
 * }} [deps]
 */
export async function main(argv, deps = {}) {
  const opts = parseArgs(argv);
  if (opts.help) {
    (deps.log ?? console.log)(usage());
    return 0;
  }
  if (!opts.command) {
    (deps.log ?? console.log)(usage());
    return 1;
  }
  if (opts.command !== "capture" && opts.command !== "rollback") {
    throw new Error(`Unknown command: ${opts.command}`);
  }

  const env = deps.env ?? process.env;
  const databaseUrl = requireDatabaseUrl(env);
  let query;
  let end = async () => {};
  if (deps.connect) {
    const client = await deps.connect(databaseUrl);
    query = (sql) => client.query(sql);
    end = () => client.end();
  } else {
    const client = createPgClient(databaseUrl);
    await client.connect();
    query = (sql) => client.query(sql);
    end = () => client.end();
  }

  try {
    if (opts.command === "capture") {
      await runCapture({
        dir: opts.dir,
        runPrisma: deps.runPrisma,
        query,
        fsModule: deps.fsModule,
        env,
        log: deps.log,
      });
      return 0;
    }
    await runRollback({
      dir: opts.dir,
      runPrisma: deps.runPrisma,
      query,
      fsModule: deps.fsModule,
      env,
      log: deps.log,
    });
    return 0;
  } finally {
    await end();
  }
}

const invokedDirectly =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exit(code);
    },
    (error) => {
      console.error(safeErrorText(error?.stack || error, process.env.DATABASE_URL ?? ""));
      process.exit(1);
    }
  );
}
