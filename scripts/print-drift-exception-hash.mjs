#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Print normalized-statement sha256 hashes for a committed migration so a
 * `prisma/schema-drift-exceptions.json` entry can be copy-pasted.
 *
 * Usage:
 *   node scripts/print-drift-exception-hash.mjs <migration-name>
 *
 * Example:
 *   node scripts/print-drift-exception-hash.mjs 20260807120000_registration_clerk_userid_nullable
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  hashNormalizedStatement,
  splitSqlStatements,
} from "./schema-diff-guard.mjs";

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

const migrationName = process.argv[2];
if (!migrationName || migrationName.startsWith("-")) {
  console.error(
    "Usage: node scripts/print-drift-exception-hash.mjs <migration-name>"
  );
  process.exit(1);
}

const sqlPath = path.join(
  repositoryRoot,
  "prisma",
  "migrations",
  migrationName,
  "migration.sql"
);

let sql;
try {
  sql = fs.readFileSync(sqlPath, "utf8");
} catch (error) {
  console.error(
    `Could not read ${sqlPath}: ${error instanceof Error ? error.message : error}`
  );
  process.exit(1);
}

const statements = splitSqlStatements(sql);
if (statements === null) {
  console.error(
    "Unparseable migration SQL (unterminated dollar-quote tag) — fail closed."
  );
  process.exit(1);
}

if (statements.length === 0) {
  console.log(`# ${migrationName}: no statements`);
  process.exit(0);
}

console.log(`# migration: ${migrationName}`);
console.log(`# statements: ${statements.length}`);
console.log("");

for (const [index, statement] of statements.entries()) {
  const normalized = statement.trim().replace(/\s+/g, " ");
  const hash = hashNormalizedStatement(statement);
  console.log(`## statement ${index + 1}`);
  console.log(`statementHash: ${hash}`);
  console.log(`normalized: ${normalized}`);
  console.log("");
  console.log(
    JSON.stringify(
      {
        migration: migrationName,
        statementHash: hash,
        approvedBy: "<name>",
        approvedAt: "<YYYY-MM-DD>",
        issue: "#NNNN",
        reason: "<why this non-additive change is safe>",
      },
      null,
      2
    )
  );
  console.log("");
}
