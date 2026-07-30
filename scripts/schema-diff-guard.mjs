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
  { name: "DROP MATERIALIZED VIEW", re: /\bDROP\s+MATERIALIZED\s+VIEW\b/i },
  { name: "DROP VIEW", re: /\bDROP\s+VIEW\b/i },
  { name: "DROP OWNED", re: /\bDROP\s+OWNED\b/i },
  { name: "TRUNCATE", re: /\bTRUNCATE\b/i },
  { name: "DROP COLUMN", re: /\bDROP\s+COLUMN\b/i },
  { name: "DROP CONSTRAINT", re: /\bDROP\s+CONSTRAINT\b/i },
  { name: "ALTER COLUMN TYPE", re: /\bALTER\s+COLUMN\b[\s\S]*\bTYPE\b/i },
  { name: "RENAME COLUMN", re: /\bRENAME\s+COLUMN\b/i },
  { name: "RENAME TO", re: /\bRENAME\s+TO\b/i },
  // DELETE without WHERE is data destruction; with WHERE is still rejected for migrations.
  // Anchored so a harmless `ON DELETE RESTRICT`/`ON UPDATE CASCADE` foreign-key
  // clause elsewhere in an ALTER TABLE statement doesn't false-positive.
  // classifyDestructiveStatement() recurses into any leading `WITH ... AS (...)`
  // CTE prologue (both its bodies and its trailing command) so
  // `WITH x AS (...) DELETE FROM ...` and `WITH x AS (DELETE FROM ...) SELECT ...`
  // both still hit this anchor on the sub-statement that actually starts with it.
  { name: "DELETE", re: /^\s*DELETE\s+FROM\b/i },
  {
    name: "UPDATE without WHERE",
    re: /^\s*UPDATE\b[\s\S]*\bSET\b(?![\s\S]*\bWHERE\b)/i,
  },
];

/**
 * Parse a leading `WITH [RECURSIVE] name [(cols)] AS ( body ) [, ...]`
 * common table expression prologue.
 *
 * PostgreSQL allows a CTE `body` to itself be INSERT/UPDATE/DELETE (a
 * "data-modifying CTE"), not just SELECT — `WITH gone AS (DELETE FROM "T"
 * RETURNING *) SELECT * FROM gone` really does delete rows. So this returns
 * both the raw text of every top-level CTE body (to be re-classified
 * recursively) and the trailing command after the CTE list (DELETE, UPDATE,
 * INSERT, SELECT, MERGE) so the existing anchored patterns still catch
 * `WITH x AS (...) DELETE FROM ...`.
 *
 * Returns `null` if the input doesn't start with WITH or the structure can't
 * be located. Paren/quote tracking mirrors splitOutsideQuotes so nested
 * CTEs and string literals containing parens/commas don't confuse the scan.
 */
export function parseCtePrologue(statement) {
  const trimmed = statement.replace(/^\s+/, "");
  const leadMatch = trimmed.match(/^WITH\s+(RECURSIVE\s+)?/i);
  if (!leadMatch) return null;

  const bodies = [];
  let bodyStart = -1;
  let index = leadMatch[0].length;
  let singleQuoted = false;
  let doubleQuoted = false;
  let parens = 0;

  while (index < trimmed.length) {
    const character = trimmed[index];
    const next = trimmed[index + 1];

    if (singleQuoted) {
      if (character === "'" && next === "'") {
        index += 2;
        continue;
      }
      if (character === "'") singleQuoted = false;
      index += 1;
      continue;
    }

    if (doubleQuoted) {
      if (character === '"' && next === '"') {
        index += 2;
        continue;
      }
      if (character === '"') doubleQuoted = false;
      index += 1;
      continue;
    }

    if (character === "'") {
      singleQuoted = true;
      index += 1;
      continue;
    }

    if (character === '"') {
      doubleQuoted = true;
      index += 1;
      continue;
    }

    if (character === "(") {
      // A "(" opening at depth 0 right after `AS` (optionally `AS MATERIALIZED`
      // / `AS NOT MATERIALIZED`, both valid PostgreSQL CTE syntax) starts a CTE
      // body; other depth-0 "(" (e.g. a column list `name(col1, col2) AS (...)`)
      // do not.
      if (
        parens === 0 &&
        /\bAS(\s+(NOT\s+)?MATERIALIZED)?\s*$/i.test(trimmed.slice(0, index))
      ) {
        bodyStart = index + 1;
      }
      parens += 1;
      index += 1;
      continue;
    }

    if (character === ")") {
      parens = Math.max(0, parens - 1);
      if (parens === 0 && bodyStart !== -1) {
        bodies.push(trimmed.slice(bodyStart, index));
        bodyStart = -1;
      }
      index += 1;
      continue;
    }

    if (parens === 0) {
      if (character === "," || /\s/.test(character)) {
        index += 1;
        continue;
      }
      const rest = trimmed.slice(index);
      if (/^(DELETE|UPDATE|INSERT|SELECT|MERGE)\b/i.test(rest)) {
        return { bodies, trailing: rest };
      }
    }

    index += 1;
  }

  return { bodies, trailing: null };
}

/**
 * Classify a single SQL statement as destructive (returns reason) or null.
 * Recurses into CTE bodies (`WITH x AS (DELETE FROM ...) SELECT ...` is a
 * real data-modifying CTE, not just its trailing SELECT) and into the
 * trailing command after a CTE list, so `WITH ... AS (...) DELETE FROM ...`
 * can't dodge the anchored DELETE/UPDATE patterns by prefixing a CTE.
 */
export function classifyDestructiveStatement(statement, depth = 0) {
  const normalized = statement.trim();
  if (!normalized || normalized.startsWith("--")) return null;

  for (const { name, re } of DESTRUCTIVE_SQL_PATTERNS) {
    if (re.test(normalized)) return name;
  }

  // Guard against pathological/malicious nesting; real migrations don't
  // nest CTEs anywhere near this deep.
  if (depth >= 20) return null;

  if (/^WITH\b/i.test(normalized)) {
    const prologue = parseCtePrologue(normalized);
    if (prologue) {
      for (const body of prologue.bodies) {
        const bodyReason = classifyDestructiveStatement(body, depth + 1);
        if (bodyReason) return bodyReason;
      }
      if (prologue.trailing) {
        const trailingReason = classifyDestructiveStatement(
          prologue.trailing,
          depth + 1
        );
        if (trailingReason) return trailingReason;
      }
    }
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

