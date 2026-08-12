#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * CI migration lint for newly added migration SQL (#1290).
 *
 * Reuses the proven classifiers in schema-diff-guard.mjs — this is a new
 * entry point, not new SQL parsing. Rejects:
 *   - destructive statements (DROP / RENAME / type-narrowing / DELETE / …)
 *   - non-additive statements (including NOT NULL without DEFAULT)
 *
 * Escape hatches:
 *   - Classified destructive SQL requires the `migration-override` PR label
 *     (or --override / MIGRATION_OVERRIDE=1).
 *   - A matching hash-bound entry in prisma/schema-drift-exceptions.json may
 *     approve otherwise unclassified non-additive SQL, never destructive SQL.
 *
 * Only newly added migrations should be passed in from CI so historical
 * CREATE TABLE IF NOT EXISTS / DO $$ patterns that predate the classifier
 * do not fail every PR.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyAdditiveStatement,
  classifyDestructiveStatement,
  loadSchemaDriftExceptions,
  matchDriftException,
  splitSqlStatements,
} from "./schema-diff-guard.mjs";

export const MIGRATION_OVERRIDE_LABEL = "migration-override";

/**
 * @param {string | null | undefined} value
 * @returns {boolean}
 */
export function isMigrationOverrideEnabled(value) {
  if (value == null) return false;
  if (typeof value === "boolean") return value;
  const normalized = String(value).trim().toLowerCase();
  return (
    normalized === "1" ||
    normalized === "true" ||
    normalized === "yes" ||
    normalized === "on"
  );
}

/**
 * True when a label list includes the migration-override label.
 * Accepts GitHub label objects `{ name }` or bare strings.
 *
 * @param {Iterable<string | { name?: string }> | null | undefined} labels
 * @returns {boolean}
 */
export function hasMigrationOverrideLabel(labels) {
  if (!labels) return false;
  for (const entry of labels) {
    const name =
      typeof entry === "string"
        ? entry
        : entry && typeof entry.name === "string"
          ? entry.name
          : "";
    if (name === MIGRATION_OVERRIDE_LABEL) return true;
  }
  return false;
}

/**
 * Classify one statement for the CI lint gate.
 *
 * @param {string} statement
 * @param {{
 *   override?: boolean,
 *   exceptions?: Array<{ migration: string, statementHash: string, reason?: string }>,
 *   migration?: string | null,
 * }} [options]
 * @returns {{
 *   ok: boolean,
 *   operation?: string,
 *   reason?: string,
 *   statement: string,
 * }}
 */
export function lintMigrationStatement(statement, options = {}) {
  const trimmed = statement.trim();
  if (!trimmed) {
    return { ok: true, operation: "empty", statement };
  }

  const destructive = classifyDestructiveStatement(trimmed);
  if (destructive) {
    if (options.override) {
      return {
        ok: true,
        operation: `migration-override: destructive (${destructive})`,
        statement: trimmed,
      };
    }
    return {
      ok: false,
      reason: `destructive: ${destructive}`,
      statement: trimmed,
    };
  }

  const additive = classifyAdditiveStatement(trimmed);
  if (additive) {
    return { ok: true, operation: additive, statement: trimmed };
  }

  const exceptions = options.exceptions ?? [];
  const matched = matchDriftException(
    trimmed,
    exceptions,
    options.migration ?? null
  );
  if (matched) {
    const reason = matched.reason?.trim() || "approved exception";
    return {
      ok: true,
      operation: `coordinator-exempted: ${reason}`,
      statement: trimmed,
    };
  }

  if (options.override) {
    return {
      ok: true,
      operation: "migration-override: non-additive",
      statement: trimmed,
    };
  }

  return {
    ok: false,
    reason:
      "non-additive (DROP/RENAME/type-narrowing/NOT NULL without default, or SQL the additive classifier does not recognize)",
    statement: trimmed,
  };
}

/**
 * Lint a single migration.sql body.
 *
 * @param {string} sql
 * @param {{
 *   override?: boolean,
 *   exceptions?: Array<{ migration: string, statementHash: string, reason?: string }>,
 *   migration?: string | null,
 * }} [options]
 * @returns {{
 *   safe: boolean,
 *   approved: Array<{ operation: string, statement: string }>,
 *   rejected: Array<{ reason: string, statement: string }>,
 *   override: boolean,
 * }}
 */
export function lintMigrationSql(sql, options = {}) {
  const override = Boolean(options.override);
  const statements = splitSqlStatements(sql);
  if (statements === null) {
    if (override) {
      return {
        safe: true,
        approved: [
          {
            operation:
              "migration-override: unparseable migration SQL (unterminated dollar-quote)",
            statement: sql,
          },
        ],
        rejected: [],
        override,
      };
    }
    return {
      safe: false,
      approved: [],
      rejected: [
        {
          reason:
            "unparseable migration SQL (unterminated dollar-quote tag) — unclassifiable, fail closed",
          statement: sql,
        },
      ],
      override,
    };
  }

  const approved = [];
  const rejected = [];
  for (const statement of statements) {
    const result = lintMigrationStatement(statement, {
      ...options,
      override,
    });
    if (result.ok) {
      approved.push({
        operation: result.operation ?? "ok",
        statement: result.statement,
      });
    } else {
      rejected.push({
        reason: result.reason ?? "rejected",
        statement: result.statement,
      });
    }
  }

  return {
    safe: rejected.length === 0,
    approved,
    rejected,
    override,
  };
}

/**
 * Lint one or more migration.sql paths.
 *
 * @param {Array<{ path: string, sql: string, migration?: string }>} files
 * @param {{
 *   override?: boolean,
 *   exceptions?: Array<{ migration: string, statementHash: string, reason?: string }>,
 * }} [options]
 * @returns {{
 *   safe: boolean,
 *   override: boolean,
 *   scanned: string[],
 *   rejected: Array<{ migration: string, path: string, reason: string, statement: string }>,
 *   approvedCount: number,
 * }}
 */
export function lintMigrationFiles(files, options = {}) {
  const override = Boolean(options.override);
  const exceptions = options.exceptions ?? loadSchemaDriftExceptions();
  const rejected = [];
  const scanned = [];
  let approvedCount = 0;

  for (const file of files ?? []) {
    const migration =
      file.migration ??
      path.basename(path.dirname(file.path || file.migration || "unknown"));
    scanned.push(migration);
    const result = lintMigrationSql(file.sql, {
      override,
      exceptions,
      migration,
    });
    approvedCount += result.approved.length;
    for (const item of result.rejected) {
      rejected.push({
        migration,
        path: file.path ?? migration,
        reason: item.reason,
        statement: item.statement,
      });
    }
  }

  return {
    safe: rejected.length === 0,
    override,
    scanned,
    rejected,
    approvedCount,
  };
}

/**
 * Human-readable CI error lines (caller may prefix ::error::).
 *
 * @param {{
 *   rejected?: Array<{ migration?: string, reason?: string, statement?: string }>,
 * }} result
 * @returns {string[]}
 */
export function formatMigrationLintErrors(result) {
  const lines = [];
  for (const item of result.rejected ?? []) {
    const preview = (item.statement ?? "")
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 160);
    lines.push(
      `Migration lint rejected "${item.migration ?? "unknown"}": ${item.reason ?? "rejected"}. ` +
        `Statement: ${preview || "(empty)"}. ` +
        `Additive-only by default (#1290). For deliberate non-additive SQL, add the ` +
        `\`${MIGRATION_OVERRIDE_LABEL}\` label to the PR (and a hash-bound entry in ` +
        `prisma/schema-drift-exceptions.json when the deploy-time guard must accept it).`
    );
  }
  return lines;
}

/**
 * CLI: lint listed migration.sql files.
 * Usage:
 *   node scripts/migration-lint.mjs [--override] path/to/migration.sql …
 * Env:
 *   MIGRATION_OVERRIDE=1  same as --override
 */
export function parseMigrationLintArgs(argv) {
  const args = [...argv];
  let override = isMigrationOverrideEnabled(process.env.MIGRATION_OVERRIDE);
  const files = [];
  for (const arg of args) {
    if (arg === "--override") {
      override = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      return { help: true, override, files };
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${arg}`);
    }
    files.push(arg);
  }
  return { help: false, override, files };
}

function printHelp() {
  process.stdout.write(
    "Usage: node scripts/migration-lint.mjs [--override] <migration.sql>…\n" +
      "Rejects destructive / non-additive migration SQL unless --override\n" +
      `(or MIGRATION_OVERRIDE=1 / PR label \`${MIGRATION_OVERRIDE_LABEL}\`).\n`
  );
}

export function main(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseMigrationLintArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
    return;
  }

  if (parsed.help) {
    printHelp();
    return;
  }

  if (parsed.files.length === 0) {
    console.log("No migration.sql paths provided — migration lint not applicable.");
    return;
  }

  const exceptions = loadSchemaDriftExceptions();
  const fileInputs = [];
  for (const filePath of parsed.files) {
    let sql;
    try {
      sql = fs.readFileSync(filePath, "utf8");
    } catch (error) {
      console.error(
        `::error::Cannot read migration file ${filePath}: ${
          error instanceof Error ? error.message : error
        }`
      );
      process.exitCode = 1;
      return;
    }
    fileInputs.push({
      path: filePath,
      sql,
      migration: path.basename(path.dirname(path.resolve(filePath))),
    });
  }

  const result = lintMigrationFiles(fileInputs, {
    override: parsed.override,
    exceptions,
  });

  if (!result.safe) {
    for (const line of formatMigrationLintErrors(result)) {
      console.error(`::error::${line}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(
    `Migration lint OK: scanned=${result.scanned.length} approvedStatements=${result.approvedCount} override=${result.override}`
  );
  if (result.scanned.length > 0) {
    console.log(`Migrations: ${result.scanned.join(", ")}`);
  }
  if (result.override) {
    console.warn(
      `::warning::migration-override is active — non-additive / destructive SQL in this PR is allowed by label (#1290).`
    );
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main();
}
