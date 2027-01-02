#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Executed-rollback stage for the Neon schema rehearsal (#1417).
 *
 * Trusted apply proves a PR's migrations APPLY (PR SQL as data, trusted
 * prisma CLI). This helper snapshots, positively attests the post-apply
 * schema AND the migration LEDGER, and proves the delta can be UNDONE
 * on the same throwaway COW branch:
 *
 *   capture                 — snapshot the live schema (pre-apply in
 *                             `provision`, post-apply in `apply` after
 *                             trusted migrate deploy) and record the
 *                             applied set from `_prisma_migrations`.
 *                             Empty/zero-length/structurally empty
 *                             captures fail closed.
 *   assert-capture-nonempty — re-check a trusted capture directory's
 *                             CONTENTS (not just existence). An empty
 *                             capture must not compare-equal-and-pass.
 *   attest-pending-ledger   — BEFORE deploy: pending PR migration set
 *                             from a trusted git-object diff
 *                             (`git diff --raw -z --no-renames --abbrev=40
 *                             HEAD..refs/pr-merge -- prisma/migrations
 *                             prisma/schema.prisma`),
 *                             not filesystem-minus-live. Each --raw -z
 *                             record supplies dst-mode + dst blob OID;
 *                             accepted migration.sql / migration_lock.toml
 *                             must be regular blobs (100644). ADDED dirs
 *                             are pending and must apply; MODIFIED files
 *                             under an already-recorded migration and
 *                             DELETED applied migration dirs fail
 *                             closed. RENAMED is delete+add. Fail
 *                             closed when schema.prisma changed and
 *                             that set is empty. The only legitimate
 *                             no-op is no prisma/migrations change AND
 *                             no prisma/schema.prisma change.
 *   assert-overlay-blob-oids — AFTER overlay + attest, BEFORE deploy:
 *                             the file present at each attested path
 *                             must hash to the recorded PR blob OID
 *                             (fail closed on symlink/mismatch).
 *   assert-ledger-applied   — AFTER deploy (and again in verify): every
 *                             pending name is recorded applied
 *                             (`finished_at` non-null, `rolled_back_at`
 *                             null, `applied_steps_count` > 0 as
 *                             available) and the live delta equals the
 *                             attested set exactly.
 *   assert-live-matches     — recapture the live dump/catalog and FAIL
 *                             CLOSED unless it equals a trusted capture
 *                             directory (the post-apply artifact). A
 *                             no-op or tampered apply cannot match that
 *                             capture. Empty captures fail closed.
 *   rollback                — reverse-diff back to the pre-apply snapshot,
 *                             execute, fail if the post-rollback catalog/SQL
 *                             dump does not match, if captured pending is
 *                             non-empty while nothing executed, if the
 *                             observed `_prisma_migrations` delta is
 *                             non-empty while nothing executed, or if that
 *                             delta does not cover captured pending;
 *                             evidence names that delta (post-apply − pre-apply)
 *   restore-ledger          — AFTER rollback: lock `_prisma_migrations`,
 *                             verify the full baseline row fingerprints
 *                             plus attested SQL checksums, DELETE only
 *                             the verified new row identities, and
 *                             require the restored ledger equals the
 *                             pre-apply snapshot. Reverse-diff SQL
 *                             strips ledger statements, so schema undo
 *                             alone cannot restore the ledger.
 *
 * Rollback mechanism: `prisma migrate diff --from-config-datasource
 * --to-schema <captured pre-apply.prisma> --script`, then `prisma db
 * execute`. No per-migration `down.sql`. Historical migrations without a
 * down script are irrelevant because only the live-DB → pre-apply delta
 * is reversed.
 *
 * `_prisma_migrations` is never dropped or rewritten by the generated
 * SQL (those statements are stripped). `restore-ledger` is the explicit
 * ledger undo. The branch is deleted by the callee's `cleanup` job
 * (`needs: [provision, apply, rehearse, verify]` + `if: always()` plus
 * same-repo conditions) regardless of this helper's exit code. Pre-apply
 * capture runs in `provision`; pending-ledger attestation and post-apply
 * capture run in `apply`; `assert-live-matches` + ledger re-assert then
 * `rollback` then `restore-ledger` run in `verify`.
 *
 * Usage:
 *   node scripts/neon-rehearsal-rollback.mjs capture --dir /tmp/rehearsal-rollback
 *   node scripts/neon-rehearsal-rollback.mjs assert-capture-nonempty --dir /tmp/rehearsal-rollback
 *   node scripts/neon-rehearsal-rollback.mjs attest-pending-ledger --dir /tmp/rehearsal-ledger
 *   node scripts/neon-rehearsal-rollback.mjs assert-overlay-blob-oids --dir /tmp/rehearsal-ledger
 *   node scripts/neon-rehearsal-rollback.mjs assert-ledger-applied --dir /tmp/rehearsal-ledger
 *   node scripts/neon-rehearsal-rollback.mjs assert-live-matches --dir /tmp/rehearsal-post-apply
 *   node scripts/neon-rehearsal-rollback.mjs rollback --dir /tmp/rehearsal-rollback
 *   node scripts/neon-rehearsal-rollback.mjs restore-ledger --dir /tmp/rehearsal-ledger
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pgConfigForDatabaseUrl, prismaDatabaseUrl, safeDatabaseConnectionError } from "./lib/maintenance-database-policy.mjs";
import { isMainModule } from "./lib/is-main.mjs";
import {
  redactDatabaseCredentials,
  splitSqlStatements,
} from "./schema-diff-guard.mjs";

/**
 * In scripts/, load only this checkout's installed pg. A runner-temp copy loads
 * only the current rehearsal workspace's node_modules/pg, never an ancestor.
 * Absolute package loading prevents Node's upward dependency search.
 */
function loadPg() {
  const directory = path.dirname(fileURLToPath(import.meta.url));
  const root = path.basename(directory) === "scripts" ? path.dirname(directory) : process.cwd();
  try {
    return createRequire(path.join(root, "package.json"))(path.join(root, "node_modules/pg"));
  } catch {
    throw new Error("Unable to load the workspace database driver (fail closed).");
  }
}

const pg = loadPg();
// PR tree as input: cwd is the rehearsal workspace after PR checkout.
const repositoryRoot = process.cwd();

const DEFAULT_DIR = "/tmp/rehearsal-rollback";

const PRISMA_BIN = path.join(
  repositoryRoot,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "prisma.cmd" : "prisma"
);

export const EVIDENCE_BEGIN = "NEON_REHEARSAL_ROLLBACK_BEGIN";
export const EVIDENCE_END = "NEON_REHEARSAL_ROLLBACK_END";

export const LIVE_MATCH_BEGIN = "NEON_REHEARSAL_LIVE_MATCH_BEGIN";
export const LIVE_MATCH_END = "NEON_REHEARSAL_LIVE_MATCH_END";

export const KNOWN_COMMANDS = Object.freeze([
  "capture",
  "assert-capture-nonempty",
  "attest-pending-ledger",
  "assert-overlay-blob-oids",
  "assert-no-conversion-attrs",
  "assert-ledger-applied",
  "assert-live-matches",
  "rollback",
  "restore-ledger",
]);

export const LEDGER_PENDING_FILE = "pending-pr-migrations.json";
export const LEDGER_BASELINE_APPLIED_FILE = "applied-baseline.json";
export const LEDGER_SCHEMA_CHANGED_FILE = "schema-changed.json";
export const LEDGER_BASELINE_SCHEMA_FILE = "baseline-schema.prisma";
export const LEDGER_PR_SCHEMA_FILE = "pr-schema.prisma";
export const LEDGER_TRUSTED_DIFF_FILE = "trusted-diff.raw";
export const LEDGER_BLOB_OIDS_FILE = "trusted-blob-oids.json";
export const LEDGER_BASELINE_SNAPSHOT_FILE = "ledger-baseline-snapshot.json";
export const LEDGER_PENDING_CHECKSUMS_FILE = "pending-sql-checksums.json";
export const SCHEMA_PRISMA_PATH = "prisma/schema.prisma";
export const MIGRATIONS_PREFIX = "prisma/migrations/";
export const MIGRATION_LOCK_PATH = "prisma/migrations/migration_lock.toml";
/**
 * Prisma's canonical in-tree migration file. Directory name is capture
 * group 1 — never derived by splitting an arbitrary path. Anything else
 * under prisma/migrations/ fails closed (see migrationPathKind).
 */
export const MIGRATION_FILE_RE =
  /^prisma\/migrations\/([0-9]{14}_[A-Za-z0-9_]+)\/migration\.sql$/;

/** Git object modes observed in `git diff --raw`. */
export const GIT_MODE_REGULAR_BLOB = "100644";
export const GIT_MODE_EXECUTABLE = "100755";
export const GIT_MODE_SYMLINK = "120000";
export const GIT_MODE_GITLINK = "160000";
export const GIT_MODE_TREE = "040000";
export const GIT_MODE_DELETED = "000000";
export const GIT_ZERO_OID = "0000000000000000000000000000000000000000";
export const GIT_OID_RE = /^[0-9a-f]{40}$/;
export const GIT_MODE_RE = /^[0-7]{6}$/;
/**
 * `git diff --raw -z --no-renames --abbrev=40` meta field:
 * `:<src-mode> <dst-mode> <src-sha> <dst-sha> <status>`
 * Modes are 6 octal digits; OIDs are full 40-hex (`--abbrev=40`;
 * `--full-index` does not expand `--raw` SHAs).
 * Score suffixes (`R100`) are only legal on rename/copy, which fail closed.
 */
export const GIT_RAW_META_RE =
  /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([A-Z])([0-9]*)$/;

export const CATALOG_REQUIRED_KEYS = Object.freeze([
  "columns",
  "indexes",
  "enums",
  "functions",
  "checks",
  "triggers",
  "views",
]);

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
SELECT migration_name, finished_at, rolled_back_at, started_at, applied_steps_count
FROM "_prisma_migrations"
WHERE finished_at IS NOT NULL
  AND rolled_back_at IS NULL
ORDER BY started_at ASC, migration_name ASC
`.trim();

export const LEDGER_ROWS_SQL = `
SELECT migration_name, finished_at, rolled_back_at, started_at, applied_steps_count
FROM "_prisma_migrations"
ORDER BY started_at ASC, migration_name ASC
`.trim();

/**
 * Full `_prisma_migrations` projection for identity + fingerprint capture.
 * Timestamps are selected as text so microseconds survive the JS Date
 * conversion. `logs` is read only to hash; callers must never persist it.
 */
export const FULL_LEDGER_SQL = `
SELECT id, migration_name, checksum,
       started_at::text AS started_at,
       finished_at::text AS finished_at,
       rolled_back_at::text AS rolled_back_at,
       applied_steps_count, logs
FROM public."_prisma_migrations"
ORDER BY id COLLATE "C"
`.trim();

export const LEDGER_LOCK_SQL =
  'LOCK TABLE public."_prisma_migrations" IN SHARE ROW EXCLUSIVE MODE';

const LEDGER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

const DEFAULT_MIGRATIONS_DIR = path.join(
  repositoryRoot,
  "prisma",
  "migrations"
);

/**
 * @param {string[]} argv
 * @returns {{ command: string, dir: string, postApplyDir: string, help: boolean }}
 */
export function parseArgs(argv) {
  const out = { command: "", dir: DEFAULT_DIR, postApplyDir: "", help: false };
  const args = [...argv];
  if (args[0] && !args[0].startsWith("-")) {
    out.command = args.shift() ?? "";
  }
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--dir") out.dir = String(args[++i] ?? "");
    else if (a.startsWith("--dir=")) out.dir = a.slice("--dir=".length);
    else if (a === "--post-apply-dir")
      out.postApplyDir = String(args[++i] ?? "");
    else if (a.startsWith("--post-apply-dir="))
      out.postApplyDir = a.slice("--post-apply-dir=".length);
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
 * @param {unknown} text
 * @returns {string}
 */
export function normalizeSchemaPrismaText(text) {
  return String(text ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .trim();
}

/**
 * True when the PR merge-ref schema.prisma differs from the trusted
 * baseline schema.prisma. Comment/whitespace-only edits still count —
 * a schema.prisma change with no migration is the false-green this
 * gate exists to close.
 * @param {unknown} baseline
 * @param {unknown} pr
 * @returns {boolean}
 */
export function schemaPrismaChanged(baseline, pr) {
  return normalizeSchemaPrismaText(baseline) !== normalizeSchemaPrismaText(pr);
}

/**
 * Fail closed when schema.prisma changed and the pending PR migration
 * set is empty. A PR that changes neither schema nor migrations is a
 * legitimate no-op (empty pending, schema unchanged).
 * @param {{ schemaChanged: boolean, pending: unknown }} input
 */
export function assertSchemaChangingHasPending(input) {
  const pending = input?.pending;
  if (!Array.isArray(pending)) {
    throw new Error(
      "pending PR migration set is not an array — fail closed (not treating as empty pending)"
    );
  }
  if (input.schemaChanged && pending.length === 0) {
    throw new Error(
      "schema.prisma changed but the pending PR migration set is empty — a schema-changing PR must ship a migration"
    );
  }
}

/**
 * Parse `git diff --raw -z --no-renames --abbrev=40 <base>..refs/pr-merge --
 * prisma/migrations prisma/schema.prisma`. `-z` NUL-delimits records and
 * disables pathname quoting; each record is
 * `:<src-mode> <dst-mode> <src-sha> <dst-sha> <status>\0<path>\0`.
 * Rename/copy (`R`/`C`) fail closed — `--no-renames` must not emit them, and a
 * two-path record parsed as one path would desynchronize the stream.
 * Malformed or short records fail closed — they are never silently an empty
 * pending set. Abbreviated OIDs (missing `--abbrev=40`) fail closed.
 *
 * @param {unknown} output
 * @returns {Array<{
 *   status: string,
 *   path: string,
 *   srcMode: string,
 *   dstMode: string,
 *   srcOid: string,
 *   dstOid: string,
 * }>}
 */
export function parseGitRawDiff(output) {
  const text = String(output ?? "");
  const tokens = text.split("\0");
  const entries = [];
  let index = 0;
  while (index < tokens.length) {
    const meta = tokens[index];
    if (!meta) {
      index += 1;
      continue;
    }
    if (!meta.startsWith(":")) {
      throw new Error(
        `malformed git raw-diff record ${JSON.stringify(meta)} — fail closed (not treating as empty pending)`
      );
    }
    const match = GIT_RAW_META_RE.exec(meta);
    if (!match) {
      throw new Error(
        `malformed git raw-diff record ${JSON.stringify(meta)} — fail closed (not treating as empty pending)`
      );
    }
    const srcMode = match[1];
    const dstMode = match[2];
    const srcOid = match[3];
    const dstOid = match[4];
    const status = match[5];
    const score = match[6];
    if (status === "R" || status === "C") {
      throw new Error(
        `rename/copy git raw-diff ${JSON.stringify(meta)} — fail closed (--no-renames required; not treating as empty pending)`
      );
    }
    if (score) {
      throw new Error(
        `malformed git raw-diff record ${JSON.stringify(meta)} — fail closed (not treating as empty pending)`
      );
    }
    if (!/^[AMDT]$/.test(status)) {
      throw new Error(
        `unknown git raw-diff status ${JSON.stringify(status)} — fail closed (not treating as empty pending)`
      );
    }
    const file = tokens[index + 1];
    if (file == null || file === "") {
      throw new Error(
        `short git raw-diff record ${JSON.stringify(meta)} — fail closed (not treating as empty pending)`
      );
    }
    entries.push({
      status,
      path: normalizeRepoPath(file),
      srcMode,
      dstMode,
      srcOid,
      dstOid,
    });
    index += 2;
  }
  return entries;
}

/**
 * @param {unknown} mode
 * @returns {string}
 */
export function describeGitMode(mode) {
  const value = String(mode ?? "");
  if (value === GIT_MODE_REGULAR_BLOB) return "regular blob";
  if (value === GIT_MODE_EXECUTABLE) return "executable";
  if (value === GIT_MODE_SYMLINK) return "symlink";
  if (value === GIT_MODE_GITLINK) return "gitlink";
  if (value === GIT_MODE_TREE) return "tree";
  if (value === GIT_MODE_DELETED) return "deleted";
  return `mode ${value}`;
}

/**
 * Allowlisted migration.sql / migration_lock.toml must be regular blobs
 * (100644) after add/modify. Deleted entries use dst-mode 000000.
 * Symlink (120000), gitlink (160000), tree (040000), executable (100755),
 * and anything else fail closed.
 *
 * @param {unknown} dstMode
 * @param {string} status
 * @param {string} file
 */
export function assertRegularBlobMode(dstMode, status, file) {
  const mode = String(dstMode ?? "");
  if (!GIT_MODE_RE.test(mode)) {
    throw new Error(
      `${JSON.stringify(file)} dst-mode ${JSON.stringify(dstMode)} is not a git mode — fail closed`
    );
  }
  if (status === "D") {
    if (mode !== GIT_MODE_DELETED) {
      throw new Error(
        `deleted ${JSON.stringify(file)} dst-mode ${JSON.stringify(mode)} is not ${GIT_MODE_DELETED} — fail closed`
      );
    }
    return;
  }
  if (mode !== GIT_MODE_REGULAR_BLOB) {
    throw new Error(
      `${JSON.stringify(file)} is not a regular blob (dst-mode ${JSON.stringify(mode)} = ${describeGitMode(mode)}) — fail closed`
    );
  }
}

/**
 * Git `-z` emits POSIX path bytes verbatim. On Linux `\` is a literal
 * filename character, never a separator — do not rewrite it to `/`.
 * Stripping a leading `./` is not separator translation; git does not
 * emit it, but if it did the allowlist/fail-closed checks still apply.
 *
 * @param {unknown} file
 * @returns {string}
 */
function normalizeRepoPath(file) {
  return String(file ?? "").replace(/^\.\//, "");
}

/**
 * Classify a trusted git `-z` path by strict allowlist, not by rejecting
 * encodings. A path under prisma/migrations/ is a migration file ONLY if
 * it matches MIGRATION_FILE_RE; migration_lock.toml is the only other
 * allowed in-tree file. The migration directory name is capture group 1.
 *
 * @param {string} file
 * @returns {{
 *   kind: "schema" | "lock" | "migration" | "other",
 *   path: string,
 *   name?: string,
 * }}
 */
export function migrationPathKind(file) {
  const p = normalizeRepoPath(file);
  if (p === SCHEMA_PRISMA_PATH) return { kind: "schema", path: p };
  if (p === MIGRATION_LOCK_PATH) return { kind: "lock", path: p };
  const match = MIGRATION_FILE_RE.exec(p);
  if (match) return { kind: "migration", path: p, name: match[1] };
  return { kind: "other", path: p };
}

/**
 * True when a path is the migrations tree itself or anything under it.
 * Used only to decide in-scope fail-closed vs genuinely out-of-scope —
 * never to accept a path as a migration (that is MIGRATION_FILE_RE).
 *
 * @param {string} p
 */
function isMigrationsTreePath(p) {
  return p === "prisma/migrations" || p.startsWith(MIGRATIONS_PREFIX);
}

/**
 * `kind: "other"` is out-of-scope only when the path is genuinely outside
 * prisma/migrations and prisma/schema.prisma. A path under
 * prisma/migrations/ that the classifier cannot map to a known
 * migration-change kind must fail closed — never silently ignored.
 *
 * @param {unknown} file
 * @param {{ kind: string, path: string }} info
 */
function failClosedIfUnclassifiableInScope(file, info) {
  if (info.kind !== "other") return;
  if (!isMigrationsTreePath(info.path)) return;
  throw new Error(
    `unclassifiable path under prisma/migrations ${JSON.stringify(file)} — fail closed (not treating as out-of-scope)`
  );
}

/**
 * Classify a trusted git-object diff of prisma/migrations + schema.prisma.
 *
 * {add, modify, delete, rename} × {applied-on-baseline, not-yet-applied}:
 *   add    × not-applied : PASS  — pending, must apply
 *   add    × applied     : FAIL CLOSED — cannot re-apply a recorded name
 *   modify × not-applied : FAIL CLOSED — default reject (do not silently pass)
 *   modify × applied     : FAIL CLOSED — editing applied history is forbidden
 *   delete × not-applied : FAIL CLOSED as a lone change (not a no-op); OK as
 *                          the delete half of a rename whose add is pending
 *   delete × applied     : FAIL CLOSED — removing applied history is forbidden
 *   rename × not-applied : PASS as delete+add — pending is the destination
 *   rename × applied     : FAIL CLOSED — delete half is applied
 *
 * The only legitimate no-op is: no prisma/migrations change AND no
 * prisma/schema.prisma change. Do not infer from filesystem-minus-live.
 *
 * @param {{
 *   rawDiff?: unknown,
 *   nameStatus?: unknown,
 *   entries?: Array<{
 *     status: string,
 *     path: string,
 *     newPath?: string,
 *     dstMode?: string,
 *     dstOid?: string,
 *     srcMode?: string,
 *     srcOid?: string,
 *   }>,
 *   applied: unknown,
 * }} input
 * @returns {{
 *   pending: string[],
 *   schemaChanged: boolean,
 *   migrationsChanged: boolean,
 *   blobOids: Array<{ path: string, oid: string, kind: string, name?: string }>,
 * }}
 */
export function classifyTrustedMigrationDiff(input) {
  const appliedList = input?.applied;
  if (!Array.isArray(appliedList)) {
    throw new Error(
      "applied-migration snapshots must be arrays — fail closed (not treating as empty pending)"
    );
  }
  for (const name of appliedList) {
    if (typeof name !== "string" || !name) {
      throw new Error(
        "applied-migration snapshot contains a non-string name — fail closed (not treating as empty pending)"
      );
    }
  }
  if (
    input?.nameStatus != null &&
    input?.rawDiff == null &&
    !Array.isArray(input?.entries)
  ) {
    throw new Error(
      "name-status diffs are not accepted — use git diff --raw -z — fail closed (not treating as empty pending)"
    );
  }
  const applied = new Set(appliedList);
  const entries = Array.isArray(input?.entries)
    ? input.entries
    : parseGitRawDiff(input?.rawDiff ?? "");

  let schemaChanged = false;
  let migrationsChanged = false;
  /** @type {Map<string, Set<string>>} */
  const byDir = new Map();
  /** @type {Map<string, { path: string, oid: string, kind: string, name?: string }>} */
  const blobOidByPath = new Map();

  /**
   * @param {string} name
   * @param {"add" | "modify" | "delete"} kind
   */
  const addKind = (name, kind) => {
    let kinds = byDir.get(name);
    if (!kinds) {
      kinds = new Set();
      byDir.set(name, kinds);
    }
    kinds.add(kind);
  };

  /**
   * Pathname allowlist first, then regular-blob mode, then OID bind.
   * @param {string} status
   * @param {string} file
   * @param {unknown} dstMode
   * @param {unknown} dstOid
   */
  const notePath = (status, file, dstMode, dstOid) => {
    const info = migrationPathKind(file);
    if (info.kind === "schema") {
      schemaChanged = true;
      return;
    }
    if (info.kind === "other") {
      failClosedIfUnclassifiableInScope(file, info);
      return;
    }
    migrationsChanged = true;
    assertRegularBlobMode(dstMode, status, info.path);
    if (status !== "D") {
      recordAcceptedBlobOid(blobOidByPath, info, dstOid);
    }
    if (info.kind === "lock") return;
    const name = info.name;
    if (!name) return;
    if (status === "A" || status === "C") addKind(name, "add");
    else if (status === "M" || status === "T") addKind(name, "modify");
    else if (status === "D") addKind(name, "delete");
  };

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") {
      throw new Error(
        "malformed git raw-diff entry — fail closed (not treating as empty pending)"
      );
    }
    const status = String(entry.status ?? "")
      .trim()
      .charAt(0)
      .toUpperCase();
    const file = typeof entry.path === "string" ? entry.path : "";
    const dest = typeof entry.newPath === "string" ? entry.newPath : "";
    const dstMode = entry.dstMode;
    const dstOid = entry.dstOid;
    if (status === "R") {
      const from = migrationPathKind(file);
      const to = migrationPathKind(dest);
      failClosedIfUnclassifiableInScope(file, from);
      failClosedIfUnclassifiableInScope(dest, to);
      if (from.kind === "schema" || to.kind === "schema") schemaChanged = true;
      if (
        from.kind === "migration" ||
        to.kind === "migration" ||
        from.kind === "lock" ||
        to.kind === "lock"
      ) {
        migrationsChanged = true;
      }
      if (from.kind === "migration" || from.kind === "lock") {
        assertRegularBlobMode(GIT_MODE_DELETED, "D", from.path);
      }
      if (to.kind === "migration" || to.kind === "lock") {
        assertRegularBlobMode(dstMode, "A", to.path);
        if (String(dstMode ?? "") !== GIT_MODE_DELETED) {
          recordAcceptedBlobOid(blobOidByPath, to, dstOid);
        }
      }
      if (from.kind === "migration" && to.kind === "migration" && from.name === to.name) {
        addKind(from.name, "modify");
        continue;
      }
      if (from.kind === "migration" && from.name) addKind(from.name, "delete");
      if (to.kind === "migration" && to.name) addKind(to.name, "add");
      continue;
    }
    if (status === "C") {
      notePath("A", dest || file, dstMode, dstOid);
      continue;
    }
    notePath(status, file, dstMode, dstOid);
  }

  const pending = [];
  const failures = [];
  for (const [name, kinds] of byDir) {
    const isApplied = applied.has(name);
    if (kinds.has("modify")) {
      failures.push(
        isApplied
          ? `modified already-applied migration ${name} — fail closed (Prisma will not re-apply; editing applied history is forbidden)`
          : `modified not-yet-applied migration ${name} — fail closed (default reject; do not silently pass an in-place edit)`
      );
    }
    if (kinds.has("delete") && isApplied) {
      failures.push(
        `deleted already-applied migration ${name} — fail closed (removing applied history is forbidden)`
      );
    }
    if (kinds.has("add")) {
      if (isApplied) {
        failures.push(
          `added migration ${name} is already recorded applied on the baseline — fail closed`
        );
      } else {
        pending.push(name);
      }
    }
  }

  if (failures.length) {
    throw new Error(failures.join("; "));
  }

  if (pending.length === 0 && (schemaChanged || migrationsChanged)) {
    assertSchemaChangingHasPending({ schemaChanged, pending });
    throw new Error(
      "prisma/migrations changed but the pending (added) set is empty — the only legitimate no-op is no change to prisma/migrations and no change to prisma/schema.prisma"
    );
  }

  pending.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  const blobOids = [...blobOidByPath.values()].sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0
  );
  assertPendingCoveredByBlobOids(pending, blobOids);
  return { pending, schemaChanged, migrationsChanged, blobOids };
}

/**
 * @param {Map<string, { path: string, oid: string, kind: string, name?: string }>} byPath
 * @param {{ kind: string, path: string, name?: string }} info
 * @param {unknown} dstOid
 */
function recordAcceptedBlobOid(byPath, info, dstOid) {
  const oid = String(dstOid ?? "");
  if (!GIT_OID_RE.test(oid) || oid === GIT_ZERO_OID) {
    throw new Error(
      `missing dst blob OID for ${JSON.stringify(info.path)} — fail closed`
    );
  }
  const recorded = {
    path: info.path,
    oid,
    kind: info.kind,
    ...(info.name ? { name: info.name } : {}),
  };
  const previous = byPath.get(info.path);
  if (previous && previous.oid !== oid) {
    throw new Error(
      `conflicting dst blob OID for ${JSON.stringify(info.path)} — fail closed`
    );
  }
  byPath.set(info.path, recorded);
}

/**
 * Every pending migration name must have a recorded regular-blob OID at
 * its canonical migration.sql path so apply can bind overlay bytes.
 *
 * @param {unknown} pending
 * @param {unknown} blobOids
 */
export function assertPendingCoveredByBlobOids(pending, blobOids) {
  if (!Array.isArray(pending)) {
    throw new Error(
      "pending PR migration set is not an array — fail closed (not treating as empty pending)"
    );
  }
  if (!Array.isArray(blobOids)) {
    throw new Error(
      "attested blob OID set is not an array — fail closed"
    );
  }
  /** @type {Map<string, { path: string, oid: string }>} */
  const byName = new Map();
  for (const entry of blobOids) {
    if (!entry || typeof entry !== "object") {
      throw new Error("malformed attested blob OID entry — fail closed");
    }
    const name = /** @type {{ name?: unknown }} */ (entry).name;
    if (typeof name === "string" && name) {
      byName.set(name, /** @type {{ path: string, oid: string }} */ (entry));
    }
  }
  const missing = [];
  for (const name of pending) {
    if (typeof name !== "string" || !name) {
      throw new Error(
        `malformed pending migration name ${JSON.stringify(name)} — fail closed`
      );
    }
    const expectedPath = `prisma/migrations/${name}/migration.sql`;
    const recorded = byName.get(name);
    if (!recorded || recorded.path !== expectedPath) {
      missing.push(name);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `pending PR migrations missing attested blob OIDs (${missing.join(", ")}) — fail closed`
    );
  }
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPresentTimestamp(value) {
  if (value == null) return false;
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  if (typeof value === "string") return value.trim().length > 0;
  return true;
}

/**
 * Require every pending migration to appear in `_prisma_migrations` as
 * successfully applied: matching name, finished_at non-null,
 * rolled_back_at null, applied_steps_count > 0 as available.
 * @param {unknown} pending
 * @param {unknown} rows
 */
export function assertPendingMigrationsApplied(pending, rows) {
  if (!Array.isArray(pending)) {
    throw new Error(
      "pending PR migration set is not an array — fail closed (not treating as empty pending)"
    );
  }
  if (!Array.isArray(rows)) {
    throw new Error(
      "_prisma_migrations ledger query returned a non-array — fail closed"
    );
  }
  /** @type {Map<string, Record<string, unknown>>} */
  const byName = new Map();
  for (const row of rows) {
    if (!row || typeof row !== "object") {
      throw new Error("malformed _prisma_migrations ledger row — fail closed");
    }
    const name = /** @type {{ migration_name?: unknown }} */ (row).migration_name;
    if (typeof name !== "string" || !MIGRATION_NAME_RE.test(name)) {
      throw new Error(
        `malformed _prisma_migrations.migration_name ${JSON.stringify(name)} — fail closed`
      );
    }
    byName.set(name, /** @type {Record<string, unknown>} */ (row));
  }
  const failed = [];
  for (const name of pending) {
    if (typeof name !== "string" || !MIGRATION_NAME_RE.test(name)) {
      throw new Error(
        `malformed pending migration name ${JSON.stringify(name)} — fail closed`
      );
    }
    const row = byName.get(name);
    if (!row) {
      failed.push(`${name}: missing from _prisma_migrations`);
      continue;
    }
    if (!isPresentTimestamp(row.finished_at)) {
      failed.push(`${name}: finished_at is null`);
    }
    if (row.rolled_back_at != null) {
      failed.push(`${name}: rolled_back_at is not null`);
    }
    if (Object.hasOwn(row, "applied_steps_count")) {
      const count = Number(row.applied_steps_count);
      if (!Number.isFinite(count) || !(count > 0)) {
        failed.push(`${name}: applied_steps_count is not > 0`);
      }
    }
  }
  if (failed.length > 0) {
    throw new Error(
      `pending PR migrations not recorded applied in _prisma_migrations (${failed.join("; ")}) — fail closed`
    );
  }
}

/**
 * Live applied-set minus baseline must be exactly the attested pending
 * set (no missing names, no extras).
 * @param {{ baselineApplied: string[], liveApplied: string[], pending: string[] }} input
 */
export function assertExactPendingDelta(input) {
  const pending = requireNameArray(input.pending, "attested pending set");
  const delta = newlyAppliedMigrationNames(
    input.baselineApplied,
    input.liveApplied
  );
  const missing = pending.filter((name) => !delta.includes(name));
  const extra = delta.filter((name) => !pending.includes(name));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `live _prisma_migrations delta is not exactly the attested pending set (missing ${missing.join(",") || "(none)"}; extra ${extra.join(",") || "(none)"}) — fail closed`
    );
  }
}

/**
 * @param {string[]} live
 * @param {string[]} expected
 * @param {string} label
 */
export function assertAppliedSetEquals(live, expected, label) {
  const liveNames = requireNameArray(live, "live applied set");
  const expectedNames = requireNameArray(expected, label);
  const liveSet = new Set(liveNames);
  const expectedSet = new Set(expectedNames);
  const missing = expectedNames.filter((name) => !liveSet.has(name));
  const extra = liveNames.filter((name) => !expectedSet.has(name));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `live _prisma_migrations does not equal ${label} (missing ${missing.join(",") || "(none)"}; extra ${extra.join(",") || "(none)"}) — fail closed`
    );
  }
}

/**
 * Parameter-free DELETE for attested pending names. Names are already
 * restricted to MIGRATION_NAME_RE so interpolation cannot inject SQL.
 * @param {unknown} pending
 * @returns {string}
 */
export function sqlForLedgerDelete(pending) {
  if (!Array.isArray(pending) || pending.length === 0) return "";
  for (const name of pending) {
    if (typeof name !== "string" || !MIGRATION_NAME_RE.test(name)) {
      throw new Error(
        `refusing to delete malformed migration name ${JSON.stringify(name)} from _prisma_migrations`
      );
    }
  }
  const list = pending.map((name) => `'${name}'`).join(", ");
  return `DELETE FROM "_prisma_migrations" WHERE migration_name IN (${list})`;
}

/**
 * DELETE only the verified new ledger identities. Ids are restricted to
 * LEDGER_ID_RE so interpolation cannot inject SQL.
 * @param {unknown} ids
 * @returns {string}
 */
export function sqlForLedgerDeleteIds(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return "";
  for (const id of ids) {
    if (typeof id !== "string" || !LEDGER_ID_RE.test(id)) {
      throw new Error(
        `refusing to delete malformed migration id ${JSON.stringify(id)} from _prisma_migrations`
      );
    }
  }
  const list = ids.map((id) => `'${id}'`).join(", ");
  return `DELETE FROM public."_prisma_migrations" WHERE id IN (${list})`;
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function ledgerTimestampText(value, label) {
  if (value == null) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new Error(`malformed _prisma_migrations.${label} — fail closed`);
    }
    return value.toISOString();
  }
  if (typeof value === "string" && value.trim()) return value;
  throw new Error(`malformed _prisma_migrations.${label} — fail closed`);
}

/**
 * Privacy-safe SHA-256 of every stored Prisma ledger column, including a
 * hash of logs. The returned snapshot never contains raw logs.
 * @param {unknown} row
 */
export function snapshotLedgerRow(row) {
  if (!row || typeof row !== "object") {
    throw new Error("malformed _prisma_migrations ledger row — fail closed");
  }
  const record = /** @type {Record<string, unknown>} */ (row);
  const id = record.id;
  const name = record.migration_name ?? record.name;
  const checksum = record.checksum;
  if (typeof id !== "string" || !LEDGER_ID_RE.test(id)) {
    throw new Error(
      `malformed _prisma_migrations.id ${JSON.stringify(id)} — fail closed`
    );
  }
  if (typeof name !== "string" || !MIGRATION_NAME_RE.test(name)) {
    throw new Error(
      `malformed _prisma_migrations.migration_name ${JSON.stringify(name)} — fail closed`
    );
  }
  if (typeof checksum !== "string" || !SHA256_HEX_RE.test(checksum)) {
    throw new Error(
      `malformed _prisma_migrations.checksum for ${JSON.stringify(name)} — fail closed`
    );
  }
  const startedAt = ledgerTimestampText(
    record.started_at ?? record.startedAt,
    "started_at"
  );
  if (!startedAt) {
    throw new Error("malformed _prisma_migrations.started_at — fail closed");
  }
  const finishedAt = ledgerTimestampText(
    record.finished_at ?? record.finishedAt ?? null,
    "finished_at"
  );
  const rolledBackAt = ledgerTimestampText(
    record.rolled_back_at ?? record.rolledBackAt ?? null,
    "rolled_back_at"
  );
  const steps = Number(record.applied_steps_count ?? record.steps);
  if (!Number.isInteger(steps) || steps < 0) {
    throw new Error(
      `malformed _prisma_migrations.applied_steps_count for ${JSON.stringify(name)} — fail closed`
    );
  }
  const logs = record.logs;
  if (!(logs == null || typeof logs === "string")) {
    throw new Error(
      `malformed _prisma_migrations.logs for ${JSON.stringify(name)} — fail closed`
    );
  }
  const fingerprint = sha256Hex(
    JSON.stringify([
      id,
      name,
      checksum,
      startedAt,
      finishedAt,
      rolledBackAt,
      steps,
      logs ?? null,
    ])
  );
  return {
    id,
    name,
    checksum,
    finished: finishedAt !== null,
    rolledBack: rolledBackAt !== null,
    steps,
    fingerprint,
  };
}

/**
 * @param {unknown} rows
 * @returns {Array<ReturnType<typeof snapshotLedgerRow>>}
 */
export function snapshotLedgerRows(rows) {
  if (!Array.isArray(rows)) {
    throw new Error(
      "_prisma_migrations full-ledger query returned a non-array — fail closed"
    );
  }
  const seen = new Set();
  const snapshot = rows.map((row) => {
    const item = snapshotLedgerRow(row);
    if (seen.has(item.id)) {
      throw new Error(
        `duplicate _prisma_migrations.id ${JSON.stringify(item.id)} — fail closed`
      );
    }
    seen.add(item.id);
    return item;
  });
  snapshot.sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0
  );
  return snapshot;
}

function requireLedgerSnapshot(value, label) {
  if (!Array.isArray(value)) {
    throw new Error(`${label} is not an array — fail closed`);
  }
  const seen = new Set();
  const snapshot = [];
  for (const row of value) {
    if (!row || typeof row !== "object") {
      throw new Error(`${label} contains a malformed row — fail closed`);
    }
    const record = /** @type {Record<string, unknown>} */ (row);
    if (typeof record.id !== "string" || !LEDGER_ID_RE.test(record.id)) {
      throw new Error(`${label} contains a malformed id — fail closed`);
    }
    if (typeof record.name !== "string" || !MIGRATION_NAME_RE.test(record.name)) {
      throw new Error(`${label} contains a malformed migration name — fail closed`);
    }
    if (typeof record.checksum !== "string" || !SHA256_HEX_RE.test(record.checksum)) {
      throw new Error(`${label} contains a malformed checksum — fail closed`);
    }
    if (typeof record.fingerprint !== "string" || !SHA256_HEX_RE.test(record.fingerprint)) {
      throw new Error(`${label} contains a malformed fingerprint — fail closed`);
    }
    if (typeof record.finished !== "boolean" || typeof record.rolledBack !== "boolean") {
      throw new Error(`${label} contains a malformed completion flag — fail closed`);
    }
    if (!Number.isInteger(record.steps) || record.steps < 0) {
      throw new Error(`${label} contains a malformed applied_steps_count — fail closed`);
    }
    if (seen.has(record.id)) {
      throw new Error(`${label} contains a duplicate id — fail closed`);
    }
    seen.add(record.id);
    snapshot.push({
      id: record.id,
      name: record.name,
      checksum: record.checksum,
      finished: record.finished,
      rolledBack: record.rolledBack,
      steps: record.steps,
      fingerprint: record.fingerprint,
    });
  }
  return snapshot;
}

function requirePendingChecksums(value, pending) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(
      `${LEDGER_PENDING_CHECKSUMS_FILE} is not an object — fail closed`
    );
  }
  const record = /** @type {Record<string, unknown>} */ (value);
  const checksums = {};
  for (const name of pending) {
    const checksum = record[name];
    if (typeof checksum !== "string" || !SHA256_HEX_RE.test(checksum)) {
      throw new Error(
        `${LEDGER_PENDING_CHECKSUMS_FILE} missing attested SQL checksum for ${JSON.stringify(name)} — fail closed`
      );
    }
    checksums[name] = checksum;
  }
  for (const name of Object.keys(record)) {
    if (!pending.includes(name)) {
      throw new Error(
        `${LEDGER_PENDING_CHECKSUMS_FILE} contains unattested migration ${JSON.stringify(name)} — fail closed`
      );
    }
  }
  return checksums;
}

function indexLedgerSnapshot(snapshot, label) {
  const rows = requireLedgerSnapshot(snapshot, label);
  const byId = new Map();
  const active = new Set();
  for (const row of rows) {
    if (!row.rolledBack) {
      if (!row.finished || row.steps < 1 || active.has(row.name)) {
        throw new Error(
          `${label} has an unresolved, zero-step, or duplicate active row for ${JSON.stringify(row.name)} — fail closed`
        );
      }
      active.add(row.name);
    }
    byId.set(row.id, row);
  }
  return byId;
}

function assertPriorLedgerRowsEqual(prior, current) {
  for (const [id, row] of prior) {
    if (current.get(id)?.fingerprint !== row.fingerprint) {
      throw new Error(
        "preexisting ledger row removed or changed — fail closed"
      );
    }
  }
}

/**
 * After apply: every baseline identity is unchanged and each pending name
 * has exactly one new completed row whose checksum matches attested SQL.
 * @param {unknown} before
 * @param {unknown} after
 * @param {Record<string, string>} expectedChecksums
 */
export function assertAppliedFullLedger(before, after, expectedChecksums, pending) {
  const previous = indexLedgerSnapshot(before, "baseline ledger snapshot");
  const current = indexLedgerSnapshot(after, "live ledger snapshot");
  assertPriorLedgerRowsEqual(previous, current);
  const pendingNames = requireNameArray(pending, "attested pending set");
  const expected = requirePendingChecksums(expectedChecksums, pendingNames);
  const seen = new Set();
  for (const [id, row] of current) {
    if (previous.has(id)) continue;
    if (
      !row.finished ||
      row.rolledBack ||
      row.steps < 1 ||
      seen.has(row.name) ||
      expected[row.name] !== row.checksum
    ) {
      throw new Error(
        "unexpected pending ledger row or checksum — fail closed"
      );
    }
    seen.add(row.name);
  }
  if (seen.size !== Object.keys(expected).length) {
    throw new Error("expected migration ledger rows missing — fail closed");
  }
  return [...current.values()]
    .filter((row) => !previous.has(row.id))
    .map((row) => row.id);
}

/**
 * After restore: live identities and fingerprints equal the baseline snapshot.
 * @param {unknown} before
 * @param {unknown} after
 */
export function assertRestoredFullLedger(before, after) {
  const previous = indexLedgerSnapshot(before, "baseline ledger snapshot");
  const current = indexLedgerSnapshot(after, "restored ledger snapshot");
  assertPriorLedgerRowsEqual(previous, current);
  if (previous.size !== current.size) {
    throw new Error("extra rows remain after ledger rollback — fail closed");
  }
}

/**
 * Read a git blob by OID. Used at attest time, when PR migration bytes live
 * in git objects and the overlay working tree is not yet bound.
 * @param {string} oid
 * @param {{ cwd?: string, spawnImpl?: typeof spawnSync }} [opts]
 * @returns {Buffer}
 */
export function readGitBlob(oid, opts = {}) {
  if (typeof oid !== "string" || !GIT_OID_RE.test(oid) || oid === GIT_ZERO_OID) {
    throw new Error(
      `cannot read git blob for non-oid ${JSON.stringify(oid)} — fail closed`
    );
  }
  const cwd = opts.cwd ?? process.cwd();
  const spawnImpl = opts.spawnImpl ?? spawnSync;
  const result = spawnImpl("git", ["cat-file", "blob", oid], {
    cwd,
    encoding: "buffer",
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.status !== 0) {
    const err = Buffer.isBuffer(result.stderr)
      ? result.stderr.toString("utf8").trim()
      : String(result.stderr ?? result.stdout ?? "").trim();
    throw new Error(
      `git cat-file blob failed for ${oid}${err ? `: ${err}` : ""} — fail closed`
    );
  }
  return Buffer.isBuffer(result.stdout)
    ? result.stdout
    : Buffer.from(result.stdout ?? "");
}

/**
 * Bind each pending migration checksum to the attested blob bytes.
 * @param {string[]} pending
 * @param {Array<{ path: string, oid: string, kind: string, name?: string }>} blobOids
 * @param {(oid: string) => Buffer | string} readBlob
 */
export function pendingChecksumsFromBlobOids(pending, blobOids, readBlob) {
  const checksums = {};
  for (const name of pending) {
    const entry = blobOids.find(
      (item) => item.kind === "migration" && item.name === name
    );
    if (!entry) {
      throw new Error(
        `pending migration ${JSON.stringify(name)} missing attested blob OID — fail closed`
      );
    }
    const bytes = readBlob(entry.oid);
    checksums[name] = sha256Hex(bytes);
  }
  return checksums;
}

/**
 * @param {(sql: string) => Promise<{ rows: unknown[] }>} query
 * @param {string} [databaseUrl]
 */
export async function readFullLedgerSnapshot(query, databaseUrl = "") {
  const rows = await readFullLedgerRows(query, databaseUrl);
  return snapshotLedgerRows(rows);
}

/**
 * @param {(sql: string) => Promise<{ rows: unknown[] }>} query
 * @param {string} [databaseUrl]
 * @returns {Promise<unknown[]>}
 */
export async function readFullLedgerRows(query, databaseUrl = "") {
  if (typeof query !== "function") {
    throw new Error(
      "cannot read the full migration ledger without a database query — fail closed"
    );
  }
  let exists;
  try {
    exists = await query(PRISMA_MIGRATIONS_EXISTS_SQL);
  } catch (error) {
    throw new Error(
      `_prisma_migrations existence probe failed — fail closed: ${safeErrorText(
        error,
        databaseUrl
      )}`
    );
  }
  if (!exists || !Array.isArray(exists.rows)) {
    throw new Error(
      "_prisma_migrations existence probe returned a malformed result — fail closed"
    );
  }
  if (!exists.rows.length) {
    throw new Error(
      "_prisma_migrations table is missing from schema public — cannot attest the ledger (fail closed; (none) must mean none, never unknown)"
    );
  }
  let result;
  try {
    result = await query(FULL_LEDGER_SQL);
  } catch (error) {
    throw new Error(
      `_prisma_migrations full-ledger query failed — fail closed: ${safeErrorText(
        error,
        databaseUrl
      )}`
    );
  }
  if (!result || !Array.isArray(result.rows)) {
    throw new Error(
      "_prisma_migrations full-ledger query returned a malformed result — fail closed"
    );
  }
  return result.rows;
}

async function withLedgerTransaction(query, work) {
  await query("BEGIN");
  try {
    await query(LEDGER_LOCK_SQL);
    const result = await work();
    await query("COMMIT");
    return result;
  } catch (error) {
    try {
      await query("ROLLBACK");
    } catch {
      /* Preserve the original failure. */
    }
    throw error;
  }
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
 * Unfiltered `_prisma_migrations` rows for ledger attestation (includes
 * unfinished / rolled-back rows so those states fail closed instead of
 * looking missing).
 * @param {(sql: string) => Promise<{ rows: unknown[] }>} query
 * @param {string} [databaseUrl]
 * @returns {Promise<unknown[]>}
 */
export async function readLedgerRows(query, databaseUrl = "") {
  if (typeof query !== "function") {
    throw new Error(
      "cannot attest the migration ledger without a database query — fail closed"
    );
  }
  let exists;
  try {
    exists = await query(PRISMA_MIGRATIONS_EXISTS_SQL);
  } catch (error) {
    throw new Error(
      `_prisma_migrations existence probe failed — fail closed: ${safeErrorText(
        error,
        databaseUrl
      )}`
    );
  }
  if (!exists || !Array.isArray(exists.rows)) {
    throw new Error(
      "_prisma_migrations existence probe returned a malformed result — fail closed"
    );
  }
  if (!exists.rows.length) {
    throw new Error(
      "_prisma_migrations table is missing — cannot attest the ledger (fail closed; (none) must mean none, never unknown)"
    );
  }
  let result;
  try {
    result = await query(LEDGER_ROWS_SQL);
  } catch (error) {
    throw new Error(
      `_prisma_migrations ledger query failed — fail closed: ${safeErrorText(
        error,
        databaseUrl
      )}`
    );
  }
  if (!result || !Array.isArray(result.rows)) {
    throw new Error(
      "_prisma_migrations ledger query returned a malformed result — fail closed"
    );
  }
  return result.rows;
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
 * @param {unknown} value
 * @param {string} [label]
 * @returns {Array<{ path: string, oid: string, kind: string, name?: string }>}
 */
export function requireBlobOidArray(value, label = LEDGER_BLOB_OIDS_FILE) {
  if (!Array.isArray(value)) {
    throw new Error(`${label} is not an array — fail closed`);
  }
  /** @type {Array<{ path: string, oid: string, kind: string, name?: string }>} */
  const out = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") {
      throw new Error(`${label} contains a malformed blob OID entry — fail closed`);
    }
    const file = /** @type {{ path?: unknown }} */ (entry).path;
    const oid = /** @type {{ oid?: unknown }} */ (entry).oid;
    if (typeof file !== "string" || !file) {
      throw new Error(`${label} entry path is not a string — fail closed`);
    }
    if (typeof oid !== "string" || !GIT_OID_RE.test(oid) || oid === GIT_ZERO_OID) {
      throw new Error(
        `${label} entry oid for ${JSON.stringify(file)} is not a 40-hex blob OID — fail closed`
      );
    }
    const info = migrationPathKind(file);
    if (info.kind !== "migration" && info.kind !== "lock") {
      throw new Error(
        `${label} path ${JSON.stringify(file)} is not an allowlisted migration file — fail closed`
      );
    }
    out.push({
      path: info.path,
      oid,
      kind: info.kind,
      ...(info.name ? { name: info.name } : {}),
    });
  }
  out.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0
  );
  return out;
}

/**
 * @param {unknown} left
 * @param {unknown} right
 */
export function assertBlobOidSetsEqual(left, right) {
  const expected = requireBlobOidArray(left, "classified blob OID set");
  const actual = requireBlobOidArray(right, LEDGER_BLOB_OIDS_FILE);
  if (expected.length !== actual.length) {
    throw new Error(
      `attested blob OID set does not match the trusted raw diff (${expected.length} classified, ${actual.length} persisted) — fail closed`
    );
  }
  for (let i = 0; i < expected.length; i++) {
    const want = expected[i];
    const got = actual[i];
    if (want.path !== got.path || want.oid !== got.oid || want.kind !== got.kind) {
      throw new Error(
        `attested blob OID set does not match the trusted raw diff at ${JSON.stringify(want.path)} — fail closed`
      );
    }
  }
}

/**
 * SHA-1 blob OID of the working-tree file at `file` (relative to cwd).
 * Uses `git hash-object --no-filters -- <path>` so the OID hashes raw
 * working-tree bytes with clean filters disabled.
 *
 * @param {string} file
 * @param {{ cwd?: string, spawnImpl?: typeof spawnSync }} [opts]
 * @returns {string}
 */
export function hashWorkingTreeBlob(file, opts = {}) {
  const cwd = opts.cwd ?? process.cwd();
  const spawnImpl = opts.spawnImpl ?? spawnSync;
  const result = spawnImpl("git", ["hash-object", "--no-filters", "--", file], {
    cwd,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    const err = String(result.stderr ?? result.stdout ?? "").trim();
    throw new Error(
      `git hash-object failed for ${JSON.stringify(file)}${err ? `: ${err}` : ""} — fail closed`
    );
  }
  const oid = String(result.stdout ?? "").trim();
  if (!GIT_OID_RE.test(oid)) {
    throw new Error(
      `git hash-object returned a non-oid for ${JSON.stringify(file)} — fail closed`
    );
  }
  return oid;
}

/**
 * After overlay: each attested path must be a regular file (not a symlink)
 * whose working-tree blob OID equals the dst OID from the trusted raw diff.
 *
 * @param {unknown} blobOids
 * @param {{
 *   cwd?: string,
 *   fsModule?: { lstatSync: Function },
 *   hashObject?: (file: string) => string,
 *   spawnImpl?: typeof spawnSync,
 * }} [opts]
 */
export function assertOverlayBlobOids(blobOids, opts = {}) {
  const recorded = requireBlobOidArray(blobOids);
  const cwd = opts.cwd ?? process.cwd();
  const fsModule = opts.fsModule ?? fs;
  const hashObject =
    opts.hashObject ??
    ((file) => hashWorkingTreeBlob(file, { cwd, spawnImpl: opts.spawnImpl }));
  const root = path.resolve(cwd);
  for (const entry of recorded) {
    const abs = path.resolve(root, entry.path);
    const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
    if (abs !== root && !abs.startsWith(prefix)) {
      throw new Error(
        `overlay path ${JSON.stringify(entry.path)} escapes the workspace — fail closed`
      );
    }
    let stat;
    try {
      stat = fsModule.lstatSync(abs);
    } catch (error) {
      throw new Error(
        `overlay missing ${JSON.stringify(entry.path)} — fail closed: ${safeErrorText(error)}`
      );
    }
    if (stat.isSymbolicLink()) {
      throw new Error(
        `overlay ${JSON.stringify(entry.path)} is a symlink — fail closed`
      );
    }
    if (!stat.isFile()) {
      throw new Error(
        `overlay ${JSON.stringify(entry.path)} is not a regular file — fail closed`
      );
    }
    const actual = hashObject(entry.path);
    if (actual !== entry.oid) {
      throw new Error(
        `overlay blob OID mismatch for ${JSON.stringify(entry.path)}: expected ${entry.oid} got ${actual} — fail closed`
      );
    }
  }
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
 * Prisma can introspect a composite FK as 1:1 because a strict subset of its
 * columns is unique, then reject that same PSL: its parser requires an EXACT
 * unique key on the defining side of a 1:1 relation (#600).
 *
 * Change only the inverse optional field to a list, as in the authored schema.
 * Do not invent an index, remove an FK, or change any scalar field. This handles
 * named, single-line relations and bare unique keys emitted by db pull --force;
 * unrecognized shapes are left for Prisma to reject. The caller must verify an
 * empty diff against the live database before trusting the normalized schema.
 *
 * @param {string} schema
 * @returns {string}
 */
export function normalizeIntrospectedRelations(schema) {
  const models = [...schema.matchAll(/^model (\w+) \{\r?\n([\s\S]*?)^\}/gm)].map(
    (match) => {
      const bodyStart = match.index + match[0].indexOf("\n") + 1;
      const fields = [...match[2].matchAll(/^([ \t]+\w+[ \t]+)(\w+)(\?|\[\])?([^\r\n]*)/gm)].map(
        (field) => ({
          name: field[1].trim(),
          type: field[2],
          arity: field[3] ?? "",
          attributes: field[4],
          arityOffset: bodyStart + field.index + field[1].length + field[2].length,
        })
      );
      const uniqueKeys = fields
        .filter((field) => /@(id|unique)\b/.test(field.attributes))
        .map((field) => [field.name]);
      for (const key of match[2].matchAll(/^[ \t]+@@(?:id|unique)\(\[([\w, \t]+)\]/gm)) {
        uniqueKeys.push(key[1].split(",").map((name) => name.trim()));
      }
      return { name: match[1], fields, uniqueKeys };
    }
  );
  const relationName = (field) => field.attributes.match(/@relation\("([^"\r\n]+)"(?:,|\))/)?.[1];
  const offsets = new Set();
  for (const model of models) {
    for (const field of model.fields) {
      const relation = relationName(field);
      const defining = field.attributes.match(/\bfields:\s*\[([\w, \t]+)\]/);
      if (!relation || !defining || field.arity === "[]") continue;
      const columns = defining[1].split(",").map((name) => name.trim());
      if (columns.length < 2) continue;
      const containedKeys = model.uniqueKeys.filter((key) => key.every((name) => columns.includes(name)));
      if (!containedKeys.length || containedKeys.some((key) => key.length === columns.length)) continue;
      const target = models.find((candidate) => candidate.name === field.type);
      const inverses = target?.fields.filter((candidate) =>
        candidate.type === model.name &&
        relationName(candidate) === relation &&
        !/\bfields:/.test(candidate.attributes)
      ) ?? [];
      if (inverses.length === 1 && inverses[0].arity === "?") {
        offsets.add(inverses[0].arityOffset);
      }
    }
  }
  // Work backwards so earlier offsets remain valid. All other bytes survive.
  for (const offset of [...offsets].sort((a, b) => b - a)) {
    schema = `${schema.slice(0, offset)}[]${schema.slice(offset + 1)}`;
  }
  return schema;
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
  const sourceEnv = opts.env ?? process.env;
  const env = { ...sourceEnv, DATABASE_URL: prismaDatabaseUrl(requireDatabaseUrl(sourceEnv)) };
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
  return new ClientImpl(pgConfigForDatabaseUrl(databaseUrl));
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
 * @param {{ existsSync: Function, readFileSync: Function }} fsModule
 * @param {string} filePath
 * @param {string} label
 * @returns {string}
 */
function requireNonEmptyFile(fsModule, filePath, label) {
  if (!fsModule.existsSync(filePath)) {
    throw new Error(
      `${label} missing — fail closed (empty/forged capture must not compare-equal-and-pass)`
    );
  }
  const buf = fsModule.readFileSync(filePath);
  const size = Buffer.isBuffer(buf)
    ? buf.length
    : Buffer.byteLength(String(buf ?? ""), "utf8");
  if (size === 0) {
    throw new Error(
      `${label} is empty (0 bytes) — fail closed (empty capture must not compare-equal-and-pass)`
    );
  }
  return typeof buf === "string" ? buf : Buffer.from(buf).toString("utf8");
}

/**
 * Catalog used as a trusted capture must be an object with the expected
 * array keys and at least one column. Two empty catalogs compare equal.
 * @param {unknown} catalog
 * @param {string} label
 */
export function assertCatalogShape(catalog, label) {
  if (!catalog || typeof catalog !== "object" || Array.isArray(catalog)) {
    throw new Error(
      `${label} is not a catalog object — fail closed (empty/forged capture)`
    );
  }
  const record = /** @type {Record<string, unknown>} */ (catalog);
  for (const key of CATALOG_REQUIRED_KEYS) {
    if (!Array.isArray(record[key])) {
      throw new Error(
        `${label} missing array key ${key} — fail closed (empty/forged capture)`
      );
    }
  }
  if (record.columns.length === 0) {
    throw new Error(
      `${label} has no columns — fail closed (empty capture must not compare-equal-and-pass)`
    );
  }
}

/**
 * Validate CONTENTS of a trusted capture directory. Existence-only
 * checks let two empty files compare-equal-and-pass.
 * @param {string} dir
 * @param {{ existsSync: Function, readFileSync: Function }} [fsModule]
 * @param {"schema" | "ledger"} [kind]
 */
export function assertTrustedCaptureContents(dir, fsModule = fs, kind = "schema") {
  if (kind === "ledger") {
    const baseline = requireNonEmptyFile(
      fsModule,
      path.join(dir, LEDGER_BASELINE_SCHEMA_FILE),
      "baseline-schema.prisma"
    );
    const pr = requireNonEmptyFile(
      fsModule,
      path.join(dir, LEDGER_PR_SCHEMA_FILE),
      "pr-schema.prisma"
    );
    assertPrismaSchema(baseline);
    assertPrismaSchema(pr);
    const pendingRaw = requireNonEmptyFile(
      fsModule,
      path.join(dir, LEDGER_PENDING_FILE),
      LEDGER_PENDING_FILE
    );
    let pendingParsed;
    try {
      pendingParsed = JSON.parse(pendingRaw);
    } catch (error) {
      throw new Error(
        `${LEDGER_PENDING_FILE} is not JSON — fail closed (empty/forged capture): ${safeErrorText(error)}`
      );
    }
    requireNameArray(pendingParsed, LEDGER_PENDING_FILE);
    const appliedRaw = requireNonEmptyFile(
      fsModule,
      path.join(dir, LEDGER_BASELINE_APPLIED_FILE),
      LEDGER_BASELINE_APPLIED_FILE
    );
    let appliedParsed;
    try {
      appliedParsed = JSON.parse(appliedRaw);
    } catch (error) {
      throw new Error(
        `${LEDGER_BASELINE_APPLIED_FILE} is not JSON — fail closed (empty/forged capture): ${safeErrorText(error)}`
      );
    }
    requireNameArray(appliedParsed, LEDGER_BASELINE_APPLIED_FILE);
    const changedRaw = requireNonEmptyFile(
      fsModule,
      path.join(dir, LEDGER_SCHEMA_CHANGED_FILE),
      LEDGER_SCHEMA_CHANGED_FILE
    );
    let changedParsed;
    try {
      changedParsed = JSON.parse(changedRaw);
    } catch (error) {
      throw new Error(
        `${LEDGER_SCHEMA_CHANGED_FILE} is not JSON — fail closed (empty/forged capture): ${safeErrorText(error)}`
      );
    }
    if (typeof changedParsed !== "boolean") {
      throw new Error(
        `${LEDGER_SCHEMA_CHANGED_FILE} must be a boolean — fail closed (empty/forged capture)`
      );
    }
    const rawFile = path.join(dir, LEDGER_TRUSTED_DIFF_FILE);
    if (!fsModule.existsSync(rawFile)) {
      throw new Error(
        `${LEDGER_TRUSTED_DIFF_FILE} missing — fail closed (pending set must be computed from a trusted git raw diff, not filesystem-minus-live)`
      );
    }
    const blobRaw = requireNonEmptyFile(
      fsModule,
      path.join(dir, LEDGER_BLOB_OIDS_FILE),
      LEDGER_BLOB_OIDS_FILE
    );
    let blobParsed;
    try {
      blobParsed = JSON.parse(blobRaw);
    } catch (error) {
      throw new Error(
        `${LEDGER_BLOB_OIDS_FILE} is not JSON — fail closed (empty/forged capture): ${safeErrorText(error)}`
      );
    }
    const blobOids = requireBlobOidArray(blobParsed, LEDGER_BLOB_OIDS_FILE);
    assertPendingCoveredByBlobOids(pendingParsed, blobOids);
    const snapshotRaw = requireNonEmptyFile(
      fsModule,
      path.join(dir, LEDGER_BASELINE_SNAPSHOT_FILE),
      LEDGER_BASELINE_SNAPSHOT_FILE
    );
    let snapshotParsed;
    try {
      snapshotParsed = JSON.parse(snapshotRaw);
    } catch (error) {
      throw new Error(
        `${LEDGER_BASELINE_SNAPSHOT_FILE} is not JSON — fail closed (empty/forged capture): ${safeErrorText(error)}`
      );
    }
    requireLedgerSnapshot(snapshotParsed, LEDGER_BASELINE_SNAPSHOT_FILE);
    const checksumRaw = requireNonEmptyFile(
      fsModule,
      path.join(dir, LEDGER_PENDING_CHECKSUMS_FILE),
      LEDGER_PENDING_CHECKSUMS_FILE
    );
    let checksumParsed;
    try {
      checksumParsed = JSON.parse(checksumRaw);
    } catch (error) {
      throw new Error(
        `${LEDGER_PENDING_CHECKSUMS_FILE} is not JSON — fail closed (empty/forged capture): ${safeErrorText(error)}`
      );
    }
    requirePendingChecksums(checksumParsed, pendingParsed);
    return { kind: "ledger", pending: pendingParsed, blobOids };
  }

  const prismaText = requireNonEmptyFile(
    fsModule,
    path.join(dir, "pre-apply.prisma"),
    "pre-apply.prisma"
  );
  assertPrismaSchema(prismaText);
  const sql = requireNonEmptyFile(
    fsModule,
    path.join(dir, "pre-apply-schema.sql"),
    "pre-apply-schema.sql"
  );
  if (isEmptyRollbackScript(sql)) {
    throw new Error(
      "pre-apply-schema.sql is empty/comment-only — fail closed (empty capture must not compare-equal-and-pass)"
    );
  }
  const catalogRaw = requireNonEmptyFile(
    fsModule,
    path.join(dir, "pre-apply-catalog.json"),
    "pre-apply-catalog.json"
  );
  let catalog;
  try {
    catalog = JSON.parse(catalogRaw);
  } catch (error) {
    throw new Error(
      `pre-apply-catalog.json is not JSON — fail closed (empty/forged capture): ${safeErrorText(error)}`
    );
  }
  assertCatalogShape(catalog, "pre-apply-catalog.json");
  const appliedRaw = requireNonEmptyFile(
    fsModule,
    path.join(dir, "applied-migrations.json"),
    "applied-migrations.json"
  );
  let appliedParsed;
  try {
    appliedParsed = JSON.parse(appliedRaw);
  } catch (error) {
    throw new Error(
      `applied-migrations.json is not JSON — fail closed (empty/forged capture): ${safeErrorText(error)}`
    );
  }
  requireNameArray(appliedParsed, "applied-migrations.json");
  const pendingRaw = requireNonEmptyFile(
    fsModule,
    path.join(dir, "pending-migrations.json"),
    "pending-migrations.json"
  );
  let pendingParsed;
  try {
    pendingParsed = JSON.parse(pendingRaw);
  } catch (error) {
    throw new Error(
      `pending-migrations.json is not JSON — fail closed (empty/forged capture): ${safeErrorText(error)}`
    );
  }
  requireNameArray(pendingParsed, "pending-migrations.json");
  return { kind: "schema" };
}

/**
 * @param {string} dir
 * @param {{ existsSync: Function }} fsModule
 * @returns {"schema" | "ledger"}
 */
export function detectCaptureKind(dir, fsModule = fs) {
  if (fsModule.existsSync(path.join(dir, LEDGER_PENDING_FILE))) return "ledger";
  return "schema";
}

/**
 * @param {{
 *   dir: string,
 *   fsModule?: typeof fs,
 *   log?: (msg: string) => void,
 *   kind?: "schema" | "ledger",
 * }} input
 */
export function runAssertCaptureNonempty(input) {
  const fsModule = input.fsModule ?? fs;
  const log = input.log ?? console.log;
  const kind = input.kind ?? detectCaptureKind(input.dir, fsModule);
  log("NEON_REHEARSAL_CAPTURE_NONEMPTY_BEGIN");
  const result = assertTrustedCaptureContents(input.dir, fsModule, kind);
  log(`NEON_REHEARSAL_CAPTURE_NONEMPTY_KIND=${kind}`);
  log("NEON_REHEARSAL_CAPTURE_NONEMPTY_OK");
  return result;
}

function emitError(log, message) {
  log(`::error::${message}`);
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

  const pull = runPrisma(["db", "pull", "--print", "--force"]);
  assertPrismaSchema(pull.stdout);
  const schema = normalizeIntrospectedRelations(pull.stdout);
  fsModule.writeFileSync(
    path.join(dir, "pre-apply.prisma"),
    schema,
    "utf8"
  );
  if (schema !== pull.stdout) {
    // A cardinality repair is acceptable only if it describes the same live
    // database. In particular, never synthesize the composite unique index
    // suggested by P1012. --exit-code makes real Prisma fail on any SQL drift.
    const check = runPrisma([
      "migrate", "diff", "--from-config-datasource", "--to-schema",
      path.join(dir, "pre-apply.prisma"), "--script", "--exit-code",
    ]);
    if (check.status !== 0 || !isEmptyRollbackScript(check.stdout)) {
      throw new Error("normalized introspection does not match the live database");
    }
  }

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

  assertTrustedCaptureContents(dir, fsModule, "schema");

  log(`NEON_REHEARSAL_ROLLBACK_CAPTURE_APPLIED=${applied.length}`);
  log(`NEON_REHEARSAL_ROLLBACK_CAPTURE_PENDING=${pending.join(",") || "(none)"}`);
  log("NEON_REHEARSAL_ROLLBACK_CAPTURE_END");
  return { dir, pending, applied };
}

/**
 * Read the trusted git raw-diff dump. Prefer an explicit string
 * (tests); otherwise the ledger file written by apply from
 * `git diff --raw -z --no-renames --abbrev=40 HEAD..refs/pr-merge`.
 * Missing is fail closed — never fall back to filesystem-minus-live.
 * Empty (0-byte) output is a legitimate no-op diff.
 *
 * @param {{ gitRawDiff?: unknown, gitNameStatus?: unknown }} input
 * @param {{ existsSync: Function, readFileSync: Function }} fsModule
 * @param {string} dir
 * @returns {string}
 */
export function readTrustedGitRawDiff(input, fsModule, dir) {
  if (typeof input?.gitNameStatus === "string" && typeof input?.gitRawDiff !== "string") {
    throw new Error(
      "name-status diffs are not accepted — use git diff --raw -z — fail closed (pending set must be computed from a trusted git raw diff, not filesystem-minus-live)"
    );
  }
  if (typeof input?.gitRawDiff === "string") return input.gitRawDiff;
  const file = path.join(dir, LEDGER_TRUSTED_DIFF_FILE);
  if (!fsModule.existsSync(file)) {
    throw new Error(
      `${LEDGER_TRUSTED_DIFF_FILE} missing — fail closed (pending set must be computed from a trusted git raw diff, not filesystem-minus-live)`
    );
  }
  return String(fsModule.readFileSync(file, "utf8"));
}

/**
 * BEFORE trusted `prisma migrate deploy`: persist the pending PR
 * migration set from a trusted git-object diff (HEAD / workflow_sha
 * vs refs/pr-merge), not overlaid filesystem − baseline
 * `_prisma_migrations`. Fail closed when schema.prisma changed with
 * that set empty, when an already-applied migration is edited or
 * deleted, or when prisma/migrations changed with an empty added set.
 *
 * @param {{
 *   dir: string,
 *   query?: (sql: string) => Promise<{ rows: unknown[] }>,
 *   fsModule?: typeof fs,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   log?: (msg: string) => void,
 *   migrationsDir?: string,
 *   gitRawDiff?: string,
 *   cwd?: string,
 *   readGitBlob?: (oid: string) => Buffer | string,
 * }} input
 */
export async function runAttestPendingLedger(input) {
  const env = input.env ?? process.env;
  requireDatabaseUrl(env);
  const fsModule = input.fsModule ?? fs;
  const log = input.log ?? console.log;
  const dir = input.dir;
  ensureDir(fsModule, dir);

  log("NEON_REHEARSAL_LEDGER_ATTEST_BEGIN");

  const baseline = requireNonEmptyFile(
    fsModule,
    path.join(dir, LEDGER_BASELINE_SCHEMA_FILE),
    "baseline-schema.prisma"
  );
  const pr = requireNonEmptyFile(
    fsModule,
    path.join(dir, LEDGER_PR_SCHEMA_FILE),
    "pr-schema.prisma"
  );
  assertPrismaSchema(baseline);
  assertPrismaSchema(pr);

  const applied = await readAppliedMigrationNames(
    input.query,
    env.DATABASE_URL ?? ""
  );

  let pending;
  let schemaChanged;
  let blobOids;
  try {
    const rawDiff = readTrustedGitRawDiff(input, fsModule, dir);
    fsModule.writeFileSync(
      path.join(dir, LEDGER_TRUSTED_DIFF_FILE),
      rawDiff,
      "utf8"
    );
    const classified = classifyTrustedMigrationDiff({
      rawDiff,
      applied,
    });
    pending = classified.pending;
    schemaChanged = classified.schemaChanged;
    blobOids = classified.blobOids;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emitError(log, message);
    throw error;
  }

  const baselineSnapshot = await readFullLedgerSnapshot(
    input.query,
    env.DATABASE_URL ?? ""
  );
  const readBlob =
    input.readGitBlob ??
    ((oid) => readGitBlob(oid, { cwd: input.cwd ?? process.cwd() }));
  let pendingChecksums;
  try {
    pendingChecksums = pendingChecksumsFromBlobOids(pending, blobOids, readBlob);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emitError(log, message);
    throw error;
  }

  writeJson(fsModule, path.join(dir, LEDGER_PENDING_FILE), pending);
  writeJson(fsModule, path.join(dir, LEDGER_BASELINE_APPLIED_FILE), applied);
  writeJson(fsModule, path.join(dir, LEDGER_SCHEMA_CHANGED_FILE), schemaChanged);
  writeJson(fsModule, path.join(dir, LEDGER_BLOB_OIDS_FILE), blobOids);
  writeJson(fsModule, path.join(dir, LEDGER_BASELINE_SNAPSHOT_FILE), baselineSnapshot);
  writeJson(fsModule, path.join(dir, LEDGER_PENDING_CHECKSUMS_FILE), pendingChecksums);
  assertTrustedCaptureContents(dir, fsModule, "ledger");

  log(`NEON_REHEARSAL_LEDGER_SCHEMA_CHANGED=${schemaChanged}`);
  log(`NEON_REHEARSAL_LEDGER_PENDING=${pending.join(",") || "(none)"}`);
  log(`NEON_REHEARSAL_LEDGER_BASELINE_APPLIED=${applied.length}`);
  log(`NEON_REHEARSAL_LEDGER_BASELINE_ROWS=${baselineSnapshot.length}`);
  log(`NEON_REHEARSAL_LEDGER_BLOB_OIDS=${blobOids.length}`);
  log("NEON_REHEARSAL_LEDGER_ATTEST_END");
  return { pending, applied, schemaChanged, blobOids, baselineSnapshot, pendingChecksums };
}

/**
 * AFTER overlay + attest, BEFORE trusted migrate deploy: the working-tree
 * file at each attested path must be the same blob the raw diff attributed
 * to the PR.
 *
 * @param {{
 *   dir: string,
 *   fsModule?: typeof fs,
 *   log?: (msg: string) => void,
 *   cwd?: string,
 *   hashObject?: (file: string) => string,
 * }} input
 */
export function runAssertOverlayBlobOids(input) {
  const fsModule = input.fsModule ?? fs;
  const log = input.log ?? console.log;
  const dir = input.dir;
  log("NEON_REHEARSAL_OVERLAY_BLOB_BEGIN");
  assertTrustedCaptureContents(dir, fsModule, "ledger");
  const blobOids = requireBlobOidArray(
    readJson(fsModule, path.join(dir, LEDGER_BLOB_OIDS_FILE)),
    LEDGER_BLOB_OIDS_FILE
  );
  const pending = requireNameArray(
    readJson(fsModule, path.join(dir, LEDGER_PENDING_FILE)),
    LEDGER_PENDING_FILE
  );
  try {
    assertPendingCoveredByBlobOids(pending, blobOids);
    assertOverlayBlobOids(blobOids, {
      cwd: input.cwd ?? process.cwd(),
      fsModule,
      hashObject: input.hashObject,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emitError(log, message);
    throw error;
  }
  log(`NEON_REHEARSAL_OVERLAY_BLOB_OIDS=${blobOids.length}`);
  log("NEON_REHEARSAL_OVERLAY_BLOB_OK");
  log("NEON_REHEARSAL_OVERLAY_BLOB_END");
  return { blobOids };
}

// git working-tree-conversion attributes: each, when set, makes git
// materialize different bytes at checkout than the stored blob. This is the
// complete set of attributes that transform checkout bytes; `diff`, `merge`,
// `whitespace`, and the like do not affect materialization and are ignored.
export const CONVERSION_ATTRS = Object.freeze([
  "ident",
  "filter",
  "text",
  "eol",
  "crlf",
  "working-tree-encoding",
]);

/**
 * Probe the runner once for the tree-scoped check-attr option. The probe only
 * asks for an attribute on a fixed path; it neither checks out nor executes
 * content from the named tree.
 *
 * @param {string} attrSource tree-ish (e.g. refs/pr-merge)
 * @param {{ cwd?: string, spawnImpl?: typeof spawnSync }} [opts]
 * @returns {boolean}
 */
export function gitSupportsAttrSource(attrSource, opts = {}) {
  const cwd = opts.cwd ?? process.cwd();
  const spawnImpl = opts.spawnImpl ?? spawnSync;
  const result = spawnImpl(
    "git",
    [
      `--attr-source=${attrSource}`,
      "check-attr",
      "ident",
      "--",
      ".gitattributes",
    ],
    { cwd, encoding: "utf8" }
  );
  return result.status === 0;
}

/**
 * Resolve one attribute for one path as git resolves it ON the merge-ref tree
 * (the tree production checks out), not the apply runner's working tree. Fail
 * closed if the runner git cannot read attributes from a tree source.
 *
 * @param {string} attrSource tree-ish (e.g. refs/pr-merge)
 * @param {string} attr
 * @param {string} file
 * @param {{ cwd?: string, spawnImpl?: typeof spawnSync }} [opts]
 * @returns {string} the attribute value ("unset" | "unspecified" | <string>)
 */
export function checkAttrFromTree(attrSource, attr, file, opts = {}) {
  const cwd = opts.cwd ?? process.cwd();
  const spawnImpl = opts.spawnImpl ?? spawnSync;
  const result = spawnImpl(
    "git",
    [`--attr-source=${attrSource}`, "check-attr", attr, "--", file],
    { cwd, encoding: "utf8" }
  );
  if (result.status !== 0) {
    const err = String(result.stderr ?? result.stdout ?? "").trim();
    throw new Error(
      `git --attr-source check-attr failed for ${JSON.stringify(
        file
      )} (${attr})${err ? `: ${err}` : ""} — fail closed (cannot read merge-ref attributes; refusing to fall back to the apply worktree)`
    );
  }
  // Output: "<path>: <attr>: <value>\n"
  const line = String(result.stdout ?? "").trim();
  const marker = `: ${attr}: `;
  const idx = line.lastIndexOf(marker);
  if (idx < 0) {
    throw new Error(
      `git check-attr returned an unparseable line for ${JSON.stringify(
        file
      )} (${attr}): ${JSON.stringify(line)} — fail closed`
    );
  }
  return line.slice(idx + marker.length).trim();
}

/**
 * Older Git can resolve attributes from an index but not directly from a
 * named tree. Populate an isolated index from the intended committed tree,
 * then use --cached so no attribute file comes from the apply worktree.
 *
 * @param {string} attrSource tree-ish (e.g. refs/pr-merge)
 * @param {{ cwd?: string, spawnImpl?: typeof spawnSync }} [opts]
 * @returns {{ indexFile: string, cleanup: () => void }}
 */
function indexForAttrSource(attrSource, opts = {}) {
  const cwd = opts.cwd ?? process.cwd();
  const spawnImpl = opts.spawnImpl ?? spawnSync;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "conference-os-attrs-"));
  const indexFile = path.join(tempDir, "index");
  let result;
  try {
    result = spawnImpl("git", ["read-tree", attrSource], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GIT_INDEX_FILE: indexFile },
    });
  } catch (error) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    throw error;
  }
  if (result.status !== 0) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    const err = String(result.stderr ?? result.stdout ?? "").trim();
    throw new Error(
      `git read-tree failed for ${attrSource}${err ? `: ${err}` : ""} — fail closed (cannot build the committed-tree attribute index)`
    );
  }
  return {
    indexFile,
    cleanup: () => fs.rmSync(tempDir, { recursive: true, force: true }),
  };
}

/**
 * @param {string} attrSource
 * @param {string} attr
 * @param {string} file
 * @param {string} indexFile
 * @param {{ cwd?: string, spawnImpl?: typeof spawnSync }} [opts]
 * @returns {string}
 */
function checkAttrFromIndex(attrSource, attr, file, indexFile, opts = {}) {
  const cwd = opts.cwd ?? process.cwd();
  const spawnImpl = opts.spawnImpl ?? spawnSync;
  const result = spawnImpl(
    "git",
    ["check-attr", "--cached", attr, "--", file],
    {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GIT_INDEX_FILE: indexFile },
    }
  );
  if (result.status !== 0) {
    const err = String(result.stderr ?? result.stdout ?? "").trim();
    throw new Error(
      `git check-attr --cached failed for ${JSON.stringify(
        file
      )} (${attr}) in ${attrSource}${err ? `: ${err}` : ""} — fail closed (cannot read committed-tree attributes)`
    );
  }
  const line = String(result.stdout ?? "").trim();
  const marker = `: ${attr}: `;
  const idx = line.lastIndexOf(marker);
  if (idx < 0) {
    throw new Error(
      `git check-attr --cached returned an unparseable line for ${JSON.stringify(
        file
      )} (${attr}) in ${attrSource}: ${JSON.stringify(line)} — fail closed`
    );
  }
  return line.slice(idx + marker.length).trim();
}

/**
 * Every canonical migration.sql and migration_lock.toml that PRODUCTION
 * materializes from prisma/migrations in the given tree. Enumerated from the
 * tree itself (git ls-tree), NOT the changed/ledger set — an ancestor
 * `.gitattributes` can target an UNCHANGED migration_lock.toml that never
 * appears in the diff, and production still checks it out transformed.
 *
 * @param {string} attrSource tree-ish (e.g. refs/pr-merge)
 * @param {{ cwd?: string, spawnImpl?: typeof spawnSync }} [opts]
 * @returns {string[]} allowlisted migration file paths in the tree
 */
export function listConsumedMigrationFiles(attrSource, opts = {}) {
  const cwd = opts.cwd ?? process.cwd();
  const spawnImpl = opts.spawnImpl ?? spawnSync;
  const result = spawnImpl(
    "git",
    ["ls-tree", "-r", "-z", "--name-only", attrSource, "--", "prisma/migrations"],
    { cwd, encoding: "utf8" }
  );
  if (result.status !== 0) {
    const err = String(result.stderr ?? result.stdout ?? "").trim();
    throw new Error(
      `git ls-tree failed for ${attrSource}${err ? `: ${err}` : ""} — fail closed`
    );
  }
  const out = [];
  for (const raw of String(result.stdout ?? "").split("\0")) {
    const file = raw.trim();
    if (!file) continue;
    const info = migrationPathKind(file);
    if (info.kind === "migration" || info.kind === "lock") {
      out.push(info.path);
    }
  }
  out.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return out;
}

/**
 * Fail closed if any migration file production consumes resolves a
 * working-tree-conversion attribute in the merge-ref tree. This closes the
 * checkout-transformation class end-to-end: a `.gitattributes` (root, prisma/,
 * or nested) ident / eol / text / crlf / filter / working-tree-encoding rule
 * would make production check out different bytes than the gate tested. It asks
 * git for the END STATE on refs/pr-merge over EVERY consumed migration file
 * (not just the changed/ledger set), so split-PR, pre-existing, and
 * unchanged-file attribute targeting all fail closed. Only "unspecified" is a
 * safe value; anything else (a set value, or a literal "unset") fails closed.
 *
 * @param {{ attrSource?: string, cwd?: string, spawnImpl?: typeof spawnSync }} [opts]
 */
export function assertNoConversionAttrs(opts = {}) {
  const attrSource = opts.attrSource ?? "refs/pr-merge";
  const cwd = opts.cwd ?? process.cwd();
  const spawnImpl = opts.spawnImpl ?? spawnSync;
  const files = listConsumedMigrationFiles(attrSource, { cwd, spawnImpl });
  const supportsAttrSource = gitSupportsAttrSource(attrSource, {
    cwd,
    spawnImpl,
  });
  const fallback = supportsAttrSource
    ? null
    : indexForAttrSource(attrSource, { cwd, spawnImpl });
  try {
    for (const file of files) {
      for (const attr of CONVERSION_ATTRS) {
        const value = supportsAttrSource
          ? checkAttrFromTree(attrSource, attr, file, { cwd, spawnImpl })
          : checkAttrFromIndex(
              attrSource,
              attr,
              file,
              fallback.indexFile,
              { cwd, spawnImpl }
            );
        if (value !== "unspecified") {
          throw new Error(
            `consumed migration file ${JSON.stringify(
              file
            )} has a working-tree attribute set in ${attrSource}: ${attr}=${JSON.stringify(
              value
            )} — fail closed (production checkout would materialize different bytes than the gate tested)`
          );
        }
      }
    }
  } finally {
    fallback?.cleanup();
  }
}

/**
 * AFTER attest, BEFORE deploy, on the trusted apply runner (refs/pr-merge is
 * fetched there): no migration file production consumes is under a working-tree
 * attribute in the merge-ref tree. Enumerates the tree, not the ledger.
 *
 * @param {{
 *   attrSource?: string,
 *   cwd?: string,
 *   spawnImpl?: typeof spawnSync,
 *   log?: (msg: string) => void,
 * }} input
 */
export function runAssertNoConversionAttrs(input = {}) {
  const log = input.log ?? console.log;
  const attrSource = input.attrSource ?? "refs/pr-merge";
  const cwd = input.cwd ?? process.cwd();
  log("NEON_REHEARSAL_ATTR_BEGIN");
  let files;
  try {
    files = listConsumedMigrationFiles(attrSource, {
      cwd,
      spawnImpl: input.spawnImpl,
    });
    assertNoConversionAttrs({ attrSource, cwd, spawnImpl: input.spawnImpl });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emitError(log, message);
    throw error;
  }
  log(`NEON_REHEARSAL_ATTR_CHECKED=${files.length}`);
  log("NEON_REHEARSAL_ATTR_OK");
  log("NEON_REHEARSAL_ATTR_END");
  return { files };
}

/**
 * AFTER deploy / in verify: every attested pending migration is
 * recorded applied, and the live delta equals that set exactly.
 *
 * @param {{
 *   dir: string,
 *   query?: (sql: string) => Promise<{ rows: unknown[] }>,
 *   fsModule?: typeof fs,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   log?: (msg: string) => void,
 * }} input
 */
export async function runAssertLedgerApplied(input) {
  const env = input.env ?? process.env;
  requireDatabaseUrl(env);
  const fsModule = input.fsModule ?? fs;
  const log = input.log ?? console.log;
  const dir = input.dir;

  log("NEON_REHEARSAL_LEDGER_APPLIED_BEGIN");
  assertTrustedCaptureContents(dir, fsModule, "ledger");
  const pending = requireNameArray(
    readJson(fsModule, path.join(dir, LEDGER_PENDING_FILE)),
    LEDGER_PENDING_FILE
  );
  const baselineApplied = requireNameArray(
    readJson(fsModule, path.join(dir, LEDGER_BASELINE_APPLIED_FILE)),
    LEDGER_BASELINE_APPLIED_FILE
  );
  const persistedOids = requireBlobOidArray(
    readJson(fsModule, path.join(dir, LEDGER_BLOB_OIDS_FILE)),
    LEDGER_BLOB_OIDS_FILE
  );
  try {
    const rawDiff = readTrustedGitRawDiff({}, fsModule, dir);
    const classified = classifyTrustedMigrationDiff({
      rawDiff,
      applied: baselineApplied,
    });
    if (classified.pending.join("\0") !== pending.join("\0")) {
      throw new Error(
        "attested pending set does not match the trusted raw diff — fail closed"
      );
    }
    assertBlobOidSetsEqual(classified.blobOids, persistedOids);
    assertPendingCoveredByBlobOids(pending, persistedOids);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emitError(log, message);
    throw error;
  }
  const rows = await readLedgerRows(input.query, env.DATABASE_URL ?? "");
  try {
    assertPendingMigrationsApplied(pending, rows);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emitError(log, message);
    throw error;
  }
  const liveApplied = await readAppliedMigrationNames(
    input.query,
    env.DATABASE_URL ?? ""
  );
  try {
    assertExactPendingDelta({ baselineApplied, liveApplied, pending });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emitError(log, message);
    throw error;
  }
  const baselineSnapshot = requireLedgerSnapshot(
    readJson(fsModule, path.join(dir, LEDGER_BASELINE_SNAPSHOT_FILE)),
    LEDGER_BASELINE_SNAPSHOT_FILE
  );
  const pendingChecksums = requirePendingChecksums(
    readJson(fsModule, path.join(dir, LEDGER_PENDING_CHECKSUMS_FILE)),
    pending
  );
  const liveSnapshot = await readFullLedgerSnapshot(
    input.query,
    env.DATABASE_URL ?? ""
  );
  try {
    assertAppliedFullLedger(
      baselineSnapshot,
      liveSnapshot,
      pendingChecksums,
      pending
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emitError(log, message);
    throw error;
  }
  log(`NEON_REHEARSAL_LEDGER_APPLIED=${pending.join(",") || "(none)"}`);
  log("NEON_REHEARSAL_LEDGER_APPLIED_OK");
  log("NEON_REHEARSAL_LEDGER_APPLIED_END");
  return { pending, liveApplied };
}

/**
 * AFTER rollback: DELETE attested pending rows and require the live
 * applied set equals the pre-apply baseline.
 *
 * @param {{
 *   dir: string,
 *   query?: (sql: string) => Promise<{ rows: unknown[] }>,
 *   fsModule?: typeof fs,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   log?: (msg: string) => void,
 * }} input
 */
export async function runRestoreLedger(input) {
  const env = input.env ?? process.env;
  requireDatabaseUrl(env);
  const fsModule = input.fsModule ?? fs;
  const log = input.log ?? console.log;
  const dir = input.dir;

  log("NEON_REHEARSAL_LEDGER_RESTORE_BEGIN");
  if (typeof input.query !== "function") {
    throw new Error(
      "cannot restore the migration ledger without a database query — fail closed"
    );
  }
  assertTrustedCaptureContents(dir, fsModule, "ledger");
  const pending = requireNameArray(
    readJson(fsModule, path.join(dir, LEDGER_PENDING_FILE)),
    LEDGER_PENDING_FILE
  );
  const baselineApplied = requireNameArray(
    readJson(fsModule, path.join(dir, LEDGER_BASELINE_APPLIED_FILE)),
    LEDGER_BASELINE_APPLIED_FILE
  );
  const baselineSnapshot = requireLedgerSnapshot(
    readJson(fsModule, path.join(dir, LEDGER_BASELINE_SNAPSHOT_FILE)),
    LEDGER_BASELINE_SNAPSHOT_FILE
  );
  const pendingChecksums = requirePendingChecksums(
    readJson(fsModule, path.join(dir, LEDGER_PENDING_CHECKSUMS_FILE)),
    pending
  );

  // Both independently persisted views must describe the same pre-apply ledger
  // before any write. In particular, a shape-valid but contradictory applied
  // name set must not be discovered only after the restore commits.
  assertAppliedSetEquals(
    baselineSnapshot.filter((row) => row.finished && !row.rolledBack).map((row) => row.name),
    baselineApplied,
    "pre-apply applied set"
  );
  let deleted = 0;
  let liveApplied = [];
  try {
    deleted = await withLedgerTransaction(input.query, async () => {
      const liveSnapshot = await readFullLedgerSnapshot(
        input.query,
        env.DATABASE_URL ?? ""
      );
      const newIds = assertAppliedFullLedger(
        baselineSnapshot,
        liveSnapshot,
        pendingChecksums,
        pending
      );
      const deleteSql = sqlForLedgerDeleteIds(newIds);
      if (deleteSql) {
        await input.query(deleteSql);
      }
      const restoredSnapshot = await readFullLedgerSnapshot(
        input.query,
        env.DATABASE_URL ?? ""
      );
      assertRestoredFullLedger(baselineSnapshot, restoredSnapshot);
      liveApplied = await readAppliedMigrationNames(
        input.query,
        env.DATABASE_URL ?? ""
      );
      assertAppliedSetEquals(liveApplied, baselineApplied, "pre-apply applied set");
      return newIds.length;
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emitError(log, message);
    throw error;
  }
  log(`NEON_REHEARSAL_LEDGER_RESTORE_DELETED=${deleted}`);
  log("NEON_REHEARSAL_LEDGER_RESTORED_OK");
  log("NEON_REHEARSAL_LEDGER_RESTORE_END");
  return { pending, liveApplied };
}

/**
 * @param {{
 *   dir: string,
 *   postApplyDir?: string,
 *   runPrisma?: PrismaRunner,
 *   query?: (sql: string) => Promise<{ rows: unknown[] }>,
 *   fsModule?: typeof fs,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   log?: (msg: string) => void,
 *   now?: () => number,
 *   stepSummaryPath?: string,
 * }} input
 */
/**
 * Prisma "migrate diff" only knows indexes modeled in schema.prisma. Raw-SQL
 * indexes (expression indexes such as lower("email"), partial indexes) created
 * by migrations survive the generated rollback, so the pg-catalog comparison
 * fails with "post-rollback schema does not match pre-apply (pg-catalog)".
 * Return DROP statements for every live public index that the pre-apply
 * catalog capture does not contain. Only plain indexes are dropped: an index
 * that backs a constraint is left in place so verification still fails closed
 * on unexpected drift.
 */
export function residualIndexDropStatements(preCatalog, liveCatalog) {
  const key = (row) => JSON.stringify([row.tablename, row.indexname]);
  const before = new Set((preCatalog?.indexes ?? []).map(key));
  const quote = (id) => '"' + String(id).replaceAll('"', '""') + '"';
  return (liveCatalog?.indexes ?? [])
    .filter((row) => !before.has(key(row)))
    .filter((row) => row.tablename !== "_prisma_migrations")
    .filter((row) => row.backs_constraint !== true)
    .map((row) => ({
      tablename: row.tablename,
      indexname: row.indexname,
      sql: "DROP INDEX IF EXISTS " + quote("public") + "." + quote(row.indexname),
    }));
}

export const CATALOG_INDEXES_WITH_CONSTRAINT_SQL = [
  "SELECT i.tablename, i.indexname, i.indexdef,",
  "  EXISTS (",
  "    SELECT 1 FROM pg_constraint con",
  "    JOIN pg_class ic ON ic.oid = con.conindid",
  "    JOIN pg_namespace n ON n.oid = ic.relnamespace",
  "    WHERE n.nspname = 'public' AND ic.relname = i.indexname",
  "  ) AS backs_constraint",
  "FROM pg_indexes i",
  "WHERE i.schemaname = 'public'",
  "  AND i.tablename <> '_prisma_migrations'",
  "ORDER BY 1, 2",
].join(String.fromCharCode(10));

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

  let executed = !isEmptyRollbackScript(sanitized.sql);
  if (executed) {
    runPrisma(["db", "execute", "--file", path.join(dir, "rollback.sql")]);
  } else {
    log("NEON_REHEARSAL_ROLLBACK_SQL_EMPTY — nothing to execute");
  }

  // Drop raw-SQL indexes the generated rollback cannot see (see
  // residualIndexDropStatements). Only when this PR's migrations were applied.
  let residualDropped = 0;
  const residualPreCatalogPath = path.join(dir, "pre-apply-catalog.json");
  if (
    input.query &&
    migrations.length > 0 &&
    fsModule.existsSync(residualPreCatalogPath)
  ) {
    const liveIndexes = await input.query(CATALOG_INDEXES_WITH_CONSTRAINT_SQL);
    const residual = residualIndexDropStatements(
      readJson(fsModule, residualPreCatalogPath),
      { indexes: liveIndexes.rows },
    );
    for (const item of residual) {
      await input.query(item.sql);
      residualDropped += 1;
      // JSON-encode PR-controlled catalog names so they stay single-line data
      // and cannot forge rollback evidence records or workflow directives.
      log(
        "NEON_REHEARSAL_ROLLBACK_RESIDUAL_INDEX_DROPPED=" +
          JSON.stringify(item.tablename + "." + item.indexname),
      );
    }
    if (residualDropped > 0) executed = true;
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

  // Some migrations are legitimately empty (e.g. a schema.prisma doc-comment
  // with no DDL — schema-migration-guard still requires a migration file for
  // any schema.prisma change, so it exists with intentionally no SQL). Prisma
  // still records such a migration as applied, so the observed
  // `_prisma_migrations` delta is non-empty even though nothing was ever
  // reversible. Detecting that from the rollback script alone is not safe:
  // an add-then-drop across two migrations in the same PR can *also*
  // net-diff to empty while each individual migration plainly needs rollback
  // verification. The independent, robust signal is whether `apply`'s own
  // migrate deploy changed anything at all — comparing the trusted pre-apply
  // capture (this dir) against the trusted post-apply capture (a SEPARATE
  // job's capture, uploaded/downloaded as its own artifact) rather than
  // re-deriving the same information from the reverse-diff this function
  // just generated.
  let applyCausedNoDrift = false;
  if (input.postApplyDir) {
    const postApplySqlPath = path.join(input.postApplyDir, "pre-apply-schema.sql");
    if (!fsModule.existsSync(postApplySqlPath)) {
      throw new Error(
        `--post-apply-dir given but ${postApplySqlPath} is missing — the apply-side capture must run before rollback (fail closed; cannot verify emptiness without it)`
      );
    }
    const postApplySql = fsModule.readFileSync(postApplySqlPath, "utf8");
    applyCausedNoDrift = diffSchemaSql(preSql, postApplySql).equal;
    log(`NEON_REHEARSAL_ROLLBACK_APPLY_CAUSED_NO_DRIFT=${applyCausedNoDrift}`);
  }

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
  } else if (!executed && migrations.length > 0 && !applyCausedNoDrift) {
    result = "FAIL";
    error =
      `observed _prisma_migrations delta is non-empty (${migrations.length}) but rollback SQL was not executed — RESULT=SKIP is not a verified undo when the _prisma_migrations delta is non-empty` +
      (input.postApplyDir
        ? " (checked: apply's own migrate deploy did change the schema, so this is not the intentionally-empty-migration case)"
        : " (--post-apply-dir not given, so an intentionally-empty migration cannot be distinguished from a masked change; fail closed)");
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

/**
 * Positive attestation (#1529): the live COW-branch schema must equal a
 * trusted post-apply capture BEFORE rollback. A no-op or tampered apply
 * leaves the branch at the clean baseline, which cannot match a capture
 * taken after trusted `prisma migrate deploy` of the PR's SQL.
 *
 * Compares the Prisma SQL dump and the supplemental pg catalog — the
 * same surfaces rollback uses. Missing capture files fail closed.
 *
 * @param {{
 *   dir: string,
 *   runPrisma?: PrismaRunner,
 *   query?: (sql: string) => Promise<{ rows: unknown[] }>,
 *   fsModule?: typeof fs,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   log?: (msg: string) => void,
 * }} input
 */
export async function runAssertLiveMatches(input) {
  const env = input.env ?? process.env;
  requireDatabaseUrl(env);
  const fsModule = input.fsModule ?? fs;
  const log = input.log ?? console.log;
  const runPrisma = input.runPrisma ?? createPrismaRunner({ env });
  const dir = input.dir;

  log(LIVE_MATCH_BEGIN);

  assertTrustedCaptureContents(dir, fsModule, "schema");

  const expectedSqlPath = path.join(dir, "pre-apply-schema.sql");
  const expectedCatalogPath = path.join(dir, "pre-apply-catalog.json");
  if (!input.query) {
    throw new Error(
      "catalog comparison requires a DB connection — fail closed (live == trusted post-apply cannot be skipped)"
    );
  }

  const dump = runPrisma([
    "migrate",
    "diff",
    "--from-empty",
    "--to-config-datasource",
    "--script",
  ]);
  fsModule.writeFileSync(
    path.join(dir, "live-schema.sql"),
    normalizeSchemaSql(dump.stdout),
    "utf8"
  );
  const expectedSql = fsModule.readFileSync(expectedSqlPath, "utf8");
  const sqlDiff = diffSchemaSql(expectedSql, dump.stdout);

  const liveCatalog = await captureCatalog({ query: input.query });
  writeJson(fsModule, path.join(dir, "live-catalog.json"), liveCatalog);
  const catalogDiff = diffCatalogs(
    readJson(fsModule, expectedCatalogPath),
    liveCatalog
  );

  const mismatches = [];
  if (!sqlDiff.equal) mismatches.push("prisma-sql-dump");
  if (!catalogDiff.equal) mismatches.push("pg-catalog");

  if (mismatches.length > 0) {
    const diffParts = [];
    if (!sqlDiff.equal) {
      diffParts.push("prisma-sql-dump:");
      diffParts.push(sqlDiff.unified);
    }
    if (!catalogDiff.equal) {
      diffParts.push("pg-catalog:");
      diffParts.push(catalogDiff.unified);
    }
    const indented = String(diffParts.join("\n"))
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((line) => `  ${line}`)
      .join("\n");
    log(`NEON_REHEARSAL_LIVE_MATCH_RESULT=FAIL`);
    log(indented);
    log(LIVE_MATCH_END);
    throw new Error(
      `live schema does not match trusted post-apply capture (${mismatches.join(", ")}) — the rehearsal did not apply as claimed`
    );
  }

  log("NEON_REHEARSAL_LIVE_MATCH_RESULT=PASS");
  log(LIVE_MATCH_END);
  return { equal: true };
}

function usage() {
  return `Usage:
  node scripts/neon-rehearsal-rollback.mjs capture --dir /tmp/rehearsal-rollback
  node scripts/neon-rehearsal-rollback.mjs assert-capture-nonempty --dir /tmp/rehearsal-rollback
  node scripts/neon-rehearsal-rollback.mjs attest-pending-ledger --dir /tmp/rehearsal-ledger
  node scripts/neon-rehearsal-rollback.mjs assert-overlay-blob-oids --dir /tmp/rehearsal-ledger
  node scripts/neon-rehearsal-rollback.mjs assert-ledger-applied --dir /tmp/rehearsal-ledger
  node scripts/neon-rehearsal-rollback.mjs assert-live-matches --dir /tmp/rehearsal-post-apply
  node scripts/neon-rehearsal-rollback.mjs rollback --dir /tmp/rehearsal-rollback
  node scripts/neon-rehearsal-rollback.mjs restore-ledger --dir /tmp/rehearsal-ledger

capture must run on the Neon COW branch (pre-apply before trusted migrate
deploy; post-apply after it). assert-capture-nonempty must run on every
capture the gate trusts. attest-pending-ledger must run in apply AFTER
the PR migrations overlay and BEFORE migrate deploy. assert-overlay-blob-oids
must run AFTER attest and BEFORE migrate deploy so the gate tests the
bytes the raw diff attributed to the PR. assert-ledger-applied must run
AFTER deploy and again in verify (and re-asserts the persisted blob OID
set against the trusted raw dump). assert-live-matches must run in verify
BEFORE rollback and must point at the trusted post-apply capture, not the
clean baseline. rollback then restore-ledger must run AFTER unit tests
and BEFORE the always() branch delete.
`;
}

/**
 * @param {string[]} argv
 * @param {{
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   fsModule?: typeof fs,
 *   runPrisma?: PrismaRunner,
 *   ClientImpl?: typeof pg.Client,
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
  if (!KNOWN_COMMANDS.includes(opts.command)) {
    throw new Error(`Unknown command: ${opts.command}`);
  }

  const env = deps.env ?? process.env;
  if (opts.command === "assert-capture-nonempty") {
    runAssertCaptureNonempty({
      dir: opts.dir,
      fsModule: deps.fsModule,
      log: deps.log,
    });
    return 0;
  }
  if (opts.command === "assert-overlay-blob-oids") {
    runAssertOverlayBlobOids({
      dir: opts.dir,
      fsModule: deps.fsModule,
      log: deps.log,
    });
    return 0;
  }
  if (opts.command === "assert-no-conversion-attrs") {
    runAssertNoConversionAttrs({
      log: deps.log,
    });
    return 0;
  }

  const databaseUrl = requireDatabaseUrl(env);
  // Both consumers must accept the target before any injected or real connection.
  prismaDatabaseUrl(databaseUrl);
  let query;
  let end = async () => {};
  if (deps.connect) {
    const client = await deps.connect(databaseUrl);
    query = (sql) => client.query(sql);
    end = () => client.end();
  } else {
    const client = createPgClient(databaseUrl, { ClientImpl: deps.ClientImpl });
    try {
      await client.connect();
    } catch (error) {
      try { await client.end(); } catch { /* Preserve the connection failure. */ }
      throw safeDatabaseConnectionError(error);
    }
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
    if (opts.command === "attest-pending-ledger") {
      await runAttestPendingLedger({
        dir: opts.dir,
        query,
        fsModule: deps.fsModule,
        env,
        log: deps.log,
      });
      return 0;
    }
    if (opts.command === "assert-ledger-applied") {
      await runAssertLedgerApplied({
        dir: opts.dir,
        query,
        fsModule: deps.fsModule,
        env,
        log: deps.log,
      });
      return 0;
    }
    if (opts.command === "assert-live-matches") {
      await runAssertLiveMatches({
        dir: opts.dir,
        runPrisma: deps.runPrisma,
        query,
        fsModule: deps.fsModule,
        env,
        log: deps.log,
      });
      return 0;
    }
    if (opts.command === "restore-ledger") {
      await runRestoreLedger({
        dir: opts.dir,
        query,
        fsModule: deps.fsModule,
        env,
        log: deps.log,
      });
      return 0;
    }
    await runRollback({
      dir: opts.dir,
      postApplyDir: opts.postApplyDir,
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

const invokedDirectly = isMainModule(import.meta.url);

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
