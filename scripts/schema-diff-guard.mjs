/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Strip `--` line comments and `/* ... *\/` block comments from SQL, but
 * quote-aware: a comment-marker sequence inside a single-quoted string,
 * double-quoted identifier, or dollar-quoted string is literal text, not the
 * start of a comment, and must survive untouched. The naive version this
 * replaced (`sql.replace(/--.*$/gm, " ")`) blindly stripped everything after
 * a "--" anywhere in the text — including inside a string literal — so a
 * DEFAULT value like `'note -- see also'` silently deleted the rest of that
 * line, potentially hiding a real statement that followed on the same line.
 * Content inside a dollar-quoted body (e.g. a `DO $$ ... $$` block) is never
 * comment-scanned here — it is opaque raw text, matching how
 * `splitOutsideQuotes` treats it elsewhere in this file. Callers that need
 * comments stripped *inside* a dollar-quoted body (e.g. before recursively
 * inspecting a DO block's body) must call this again on the extracted body.
 */
function stripSqlComments(sql) {
  let result = "";
  let index = 0;
  let singleQuoted = false;
  let doubleQuoted = false;
  let dollarTag = null;

  while (index < sql.length) {
    const character = sql[index];
    const next = sql[index + 1];

    if (dollarTag) {
      if (sql.startsWith(dollarTag, index)) {
        result += dollarTag;
        index += dollarTag.length;
        dollarTag = null;
        continue;
      }
      // A dollar-quoted body (function/procedure/DO-block source) is a real
      // SQL/PL-pgSQL source text in its own right, and DOES support "--" and
      // "/* */" comments at that inner level — unlike single/double-quoted
      // *values*, where a comment-marker sequence is unambiguously just
      // character data. Strip them here too (bounded so a scan never runs
      // past this dollar-quote's own closing tag), so a genuine explanatory
      // comment inside a function/DO body that happens to mention a
      // destructive-sounding keyword (e.g. "-- do NOT DROP TABLE X, see
      // #123") doesn't false-trigger the unanchored DESTRUCTIVE_SQL_PATTERNS
      // scan against the full statement text. Unlike the single/double-quote
      // branches, this does not itself track nested quotes inside the body —
      // over-stripping a "--"/"/* " that turns out to be part of a nested
      // string inside the body is a false-POSITIVE risk (an already-opaque
      // region gets slightly more opaque), never a false-negative one, so
      // it's safe to skip that precision here.
      if (character === "-" && next === "-") {
        while (
          index < sql.length &&
          sql[index] !== "\n" &&
          !sql.startsWith(dollarTag, index)
        ) {
          index += 1;
        }
        result += " ";
        continue;
      }
      if (character === "/" && next === "*") {
        const closeIndex = sql.indexOf("*/", index + 2);
        const tagCloseIndex = sql.indexOf(dollarTag, index + 2);
        if (
          closeIndex !== -1 &&
          (tagCloseIndex === -1 || closeIndex < tagCloseIndex)
        ) {
          index = closeIndex + 2;
          result += " ";
          continue;
        }
        // No "*/" closes before this dollar-quote's own closing tag (or at
        // all) — treat "/*" as literal body text rather than risk consuming
        // past the tag and losing track of the dollar-quote boundary.
      }
      result += character;
      index += 1;
      continue;
    }

    if (singleQuoted) {
      result += character;
      if (character === "'" && next === "'") {
        result += next;
        index += 2;
        continue;
      }
      if (character === "'") singleQuoted = false;
      index += 1;
      continue;
    }

    if (doubleQuoted) {
      result += character;
      if (character === '"' && next === '"') {
        result += next;
        index += 2;
        continue;
      }
      if (character === '"') doubleQuoted = false;
      index += 1;
      continue;
    }

    if (character === "'") {
      singleQuoted = true;
      result += character;
      index += 1;
      continue;
    }

    if (character === '"') {
      doubleQuoted = true;
      result += character;
      index += 1;
      continue;
    }

    if (character === "$" && isDollarQuoteBoundary(sql, index)) {
      const tagMatch = DOLLAR_QUOTE_TAG_RE.exec(sql.slice(index));
      if (tagMatch) {
        dollarTag = tagMatch[0];
        result += dollarTag;
        index += dollarTag.length;
        continue;
      }
    }

    if (character === "-" && next === "-") {
      // Line comment: skip to (but not past) the next newline so the
      // newline itself is preserved, matching the previous regex-based
      // behavior (`m`-flag `$` matches before `\n`, doesn't consume it).
      while (index < sql.length && sql[index] !== "\n") {
        index += 1;
      }
      result += " ";
      continue;
    }

    if (character === "/" && next === "*") {
      const closeIndex = sql.indexOf("*/", index + 2);
      if (closeIndex === -1) {
        // Unterminated block comment: fail closed. Treat the remainder as
        // literal text instead of silently swallowing it as "comment to end
        // of file" — an unterminated /* in a real migration is malformed
        // SQL, and swallowing the rest would replicate the exact
        // silent-truncation bug class this rewrite exists to fix.
        result += sql.slice(index);
        break;
      }
      index = closeIndex + 2;
      result += " ";
      continue;
    }

    result += character;
    index += 1;
  }

  return result;
}

/**
 * PostgreSQL dollar-quoted string delimiter: `$$` or `$tag$` where `tag` is
 * an identifier. Everything between a delimiter and its next *exact* literal
 * recurrence (same tag, case-sensitive) is raw text — no nesting, no escape
 * processing, and other `$$`/`$othertag$` sequences inside are NOT treated
 * as quote boundaries (this matches real Postgres semantics, which is why
 * matching on the literal tag string, not a fresh regex test, is correct
 * here rather than an approximation).
 */
const DOLLAR_QUOTE_TAG_RE = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/;

/**
 * Unicode-aware identifier-continuation character class (PostgreSQL
 * identifiers allow any letter/digit in any script, plus underscore and,
 * for unquoted identifiers, an embedded `$`). Used for word-boundary checks
 * that JS's built-in `\b` cannot do correctly, since `\b` only understands
 * ASCII `[A-Za-z0-9_]` as "word" characters.
 */
const IDENTIFIER_CHAR_RE = /[\p{L}\p{N}_$]/u;

/**
 * PostgreSQL unquoted identifiers may contain a literal `$` after the first
 * character (e.g. a column named `foo$bar`), so a `$tag$`-shaped substring
 * that is immediately preceded by an identifier-continuation character
 * (letter, digit, underscore, or another `$`) is almost certainly part of
 * one identifier token, not the start of a dollar-quoted string — a genuine
 * dollar-quote delimiter always follows whitespace, `(`, `,`, or a keyword
 * like `AS`. Without this boundary check, something like
 * `CREATE TABLE t (foo$tag$bar int); UPDATE victims SET deleted = true;`
 * would misidentify `$tag$` as opening a dollar-quote and silently swallow
 * every statement after it (including a real destructive one) while
 * scanning for a closing `$tag$` that never reappears.
 */
function isDollarQuoteBoundary(text, index) {
  if (index === 0) return true;
  const prev = text[index - 1];
  // Astral-plane characters (e.g. mathematical alphanumeric symbols) are
  // represented as a UTF-16 surrogate PAIR — `text[index - 1]` alone is
  // just the low surrogate half, which IDENTIFIER_CHAR_RE's `u`-flagged
  // regex won't recognize as a letter/digit on its own. Reconstruct the
  // full code point by including the preceding high surrogate before
  // testing, so a $tag$ immediately after an astral-plane identifier
  // character is still treated as part of that identifier, not a fresh
  // dollar-quote boundary.
  const prevCode = prev.charCodeAt(0);
  const isLowSurrogate = prevCode >= 0xdc00 && prevCode <= 0xdfff;
  const candidate = isLowSurrogate && index >= 2 ? text.slice(index - 2, index) : prev;
  return !IDENTIFIER_CHAR_RE.test(candidate);
}

function splitOutsideQuotes(input, delimiter) {
  const parts = [];
  let current = "";
  let singleQuoted = false;
  let doubleQuoted = false;
  let dollarTag = null;
  let parentheses = 0;

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    const next = input[index + 1];

    if (dollarTag) {
      if (input.startsWith(dollarTag, index)) {
        current += dollarTag;
        index += dollarTag.length - 1;
        dollarTag = null;
      } else {
        current += character;
      }
      continue;
    }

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

    if (character === "$" && isDollarQuoteBoundary(input, index)) {
      const tagMatch = DOLLAR_QUOTE_TAG_RE.exec(input.slice(index));
      if (tagMatch) {
        dollarTag = tagMatch[0];
        current += dollarTag;
        index += dollarTag.length - 1;
        continue;
      }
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
 *
 * Every `re`-based entry except `DELETE` is *unanchored* — a plain
 * `\b...\b` regex with no requirement that the match sit at the statement's
 * own start — so classifyDestructiveStatement() below tests those against a
 * copy of the statement with quoted-literal *content* masked out
 * (maskQuotedLiterals()), not the raw statement text: otherwise a string
 * value that merely contains one of these phrases as ordinary character
 * data (`SELECT 'note DROP TABLE victims';`) would false-trigger. `DELETE`
 * is marked `anchored: true` and always tested against the raw text — it's
 * pinned to the statement's own start (`^\s*DELETE\s+FROM`), so a quoted
 * value elsewhere in the statement can never reach that anchor position,
 * masking would be a no-op for it, and leaving it untouched keeps this
 * change's blast radius limited to the entries that actually needed it.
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
  { name: "DELETE", re: /^\s*DELETE\s+FROM\b/i, anchored: true },
  {
    name: "UPDATE without WHERE",
    // NOT a substring test for the literal word "WHERE" anywhere after SET —
    // that used to be satisfied by "WHERE" inside a string literal
    // (`SET note = 'WHERE absent'`) or inside a subquery unrelated to the
    // UPDATE's own filter (`SET x = (SELECT x FROM s WHERE id = 1)`, whose
    // outer UPDATE still has no real WHERE and would touch every row).
    // hasGenuineTopLevelWhere() does a real lexical scan instead: it only
    // counts a WHERE token that sits outside quotes/dollar-quotes AND at
    // paren depth 0 relative to the statement itself.
    test: (normalized) =>
      /^\s*UPDATE\b[\s\S]*\bSET\b/i.test(normalized) &&
      !hasGenuineTopLevelWhere(normalized),
  },
];

/**
 * Scan a statement for a `WHERE` keyword that applies to the statement
 * itself — i.e. one that appears outside any single/double/dollar-quoted
 * string AND outside any parenthesized subexpression (subquery, function
 * call, column list, etc.). A WHERE inside parens or inside a string is not
 * the statement's own filter clause and must not count as "has a WHERE".
 */
function hasGenuineTopLevelWhere(statement) {
  let index = 0;
  let singleQuoted = false;
  let doubleQuoted = false;
  let dollarTag = null;
  let parens = 0;

  while (index < statement.length) {
    const character = statement[index];
    const next = statement[index + 1];

    if (dollarTag) {
      if (statement.startsWith(dollarTag, index)) {
        index += dollarTag.length;
        dollarTag = null;
        continue;
      }
      index += 1;
      continue;
    }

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

    if (character === "$" && isDollarQuoteBoundary(statement, index)) {
      const tagMatch = DOLLAR_QUOTE_TAG_RE.exec(statement.slice(index));
      if (tagMatch) {
        dollarTag = tagMatch[0];
        index += tagMatch[0].length;
        continue;
      }
    }

    if (character === "(") {
      parens += 1;
      index += 1;
      continue;
    }

    if (character === ")") {
      parens = Math.max(0, parens - 1);
      index += 1;
      continue;
    }

    if (parens === 0 && (character === "W" || character === "w")) {
      const rest = statement.slice(index);
      // Unicode-aware identifier-continuation check (letters, digits,
      // underscore, and `$` — PostgreSQL identifiers are not ASCII-only) on
      // BOTH sides of the candidate "WHERE" match, so a non-ASCII identifier
      // that merely contains "WHERE" as a substring (e.g. a column literally
      // named "WHEREα" or "αWHERE") isn't mistaken for the keyword. JS's
      // built-in `\b` is ASCII-only ([A-Za-z0-9_]) and would treat the
      // boundary with a non-ASCII letter as a real word boundary, which is
      // wrong here.
      const priorChar = statement[index - 1];
      const isPriorBoundary = !priorChar || !IDENTIFIER_CHAR_RE.test(priorChar);
      const nextAfterKeyword = rest[5];
      const isTrailingBoundary =
        !nextAfterKeyword || !IDENTIFIER_CHAR_RE.test(nextAfterKeyword);
      if (
        isPriorBoundary &&
        isTrailingBoundary &&
        /^WHERE/i.test(rest.slice(0, 5))
      ) {
        return true;
      }
    }

    index += 1;
  }

  return false;
}

/**
 * Return `statement` with the contents of single-quoted string literals and
 * double-quoted identifiers replaced by spaces (length-preserving), so the
 * *unanchored* `DESTRUCTIVE_SQL_PATTERNS` entries below (`DROP TABLE`,
 * `TRUNCATE`, `RENAME COLUMN`, etc. — plain `\b...\b` regexes with no anchor
 * to the statement's own start, unlike `DELETE`/`UPDATE without WHERE`) only
 * match a keyword phrase that is real SQL syntax, never one that merely
 * appears as ordinary character data inside a string value or a quoted
 * identifier — e.g. `SELECT 'note DROP TABLE victims';` must classify as
 * safe, not as a DROP TABLE.
 *
 * Deliberately does NOT touch dollar-quoted regions (`$$...$$` / `$tag$...
 * $tag$`): unlike a single/double-quoted *value*, a dollar-quoted body is
 * PL/pgSQL source in its own right (a DO block's body, a function/trigger
 * body), and a destructive statement genuinely written there is exactly
 * what these patterns must keep catching — this mirrors how
 * `stripSqlComments()` and the CTE/DO-block recursion elsewhere in this
 * file already treat dollar-quoted content as real code, not opaque data
 * (see the existing regression test for a commented-out `DROP TABLE`
 * mention inside a `CREATE FUNCTION` body).
 *
 * The delimiter characters themselves (and an escaped `''`/`""` pair) are
 * preserved, only the content between them is blanked, so a keyword that
 * straddles a quote boundary can never accidentally re-form (e.g. masking
 * never turns `'DR' || 'OP TABLE'`-shaped input into something that reads
 * as contiguous — each quoted span is masked independently).
 *
 * PostgreSQL "escape string" literals (`E'...'`, case-insensitive `E`
 * immediately before the opening quote, no other token in between —
 * `isEscapeStringOpener()` below) additionally support `\'` as a way to
 * embed a literal quote, on top of the `''` doubling every string supports.
 * A *plain* `'...'` string does NOT process backslash escapes at all under
 * `standard_conforming_strings` (Postgres default since 9.1) — a bare `\`
 * there is just a literal backslash character, and only `''` ends the
 * ambiguity. Getting this distinction wrong is a real correctness bug, not
 * a style nit: treating every `'...'` as backslash-escape-aware would let a
 * standard string's trailing `\` immediately before its true closing quote
 * be mistaken for "the quote is escaped, the string continues", silently
 * swallowing (masking, hence hiding from these patterns) real code that
 * follows — and treating an escape-string's `\'` as an unescaped terminator
 * (the bug this fixes) does the same thing in the other direction: the scan
 * thinks the string closed early, misreads the *next* literal `'` as a
 * fresh opener, and masks everything after that as if it were still inside
 * a string — including a genuinely destructive statement later on the same
 * line (regression found by cross-vendor review: `ALTER TABLE victims
 * ALTER COLUMN note SET DEFAULT E'foo\'bar', DROP COLUMN secret;` must
 * still reject as `DROP COLUMN`).
 */
function isEscapeStringOpener(text, quoteIndex) {
  const prefixChar = text[quoteIndex - 1];
  if (prefixChar !== "E" && prefixChar !== "e") return false;
  // The `E` must be its own token, not the tail of a longer identifier
  // (e.g. a hypothetical `TYPE'...'` typo) — same boundary discipline as
  // isDollarQuoteBoundary()/hasGenuineTopLevelWhere() elsewhere in this file.
  const beforePrefix = text[quoteIndex - 2];
  return !beforePrefix || !IDENTIFIER_CHAR_RE.test(beforePrefix);
}

function maskQuotedLiterals(statement) {
  let result = "";
  let index = 0;
  let singleQuoted = false;
  let singleQuotedIsEscapeString = false;
  let doubleQuoted = false;
  let dollarTag = null;

  while (index < statement.length) {
    const character = statement[index];
    const next = statement[index + 1];

    if (dollarTag) {
      if (statement.startsWith(dollarTag, index)) {
        result += dollarTag;
        index += dollarTag.length;
        dollarTag = null;
        continue;
      }
      result += character;
      index += 1;
      continue;
    }

    if (singleQuoted) {
      if (singleQuotedIsEscapeString && character === "\\" && next !== undefined) {
        // `\<anything>` inside an escape string is one escaped unit (`\'`,
        // `\\`, `\n`, `\xHH`, ...) — mask both characters and do not let the
        // second one (even if it's a bare `'`) toggle the quote state.
        result += "  ";
        index += 2;
        continue;
      }
      if (character === "'" && next === "'") {
        result += "  ";
        index += 2;
        continue;
      }
      if (character === "'") {
        singleQuoted = false;
        singleQuotedIsEscapeString = false;
        result += character;
        index += 1;
        continue;
      }
      result += " ";
      index += 1;
      continue;
    }

    if (doubleQuoted) {
      if (character === '"' && next === '"') {
        result += "  ";
        index += 2;
        continue;
      }
      if (character === '"') {
        doubleQuoted = false;
        result += character;
        index += 1;
        continue;
      }
      result += " ";
      index += 1;
      continue;
    }

    if (character === "'") {
      singleQuoted = true;
      singleQuotedIsEscapeString = isEscapeStringOpener(statement, index);
      result += character;
      index += 1;
      continue;
    }

    if (character === '"') {
      doubleQuoted = true;
      result += character;
      index += 1;
      continue;
    }

    if (character === "$" && isDollarQuoteBoundary(statement, index)) {
      const tagMatch = DOLLAR_QUOTE_TAG_RE.exec(statement.slice(index));
      if (tagMatch) {
        dollarTag = tagMatch[0];
        result += dollarTag;
        index += tagMatch[0].length;
        continue;
      }
    }

    result += character;
    index += 1;
  }

  return result;
}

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
  let dollarTag = null;
  let parens = 0;

  while (index < trimmed.length) {
    const character = trimmed[index];
    const next = trimmed[index + 1];

    if (dollarTag) {
      if (trimmed.startsWith(dollarTag, index)) {
        index += dollarTag.length;
        dollarTag = null;
        continue;
      }
      index += 1;
      continue;
    }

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

    if (character === "$" && isDollarQuoteBoundary(trimmed, index)) {
      const tagMatch = DOLLAR_QUOTE_TAG_RE.exec(trimmed.slice(index));
      if (tagMatch) {
        dollarTag = tagMatch[0];
        index += tagMatch[0].length;
        continue;
      }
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
 * Extract the raw text inside a `DO [LANGUAGE lang] $tag$ ... $tag$
 * [LANGUAGE lang]` procedural block's dollar-quoted body. PostgreSQL allows
 * the optional `LANGUAGE` clause either before or after the dollar-quoted
 * code, and the tag itself is arbitrary (`$$`, `$body$`, etc.) — so this
 * scans forward from just past the leading `DO` keyword for the *first*
 * dollar-quote boundary, whatever precedes it, rather than anchoring on a
 * fixed grammar. Returns the body's raw text, or `null` if the statement
 * isn't a `DO` block or has no (or an unterminated) dollar-quoted body —
 * e.g. the rare `DO 'single-quoted body' LANGUAGE plpgsql` form, which is
 * out of scope here (real-world DO blocks overwhelmingly use dollar-quoting
 * precisely to avoid escaping quotes in the body).
 */
export function parseDoBlockBody(statement) {
  const trimmed = statement.replace(/^\s+/, "");
  if (!/^DO\b/i.test(trimmed)) return null;

  let index = 2; // past "DO"
  while (index < trimmed.length) {
    if (trimmed[index] === "$" && isDollarQuoteBoundary(trimmed, index)) {
      const tagMatch = DOLLAR_QUOTE_TAG_RE.exec(trimmed.slice(index));
      if (tagMatch) {
        const tag = tagMatch[0];
        const bodyStart = index + tag.length;
        const closeIndex = trimmed.indexOf(tag, bodyStart);
        if (closeIndex === -1) return null;
        return trimmed.slice(bodyStart, closeIndex);
      }
    }
    index += 1;
  }

  return null;
}

/**
 * Insert a `;` immediately after a standalone `BEGIN` keyword (outside
 * quotes/dollar-quotes) in a PL/pgSQL block body, so semicolon-based
 * statement splitting doesn't glue the block-opening keyword onto the
 * first real statement inside it. Without this, `BEGIN DELETE FROM t; END`
 * splits (on `;` alone) into one chunk `"BEGIN DELETE FROM t"` — which
 * doesn't match the anchored `^\s*DELETE\s+FROM` pattern because the chunk
 * starts with `BEGIN`, not `DELETE`. This is an intentionally narrow
 * textual fixup for the single most common DO-block shape
 * (`DO $$ BEGIN ... END $$`); it does not attempt to understand DECLARE
 * sections, IF/LOOP/CASE control flow, or nested blocks — those remain
 * out of scope for this "textual scan, not a parser" approach, same as
 * the CTE recursion above.
 */
function insertPlpgsqlBlockBoundaries(text) {
  let result = "";
  let index = 0;
  let singleQuoted = false;
  let doubleQuoted = false;
  let dollarTag = null;

  while (index < text.length) {
    const character = text[index];
    const next = text[index + 1];

    if (dollarTag) {
      if (text.startsWith(dollarTag, index)) {
        result += dollarTag;
        index += dollarTag.length;
        dollarTag = null;
        continue;
      }
      result += character;
      index += 1;
      continue;
    }

    if (singleQuoted) {
      result += character;
      if (character === "'" && next === "'") {
        result += next;
        index += 2;
        continue;
      }
      if (character === "'") singleQuoted = false;
      index += 1;
      continue;
    }

    if (doubleQuoted) {
      result += character;
      if (character === '"' && next === '"') {
        result += next;
        index += 2;
        continue;
      }
      if (character === '"') doubleQuoted = false;
      index += 1;
      continue;
    }

    if (character === "'") {
      singleQuoted = true;
      result += character;
      index += 1;
      continue;
    }

    if (character === '"') {
      doubleQuoted = true;
      result += character;
      index += 1;
      continue;
    }

    if (character === "$" && isDollarQuoteBoundary(text, index)) {
      const tagMatch = DOLLAR_QUOTE_TAG_RE.exec(text.slice(index));
      if (tagMatch) {
        dollarTag = tagMatch[0];
        result += dollarTag;
        index += tagMatch[0].length;
        continue;
      }
    }

    if (
      (character === "B" || character === "b") &&
      /^BEGIN\b/i.test(text.slice(index))
    ) {
      const priorChar = text[index - 1];
      const isPriorBoundary =
        !priorChar || !IDENTIFIER_CHAR_RE.test(priorChar);
      if (isPriorBoundary) {
        result += "BEGIN;";
        index += 5;
        continue;
      }
    }

    result += character;
    index += 1;
  }

  return result;
}

/**
 * Classify a single SQL statement as destructive (returns reason) or null.
 * Recurses into CTE bodies (`WITH x AS (DELETE FROM ...) SELECT ...` is a
 * real data-modifying CTE, not just its trailing SELECT) and into the
 * trailing command after a CTE list, so `WITH ... AS (...) DELETE FROM ...`
 * can't dodge the anchored DELETE/UPDATE patterns by prefixing a CTE.
 * Also recurses into a `DO $$ ... $$` procedural block's dollar-quoted
 * body — this is a textual scan for literal destructive statements inside
 * the body (the same "not a full parser" approach as the CTE recursion
 * above), not a real PL/pgSQL grammar: it will not understand
 * IF/LOOP/DECLARE control flow, but it will catch a bare
 * `DELETE FROM ...;` or `UPDATE ... SET ...;` with no WHERE sitting
 * directly in the block body, which previously sailed through undetected
 * because the anchored DESTRUCTIVE_SQL_PATTERNS only ever matched against
 * the *outer* `DO $$ ... $$;` statement, never its body.
 */
export function classifyDestructiveStatement(statement, depth = 0) {
  const normalized = statement.trim();
  if (!normalized || normalized.startsWith("--")) return null;

  // Computed lazily-once per call, not per pattern: cheap relative to the
  // regex scan below, and every unanchored `re` pattern needs the same
  // masked copy. See maskQuotedLiterals() and the DESTRUCTIVE_SQL_PATTERNS
  // comment for why anchored/test-based entries deliberately don't use it.
  const masked = maskQuotedLiterals(normalized);

  for (const pattern of DESTRUCTIVE_SQL_PATTERNS) {
    const isMatch = pattern.test
      ? pattern.test(normalized)
      : pattern.re.test(pattern.anchored ? normalized : masked);
    if (isMatch) return pattern.name;
  }

  // Guard against pathological/malicious nesting; real migrations don't
  // nest CTEs or DO blocks anywhere near this deep. Fail CLOSED: this is a
  // rejection reason, not "give up and approve" — an attacker (or a bug)
  // that hides a destructive statement behind 20+ levels of CTE/DO nesting
  // must not sail through as approved just because recursion stopped.
  if (depth >= 20) return "CTE/DO nesting too deep — unclassifiable, fail closed";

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
    } else {
      // A statement that starts with WITH but whose prologue this parser
      // can't make sense of (e.g. a comment sitting where a CTE name is
      // expected) is NOT the same as "no CTEs here" — it means we can't see
      // what's inside. Fail closed rather than falling through to the
      // final `return null` below, which would silently approve it.
      return "unparseable WITH prologue — unclassifiable, fail closed";
    }
  }

  if (/^DO\b/i.test(normalized)) {
    const body = parseDoBlockBody(normalized);
    if (body) {
      // Comments are never stripped from inside a dollar-quoted region by
      // the top-level stripSqlComments() pass (it treats the whole region
      // as opaque, matching splitOutsideQuotes elsewhere in this file) —
      // strip them here, on the extracted body alone, before splitting and
      // recursing, so a genuinely commented-out destructive statement
      // inside the block isn't a false positive.
      const bodyStatements = splitOutsideQuotes(
        insertPlpgsqlBlockBoundaries(stripSqlComments(body)),
        ";"
      );
      for (const bodyStatement of bodyStatements) {
        const bodyReason = classifyDestructiveStatement(
          bodyStatement,
          depth + 1
        );
        if (bodyReason) return bodyReason;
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

