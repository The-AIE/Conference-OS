/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Schema drift guard for Vercel deploy builds.
 *
 * Additive-only by default. Deliberate non-additive migrations require a
 * git-reviewed entry in `prisma/schema-drift-exceptions.json` (hash-bound to
 * the normalized statement text). See `prisma/schema-drift-exceptions.md`.
 * There is no env-var or runtime toggle that bypasses this guard.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_DRIFT_EXCEPTIONS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "prisma",
  "schema-drift-exceptions.json"
);

/**
 * Normalize statement text the same way classifyAdditiveStatement does, then
 * return the sha256 hex digest. Single definition of "the hash" for exception
 * entries and `scripts/print-drift-exception-hash.mjs`.
 * @param {string} statement
 * @returns {string}
 */
export function hashNormalizedStatement(statement) {
  const normalized = statement.trim().replace(/\s+/g, " ");
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

/**
 * Load coordinator-authorized drift exceptions from disk.
 * Missing or invalid files yield an empty list (no exemptions), not a crash.
 * @param {string} [exceptionsPath]
 * @param {{ readFileSync: Function }} [fsModule]
 * @returns {Array<{ migration: string, statementHash: string, approvedBy: string, approvedAt: string, issue: string, reason: string }>}
 */
export function loadSchemaDriftExceptions(
  exceptionsPath = DEFAULT_DRIFT_EXCEPTIONS_PATH,
  fsModule = fs
) {
  try {
    const raw = fsModule.readFileSync(exceptionsPath, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Find a drift-exception entry for a statement.
 * When `migration` is provided, both hash and migration name must match.
 * When `migration` is omitted (live `prisma migrate diff` has no migration
 * folder name), match by hash alone — the hash binds the exact SQL text.
 * @param {string} statement
 * @param {Array<{ migration: string, statementHash: string, reason?: string }>} exceptions
 * @param {string | null | undefined} migration
 * @returns {{ migration: string, statementHash: string, reason?: string } | null}
 */
export function matchDriftException(statement, exceptions, migration) {
  if (!Array.isArray(exceptions) || exceptions.length === 0) {
    return null;
  }
  const hash = hashNormalizedStatement(statement);
  for (const entry of exceptions) {
    if (!entry || entry.statementHash !== hash) {
      continue;
    }
    if (migration != null && entry.migration !== migration) {
      continue;
    }
    return entry;
  }
  return null;
}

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
  let singleQuotedIsEscapeString = false;
  let doubleQuoted = false;
  let dollarTag = null;
  // Tracks a single/double-quoted region NESTED inside the current
  // dollar-quoted body (e.g. a string value inside a DO block), kept
  // separate from the outer singleQuoted/doubleQuoted above — see the
  // dollarTag branch below for why this exists.
  let bodySingleQuoted = false;
  let bodySingleQuotedIsEscapeString = false;
  let bodyDoubleQuoted = false;
  // Tracks a NESTED dollar-quoted string VALUE inside the current
  // dollar-quoted body (e.g. a `RAISE NOTICE $inner$...$inner$` argument
  // inside a `DO $outer$ ... $outer$` block), using a possibly different
  // tag than the outer `dollarTag`. See the dollarTag branch below for why
  // this exists (#958, found by Codex's read-only cross-vendor review of
  // PR #957, confirmed pre-existing on origin/main before that PR).
  let bodyDollarTag = null;
  // The earliest index at which bodyDollarTag's OWN closing-tag match is
  // allowed to fire. Set to (the position right after where the full
  // opening tag would end) whenever a nested tag opens. Needed because
  // the opening tag is now consumed one character at a time (see the
  // open-detection branch below) rather than jumped atomically: without
  // this guard, a payload that happens to start with the tag's own
  // identifier text followed by "$" (e.g. tag "$inner$" opening a value
  // whose content starts with "inner$...") produces a coincidental
  // "$inner$" match while still inside the tail of the OPENING tag itself,
  // closing the nested region far too early and leaving the real value
  // content to be scanned as ordinary body text — reintroducing the exact
  // comment-hiding fail-open this whole nested-tracking mechanism exists
  // to prevent. Found by round 2 of Codex's cross-vendor review of this
  // fix (#958), confirmed as a regression present only on this fix's own
  // commit 7db4cdda, not on origin/main.
  let bodyDollarTagMinCloseIndex = null;

  while (index < sql.length) {
    const character = sql[index];
    const next = sql[index + 1];

    if (dollarTag) {
      // A dollar-quoted body (function/procedure/DO-block source) is a real
      // SQL/PL-pgSQL source text in its own right, and DOES support "--" and
      // "/* */" comments at that inner level — unlike single/double-quoted
      // *values*, where a comment-marker sequence is unambiguously just
      // character data. Strip them here too (bounded so a scan never runs
      // past this dollar-quote's own closing tag), so a genuine explanatory
      // comment inside a function/DO body that happens to mention a
      // destructive-sounding keyword (e.g. "-- do NOT DROP TABLE X, see
      // #123") doesn't false-trigger the unanchored DESTRUCTIVE_SQL_PATTERNS
      // scan against the full statement text.
      //
      // This branch DOES need its own nested single/double-quote tracking
      // (bodySingleQuoted/bodyDoubleQuoted above) — an earlier version of
      // this function didn't track them at all, on the documented (but
      // WRONG) assumption that over-stripping a "--"/"/* " that's really
      // nested string content was merely a false-POSITIVE risk. It is not:
      // a `--`/`/* ` that is really part of a string VALUE inside the body
      // (e.g. `x := E'a -- b'; DELETE FROM "T";`) got treated as a genuine
      // comment start and everything after it on the line — including a
      // real, later destructive statement in the same body — was silently
      // stripped, an unambiguous fail-open (found by Codex's read-only
      // cross-vendor review of PR #957/#956, confirmed pre-existing on
      // origin/main, reproduced independently before fixing).
      //
      // The dollar-tag-closing check below MUST run first, unconditionally,
      // on every iteration regardless of bodySingleQuoted/bodyDoubleQuoted
      // state — a real PostgreSQL dollar-quoted region has NO escape
      // mechanism at all and closes strictly at the next LITERAL occurrence
      // of its own tag, with zero regard for quote characters inside it
      // (this is exactly why parseDoBlockBody() elsewhere in this file uses
      // a plain `indexOf(tag, bodyStart)` with no quote-awareness at all —
      // that is the CORRECT behavior to mirror here, not an oversight). An
      // earlier version of this fix put the nested-quote checks first,
      // reasoning a tag-shaped substring inside a nested string value
      // shouldn't count as the real terminator — that reasoning was wrong
      // and caused a real regression (found by round 2 of Codex's
      // cross-vendor review, confirmed pre-existing only on that
      // intermediate commit, not on origin/main): a lone `'` inside a
      // dollar-quoted VALUE (not a code body, e.g. `SELECT $$'$$;`) left
      // bodySingleQuoted stuck open, causing the scan to skip straight past
      // the dollar-quote's own real closing tag while still "inside" the
      // (bogus) nested string — swallowing an unrelated later statement's
      // `--` as a real comment and silently erasing a genuine DELETE that
      // followed it. Checking the tag close first, every iteration,
      // resolves both directions correctly and matches real Postgres
      // semantics.
      if (sql.startsWith(dollarTag, index)) {
        result += dollarTag;
        index += dollarTag.length;
        dollarTag = null;
        bodySingleQuoted = false;
        bodySingleQuotedIsEscapeString = false;
        bodyDoubleQuoted = false;
        bodyDollarTag = null;
        bodyDollarTagMinCloseIndex = null;
        continue;
      }

      if (bodyDollarTag) {
        // Inside a NESTED dollar-quoted value: real PostgreSQL dollar-quoting
        // has no escape mechanism and no true nesting concept at the lexer
        // level — this region is raw, opaque text until the exact literal
        // recurrence of ITS OWN tag, exactly like the outer dollarTag case
        // above (and exactly why the outer tag-close check runs first, every
        // iteration, before this one — if the outer tag's bytes happen to
        // appear here, the outer check above already caught it and this
        // branch is never reached for that position). No comment-marker
        // interpretation happens inside this nested region: it is a string
        // VALUE, not a code body, matching how a top-level dollar-quoted
        // string is opaque elsewhere in this file.
        //
        // Found by Codex's cross-vendor review of this fix's own first
        // commit (#958): consuming the matched close as one atomic
        // `index += bodyDollarTag.length` jump can skip straight past a
        // position where the OUTER tag's own literal bytes begin, when the
        // nested and outer tags happen to share a byte at their boundary
        // (e.g. `$inner$outer$`, where the same "$" simultaneously ends
        // "$inner$" and starts "$outer$" — real PostgreSQL has no nesting
        // concept and would find "$outer$" there, closing the outer body
        // right at that shared byte). Consuming only ONE character here,
        // even on a confirmed close match, guarantees every intermediate
        // position gets re-visited by the top-of-loop outer tag-close
        // check on the next iteration — the exact same "never let a
        // multi-character jump skip a tag-close test" discipline PR #957's
        // round 3 established for the escape-pair case.
        //
        // A SECOND regression, found by round 2 of Codex's review of that
        // same fix: consuming the OPEN one character at a time (below)
        // means a close-match test can fire while still inside the tail of
        // the tag's OWN opening delimiter, if the value's content happens
        // to start with the tag's own identifier text followed by "$"
        // (e.g. tag "$inner$" opening a value whose content starts with
        // "inner$..." — the opener's own trailing "$" plus that leading
        // text coincidentally re-forms "$inner$" one byte later). The
        // bodyDollarTagMinCloseIndex guard below refuses to treat a match
        // as a genuine close until index has advanced past the position
        // where the full opening tag would have ended, which is orthogonal
        // to (and does not weaken) the outer-tag-close priority above:
        // it only gates whether THIS nested tag's own close fires, never
        // whether the outer tag's close fires.
        if (
          index >= bodyDollarTagMinCloseIndex &&
          sql.startsWith(bodyDollarTag, index)
        ) {
          result += character;
          bodyDollarTag = null;
          bodyDollarTagMinCloseIndex = null;
          index += 1;
          continue;
        }
        result += character;
        index += 1;
        continue;
      }

      if (bodySingleQuoted) {
        // Found by round 3 of Codex's cross-vendor review: consuming a
        // backslash-escaped pair as a single atomic 2-character jump
        // (index += 2) skips past whatever sits at `index + 1` without
        // ever independently checking it against the dollar-tag-closing
        // condition — if the tag's own first character happens to sit
        // there, the unconditional-every-iteration tag-close check above
        // never gets to run at that exact position, and the real closing
        // tag can be missed entirely. The `!sql.startsWith(dollarTag,
        // index + 1)` guard defers to the tag-close check on the very
        // next iteration instead of blindly consuming across it — the
        // backslash is emitted alone (1 character) so the loop's next
        // iteration lands exactly on the position the tag-close check
        // needs to see.
        if (
          bodySingleQuotedIsEscapeString &&
          character === "\\" &&
          next !== undefined &&
          !sql.startsWith(dollarTag, index + 1)
        ) {
          result += character;
          result += next;
          index += 2;
          continue;
        }
        result += character;
        if (character === "'" && next === "'") {
          result += next;
          index += 2;
          continue;
        }
        if (character === "'") {
          bodySingleQuoted = false;
          bodySingleQuotedIsEscapeString = false;
        }
        index += 1;
        continue;
      }

      if (bodyDoubleQuoted) {
        result += character;
        if (character === '"' && next === '"') {
          result += next;
          index += 2;
          continue;
        }
        if (character === '"') bodyDoubleQuoted = false;
        index += 1;
        continue;
      }

      if (character === "'") {
        bodySingleQuoted = true;
        bodySingleQuotedIsEscapeString = isEscapeStringOpener(sql, index);
        result += character;
        index += 1;
        continue;
      }

      if (character === '"') {
        bodyDoubleQuoted = true;
        result += character;
        index += 1;
        continue;
      }

      if (character === "$" && isDollarQuoteBoundary(sql, index)) {
        const tagMatch = DOLLAR_QUOTE_TAG_RE.exec(sql.slice(index));
        if (tagMatch) {
          // Same reasoning as the close-detection branch above (found by
          // the same Codex review round): consume only the leading "$" of
          // the newly-opened nested tag, not the whole tag atomically, so
          // an outer tag that shares a byte with this nested tag's own
          // span (e.g. the "$outer$" in "$inner$outer$") still gets
          // caught by the unconditional outer tag-close check on the very
          // next iteration instead of being jumped over.
          bodyDollarTag = tagMatch[0];
          // The close-check above must not fire until index has passed
          // the full span this opening tag would occupy — otherwise a
          // value whose content starts with the tag's own identifier text
          // (e.g. "$inner$" opening a value beginning "inner$...") can
          // coincidentally re-form the tag pattern while still inside the
          // opener's own tail, closing far too early (round 2 finding).
          bodyDollarTagMinCloseIndex = index + bodyDollarTag.length;
          result += character;
          index += 1;
          continue;
        }
      }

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
      // Escape-string (`E'...'`) aware, same fix class as maskQuotedLiterals()
      // (PR #949) / parseCtePrologue() (#953) / findTopLevelKeyword() (#953) —
      // without this, a backslash-escaped quote inside an `E'...'` string
      // (`E'a\'b -- fake comment'`) is mistaken for the closing quote, the
      // scan drops out of "inside a string" one character early, and a
      // subsequent `--`/`/* */` marker that is really just string CONTENT
      // gets treated as a genuine comment start — silently deleting
      // everything after it, including a real statement later on the same
      // line (fail-open: see #956, same root cause, third+ location).
      if (
        singleQuotedIsEscapeString &&
        character === "\\" &&
        next !== undefined
      ) {
        result += character;
        result += next;
        index += 2;
        continue;
      }
      result += character;
      if (character === "'" && next === "'") {
        result += next;
        index += 2;
        continue;
      }
      if (character === "'") {
        singleQuoted = false;
        singleQuotedIsEscapeString = false;
      }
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
      singleQuotedIsEscapeString = isEscapeStringOpener(sql, index);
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
 * A statement only HAS a "primary" PL/pgSQL body — the one case
 * `maskQuotedLiterals()` deliberately leaves unmasked so the destructive-
 * pattern scan can see real code inside it — if it's a `DO` block or a
 * `CREATE [OR REPLACE] FUNCTION`/`PROCEDURE` statement. Any other statement
 * (a plain `SELECT`/`INSERT`/`UPDATE`/..., or a body-statement already
 * extracted from INSIDE one of these by the CTE/DO recursion below, which
 * by construction can never itself be a fresh `DO`/`CREATE FUNCTION`) has
 * no such body — a dollar-quoted span appearing in it, even as the very
 * first one found, is necessarily being used the same way a `'...'` string
 * literal would be, and belongs masked (issue #955).
 */
const PRIMARY_DOLLAR_QUOTE_BODY_RE =
  /^(DO\b|CREATE\s+(OR\s+REPLACE\s+)?(FUNCTION|PROCEDURE)\b)/i;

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
  let singleQuotedIsEscapeString = false;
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
      // Escape-string (`E'...'`) aware, same fix class as
      // maskQuotedLiterals()/parseCtePrologue()/findTopLevelKeyword() — a
      // backslash-escaped quote must not toggle singleQuoted off. Without
      // this, `splitSqlStatements()` (which calls this with delimiter ";")
      // desyncs on an `E'a\'b;c'` value and splits mid-string, e.g. losing
      // track of a genuinely destructive statement that follows on the
      // same DO-block body line (#956).
      if (
        singleQuotedIsEscapeString &&
        character === "\\" &&
        next !== undefined
      ) {
        current += character;
        current += next;
        index += 1;
        continue;
      }
      current += character;
      if (character === "'" && next === "'") {
        current += next;
        index += 1;
      } else if (character === "'") {
        singleQuoted = false;
        singleQuotedIsEscapeString = false;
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
      singleQuotedIsEscapeString = isEscapeStringOpener(input, index);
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

  if (dollarTag) {
    // The tag opened but never found its matching close before the input
    // ended. Every character from the open tag to end-of-input was
    // swallowed into `current` without ever recognizing `delimiter` — so a
    // genuine statement separator inside that unterminated region (e.g. a
    // real `;` between two real statements) got silently glued into one
    // chunk instead of split. Fail closed: signal "unparseable" rather
    // than returning a plausible-looking but wrong split, matching
    // parseCtePrologue()/parseDoBlockBody()'s established
    // null-on-failure convention (issue #1008 — found adversarially
    // testing #955/#1007, confirmed pre-existing on origin/main).
    return null;
  }

  if (current.trim()) {
    parts.push(current.trim());
  }

  return parts;
}

export function splitSqlStatements(sql) {
  const parts = splitOutsideQuotes(stripSqlComments(sql), ";");
  return parts === null ? null : parts.filter(Boolean);
}

function classifyAlterTable(statement) {
  const match = statement.match(
    /^ALTER\s+TABLE\s+(?:"(?:[^"]|"")*"|[^\s]+)\s+([\s\S]+)$/i
  );

  if (!match) {
    return null;
  }

  const clauses = splitOutsideQuotes(match[1], ",");
  if (clauses === null || clauses.length === 0) {
    // `null` means the clause list itself contained an unterminated
    // dollar-quote tag (issue #1008) — not a shape this function
    // recognizes as safe-additive. Returning null here means "not
    // confirmed additive," the conservative direction; the
    // security-critical destructive-statement check is a separate
    // function (classifyDestructiveStatement) and is unaffected by this
    // classifier's own null return.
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

/**
 * Classify schema-diff SQL as additive-only, with an optional
 * coordinator-authorized exception path for deliberate non-additive statements.
 *
 * @param {string} sql
 * @param {{
 *   exceptions?: Array<{ migration: string, statementHash: string, reason?: string }>,
 *   migration?: string | null,
 * }} [options]
 *   `exceptions` — entries from `prisma/schema-drift-exceptions.json`. When
 *   omitted, the default file is loaded. Pass an explicit array (including
 *   `[]`) in tests to avoid disk I/O.
 *   `migration` — optional migration folder name. When set, exceptions must
 *   match both hash and migration name. When omitted (live migrate diff),
 *   exceptions match by hash alone.
 */
export function inspectSchemaDiff(sql, options = {}) {
  const exceptions =
    options.exceptions !== undefined
      ? options.exceptions
      : loadSchemaDriftExceptions();
  const migration = options.migration ?? null;

  const statements = splitSqlStatements(sql);
  if (statements === null) {
    // Same unterminated-dollar-quote fail-closed shape as
    // inspectMigrationSql() below (issue #1008) — reject the whole diff
    // rather than crashing on the non-array `null` in the `for...of` loop.
    return { safe: false, approved: [], rejected: [sql] };
  }
  const approved = [];
  const rejected = [];

  for (const statement of statements) {
    const operation = classifyAdditiveStatement(statement);
    if (operation) {
      approved.push({ operation, statement });
    } else {
      // Coordinator-authorized exception: hash-bound, git-reviewed only.
      // No env-var / runtime bypass. Destructive SQL is a separate gate
      // (classifyDestructiveStatement / inspectMigrationSql) with no
      // exception path — this branch only covers non-additive non-destructive.
      const matched = matchDriftException(statement, exceptions, migration);
      if (matched) {
        const reason = matched.reason?.trim() || "approved exception";
        approved.push({
          operation: `coordinator-exempted: ${reason}`,
          statement,
        });
      } else {
        rejected.push(statement);
      }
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
  // parseCtePrologue() already recognizes MERGE as a valid CTE trailing
  // keyword (`/^(DELETE|UPDATE|INSERT|SELECT|MERGE)\b/i`), but until now
  // no DESTRUCTIVE_SQL_PATTERNS entry ever matched a MERGE statement at
  // all — a `WHEN MATCHED THEN DELETE`/`UPDATE` action deletes or
  // overwrites already-matched rows, the same risk class as a bare
  // DELETE/UPDATE. Both entries are unanchored (tested against the masked
  // statement like the DROP/RENAME entries above), so they catch a MERGE
  // regardless of CTE-wrapping without needing parseCtePrologue's
  // recursion to succeed first — same defense-in-depth reasoning as the
  // rest of this unanchored group.
  //
  // DELETE is rejected unconditionally (no "further qualification"
  // carve-out) — matching how a plain `DELETE FROM` is always destructive
  // regardless of any WHERE clause elsewhere in the file. The `[\s\S]*?`
  // gap between MATCHED and THEN DELETE deliberately allows an
  // intervening `AND <condition>` clause (`WHEN MATCHED AND x THEN
  // DELETE`) to still match — a conditioned matched-delete is still a
  // real row deletion.
  { name: "MERGE WHEN MATCHED THEN DELETE", re: /\bWHEN\s+MATCHED\b[\s\S]*?\bTHEN\s+DELETE\b/i },
  // UPDATE is only rejected when *unconditional* — MATCHED directly
  // followed by THEN UPDATE with no `AND <condition>` narrowing which
  // matched rows it touches — mirroring "UPDATE without WHERE" above: a
  // guarded `WHEN MATCHED AND x THEN UPDATE ...` is the MERGE equivalent
  // of `UPDATE ... WHERE x` and stays allowed. The regex's plain `\s+`
  // (not `[\s\S]*?`) between MATCHED and THEN is what enforces "no AND
  // clause in between".
  { name: "MERGE WHEN MATCHED THEN UPDATE (unconditional)", re: /\bWHEN\s+MATCHED\s+THEN\s+UPDATE\b/i },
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
  let singleQuotedIsEscapeString = false;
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
      // Escape-string (`E'...'`) aware, same fix class as
      // maskQuotedLiterals()/parseCtePrologue()/findTopLevelKeyword() — a
      // backslash-escaped quote inside `E'...'` must not toggle singleQuoted
      // off. Without this, an escaped quote earlier in an UPDATE's SET
      // clause value can desync tracking so a "WHERE"-shaped substring that
      // is really just later string CONTENT gets counted as a genuine
      // top-level WHERE, causing "UPDATE without WHERE" to wrongly approve
      // a statement with no real filter clause at all (#956).
      if (
        singleQuotedIsEscapeString &&
        character === "\\" &&
        next !== undefined
      ) {
        index += 2;
        continue;
      }
      if (character === "'" && next === "'") {
        index += 2;
        continue;
      }
      if (character === "'") {
        singleQuoted = false;
        singleQuotedIsEscapeString = false;
      }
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
      singleQuotedIsEscapeString = isEscapeStringOpener(statement, index);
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
 * Deliberately does NOT touch the PRIMARY dollar-quoted region (`$$...$$` /
 * `$tag$...$tag$`) that opens a statement's own code body: unlike a
 * single/double-quoted *value*, a `DO`/`CREATE FUNCTION` body is PL/pgSQL
 * source in its own right, and a destructive statement genuinely written
 * there is exactly what these patterns must keep catching — this mirrors how
 * `stripSqlComments()` and the CTE/DO-block recursion elsewhere in this
 * file already treat dollar-quoted content as real code, not opaque data
 * (see the existing regression test for a commented-out `DROP TABLE`
 * mention inside a `CREATE FUNCTION` body).
 *
 * A dollar-quote that opens while ALREADY inside that primary body is a
 * NESTED use, and PL/pgSQL authors reach for nested dollar-quoting for two
 * VERY different reasons that this function must NOT treat the same way:
 *   1. Embedding an ordinary, never-executed string literal — a `RAISE
 *      NOTICE`/`WARNING`/`EXCEPTION`/`LOG`/`DEBUG`/`INFO` message argument
 *      is documented by PostgreSQL to only ever be formatted and logged,
 *      never parsed as SQL — so its content is inert character data, and
 *      should be masked exactly like a single-quoted string's content
 *      (issue #955: `RAISE NOTICE $msg$DROP TABLE nonsense$msg$;` must not
 *      false-trigger on a benign log message).
 *   2. Building a string that IS then executed as SQL — `EXECUTE $sql$DROP
 *      TABLE victims$sql$;` (PL/pgSQL's `EXECUTE` statement runs its string
 *      argument as a real, dynamic SQL command) is genuinely destructive,
 *      and masking it would hide that from every unanchored pattern below —
 *      a real fail-open regression caught by cross-vendor review the first
 *      time this file tried "mask every nested dollar-quote unconditionally".
 * There is no general way to know, for an arbitrary nested dollar-quote,
 * which of these two a human author intended — a plain user-defined
 * function call (`some_custom_proc($tag$...$tag$)`) could just as easily
 * hide dynamic execution behind an arbitrary function name. Consistent
 * with this file's fail-closed philosophy everywhere else (see the
 * unparseable-WITH-prologue and unparseable-DO-body cases below), a nested
 * dollar-quote is ONLY masked when it can be POSITIVELY identified as
 * case 1 — the direct argument of a `RAISE` message-level keyword,
 * checked textually via `isRaiseMessageSinkBoundary()` just below. Every
 * other nested dollar-quote (including one following `EXECUTE`, or any
 * other call this function can't specifically vouch for) is left
 * unrecognized as a boundary at all and echoed as part of the primary
 * body's raw content, exactly as it always was before issue #955 — the
 * conservative, previously-existing behavior, not a new masking path.
 * So: the first dollar-quote opened while no other dollar-quote is already
 * active is the primary body (left unmasked, as before); any dollar-quote
 * opened while one is already active is a nested literal (masked, like any
 * other quoted value).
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

/**
 * `RAISE NOTICE|WARNING|EXCEPTION|LOG|DEBUG|INFO $tag$...$tag$` is the ONE
 * nested-dollar-quote shape `maskQuotedLiterals()` positively knows is
 * inert (PostgreSQL only ever formats and logs a RAISE message, never
 * executes it as SQL) — see the doc comment above `maskQuotedLiterals()`
 * for why every other nested dollar-quote (most importantly `EXECUTE
 * $tag$...$tag$`, which DOES run its argument as SQL) is deliberately left
 * unmasked instead. Checks the raw text immediately preceding `dollarIndex`
 * for that exact keyword pair, tolerating any amount of whitespace between
 * them (matching real PL/pgSQL, which allows line breaks there too).
 */
function isRaiseMessageSinkBoundary(text, dollarIndex) {
  return RAISE_MESSAGE_SINK_RE.test(text.slice(0, dollarIndex));
}

const RAISE_MESSAGE_SINK_RE =
  /\bRAISE\s+(NOTICE|WARNING|EXCEPTION|LOG|DEBUG|INFO)\s*$/i;

/**
 * `maskQuotedLiterals()` MASKS a nested/standalone dollar-quote (replacing
 * its content with spaces) in exactly two cases — a proven-inert RAISE
 * message argument, or a plain literal in a statement with no primary body
 * at all. Both assume the tag actually closes again somewhere ahead; if it
 * DOESN'T (a malformed/truncated statement, or adversarial input crafted to
 * exploit this), masking would blank every character from the open tag to
 * the end of the string — silently hiding any genuinely destructive text
 * that happens to follow, a real fail-open regression (found via this
 * function's OWN adversarial testing, not cross-vendor review: an
 * unterminated `RAISE NOTICE $msg$...` with no closing `$msg$` swallowed a
 * `DROP TABLE` later in the same statement that `origin/main` — which never
 * masked anything — correctly still caught). Callers MUST check this before
 * choosing the masked path; when it returns `false`, fall back to
 * `opaqueNestedTag` (unmasked/visible) instead, exactly like any other
 * nested span this function can't positively vouch for.
 */
function dollarQuoteTagClosesLaterIn(statement, tag, afterIndex) {
  return statement.indexOf(tag, afterIndex) !== -1;
}

function maskQuotedLiterals(statement) {
  let result = "";
  let index = 0;
  let singleQuoted = false;
  let singleQuotedIsEscapeString = false;
  let doubleQuoted = false;
  let dollarTag = null;
  // A dollar-quote opened WHILE `dollarTag` is already active, immediately
  // after a RAISE message keyword, is a nested string-literal use (see the
  // doc comment above) — masked like any other quoted value, not echoed as
  // real code. `null` when not inside one.
  let nestedDollarTag = null;
  // A dollar-quote opened WHILE `dollarTag` is already active, WITHOUT the
  // RAISE-message proof above (most importantly one following `EXECUTE`,
  // which genuinely runs its string as SQL) — echoed unmasked (so real code
  // it might contain stays visible), but treated as fully OPAQUE the same
  // way `dollarTag` itself is: only its own exact closing tag ends it, and
  // — critically — NOTHING inside it (including what looks like a further
  // nested dollar-quote, a `RAISE NOTICE`-shaped phrase, or a `--`/`/* */`
  // comment) is re-examined as a boundary of any kind while it's active.
  // Without this, a `$`-sequence arbitrarily deep inside an unrelated,
  // already-opaque EXECUTE target could still be independently mistaken for
  // a *fresh* RAISE-message boundary — e.g. a `-- RAISE NOTICE` line
  // comment placed just before a genuinely-executed inner dollar-quoted
  // string would satisfy isRaiseMessageSinkBoundary()'s purely textual
  // check and get masked, hiding real dynamic SQL nested two levels deep
  // (found by cross-vendor review on this PR's round 2). This mirrors
  // exactly how Postgres's own lexer treats a dollar-quoted span: opaque
  // text until the literal tag reappears, no nested boundary recognition,
  // comments included (a `--` inside a dollar-quoted string is literal
  // text in real Postgres too, not a real comment).
  let opaqueNestedTag = null;
  // Whether THIS statement can even have a primary body at all — see
  // PRIMARY_DOLLAR_QUOTE_BODY_RE's own doc comment. Computed once; a
  // statement's own leading keyword doesn't change mid-scan.
  const hasPrimaryBody = PRIMARY_DOLLAR_QUOTE_BODY_RE.test(statement);

  while (index < statement.length) {
    const character = statement[index];
    const next = statement[index + 1];

    if (opaqueNestedTag) {
      if (statement.startsWith(opaqueNestedTag, index)) {
        result += opaqueNestedTag;
        index += opaqueNestedTag.length;
        opaqueNestedTag = null;
        continue;
      }
      result += character;
      index += 1;
      continue;
    }

    if (nestedDollarTag) {
      if (statement.startsWith(nestedDollarTag, index)) {
        result += nestedDollarTag;
        index += nestedDollarTag.length;
        nestedDollarTag = null;
        continue;
      }
      result += " ";
      index += 1;
      continue;
    }

    if (dollarTag) {
      if (statement.startsWith(dollarTag, index)) {
        result += dollarTag;
        index += dollarTag.length;
        dollarTag = null;
        continue;
      }
      if (character === "$" && isDollarQuoteBoundary(statement, index)) {
        const tagMatch = DOLLAR_QUOTE_TAG_RE.exec(statement.slice(index));
        // A same-tag match here can't actually happen (it would have been
        // caught by the startsWith() check just above), so any match found
        // via the boundary+regex path is necessarily a *different* tag —
        // i.e. a nested literal, never the primary body's own closer.
        if (tagMatch) {
          const closesLater = dollarQuoteTagClosesLaterIn(
            statement,
            tagMatch[0],
            index + tagMatch[0].length
          );
          if (isRaiseMessageSinkBoundary(statement, index) && closesLater) {
            nestedDollarTag = tagMatch[0];
          } else {
            // Not provably a RAISE-message argument, OR it is but never
            // actually closes (see dollarQuoteTagClosesLaterIn()'s own doc
            // comment for why masking an unterminated tag is unsafe) — treat
            // the whole span as opaque (see opaqueNestedTag's own doc
            // comment above for why "echo unmasked, recognize nothing
            // further inside it" is the only safe choice here).
            opaqueNestedTag = tagMatch[0];
          }
          result += tagMatch[0];
          index += tagMatch[0].length;
          continue;
        }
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
        if (hasPrimaryBody) {
          dollarTag = tagMatch[0];
        } else if (
          dollarQuoteTagClosesLaterIn(
            statement,
            tagMatch[0],
            index + tagMatch[0].length
          )
        ) {
          // No primary body possible here (see PRIMARY_DOLLAR_QUOTE_BODY_RE)
          // — even though this is the FIRST dollar-quote found in this
          // statement, it's a plain literal, not code. Mask it like any
          // other nested one, not the unmasked "real code" branch above —
          // but only once it's confirmed to actually close later; see
          // dollarQuoteTagClosesLaterIn()'s own doc comment for why an
          // unterminated one must fall through to the opaque branch below
          // instead of masking to the end of the string.
          nestedDollarTag = tagMatch[0];
        } else {
          opaqueNestedTag = tagMatch[0];
        }
        result += tagMatch[0];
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
  let singleQuotedIsEscapeString = false;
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
      // Same escape-pair handling as maskQuotedLiterals()'s PR #949 fix
      // (mirrored here per issue #953, not re-derived): inside a
      // PostgreSQL `E'...'` escape string, `\<anything>` is one escaped
      // unit and must not let a `\'` be mistaken for the closing quote.
      // Without this, this scanner's depth/quote tracking desyncs on a
      // backslash-escaped quote and silently loses track of real
      // structure (parens, and the CTE's own trailing statement) that
      // follows on the same statement — a correctness bug, not a style
      // nit, same as the maskQuotedLiterals() case this mirrors.
      if (
        singleQuotedIsEscapeString &&
        character === "\\" &&
        next !== undefined
      ) {
        index += 2;
        continue;
      }
      if (character === "'" && next === "'") {
        index += 2;
        continue;
      }
      if (character === "'") {
        singleQuoted = false;
        singleQuotedIsEscapeString = false;
      }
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
      singleQuotedIsEscapeString = isEscapeStringOpener(trimmed, index);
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
  let singleQuotedIsEscapeString = false;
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
      // Escape-string (`E'...'`) aware, same fix class as
      // maskQuotedLiterals()/parseCtePrologue()/findTopLevelKeyword() — a
      // backslash-escaped quote inside `E'...'` must not toggle singleQuoted
      // off. Without this, a desynced quote-tracker could treat text that is
      // really still inside a string value as "outside a string" and insert
      // a spurious `;` in the middle of a string literal (breaking the
      // downstream `splitOutsideQuotes()` split in an unpredictable way),
      // same root-cause class as #956.
      if (
        singleQuotedIsEscapeString &&
        character === "\\" &&
        next !== undefined
      ) {
        result += character;
        result += next;
        index += 2;
        continue;
      }
      result += character;
      if (character === "'" && next === "'") {
        result += next;
        index += 2;
        continue;
      }
      if (character === "'") {
        singleQuoted = false;
        singleQuotedIsEscapeString = false;
      }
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
      singleQuotedIsEscapeString = isEscapeStringOpener(text, index);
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
 * Optional PL/pgSQL loop-label prefix (`<<label>> LOOP ...`,
 * `<<label>> WHILE ... LOOP ...`, `<<label>> FOR ... LOOP ...`) that may sit
 * in front of a labeled loop's own keyword. Bare identifier, no quote/paren
 * tracking needed — a label is a plain PL/pgSQL identifier, not arbitrary
 * expression text.
 */
const PLPGSQL_LOOP_LABEL_RE = /^<<\s*[\p{L}\p{N}_$]+\s*>>\s*/u;

/**
 * PL/pgSQL control-flow keywords that can prefix a genuinely destructive
 * statement within a single semicolon-delimited body chunk (see
 * stripPlpgsqlControlFlowPrefix() below for the full explanation). Each
 * entry's `terminator` is the keyword that closes its condition/expression
 * (`THEN` for IF/ELSIF/WHEN, `LOOP` for WHILE/FOR/FOREACH) — `null` means
 * the keyword itself is the entire prefix, with no condition following
 * (`ELSE`, bare `LOOP`, `CASE`). `hasLabel: true` keywords may optionally be
 * preceded by a `<<label>>` marker, stripped by stripPlpgsqlControlFlowPrefix
 * before matching the keyword itself.
 */
const PLPGSQL_CONTROL_FLOW_KEYWORDS = [
  { keyword: /^(?:IF|ELSIF)\b/i, terminator: /^THEN\b/i },
  { keyword: /^ELSE\b/i, terminator: null },
  { keyword: /^(?:WHILE|FOR|FOREACH)\b/i, terminator: /^LOOP\b/i, hasLabel: true },
  { keyword: /^LOOP\b/i, terminator: null, hasLabel: true },
  { keyword: /^CASE\b/i, terminator: null },
  { keyword: /^WHEN\b/i, terminator: /^THEN\b/i },
];

/**
 * Scan `text` from `startIndex` for the first occurrence of `terminatorRe`
 * that sits outside any single/double/dollar-quoted region AND at paren
 * depth 0 (relative to `startIndex`) — i.e. a real top-level keyword, not
 * one that's really just quoted string/identifier content or nested inside
 * a parenthesized subexpression. Returns the index just past the matched
 * terminator, or -1 if none is found before the end of `text`.
 *
 * Mirrors the quote/dollar-quote/paren tracking already used throughout
 * this file (hasGenuineTopLevelWhere(), parseCtePrologue()) rather than a
 * blind regex — a naive `[\s\S]*?\bTHEN\b` search (the first version of
 * this fix) could be thrown off by a condition expression that itself
 * contains a dollar-quoted string literal whose *content* happens to
 * contain the literal text "THEN" or "LOOP" (found by Codex cross-vendor
 * review of this PR: `IF $msg$THEN DELETE FROM "T"$msg$ = 'safe' THEN ...`
 * — the naive scan matched the "THEN" inside the dollar-quoted literal
 * instead of the real one, silently mis-stripping and misclassifying an
 * entirely benign statement as destructive).
 *
 * Also escape-string (`E'...'`) aware, same fix class as parseCtePrologue()
 * (issue #953, finding 2) and maskQuotedLiterals() (PR #949) — found by a
 * SECOND round of Codex cross-vendor review of this PR's own delta, before
 * merge: the first version of this function (still naive about `E'...'`
 * backslash escapes) had a genuine FAIL-OPEN regression relative to the
 * PR's own prior commit — `WHILE x = E'foo\'bar' LOOP DELETE FROM "T"; ...`
 * previously correctly rejected (by the old, cruder regex, coincidentally)
 * became `null`/approved with the first quote-aware rewrite, because the
 * unescaped-backslash single-quote tracking closed the E'...' string one
 * character early, desyncing the rest of the scan exactly like finding 2's
 * original bug. Independently reproduced against both commits before
 * fixing.
 */
function findTopLevelKeyword(text, startIndex, terminatorRe) {
  let index = startIndex;
  let singleQuoted = false;
  let singleQuotedIsEscapeString = false;
  let doubleQuoted = false;
  let dollarTag = null;
  let parens = 0;

  while (index < text.length) {
    const character = text[index];
    const next = text[index + 1];

    if (dollarTag) {
      if (text.startsWith(dollarTag, index)) {
        index += dollarTag.length;
        dollarTag = null;
        continue;
      }
      index += 1;
      continue;
    }

    if (singleQuoted) {
      if (
        singleQuotedIsEscapeString &&
        character === "\\" &&
        next !== undefined
      ) {
        index += 2;
        continue;
      }
      if (character === "'" && next === "'") {
        index += 2;
        continue;
      }
      if (character === "'") {
        singleQuoted = false;
        singleQuotedIsEscapeString = false;
      }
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
      singleQuotedIsEscapeString = isEscapeStringOpener(text, index);
      index += 1;
      continue;
    }

    if (character === '"') {
      doubleQuoted = true;
      index += 1;
      continue;
    }

    if (character === "$" && isDollarQuoteBoundary(text, index)) {
      const tagMatch = DOLLAR_QUOTE_TAG_RE.exec(text.slice(index));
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

    if (parens === 0) {
      const rest = text.slice(index);
      const match = terminatorRe.exec(rest);
      if (match && match.index === 0) {
        const priorChar = text[index - 1];
        const isPriorBoundary = !priorChar || !IDENTIFIER_CHAR_RE.test(priorChar);
        if (isPriorBoundary) {
          return index + match[0].length;
        }
      }
    }

    index += 1;
  }

  return -1;
}

/**
 * Strip ONE layer (repeated until no more match, bounded at 20 iterations
 * to match the recursion depth cap elsewhere in this file) of a leading
 * PL/pgSQL control-flow keyword — `IF <cond> THEN`, `ELSIF <cond> THEN`,
 * `ELSE`, `WHILE <cond> LOOP`, `FOR <var> IN <range> LOOP`,
 * `FOREACH <var> IN ARRAY <expr> LOOP`, an optionally-`<<label>>`-prefixed
 * loop, `CASE`, `WHEN <cond> THEN` — from the front of a statement chunk.
 *
 * Found by issue #953 (Codex cross-vendor review of PR #952): a DO-block
 * body statement like `IF true THEN DELETE FROM "T"` (the chunk that
 * results from splitting `IF true THEN DELETE FROM "T"; END IF;` on `;`)
 * doesn't match the anchored `^\s*DELETE\s+FROM` DELETE pattern, because
 * the chunk starts with `IF`, not `DELETE` — so a destructive statement
 * wrapped in even the simplest conditional sailed through unclassified.
 * FOREACH and labeled loops (`<<label>> LOOP ...`) were themselves found as
 * additional gaps by Codex's review of this very fix, before it merged —
 * both independently reproduced as fail-open against the first version of
 * this function, both closed by the keyword/label table above.
 *
 * This is intentionally NOT a real PL/pgSQL grammar (same "textual scan,
 * not a full parser" boundary the rest of this file already draws for
 * CTE/DO recursion): it does not track DECLARE sections, and does not
 * verify that a THEN/LOOP it consumes is actually closed by a matching END
 * IF/END LOOP later on. It IS, as of this fix, quote/dollar-quote/paren
 * aware (via findTopLevelKeyword()) so a condition expression containing a
 * nested string or dollar-quoted literal can't desync the scan.
 */
function stripPlpgsqlControlFlowPrefix(statement) {
  let current = statement;
  for (let iteration = 0; iteration < 20; iteration += 1) {
    const candidate = current;
    let stripped = null;
    for (const entry of PLPGSQL_CONTROL_FLOW_KEYWORDS) {
      const labelMatch = entry.hasLabel
        ? PLPGSQL_LOOP_LABEL_RE.exec(candidate)
        : null;
      const afterLabel = labelMatch ? candidate.slice(labelMatch[0].length) : candidate;

      const keywordMatch = entry.keyword.exec(afterLabel);
      if (!keywordMatch || keywordMatch.index !== 0) continue;

      if (!entry.terminator) {
        stripped = afterLabel.slice(keywordMatch[0].length).replace(/^\s+/, "");
        break;
      }

      const afterKeywordIndex = keywordMatch[0].length;
      const terminatorEnd = findTopLevelKeyword(
        afterLabel,
        afterKeywordIndex,
        entry.terminator
      );
      if (terminatorEnd === -1) continue; // no real terminator found; not this shape
      stripped = afterLabel.slice(terminatorEnd).replace(/^\s+/, "");
      break;
    }

    if (stripped === null || stripped === candidate) break;
    current = stripped;
  }
  return current;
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
    if (body === null) {
      // parseDoBlockBody() only understands dollar-quoted bodies (real DO
      // blocks overwhelmingly use dollar-quoting precisely to avoid
      // escaping quotes). A DO statement whose body this parser can't
      // extract — the rare single-quoted-body form (`DO 'BEGIN DELETE
      // FROM t; END'`), or an unterminated dollar-quote — is NOT the same
      // as "no body here"; it means we can't see what's inside. Same
      // fail-closed reasoning as the unparseable-WITH-prologue case above
      // (issue #950), extended to DO blocks by issue #953: previously
      // this fell through to the final `return null`, silently approving
      // a DO statement whose body was never actually inspected.
      return "unparseable DO block body — unclassifiable, fail closed";
    }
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
    if (bodyStatements === null) {
      // A NESTED dollar-quote tag inside the DO block's own body (e.g. a
      // RAISE NOTICE message argument, or any other dollar-quoted value
      // that never finds its matching close before the body ends) swallows
      // everything after it into one unsplit chunk — including any real
      // `;`-delimited statement that follows, which could hide a
      // destructive statement that only an ANCHORED pattern (like
      // DELETE/UPDATE without WHERE, which requires start-of-statement)
      // would catch. This is a DIFFERENT failure than the outer body === null
      // check above (that one is about the OUTER $do$...$do$ boundary never
      // closing; this one is about a boundary INSIDE an already-extracted
      // body never closing). Same fail-closed reasoning either way (issue
      // #1008, following on from #950/#953): previously this recursed over
      // whatever splitOutsideQuotes silently produced instead of
      // recognizing the split itself couldn't be trusted.
      return "unparseable DO block body (unterminated nested dollar-quote) — unclassifiable, fail closed";
    }
    for (const bodyStatement of bodyStatements) {
      const bodyReason = classifyDestructiveStatement(
        bodyStatement,
        depth + 1
      );
      if (bodyReason) return bodyReason;
    }
    return null;
  }

  // A leading PL/pgSQL control-flow keyword (IF/ELSIF/WHILE/FOR/LOOP/CASE/
  // WHEN ... THEN) can prefix a genuinely destructive statement within a
  // single semicolon-delimited chunk of a DO-block body — e.g. `IF true
  // THEN DELETE FROM "T"` (split on `;` out of `IF true THEN DELETE FROM
  // "T"; END IF;`) doesn't match the anchored `^\s*DELETE\s+FROM` pattern
  // because the chunk doesn't *start* with DELETE, it starts with IF.
  // Strip one layer of control-flow prefix (stripPlpgsqlControlFlowPrefix
  // loops internally, so nested layers like `IF x THEN IF y THEN DELETE
  // ...` unwrap in one call) and re-classify what's left — same "textual
  // scan, not a full parser" boundary as the CTE/DO recursion above; this
  // does not track DECLARE sections or validate that a THEN/LOOP actually
  // closes the IF/WHILE/FOR that opened it. Only reached for statements
  // the checks above didn't already classify (destructive or WITH/DO).
  const withoutControlFlow = stripPlpgsqlControlFlowPrefix(normalized);
  if (withoutControlFlow !== normalized && withoutControlFlow.trim()) {
    const controlFlowReason = classifyDestructiveStatement(
      withoutControlFlow,
      depth + 1
    );
    if (controlFlowReason) return controlFlowReason;
  }

  return null;
}

/**
 * Inspect committed migration SQL for destructive statements.
 * Fail closed: any match is rejected even if final schema would match.
 */
export function inspectMigrationSql(sql) {
  const statements = splitSqlStatements(sql);
  if (statements === null) {
    // The migration's own top-level `;`-splitting hit an unterminated
    // dollar-quote tag that never closed anywhere in the rest of the file
    // (issue #1008) — the same fail-closed shape as an unparseable DO
    // block body, just at the top level instead of nested inside one.
    // Reject the whole file rather than crashing on the non-array `null`
    // (which `for (const statement of statements)` below would do) or
    // silently treating "couldn't split it" as "nothing to inspect."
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
    };
  }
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
 * Also applies the coordinator-authorized exception path for non-additive
 * statements (same hash + migration binding as inspectSchemaDiff): when a
 * statement is not additive, a matching exception promotes it to approved
 * rather than rejected. Destructive SQL still has no exception path.
 *
 * Historical non-additive non-destructive statements without an exception
 * remain allowed here as "other" (inspectMigrationSql) — this path only
 * *rejects* destructive SQL. The additive-only gate for live drift is
 * inspectSchemaDiff. Exceptions are still resolved here so a committed
 * migration's exempted statements are recognized with the same hash rules
 * when callers inspect approved operations.
 *
 * @param {string} migrationsDir absolute path to prisma/migrations
 * @param {{ readFileSync: Function, readdirSync: Function, statSync: Function }} fs
 * @param {{
 *   exceptions?: Array<{ migration: string, statementHash: string, reason?: string }>,
 * }} [options]
 */
export function inspectCommittedMigrations(migrationsDir, fs, options = {}) {
  const exceptions =
    options.exceptions !== undefined
      ? options.exceptions
      : loadSchemaDriftExceptions(
          path.join(path.dirname(migrationsDir), "schema-drift-exceptions.json"),
          fs
        );
  const rejected = [];
  const scanned = [];
  const exempted = [];

  let entries;
  try {
    entries = fs.readdirSync(migrationsDir, { withFileTypes: true });
  } catch {
    return { safe: true, scanned: [], rejected: [], exempted: [] };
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

    // Destructive gate — no exception path (issue #1170 out of scope).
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

    // Non-additive exception recognition for this migration (hash + name).
    // Mirrors inspectSchemaDiff's match rules so a committed exempted
    // statement is not a silent special case.
    const statements = splitSqlStatements(sql);
    if (statements === null) {
      continue;
    }
    for (const statement of statements) {
      if (classifyDestructiveStatement(statement)) {
        continue;
      }
      if (classifyAdditiveStatement(statement)) {
        continue;
      }
      if (!statement.trim()) {
        continue;
      }
      const matched = matchDriftException(statement, exceptions, entry.name);
      if (matched) {
        const reason = matched.reason?.trim() || "approved exception";
        exempted.push({
          migration: entry.name,
          operation: `coordinator-exempted: ${reason}`,
          statement,
        });
      }
    }
  }

  return {
    safe: rejected.length === 0,
    scanned,
    rejected,
    exempted,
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

