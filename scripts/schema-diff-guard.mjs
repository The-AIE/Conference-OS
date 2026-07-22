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
