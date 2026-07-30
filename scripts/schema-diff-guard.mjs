/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

function stripSqlComments(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--.*$/gm, " ");
}

function splitOutsideQuotes(input, delimiter) {
  const parts = [];
  let current = "";
  let singleQuoted = false;
  let doubleQuoted = false;
  let parentheses = 0;

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    const next = input[index + 1];

    if (singleQuoted) {
      current += character;
      if (character === "'" && next === "'") {
        current += next;
        index += 1;
      } else if (character === "'") {
        singleQuoted = false;
      }
      continue;
    }

    if (doubleQuoted) {
      current += character;
      if (character === '"' && next === '"') {
        current += next;
        index += 1;
      } else if (character === '"') {
        doubleQuoted = false;
      }
      continue;
    }

    if (character === "'") {
      singleQuoted = true;
      current += character;
      continue;
    }

    if (character === '"') {
      doubleQuoted = true;
      current += character;
      continue;
    }

    if (character === "(") {
      parentheses += 1;
    } else if (character === ")") {
      parentheses = Math.max(0, parentheses - 1);
    }

    if (character === delimiter && parentheses === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }

    current += character;
  }

  if (current.trim()) {
    parts.push(current.trim());
  }

  return parts;
}

export function splitSqlStatements(sql) {
  return splitOutsideQuotes(stripSqlComments(sql), ";").filter(Boolean);
}

function classifyAlterTable(statement) {
  const match = statement.match(
    /^ALTER\s+TABLE\s+(?:"(?:[^"]|"")*"|[^\s]+)\s+([\s\S]+)$/i
  );

  if (!match) {
    return null;
  }

  const clauses = splitOutsideQuotes(match[1], ",");
  if (clauses.length === 0) {
    return null;
  }

  for (const clause of clauses) {
    if (/^ADD\s+COLUMN\b/i.test(clause)) {
      // Optional columns are always additive. A NOT NULL column is additive
      // ONLY when a DEFAULT backfills existing rows — `ADD COLUMN x T NOT NULL
      // DEFAULT y` is safe (Postgres fills existing rows); a bare NOT NULL add
      // would fail on a non-empty table, so it stays rejected.
      if (/\bNOT\s+NULL\b/i.test(clause) && !/\bDEFAULT\b/i.test(clause)) {
        return null;
      }
      continue;
    }

    if (/^ADD\s+CONSTRAINT\b/i.test(clause)) {
      continue;
    }

    return null;
  }

  return clauses.every((clause) => /^ADD\s+COLUMN\b/i.test(clause))
    ? "add optional column"
    : "add constraint";
}

export function classifyAdditiveStatement(statement) {
  const normalized = statement.trim().replace(/\s+/g, " ");

  if (
    /^CREATE\s+TYPE\s+(?:"(?:[^"]|"")*"|[^\s]+)\s+AS\s+ENUM\s*\(/i.test(
      normalized
    )
  ) {
    return "create enum";
  }

  if (
    /^CREATE\s+TABLE\s+(?:"(?:[^"]|"")*"|[^\s]+)\s*\(/i.test(normalized)
  ) {
    return "create table";
  }

  if (/^CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(normalized)) {
    return "create index";
  }

  if (
    /^ALTER\s+TYPE\s+(?:"(?:[^"]|"")*"|[^\s]+)\s+ADD\s+VALUE\b/i.test(
      normalized
    )
  ) {
    return "add enum value";
  }

  return classifyAlterTable(normalized);
}

export function inspectSchemaDiff(sql) {
  const statements = splitSqlStatements(sql);
  const approved = [];
  const rejected = [];

  for (const statement of statements) {
    const operation = classifyAdditiveStatement(statement);
    if (operation) {
      approved.push({ operation, statement });
    } else {
      rejected.push(statement);
    }
  }

  return {
    safe: rejected.length === 0,
    approved,
    rejected,
  };
}

/**
 * Destructive SQL patterns that must never ship in a migration that leaves
 * the final Prisma schema unchanged (data-destroying / structure-destroying).
 * Used to inspect *committed migration files*, not only prisma migrate diff.
 */
const DESTRUCTIVE_SQL_PATTERNS = [
  { name: "DROP TABLE", re: /\bDROP\s+TABLE\b/i },
  { name: "DROP TYPE", re: /\bDROP\s+TYPE\b/i },
  { name: "DROP INDEX", re: /\bDROP\s+INDEX\b/i },
  { name: "DROP SCHEMA", re: /\bDROP\s+SCHEMA\b/i },
  { name: "DROP DATABASE", re: /\bDROP\s+DATABASE\b/i },
  { name: "TRUNCATE", re: /\bTRUNCATE\b/i },
  { name: "DROP COLUMN", re: /\bDROP\s+COLUMN\b/i },
  { name: "DROP CONSTRAINT", re: /\bDROP\s+CONSTRAINT\b/i },
  { name: "ALTER COLUMN TYPE", re: /\bALTER\s+COLUMN\b[\s\S]*\bTYPE\b/i },
  { name: "RENAME COLUMN", re: /\bRENAME\s+COLUMN\b/i },
  { name: "RENAME TO", re: /\bRENAME\s+TO\b/i },
  // DELETE without WHERE is data destruction; with WHERE is still rejected for migrations.
  { name: "DELETE", re: /^\s*DELETE\s+FROM\b/i },
  { name: "UPDATE without WHERE", re: /^\s*UPDATE\b[\s\S]*\bSET\b(?![\s\S]*\bWHERE\b)/i },
];

/**
 * Classify a single SQL statement as destructive (returns reason) or null.
 */
export function classifyDestructiveStatement(statement) {
  const normalized = statement.trim();
  if (!normalized || normalized.startsWith("--")) return null;
  for (const { name, re } of DESTRUCTIVE_SQL_PATTERNS) {
    if (re.test(normalized)) return name;
  }
  return null;
}

/**
 * Inspect committed migration SQL for destructive statements.
 * Fail closed: any match is rejected even if final schema would match.
 */
export function inspectMigrationSql(sql) {
  const statements = splitSqlStatements(sql);
  const rejected = [];
  const approved = [];

  for (const statement of statements) {
    const destructive = classifyDestructiveStatement(statement);
    if (destructive) {
      rejected.push({ reason: destructive, statement });
      continue;
    }
    // Prefer additive classification; unknown non-destructive statements are
    // allowed in historical migrations but flagged as "other" for reporting.
    const additive = classifyAdditiveStatement(statement);
    if (additive) {
      approved.push({ operation: additive, statement });
    } else if (statement.trim()) {
      approved.push({ operation: "other", statement });
    }
  }

  return {
    safe: rejected.length === 0,
    approved,
    rejected,
  };
}

/**
 * Read all migration.sql files under prisma/migrations and reject destructive ones.
 * @param {string} migrationsDir absolute path to prisma/migrations
 * @param {{ readFileSync: Function, readdirSync: Function, statSync: Function }} fs
 */
export function inspectCommittedMigrations(migrationsDir, fs) {
  const rejected = [];
  const scanned = [];

  let entries;
  try {
    entries = fs.readdirSync(migrationsDir, { withFileTypes: true });
  } catch {
    return { safe: true, scanned: [], rejected: [] };
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const migrationSql = `${migrationsDir}/${entry.name}/migration.sql`;
    let sql;
    try {
      sql = fs.readFileSync(migrationSql, "utf8");
    } catch {
      continue;
    }
    scanned.push(entry.name);
    const result = inspectMigrationSql(sql);
    if (!result.safe) {
      for (const item of result.rejected) {
        rejected.push({
          migration: entry.name,
          reason: item.reason,
          statement: item.statement,
        });
      }
    }
  }

  return {
    safe: rejected.length === 0,
    scanned,
    rejected,
  };
}

export function summarizeApprovedOperations(approved) {
  const counts = new Map();
  for (const { operation } of approved) {
    counts.set(operation, (counts.get(operation) ?? 0) + 1);
  }

  return [...counts.entries()]
    .map(([operation, count]) => `${operation} x${count}`)
    .join(", ");
}

export function redactDatabaseCredentials(output, databaseUrl) {
  let redacted = output.split(databaseUrl).join("[REDACTED_DATABASE_URL]");

  try {
    const parsed = new URL(databaseUrl);
    const secrets = new Set([
      parsed.username,
      parsed.password,
      decodeURIComponent(parsed.username),
      decodeURIComponent(parsed.password),
    ]);

    for (const secret of secrets) {
      if (secret.length >= 4) {
        redacted = redacted.split(secret).join("[REDACTED]");
      }
    }
  } catch {
    // The caller owns DATABASE_URL validation; exact-match redaction still ran.
  }

  return redacted;
}
