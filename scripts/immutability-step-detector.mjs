/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Structural argv / skip detector for the schema-migration-guard
 * immutability step (#1540).
 *
 * Replaces the #1527 phrase-regex over the step `run` text. A green
 * substring match did not prove the guard cannot be skipped or put in
 * advisory mode: quoting, eval/bash -c, extra argv, `&& exit 0` /
 * `|| true`, variable indirection, and `${{ }}` interpolation all evade
 * a phrase regex.
 *
 * Approach: join `\` continuations, tokenize into a minimal shell AST
 * (simple commands, if/then/fi, && / ||), resolve quote-concatenation
 * and simple NAME=VALUE assignments, then inspect argv. Fails closed on
 * every construct this module set out to model (eval, bash -c, backticks,
 * unresolved indirection that could hide --advisory or a skip, GitHub
 * interpolation) and on the job/step `if:` and `continue-on-error`
 * control surfaces. It is NOT a general shell-semantics evaluator.
 *
 * A PASS means (A) the guard is invoked with the argv the detector saw,
 * on every execution path the step can complete through, AND (B) the
 * step cannot exit 0 if that invocation exited nonzero. Property A is
 * an explicit per-AST-kind credit table (`CREDIT_GUARD`): only
 * top-level sequential statements, if/elif conditions, && / || left
 * operands, and `!` inners may set `guard`. && / || right operands and
 * if/elif then/else bodies may not. Env/assignment walking and
 * errexit (`set +/-e`) walking are independent of credit —
 * `BASE_SHA=...` or `set +e` inside an if then-body or `&&` right
 * operand still applies to a later sequential invocation (the live
 * workflow).
 *
 * Closed in #1568:
 * 1. Credit-by-position (property A): `true || guard`,
 *    `if false; then guard; fi`, and `false && guard` are not credited.
 * 2. `||` laundering (property B): `guard || <anything>` is
 *    SHORT_CIRCUIT unconditionally — the right side is not inspected
 *    (no echo/printf/true allow-list). A guard in an if/elif condition
 *    is also SHORT_CIRCUIT (POSIX if returns 0 when the condition fails
 *    and there is no else).
 * 3. Unquoted expansion field-splitting in `resolveArgv` (not
 *    `resolveParts`, which assignments share). Quoted expansions are
 *    never split; an unquoted opaque/unresolved expansion is
 *    UNANALYZABLE. A persisting or prefix `IFS` assignment makes
 *    unquoted expansions UNANALYZABLE (custom IFS is not modeled).
 * 4. `set +e` plus a later unconditional `exit 0` (or any later
 *    top-level statement after a guard that ran with errexit off).
 *    Errexit is tracked on every walked statement, independent of
 *    credit — `true && set +e` is not ignored because the right
 *    operand is uncredited. `builtin set` is a `set` invocation
 *    (`builtin` is a pass-through prefix, like `endsWith("/set")`
 *    for an absolute path).
 * 5. Prefix assignments are not visible to the same command's argv and
 *    do not persist past a command that has argv.
 * 6. `&&`-with-guard-on-the-left is unconditionally rejected as
 *    SHORT_CIRCUIT, mirroring the `||` treatment (property B applies
 *    to both operators now).
 * 7. Command-substitution `printf '%s' LITERAL` is trusted only for
 *    the bare command name `printf`. A path-qualified command ending
 *    in "/printf" is unanalyzable (fail-closed); an attacker-controlled
 *    relative `./printf` is not modeled as emitting its third argument.
 * 8. `setInvocationArgv` strips every leading `builtin` token, not just
 *    one — `builtin builtin set +e` is recognized as `set` the same as
 *    a single `builtin set +e`.
 * 9. Re-enabling errexit (`set -e`) from an uncredited AST position
 *    (e.g. the right side of `false && set -e`, which never executes
 *    at runtime) is no longer committed to the walker's modeled state.
 *    Disabling it (`set +e`) still commits unconditionally from any
 *    position — the asymmetry is deliberate: only the direction that
 *    could hide a guard failure needs to be trusted from a merely
 *    possible execution path.
 * 10. `builtin CMD` is normalized to CMD before classification (not only
 *     inside the `set`-detection helper), so `builtin eval ...`,
 *     `builtin command ...`, and `builtin set +e` are all classified by
 *     their real effective command instead of falling through
 *     unrecognized. `builtin command set +e` is now caught as an
 *     extra-argv wrapper (WRAPPER_COMMANDS still applies to `command`
 *     itself); `builtin eval ...` is now caught as unanalyzable, same as
 *     bare `eval`.
 *
 * Remaining limitations (not claimed closed):
 * - No constant-folding of `true`/`false` conditions (the credit table
 *   rejects those evasions by position instead).
 * - `guard || false` / `guard || exit 1` are also SHORT_CIRCUIT
 *   (over-strict fail-closed; the right side is not classified).
 * - Custom IFS values are not interpreted; IFS assignment fail-closes.
 * - Errexit, like env, is a single sequential flag (last write wins
 *   across if/else). `if cond; then set +e; else set -e; fi` is not
 *   path-sensitive.
 * - `builtin -- set +e` (end-of-options before `set`) is not
 *   recognized as a `set` invocation.
 * - Bare `printf` in a command substitution is trusted as the real
 *   `printf` builtin without checking whether it was shadowed
 *   (`enable -n printf`) or `PATH`-redirected ahead of the
 *   substitution — filed as #1572 (not opened by this diff; the
 *   path-qualified-`/printf` fix above does not cover it).
 * - `builtin`-prefix stripping (closed item 10) doesn't verify the
 *   stripped-to command is a real shell builtin, so `builtin node ...`
 *   is misclassified as a normal credited guard invocation. NOT known
 *   to be exploitable: at runtime `builtin node ...` errors immediately
 *   ("not a shell builtin") and the step aborts under default errexit,
 *   so it fails safe (always red) rather than silently passing; the one
 *   combination that would matter — pairing it with `set +e` and a
 *   later `exit 0` — is already caught by the orthogonal errexit-off
 *   detection above, independent of this misclassification. Verified
 *   both cases directly against `assertImmutabilityWiring` before
 *   filing. Filed as #1573.
 *
 * A failing guard in `guard && X` does NOT already fail the step if
 * anything follows, because bash's `errexit` exempts every non-final
 * member of an `&&`/`||` list from triggering abort. If `guard` fails,
 * `X` is skipped, but the script does not abort — execution falls
 * through to whatever statement comes next, and a later `exit 0`
 * (or any later successful command) makes the whole step exit 0.
 * That is why the unconditional `&&`-left SHORT_CIRCUIT check is
 * required, not merely tidy.
 */

import { normalizeShellContinuations } from "./normalize-shell-continuations.mjs";

export const IMMUTABILITY_STEP_NAME =
  "Advisory — migration file immutability within PR history";
export const IMMUTABILITY_JOB_NAME = "schema-migration-guard";
export const GUARD_SCRIPT = "scripts/migration-immutability-guard.mjs";

/** @deprecated phrase-regex from #1527 — kept to mutation-prove evasions. */
export const LEGACY_GIT_DIFF_QUIET_SKIP = /if\s+git diff --quiet/;
/** @deprecated phrase-regex from #1527 — kept to mutation-prove evasions. */
export const LEGACY_ADVISORY_FLAG =
  /migration-immutability-guard\.mjs[^\n]*--advisory/;
/** @deprecated phrase-regex from #1527 — kept to mutation-prove evasions. */
export const LEGACY_GUARD_BASE_INVOCATION =
  /node scripts\/migration-immutability-guard\.mjs --base/;

const KIND = Object.freeze({
  ADVISORY: "advisory",
  SKIP: "end-state-skip",
  SHORT_CIRCUIT: "short-circuit",
  EXTRA_ARGV: "extra-argv",
  UNANALYZABLE: "unanalyzable",
  MISSING_GUARD: "missing-guard",
  STEP_IF: "step-if",
  JOB_IF: "job-if",
  CONTINUE_ON_ERROR: "continue-on-error",
});

export const IMMUTABILITY_FAILURE_KIND = KIND;

/**
 * Property A: where a guard invocation may be credited as the step's
 * real invocation. Env/assignment walking does not consult this table.
 *
 * | AST position              | Credit? |
 * |---------------------------|---------|
 * | top-level sequential stmt | yes     |
 * | if/elif condition         | yes     |
 * | && / || left operand      | yes     |
 * | && / || right operand     | no      |
 * | if/elif then/else body    | no      |
 * | inside `!`                | yes     |
 */
const CREDIT_GUARD = Object.freeze({
  script_body: true,
  if_cond: true,
  elif_cond: true,
  andor_left: true,
  not_inner: true,
  andor_right: false,
  if_then: false,
  elif_body: false,
  if_else: false,
});

const SHELLS_WITH_C = new Set([
  "bash",
  "sh",
  "zsh",
  "ksh",
  "dash",
  "/bin/bash",
  "/bin/sh",
  "/usr/bin/bash",
  "/usr/bin/sh",
  "/usr/bin/env",
]);

const WRAPPER_COMMANDS = new Set([
  "env",
  "command",
  "nice",
  "nohup",
  "timeout",
  "stdbuf",
  "xargs",
]);

const UNANALYZABLE_COMMANDS = new Set([
  "eval",
  "source",
  "exec",
  "alias",
  "declare",
  "typeset",
  "local",
  "noglob",
  "coproc",
]);

const UNANALYZABLE_KEYWORDS = new Set([
  "for",
  "while",
  "until",
  "case",
  "select",
  "function",
  "time",
  "coproc",
  "[[",
  "{",
  "}",
  "(",
  ")",
]);

const IF_TERMINATORS = new Set(["then", "elif", "else", "fi"]);
const THEN_TERMINATORS = new Set(["elif", "else", "fi"]);

const OPAQUE_ENV = Object.freeze({
  BASE_REF: { kind: "opaque" },
  EVENT_BASE_SHA: { kind: "opaque" },
  GH_FETCH_TOKEN: { kind: "opaque" },
  GITHUB_EVENT_PATH: { kind: "opaque" },
  GITHUB_REPOSITORY: { kind: "opaque" },
  GITHUB_EVENT_NAME: { kind: "opaque" },
  GITHUB_TOKEN: { kind: "opaque" },
});

const SHA_PARAM_NAMES = new Set([
  "BASE_SHA",
  "EVENT_BASE_SHA",
  "MB",
  "SHA",
  "BASE",
]);

const ALLOWED_GIT_SUBST = new Set(["rev-parse", "merge-base"]);

class ParseError extends Error {
  /**
   * @param {string} message
   * @param {string} [kind]
   */
  constructor(message, kind = KIND.UNANALYZABLE) {
    super(message);
    this.kind = kind;
  }
}

function fail(kind, message) {
  return { ok: false, kind, message };
}

function okResult(guard) {
  return { ok: true, kind: null, message: "", guard };
}

function isSpace(c) {
  return c === " " || c === "\t" || c === "\r";
}

function isIdentStart(c) {
  return /[A-Za-z_]/.test(c);
}

function isIdent(c) {
  return /[A-Za-z0-9_]/.test(c);
}

/**
 * #1527 phrase-regex over continuation-normalized text. A `false` return
 * is a pass of that contract — which an evasion can still satisfy.
 *
 * @param {string} run
 * @returns {boolean}
 */
export function legacyPhraseRegexWouldReject(run) {
  const surface = normalizeShellContinuations(String(run ?? ""));
  if (LEGACY_GIT_DIFF_QUIET_SKIP.test(surface)) return true;
  if (LEGACY_ADVISORY_FLAG.test(surface)) return true;
  if (!LEGACY_GUARD_BASE_INVOCATION.test(surface)) return true;
  return false;
}

/**
 * @param {string} src
 * @param {number} start  index of `$(`
 */
function readCommandSubst(src, start) {
  let i = start + 2;
  let depth = 1;
  let quote = null;
  while (i < src.length && depth > 0) {
    const c = src[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === '"') {
        quote = null;
        i += 1;
        continue;
      }
      if (c === "$" && src[i + 1] === "(") {
        depth += 1;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      i += 1;
      continue;
    }
    if (c === "$" && src[i + 1] === "(") {
      depth += 1;
      i += 2;
      continue;
    }
    if (c === ")") {
      depth -= 1;
      i += 1;
      continue;
    }
    i += 1;
  }
  if (depth !== 0) {
    throw new ParseError(
      "unanalyzable unterminated command substitution in immutability step",
    );
  }
  return { inner: src.slice(start + 2, i - 1), next: i };
}

/**
 * @param {string} src
 * @param {number} start
 */
function readWord(src, i) {
  const parts = [];
  const start = i;

  const pushLiteral = (value, quoted) => {
    if (!value) return;
    const last = parts[parts.length - 1];
    if (last && last.kind === "literal" && last.quoted === quoted) {
      last.value += value;
      return;
    }
    parts.push({ kind: "literal", value, quoted: Boolean(quoted) });
  };

  while (i < src.length) {
    const c = src[i];
    if (isSpace(c) || c === "\n") break;
    if (
      c === "&" ||
      c === "|" ||
      c === ";" ||
      c === "<" ||
      c === ">" ||
      c === "(" ||
      c === ")"
    ) {
      break;
    }
    if (c === "#" && i === start) break;

    if (c === "'") {
      i += 1;
      let value = "";
      while (i < src.length && src[i] !== "'") {
        value += src[i];
        i += 1;
      }
      if (i >= src.length) {
        throw new ParseError(
          "unanalyzable unterminated single quote in immutability step",
        );
      }
      i += 1;
      pushLiteral(value, true);
      continue;
    }

    if (c === "$" && src[i + 1] === "'") {
      i += 2;
      let value = "";
      let escaped = false;
      while (i < src.length && src[i] !== "'") {
        if (src[i] === "\\") {
          escaped = true;
          break;
        }
        value += src[i];
        i += 1;
      }
      if (escaped || i >= src.length) {
        throw new ParseError(
          "unanalyzable ANSI-C quoting in immutability step",
        );
      }
      i += 1;
      pushLiteral(value, true);
      continue;
    }

    if (c === "$" && src[i + 1] === "{" && src[i + 2] === "{") {
      parts.push({ kind: "github" });
      const end = src.indexOf("}}", i + 3);
      if (end === -1) {
        throw new ParseError(
          "unanalyzable unterminated ${{ }} interpolation in immutability step",
        );
      }
      i = end + 2;
      continue;
    }

    if (c === '"') {
      i += 1;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\") {
          if (i + 1 >= src.length) {
            throw new ParseError(
              "unanalyzable unterminated escape in immutability step",
            );
          }
          pushLiteral(src[i + 1], true);
          i += 2;
          continue;
        }
        if (src[i] === "$" && src[i + 1] === "{" && src[i + 2] === "{") {
          parts.push({ kind: "github" });
          const end = src.indexOf("}}", i + 3);
          if (end === -1) {
            throw new ParseError(
              "unanalyzable unterminated ${{ }} interpolation in immutability step",
            );
          }
          i = end + 2;
          continue;
        }
        if (src[i] === "$" && src[i + 1] === "(") {
          const subst = readCommandSubst(src, i);
          parts.push({ kind: "subst", inner: subst.inner, quoted: true });
          i = subst.next;
          continue;
        }
        if (src[i] === "`") {
          throw new ParseError(
            "unanalyzable backtick command substitution in immutability step",
          );
        }
        if (src[i] === "$") {
          const param = readParam(src, i);
          parts.push({ ...param.part, quoted: true });
          i = param.next;
          continue;
        }
        pushLiteral(src[i], true);
        i += 1;
      }
      if (i >= src.length) {
        throw new ParseError(
          "unanalyzable unterminated double quote in immutability step",
        );
      }
      i += 1;
      continue;
    }

    if (c === "`") {
      throw new ParseError(
        "unanalyzable backtick command substitution in immutability step",
      );
    }

    if (c === "$" && src[i + 1] === "(") {
      const subst = readCommandSubst(src, i);
      parts.push({ kind: "subst", inner: subst.inner, quoted: false });
      i = subst.next;
      continue;
    }

    if (c === "$") {
      const param = readParam(src, i);
      parts.push(param.part);
      i = param.next;
      continue;
    }

    let lit = "";
    while (i < src.length) {
      const ch = src[i];
      if (isSpace(ch) || ch === "\n") break;
      if (
        ch === "'" ||
        ch === '"' ||
        ch === "`" ||
        ch === "$" ||
        ch === "&" ||
        ch === "|" ||
        ch === ";" ||
        ch === "<" ||
        ch === ">" ||
        ch === "(" ||
        ch === ")"
      ) {
        break;
      }
      if (ch === "\\" && src[i + 1] === "\n") break;
      if (ch === "\\") {
        if (i + 1 >= src.length) break;
        lit += src[i + 1];
        i += 2;
        continue;
      }
      lit += ch;
      i += 1;
    }
    pushLiteral(lit, false);
  }

  if (parts.length === 0) {
    parts.push({ kind: "literal", value: "", quoted: false });
  }
  return { token: { kind: "word", parts }, next: i };
}

/**
 * @param {string} src
 * @param {number} i  index of `$`
 */
function readParam(src, i) {
  if (src[i + 1] === "{") {
    let j = i + 2;
    if (src[j] === "!" || src[j] === "#" || src[j] === "(") {
      throw new ParseError(
        "unanalyzable parameter expansion in immutability step",
      );
    }
    let name = "";
    while (j < src.length && isIdent(src[j])) {
      name += src[j];
      j += 1;
    }
    if (!name) {
      throw new ParseError(
        "unanalyzable parameter expansion in immutability step",
      );
    }
    if (src[j] === "}") {
      return {
        part: { kind: "param", name, quoted: false },
        next: j + 1,
      };
    }
    const opTwo = src.slice(j, j + 2);
    const opOne = src[j];
    let op = null;
    if (opTwo === ":-" || opTwo === ":=" || opTwo === ":+" || opTwo === ":?") {
      op = opTwo;
      j += 2;
    } else if (opOne === "-" || opOne === "=" || opOne === "+" || opOne === "?") {
      op = opOne;
      j += 1;
    } else {
      throw new ParseError(
        "unanalyzable parameter expansion in immutability step",
      );
    }
    let def = "";
    while (j < src.length && src[j] !== "}") {
      const ch = src[j];
      if (ch === "$" || ch === "`" || ch === "'" || ch === '"' || ch === "\\") {
        throw new ParseError(
          "unanalyzable nested expansion in parameter default in immutability step",
        );
      }
      def += ch;
      j += 1;
    }
    if (src[j] !== "}") {
      throw new ParseError(
        "unanalyzable parameter expansion in immutability step",
      );
    }
    return {
      part: { kind: "param", name, quoted: false, op, default: def },
      next: j + 1,
    };
  }
  if (src[i + 1] === "$" || src[i + 1] === "?" || src[i + 1] === "#") {
    throw new ParseError(
      "unanalyzable special parameter in immutability step",
    );
  }
  if (!isIdentStart(src[i + 1] ?? "")) {
    return {
      part: { kind: "literal", value: "$", quoted: false },
      next: i + 1,
    };
  }
  let j = i + 1;
  let name = "";
  while (j < src.length && isIdent(src[j])) {
    name += src[j];
    j += 1;
  }
  return {
    part: { kind: "param", name, quoted: false },
    next: j,
  };
}

function tokenize(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (isSpace(c)) {
      i += 1;
      continue;
    }
    if (c === "\n") {
      if (tokens[tokens.length - 1]?.kind !== "op") {
        tokens.push({ kind: "op", value: ";" });
      }
      i += 1;
      continue;
    }
    const prev = tokens[tokens.length - 1];
    const atWordStart =
      i === 0 ||
      isSpace(src[i - 1]) ||
      src[i - 1] === "\n" ||
      prev?.kind === "op" ||
      prev?.kind === "redir";
    if (c === "#" && atWordStart) {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }

    const rest = src.slice(i);
    const redir = rest.match(/^(\d*)(>>|<<|<&|>&|<|>)/);
    if (redir && atWordStart && (redir[1] !== "" || redir[2])) {
      if (redir[2] === "<<" || redir[2] === "<<-") {
        throw new ParseError(
          "unanalyzable heredoc in immutability step",
        );
      }
      tokens.push({ kind: "redir", value: redir[0] });
      i += redir[0].length;
      continue;
    }

    if (c === "&" || c === "|" || c === ";" || c === "(" || c === ")") {
      const two = src.slice(i, i + 2);
      if (two === "&&" || two === "||" || two === ";;" || two === "|&") {
        if (two === "|&" || two === ";;") {
          throw new ParseError(
            `unanalyzable operator ${two} in immutability step`,
          );
        }
        tokens.push({ kind: "op", value: two });
        i += 2;
        continue;
      }
      if (c === "&") {
        throw new ParseError(
          "unanalyzable background operator in immutability step",
        );
      }
      if (c === "|") {
        throw new ParseError(
          "unanalyzable pipe in immutability step (could hide the guard exit status)",
        );
      }
      if (c === "(" || c === ")") {
        throw new ParseError(
          "unanalyzable subshell grouping in immutability step",
        );
      }
      tokens.push({ kind: "op", value: ";" });
      i += 1;
      continue;
    }

    const word = readWord(src, i);
    tokens.push(word.token);
    i = word.next;
  }
  return tokens;
}

function keyword(token) {
  if (token?.kind !== "word") return null;
  if (token.parts.length !== 1) return null;
  const part = token.parts[0];
  if (part.kind === "literal" && !part.quoted) return part.value;
  return null;
}

function asAssignment(word) {
  if (word?.kind !== "word") return null;
  const first = word.parts[0];
  if (!first || first.kind !== "literal" || first.quoted) return null;
  const match = first.value.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
  if (!match) return null;
  const name = match[1];
  const valueParts = [];
  if (match[2]) {
    valueParts.push({ kind: "literal", value: match[2], quoted: false });
  }
  valueParts.push(...word.parts.slice(1));
  return { name, valueParts };
}

/**
 * @param {object} cursor
 * @param {Set<string>} terminators
 */
function parseScript(tokens) {
  const cursor = { tokens, i: 0 };
  const body = parseCompoundList(cursor, new Set());
  skipSeps(cursor);
  if (cursor.i < tokens.length) {
    const extra = keyword(tokens[cursor.i]) ?? tokens[cursor.i].kind;
    throw new ParseError(
      `unanalyzable trailing tokens in immutability step (${extra})`,
    );
  }
  return { kind: "script", body };
}

function skipSeps(cursor) {
  while (cursor.tokens[cursor.i]?.kind === "op" && cursor.tokens[cursor.i].value === ";") {
    cursor.i += 1;
  }
}

function parseCompoundList(cursor, terminators) {
  const stmts = [];
  while (cursor.i < cursor.tokens.length) {
    skipSeps(cursor);
    const token = cursor.tokens[cursor.i];
    if (!token) break;
    const kw = keyword(token);
    if (kw && terminators.has(kw)) break;
    stmts.push(parseAndOr(cursor, terminators));
  }
  return stmts;
}

function parseAndOr(cursor, terminators) {
  let node = parsePipeline(cursor, terminators);
  while (cursor.i < cursor.tokens.length) {
    const token = cursor.tokens[cursor.i];
    if (token?.kind === "op" && (token.value === "&&" || token.value === "||")) {
      cursor.i += 1;
      const right = parsePipeline(cursor, terminators);
      node = { kind: "andor", op: token.value, left: node, right };
      continue;
    }
    break;
  }
  return node;
}

function parsePipeline(cursor, terminators) {
  skipSeps(cursor);
  const token = cursor.tokens[cursor.i];
  if (!token) {
    throw new ParseError("unanalyzable empty command in immutability step");
  }
  const kw = keyword(token);
  if (kw === "if") return parseIf(cursor);
  if (kw === "!") {
    cursor.i += 1;
    const inner = parsePipeline(cursor, terminators);
    return { kind: "not", inner };
  }
  if (kw && UNANALYZABLE_KEYWORDS.has(kw)) {
    throw new ParseError(
      `unanalyzable keyword ${kw} in immutability step`,
    );
  }
  return parseSimple(cursor, terminators);
}

function parseIf(cursor) {
  cursor.i += 1; // if
  const cond = parseCompoundList(cursor, new Set(["then"]));
  if (keyword(cursor.tokens[cursor.i]) !== "then") {
    throw new ParseError("unanalyzable if without then in immutability step");
  }
  cursor.i += 1;
  const thenBody = parseCompoundList(cursor, THEN_TERMINATORS);
  const elifs = [];
  while (keyword(cursor.tokens[cursor.i]) === "elif") {
    cursor.i += 1;
    const elifCond = parseCompoundList(cursor, new Set(["then"]));
    if (keyword(cursor.tokens[cursor.i]) !== "then") {
      throw new ParseError("unanalyzable elif without then in immutability step");
    }
    cursor.i += 1;
    const elifBody = parseCompoundList(cursor, THEN_TERMINATORS);
    elifs.push({ cond: elifCond, body: elifBody });
  }
  let elseBody = [];
  if (keyword(cursor.tokens[cursor.i]) === "else") {
    cursor.i += 1;
    elseBody = parseCompoundList(cursor, new Set(["fi"]));
  }
  if (keyword(cursor.tokens[cursor.i]) !== "fi") {
    throw new ParseError("unanalyzable if without fi in immutability step");
  }
  cursor.i += 1;
  return { kind: "if", cond, thenBody, elifs, elseBody };
}

function parseSimple(cursor, terminators) {
  const assignments = [];
  const argvWords = [];
  while (cursor.i < cursor.tokens.length) {
    const token = cursor.tokens[cursor.i];
    if (token?.kind === "op") break;
    if (token?.kind === "redir") {
      cursor.i += 1;
      if (cursor.tokens[cursor.i]?.kind === "word") cursor.i += 1;
      continue;
    }
    const kw = keyword(token);
    if (kw && (terminators.has(kw) || IF_TERMINATORS.has(kw) || kw === "if" || kw === "fi" || kw === "then" || kw === "else" || kw === "elif")) {
      break;
    }
    if (argvWords.length === 0) {
      const assignment = asAssignment(token);
      if (assignment) {
        assignments.push(assignment);
        cursor.i += 1;
        continue;
      }
    }
    if (token?.kind !== "word") {
      throw new ParseError("unanalyzable token in simple command");
    }
    argvWords.push(token);
    cursor.i += 1;
  }
  return { kind: "simple", assignments, argvWords };
}

function cloneEnv(env) {
  return { ...env };
}

function allowedSubstArgv(argv) {
  if (argv.length < 2) return false;
  if (argv[0] !== "git") return false;
  return ALLOWED_GIT_SUBST.has(argv[1]);
}

/**
 * @param {object[]} parts
 * @param {Record<string, {kind: string, value?: string}>} env
 */
function resolveParts(parts, env, depth = 0) {
  if (depth > 8) {
    return { kind: "unanalyzable", reason: "expansion depth" };
  }
  if (parts.some((part) => part.kind === "github")) {
    return { kind: "unanalyzable", reason: "${{ }} interpolation" };
  }
  if (parts.some((part) => part.kind === "unanalyzable")) {
    const first = parts.find((part) => part.kind === "unanalyzable");
    return { kind: "unanalyzable", reason: first.reason ?? "word" };
  }

  /** @type {string} */
  let literal = "";
  let opaque = false;
  let unresolved = false;
  let unresolvedName = "";

  for (const part of parts) {
    if (part.kind === "literal") {
      literal += part.value;
      continue;
    }
    if (part.kind === "param") {
      const bound = env[part.name];
      const op = part.op ?? "";
      const useAlternate = op === ":+" || op === "+";
      const useDefault = op === ":-" || op === "-" || op === ":=" || op === "=";
      const useError = op === ":?" || op === "?";
      if (bound?.kind === "literal") {
        if (useAlternate) {
          if (bound.value !== "") literal += part.default ?? "";
          continue;
        }
        literal += bound.value;
        continue;
      }
      if (bound?.kind === "opaque") {
        if (useAlternate || useError) {
          return {
            kind: "unanalyzable",
            reason: `${op || "expansion"} on opaque $${part.name}`,
          };
        }
        opaque = true;
        continue;
      }
      if (useDefault) {
        literal += part.default ?? "";
        continue;
      }
      if (useError) {
        return {
          kind: "unanalyzable",
          reason: `unbound $${part.name} with ${op}`,
        };
      }
      if (useAlternate) {
        continue;
      }
      unresolved = true;
      unresolvedName = part.name;
      continue;
    }
    if (part.kind === "subst") {
      const inner = analyzeSubst(part.inner, env, depth + 1);
      if (inner.kind === "unanalyzable") return inner;
      if (inner.kind === "opaque") {
        opaque = true;
        continue;
      }
      if (inner.kind === "literal") {
        literal += inner.value;
        continue;
      }
      unresolved = true;
      continue;
    }
    return { kind: "unanalyzable", reason: `word part ${part.kind}` };
  }

  if (unresolved) {
    return { kind: "unresolved", name: unresolvedName, value: literal };
  }
  if (opaque) return { kind: "opaque", value: literal };
  return { kind: "literal", value: literal };
}

function substLooksDangerous(inner) {
  const text = String(inner);
  if (text.includes(GUARD_SCRIPT)) return true;
  if (/\beval\b/.test(text)) return true;
  if (/\b(?:bash|zsh|ksh|dash)\b/.test(text)) return true;
  if (/(?:^|[\s/])sh\b/.test(text) && /\s-c\b/.test(text)) return true;
  if (/\bgit\b/.test(text) && /\bdiff\b/.test(text)) return true;
  return false;
}

/**
 * Command substitutions that are not git rev-parse/merge-base and are not
 * parseable as a simple command (pipes, etc.) cannot inject --advisory or a
 * skip unless the inner text names those constructs. Opaque is the safe
 * binding for values like `printf | base64` used only as HTTP credentials.
 *
 * @param {string} inner
 * @param {string} reason
 */
function opaqueOrDangerousSubst(inner, reason) {
  if (substLooksDangerous(inner)) {
    return { kind: "unanalyzable", reason };
  }
  return { kind: "opaque", value: "" };
}

function analyzeSubst(inner, env, depth) {
  let tokens;
  try {
    tokens = tokenize(normalizeShellContinuations(inner));
  } catch (err) {
    return opaqueOrDangerousSubst(
      inner,
      err instanceof Error ? err.message : "subst tokenize",
    );
  }
  const cursor = { tokens, i: 0 };
  skipSeps(cursor);
  if (cursor.i >= tokens.length) {
    return { kind: "unanalyzable", reason: "empty command substitution" };
  }
  let simple;
  try {
    simple = parseSimple(cursor, new Set());
    skipSeps(cursor);
    if (cursor.i < tokens.length) {
      return opaqueOrDangerousSubst(inner, "compound command substitution");
    }
  } catch (err) {
    return opaqueOrDangerousSubst(
      inner,
      err instanceof Error ? err.message : "subst parse",
    );
  }
  const resolvedArgv = resolveArgv(simple.argvWords, env, depth);
  if (!resolvedArgv.ok) {
    return opaqueOrDangerousSubst(
      inner,
      resolvedArgv.resolved.reason ?? "subst argv",
    );
  }
  if (
    resolvedArgv.argv.length === 3 &&
    resolvedArgv.argv.every((arg) => arg.kind === "literal") &&
    resolvedArgv.argv[0].value === "printf" &&
    resolvedArgv.argv[1].value === "%s"
  ) {
    return { kind: "literal", value: resolvedArgv.argv[2].value };
  }
  // Path-qualified ".../printf" is not the printf builtin/coreutil.
  // Fail closed rather than modeling argv[2] as the substitution result.
  if (
    resolvedArgv.argv[0]?.kind === "literal" &&
    resolvedArgv.argv[0].value.endsWith("/printf")
  ) {
    return {
      kind: "unanalyzable",
      reason: `command substitution ${resolvedArgv.argv[0].value}`,
    };
  }
  const argv = resolvedArgv.argv.map((arg) =>
    arg.kind === "literal" ? arg.value : displayArg(arg),
  );
  if (allowedSubstArgv(argv)) return { kind: "opaque" };
  return {
    kind: "unanalyzable",
    reason: `command substitution ${argv[0] ?? ""}`.trim(),
  };
}

function wordHasUnquotedExpansion(parts) {
  return parts.some(
    (part) =>
      (part.kind === "param" || part.kind === "subst") && !part.quoted,
  );
}

function splitDefaultIfs(value) {
  if (value === "") return [];
  return value.split(/[ \t\n]+/).filter((field) => field !== "");
}

/**
 * Field-split one argv word that contains an unquoted expansion.
 * Quoted expansions and literals are never split; unquoted opaque /
 * unresolved expansions fail closed (could hide extra flags).
 *
 * @param {object[]} parts
 * @param {Record<string, {kind: string, value?: string}>} env
 * @param {number} depth
 */
function fieldSplitWord(parts, env, depth) {
  const slots = [{ kind: "literal", value: "" }];
  for (const part of parts) {
    if (part.kind === "literal") {
      slots[slots.length - 1].value += part.value;
      continue;
    }
    if (part.kind === "github") {
      return {
        ok: false,
        resolved: { kind: "unanalyzable", reason: "${{ }} interpolation" },
      };
    }
    if (part.kind !== "param" && part.kind !== "subst") {
      return {
        ok: false,
        resolved: { kind: "unanalyzable", reason: `word part ${part.kind}` },
      };
    }
    const resolved = resolveParts([part], env, depth);
    if (part.quoted) {
      if (resolved.kind === "unanalyzable") return { ok: false, resolved };
      if (resolved.kind !== "literal") {
        return {
          ok: false,
          resolved: {
            kind: "unanalyzable",
            reason:
              "quoted expansion mixed with unquoted expansion in one argv word",
          },
        };
      }
      slots[slots.length - 1].value += resolved.value;
      continue;
    }
    if (resolved.kind === "unanalyzable") {
      return {
        ok: false,
        resolved: {
          kind: "unanalyzable",
          reason: `unquoted expansion field-split is unanalyzable (${resolved.reason})`,
        },
      };
    }
    if (resolved.kind !== "literal") {
      return {
        ok: false,
        resolved: {
          kind: "unanalyzable",
          reason:
            "unquoted expansion could field-split into extra flags (--advisory)",
        },
      };
    }
    const fields = splitDefaultIfs(resolved.value);
    const leading = /^[ \t\n]/.test(resolved.value);
    const trailing = /[ \t\n]$/.test(resolved.value);
    if (fields.length === 0) {
      if ((leading || trailing) && slots[slots.length - 1].value !== "") {
        slots.push({ kind: "literal", value: "" });
      }
      continue;
    }
    slots[slots.length - 1].value += fields[0];
    for (let i = 1; i < fields.length; i += 1) {
      slots.push({ kind: "literal", value: fields[i] });
    }
    if (trailing) {
      slots.push({ kind: "literal", value: "" });
    }
  }
  const nonempty = slots.filter((slot) => slot.value !== "");
  if (nonempty.length === 0) {
    return { ok: true, argv: [{ kind: "literal", value: "" }] };
  }
  return { ok: true, argv: nonempty };
}

function resolveArgv(argvWords, env, depth = 0) {
  const argv = [];
  for (const word of argvWords) {
    if (!wordHasUnquotedExpansion(word.parts)) {
      const resolved = resolveParts(word.parts, env, depth);
      if (resolved.kind === "unanalyzable") {
        return { ok: false, resolved, argv };
      }
      argv.push(resolved);
      continue;
    }
    if (Object.hasOwn(env, "IFS")) {
      return {
        ok: false,
        resolved: {
          kind: "unanalyzable",
          reason:
            "unquoted expansion after IFS assignment (field-splitting is unanalyzable)",
        },
        argv,
      };
    }
    const split = fieldSplitWord(word.parts, env, depth);
    if (!split.ok) {
      return { ok: false, resolved: split.resolved, argv };
    }
    argv.push(...split.argv);
  }
  return { ok: true, argv };
}

function displayArg(resolved) {
  if (resolved.kind === "literal") return resolved.value;
  if (resolved.kind === "opaque") return resolved.value || "<opaque>";
  if (resolved.kind === "unresolved") return `$${resolved.name}`;
  return "<unanalyzable>";
}

function applyAssignment(env, assignment) {
  const resolved = resolveParts(assignment.valueParts, env);
  env[assignment.name] = resolved;
  return resolved;
}

function isExitZero(node, env) {
  if (node?.kind !== "simple") return false;
  const { ok, argv } = resolveArgv(node.argvWords, env);
  if (!ok || argv.length === 0 || argv[0].kind !== "literal") return false;
  if (argv[0].value !== "exit") return false;
  if (argv.length === 1) return true;
  return argv[1].kind === "literal" && argv[1].value === "0";
}

/**
 * Argv of a `set` invocation after stripping a `builtin` pass-through
 * prefix. Absolute-path commands ending in "/set" are recognized the
 * same way `gitDiffSkipFlag` recognizes commands ending in "/git".
 * `env`/`command` wrappers are already EXTRA_ARGV via WRAPPER_COMMANDS
 * — they never reach here.
 *
 * @param {object[] | undefined} argv
 * @returns {object[] | null}
 */
function setInvocationArgv(argv) {
  if (!Array.isArray(argv) || argv.length === 0) return null;
  let rest = argv;
  while (
    rest.length &&
    rest[0]?.kind === "literal" &&
    rest[0].value === "builtin"
  ) {
    rest = rest.slice(1);
  }
  if (rest.length === 0 || rest[0]?.kind !== "literal") return null;
  const name = rest[0].value;
  if (name === "set" || name.endsWith("/set")) return rest;
  return null;
}

/**
 * Track bash `errexit` through `set -e` / `set +e` / `set -o errexit`.
 * GitHub Actions runs `run:` steps under `bash -e`, so the default is on.
 * `argv` is the slice starting at `set` (see `setInvocationArgv`).
 *
 * @param {object[]} argv
 * @param {boolean} errexit
 */
function applySetErrexit(argv, errexit) {
  if (!argv.length || argv[0].kind !== "literal") {
    return { errexit, unanalyzable: "non-literal set command" };
  }
  const name = argv[0].value;
  if (name !== "set" && !name.endsWith("/set")) {
    return { errexit };
  }
  const args = [];
  for (let i = 1; i < argv.length; i += 1) {
    if (argv[i].kind !== "literal") {
      return {
        errexit,
        unanalyzable: "non-literal set argument (could hide +e)",
      };
    }
    args.push(argv[i].value);
  }
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--") break;
    if (a === "-o" || a === "+o") {
      const opt = args[i + 1];
      if (opt === undefined) {
        return { errexit, unanalyzable: "set -o without option name" };
      }
      i += 1;
      if (opt === "errexit") errexit = a === "-o";
      continue;
    }
    if (a.length >= 2 && (a[0] === "-" || a[0] === "+") && a[1] !== "-") {
      const enable = a[0] === "-";
      for (let j = 1; j < a.length; j += 1) {
        const ch = a[j];
        if (ch === "e") {
          errexit = enable;
          continue;
        }
        if (ch === "o") {
          const opt = args[i + 1];
          if (opt === undefined) {
            return { errexit, unanalyzable: "set -o without option name" };
          }
          if (j !== a.length - 1) {
            return {
              errexit,
              unanalyzable: "set -o clustered with trailing letters",
            };
          }
          i += 1;
          if (opt === "errexit") errexit = enable;
        }
      }
    }
  }
  return { errexit };
}

function gitDiffSkipFlag(argv) {
  if (argv.length === 0) return false;
  const cmd = argv[0];
  if (cmd.kind === "unresolved") return "unresolved";
  if (cmd.kind !== "literal") return false;
  const name = cmd.value;
  if (name !== "git" && !name.endsWith("/git")) return false;
  const tokens = argv.map((arg) => (arg.kind === "literal" ? arg.value : null));
  const hasDiff = tokens.includes("diff");
  const hasQuiet = tokens.includes("--quiet") || tokens.includes("--exit-code");
  const unresolved = argv.some((arg, index) => index > 0 && arg.kind === "unresolved");
  if (unresolved && !hasDiff) return "unresolved";
  if (unresolved && hasDiff) return "unresolved";
  if (hasDiff && hasQuiet) return "skip";
  return false;
}

function looksLikeGuardScript(resolved) {
  if (resolved.kind !== "literal") return false;
  return (
    resolved.value === GUARD_SCRIPT ||
    resolved.value.endsWith(`/${GUARD_SCRIPT}`)
  );
}

function classifyNodeCommand(node, env) {
  if (node?.kind !== "simple") return { type: "other" };
  // Prefix assignments must not affect this command's own argv (bash
  // expands args from the environment as it stood BEFORE this statement)
  // and must not persist past a command that has argv. Bare `NAME=value`
  // (no argv) still persists for later statements.
  const persist = node.argvWords.length === 0;
  const preEnv = cloneEnv(env);
  const assignTarget = persist ? env : cloneEnv(env);
  for (const assignment of node.assignments) {
    const resolved = applyAssignment(assignTarget, assignment);
    if (resolved.kind === "unanalyzable") {
      return { type: "unanalyzable", reason: resolved.reason };
    }
  }
  if (node.argvWords.length === 0) {
    return { type: "assignment" };
  }
  if (node.assignments.some((assignment) => assignment.name === "IFS")) {
    preEnv.IFS = { kind: "unanalyzable", reason: "IFS assignment" };
  }
  const resolved = resolveArgv(node.argvWords, preEnv);
  if (!resolved.ok) {
    return { type: "unanalyzable", reason: resolved.resolved.reason };
  }
  let argv = resolved.argv;
  // `builtin CMD` bypasses any function/alias override of CMD and still
  // fully resolves to CMD's ordinary builtin behavior. Strip every leading
  // `builtin` token before classifying, so `builtin eval ...`,
  // `builtin command ...`, `builtin set +e`, etc. are classified by their
  // REAL effective command instead of silently falling through as an
  // unrecognized "other" invocation that neither the eval/UNANALYZABLE
  // check, the WRAPPER_COMMANDS check, nor `setInvocationArgv` ever sees
  // (#1568 round 4).
  while (
    argv.length > 1 &&
    argv[0]?.kind === "literal" &&
    argv[0].value === "builtin"
  ) {
    argv = argv.slice(1);
  }
  const cmd = argv[0];
  if (cmd.kind === "unresolved") {
    return {
      type: "unanalyzable",
      reason: `unresolved command name $${cmd.name}`,
    };
  }
  if (cmd.kind !== "literal") {
    return { type: "unanalyzable", reason: "non-literal command name" };
  }
  const name = cmd.value;
  if (name === "eval" || UNANALYZABLE_COMMANDS.has(name)) {
    return { type: "unanalyzable", reason: name };
  }
  if (SHELLS_WITH_C.has(name) || name.endsWith("/bash") || name.endsWith("/sh")) {
    const hasC = argv.some((arg) => arg.kind === "literal" && arg.value === "-c");
    if (hasC || name === "/usr/bin/env") {
      return { type: "unanalyzable", reason: `${name} -c` };
    }
  }
  if (WRAPPER_COMMANDS.has(name)) {
    return { type: "extra-argv", argv };
  }
  if (name === "export") {
    for (const word of node.argvWords.slice(1)) {
      const assignment = asAssignment(word);
      if (assignment) {
        const value = applyAssignment(env, assignment);
        if (value.kind === "unanalyzable") {
          return { type: "unanalyzable", reason: value.reason };
        }
        continue;
      }
      const exported = resolveParts(word.parts, env);
      if (exported.kind === "unanalyzable") {
        return { type: "unanalyzable", reason: exported.reason };
      }
      if (exported.kind === "literal" && exported.value.startsWith("-")) {
        return { type: "unanalyzable", reason: `export ${exported.value}` };
      }
    }
    return { type: "assignment" };
  }

  const skip = gitDiffSkipFlag(argv);
  if (skip === "unresolved") {
    return {
      type: "unanalyzable",
      reason: "unresolved indirection on git argv that could hide a --quiet skip",
    };
  }
  if (skip === "skip") {
    return { type: "skip", argv };
  }

  const scriptIndex = argv.findIndex((arg) => looksLikeGuardScript(arg));
  if (scriptIndex >= 0 || name === "node") {
    return { type: "node", argv, scriptIndex };
  }

  for (const arg of argv) {
    if (arg.kind === "unanalyzable") {
      return { type: "unanalyzable", reason: arg.reason };
    }
  }
  return { type: "other", argv };
}

function inspectGuardArgv(argv, scriptIndex) {
  if (argv[0]?.kind !== "literal" || argv[0].value !== "node") {
    return fail(
      KIND.EXTRA_ARGV,
      `immutability step extra-argv wrapper around ${GUARD_SCRIPT} (argv[0] is ${displayArg(argv[0] ?? { kind: "literal", value: "" })})`,
    );
  }
  if (scriptIndex !== 1) {
    return fail(
      KIND.EXTRA_ARGV,
      `immutability step extra-argv wrapper: ${GUARD_SCRIPT} is not argv[1] of node`,
    );
  }
  const rest = argv.slice(2);
  const flags = [];
  let sawBase = false;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg.kind === "unresolved") {
      return fail(
        KIND.UNANALYZABLE,
        `unresolved indirection $${arg.name} on the immutability guard argv (could hide --advisory)`,
      );
    }
    if (arg.kind === "opaque") {
      return fail(
        KIND.UNANALYZABLE,
        "opaque extra argv on the immutability guard (could hide --advisory)",
      );
    }
    if (arg.kind !== "literal") {
      return fail(
        KIND.UNANALYZABLE,
        "unanalyzable immutability guard argument",
      );
    }
    if (arg.kind === "literal" && arg.value === "--advisory") {
      return fail(
        KIND.ADVISORY,
        "immutability step passes --advisory to migration-immutability-guard.mjs",
      );
    }
    if (arg.kind === "literal" && arg.value.startsWith("--") && arg.value !== "--base") {
      return fail(
        KIND.EXTRA_ARGV,
        `immutability step extra argv ${arg.value} on migration-immutability-guard.mjs`,
      );
    }
    if (arg.kind === "literal" && arg.value === "--base") {
      const value = rest[i + 1];
      if (!value) {
        return fail(
          KIND.MISSING_GUARD,
          "immutability step must invoke node scripts/migration-immutability-guard.mjs --base",
        );
      }
      if (value.kind === "unresolved" && !SHA_PARAM_NAMES.has(value.name)) {
        return fail(
          KIND.UNANALYZABLE,
          `unresolved --base value $${value.name} in immutability step`,
        );
      }
      if (value.kind === "literal" && value.value.startsWith("--")) {
        return fail(
          KIND.EXTRA_ARGV,
          `immutability step --base value is a flag (${value.value})`,
        );
      }
      sawBase = true;
      i += 1;
      continue;
    }
    if (arg.kind === "literal") {
      flags.push(arg.value);
    }
  }
  if (!sawBase) {
    return fail(
      KIND.MISSING_GUARD,
      "immutability step must invoke node scripts/migration-immutability-guard.mjs --base",
    );
  }
  if (flags.length > 0) {
    return fail(
      KIND.EXTRA_ARGV,
      `immutability step extra argv ${flags.join(" ")} on migration-immutability-guard.mjs`,
    );
  }
  return null;
}

function analyzeAst(ast) {
  const env = cloneEnv(OPAQUE_ENV);
  const findings = [];
  let guard = null;
  // GitHub Actions runs `run:` steps under `bash -e`.
  let errexit = true;
  let guardUnderPlusE = false;

  const record = (result) => {
    if (result && result.ok === false) findings.push(result);
  };

  const condHasGuard = (list) => {
    const snap = cloneEnv(env);
    return list.some((stmt) => nodeContainsGuard(stmt, snap));
  };

  const walk = (node, credit) => {
    if (!node) return;
    if (node.kind === "script") {
      for (const stmt of node.body) walk(stmt, CREDIT_GUARD.script_body);
      if (guardUnderPlusE && node.body.length > 0) {
        const last = node.body[node.body.length - 1];
        if (
          isExitZero(last, cloneEnv(env)) ||
          !isGuardNode(last, cloneEnv(env))
        ) {
          record(
            fail(
              KIND.SHORT_CIRCUIT,
              "immutability guard exit status is overridden by set +e followed by a later unconditional exit 0 (or later command)",
            ),
          );
        }
      }
      return;
    }
    if (node.kind === "if") {
      // Property B: a guard used as an if/elif condition always runs
      // (property A credits it) but POSIX if returns 0 when the
      // condition fails and there is no else. Fail closed regardless
      // of whether an else branch exists.
      if (condHasGuard(node.cond)) {
        record(
          fail(
            KIND.SHORT_CIRCUIT,
            "immutability guard is short-circuited as an if/elif condition (POSIX if returns 0 when the condition fails and there is no else that fails)",
          ),
        );
      }
      for (const stmt of node.cond) {
        walk(stmt, credit && CREDIT_GUARD.if_cond);
      }
      for (const stmt of node.thenBody) {
        walk(stmt, credit && CREDIT_GUARD.if_then);
      }
      for (const elif of node.elifs) {
        if (condHasGuard(elif.cond)) {
          record(
            fail(
              KIND.SHORT_CIRCUIT,
              "immutability guard is short-circuited as an if/elif condition (POSIX if returns 0 when the condition fails and there is no else that fails)",
            ),
          );
        }
        for (const stmt of elif.cond) {
          walk(stmt, credit && CREDIT_GUARD.elif_cond);
        }
        for (const stmt of elif.body) {
          walk(stmt, credit && CREDIT_GUARD.elif_body);
        }
      }
      for (const stmt of node.elseBody) {
        walk(stmt, credit && CREDIT_GUARD.if_else);
      }
      return;
    }
    if (node.kind === "not") {
      // `! <guard>` inverts the guard's exit status: a real violation
      // (nonzero) becomes a successful step. walk()ing the inner node
      // alone would still set `guard` from finding a well-formed
      // invocation there, silently overlooking the negation.
      if (nodeContainsGuard(node.inner, cloneEnv(env))) {
        record(
          fail(
            KIND.SHORT_CIRCUIT,
            "immutability guard is negated with ! (a guard failure would invert to a successful step)",
          ),
        );
      }
      walk(node.inner, credit && CREDIT_GUARD.not_inner);
      return;
    }
    if (node.kind === "andor") {
      // Snapshot BEFORE walking either child. All the left-side checks
      // below ("is node.left the guard / the git-diff-quiet skip")
      // classify how node.left resolves in the environment as it stood
      // when this andor node actually runs — not after node.right has
      // also executed. Reusing the live, both-walked `env` (or cloning it
      // only after both walks, as an earlier version did) lets an
      // assignment inside node.right retroactively change how node.left
      // re-resolves: `GUARD=real; node "$GUARD" --base "$SHA" ||
      // GUARD=decoy /bin/true` would have `node.right`'s `GUARD=decoy`
      // corrupt the re-check of `node.left`, hiding the `|| true`-style
      // short-circuit (#1540 round 7).
      const preSnap = cloneEnv(env);
      walk(node.left, credit && CREDIT_GUARD.andor_left);
      walk(node.right, credit && CREDIT_GUARD.andor_right);
      if (
        node.op === "||" &&
        nodeContainsGuard(node.left, cloneEnv(preSnap))
      ) {
        // Property B: do not inspect the right side at all. `|| echo`,
        // `|| printf`, `|| true`, `|| false`, `|| exit 1` all fail closed.
        record(
          fail(
            KIND.SHORT_CIRCUIT,
            "immutability guard is short-circuited with || true (failures would be ignored)",
          ),
        );
      }
      if (
        node.op === "&&" &&
        nodeContainsGuard(node.left, cloneEnv(preSnap))
      ) {
        // Property B: do not inspect the right side at all. `&& echo`,
        // `&& printf`, `&& :`, `&& true`, `&& exit 0` all fail closed.
        // Message text is pinned to the existing #1540 test regex
        // `/&& exit 0/` (same precedent as `|| true` for `|| echo`).
        record(
          fail(
            KIND.SHORT_CIRCUIT,
            "immutability guard is short-circuited with && exit 0",
          ),
        );
      }
      if (node.op === "&&" && isGitDiffQuietNode(node.left, cloneEnv(preSnap)) && isExitZero(node.right, env)) {
        record(
          fail(
            KIND.SKIP,
            "immutability wiring matched forbidden git diff --quiet skip (&& exit 0)",
          ),
        );
      }
      if (node.op === "&&" && isGitDiffQuietNode(node.left, cloneEnv(preSnap)) && isGuardNode(node.right, cloneEnv(env))) {
        record(
          fail(
            KIND.SKIP,
            "immutability wiring matched forbidden git diff --quiet skip (guard runs only when the tree is unchanged)",
          ),
        );
      }
      if (node.op === "||" && isGitDiffQuietNode(node.left, cloneEnv(preSnap)) && isGuardNode(node.right, cloneEnv(env))) {
        record(
          fail(
            KIND.SKIP,
            "immutability wiring matched forbidden git diff --quiet skip (|| short-circuit around the guard)",
          ),
        );
      }
      return;
    }
    if (node.kind === "simple") {
      const classified = classifyNodeCommand(node, env);
      if (classified.type === "unanalyzable") {
        record(
          fail(
            KIND.UNANALYZABLE,
            `unanalyzable construct in immutability step: ${classified.reason}`,
          ),
        );
        return;
      }
      if (classified.type === "skip") {
        record(
          fail(
            KIND.SKIP,
            "immutability wiring matched forbidden git diff --quiet skip",
          ),
        );
        return;
      }
      if (classified.type === "extra-argv") {
        record(
          fail(
            KIND.EXTRA_ARGV,
            `immutability step extra-argv wrapper (${displayArg(classified.argv[0])})`,
          ),
        );
        return;
      }
      const setArgv =
        classified.type === "other"
          ? setInvocationArgv(classified.argv)
          : null;
      if (setArgv) {
        const next = applySetErrexit(setArgv, errexit);
        if (next.unanalyzable) {
          record(
            fail(
              KIND.UNANALYZABLE,
              `unanalyzable construct in immutability step: ${next.unanalyzable}`,
            ),
          );
          return;
        }
        // Disabling errexit (`set +e`) is committed unconditionally — any
        // reachable path that could turn it off is fail-closed even when
        // this statement's own execution isn't guaranteed, same rationale
        // as tracking it independent of `credit` in the first place.
        // Re-enabling it (`set -e`) is trusted only when `credit` proves
        // this statement is guaranteed to run; otherwise walking the
        // right side of `false && set -e` would make the walker believe
        // errexit is back on when the live shell never executed it.
        if (next.errexit === false || credit) {
          errexit = next.errexit;
        }
      }
      if (classified.type === "node") {
        const argv = classified.argv;
        const scriptIndex = classified.scriptIndex;
        if (scriptIndex < 0) {
          const glued = argv.some(
            (arg) =>
              arg.kind === "literal" &&
              arg.value.includes("migration-immutability-guard.mjs") &&
              !looksLikeGuardScript(arg),
          );
          if (glued) {
            record(
              fail(
                KIND.MISSING_GUARD,
                "immutability step must invoke node scripts/migration-immutability-guard.mjs --base",
              ),
            );
            return;
          }
          if (argv.some((arg) => arg.kind === "unresolved")) {
            record(
              fail(
                KIND.UNANALYZABLE,
                "unresolved indirection on a node invocation in the immutability step",
              ),
            );
            return;
          }
          record(
            fail(
              KIND.EXTRA_ARGV,
              "immutability step extra node argv without scripts/migration-immutability-guard.mjs",
            ),
          );
          return;
        }
        const problem = inspectGuardArgv(argv, scriptIndex);
        if (problem) {
          record(problem);
          return;
        }
        if (credit) {
          guard = { argv: argv.map(displayArg) };
          if (!errexit) guardUnderPlusE = true;
        }
      }
    }
  };

  walk(ast, CREDIT_GUARD.script_body);
  if (findings.length > 0) return findings[0];
  if (!guard) {
    return fail(
      KIND.MISSING_GUARD,
      "immutability step must invoke node scripts/migration-immutability-guard.mjs --base",
    );
  }
  return okResult(guard);
}

function isGuardNode(node, env) {
  if (node?.kind !== "simple") return false;
  const classified = classifyNodeCommand(node, cloneEnv(env));
  return classified.type === "node" && classified.scriptIndex >= 0;
}

/**
 * "Does this subtree contain a guard invocation anywhere" — used by the
 * short-circuit checks (`not`, `||`, `&&`) to decide whether a nearby
 * construct could be masking the guard's real exit status.
 *
 * Mirrors `walk()`'s full child traversal (script/if/not/andor/simple)
 * node-for-node — verified exhaustively against the parser, these are the
 * only five statement kinds it can produce — rather than hand-picking
 * which lists to recurse into. A hand-maintained partial list drifted from
 * `walk()` twice already (#1540 rounds 4 and 5: missing `if.cond`/
 * `elif.cond`, i.e. the guard as an if CONDITION rather than in its body).
 *
 * Also threads a single, sequentially-mutated `env` through the traversal
 * — via `classifyNodeCommand()`, the same function `walk()` itself uses,
 * which applies each simple command's assignments to `env` as a side
 * effect — instead of re-cloning `env` fresh for every node checked. A
 * previous version called `isGuardNode()` per node, which clones `env`
 * internally and therefore could not see a variable assigned by an
 * EARLIER sibling statement in the same subtree (#1540 round 6:
 * `GUARD=scripts/migration-immutability-guard.mjs; node "$GUARD" ...`
 * inside a negated `if` — `walk()` resolved `$GUARD` because it threads
 * `env` across the whole script in order; `nodeContainsGuard()` did not,
 * so the negation went unrecorded). If `walk()` ever gains a new node
 * kind or a different env-threading rule, update this function the same
 * way, or (better) extract one traversal both can share.
 */
function nodeContainsGuard(node, env) {
  if (!node) return false;
  if (node.kind === "script") {
    return node.body.some((stmt) => nodeContainsGuard(stmt, env));
  }
  if (node.kind === "if") {
    const lists = [
      node.cond,
      node.thenBody,
      ...node.elifs.flatMap((elif) => [elif.cond, elif.body]),
      node.elseBody,
    ];
    return lists.some((list) =>
      list.some((stmt) => nodeContainsGuard(stmt, env))
    );
  }
  if (node.kind === "not") return nodeContainsGuard(node.inner, env);
  if (node.kind === "andor") {
    return (
      nodeContainsGuard(node.left, env) || nodeContainsGuard(node.right, env)
    );
  }
  if (node.kind === "simple") {
    const classified = classifyNodeCommand(node, env);
    return classified.type === "node" && classified.scriptIndex >= 0;
  }
  return false;
}

function isGitDiffQuietNode(node, env) {
  if (node?.kind !== "simple") return false;
  const classified = classifyNodeCommand(node, cloneEnv(env));
  return classified.type === "skip";
}

/**
 * Structurally analyze an immutability-step `run` script.
 *
 * @param {string} run
 */
export function analyzeImmutabilityRun(run) {
  if (typeof run !== "string") {
    return fail(KIND.UNANALYZABLE, "immutability step run is not a string");
  }
  if (/\$\{\{/.test(run)) {
    return fail(
      KIND.UNANALYZABLE,
      "unanalyzable ${{ }} interpolation in immutability step (could expand to --advisory or a skip)",
    );
  }
  try {
    const tokens = tokenize(normalizeShellContinuations(run));
    const ast = parseScript(tokens);
    return analyzeAst(ast);
  } catch (err) {
    const kind = err instanceof ParseError ? err.kind : KIND.UNANALYZABLE;
    const message =
      err instanceof Error
        ? err.message
        : "unanalyzable immutability step";
    return fail(kind, message);
  }
}

function findImmutabilityStep(doc) {
  const job = doc?.jobs?.[IMMUTABILITY_JOB_NAME];
  if (!job) {
    throw new Error("missing schema-migration-guard job");
  }
  if (Object.hasOwn(job, "if")) {
    throw new Error(
      `schema-migration-guard job must have no if; got if: ${JSON.stringify(job.if)}`,
    );
  }
  // A truthy job-level `continue-on-error` makes every step's exit code
  // (including this one's) non-fatal to the job, independent of anything
  // the step's own `run` script does — a one-line YAML evasion with no
  // shell obfuscation at all.
  if (job["continue-on-error"]) {
    throw new Error(
      `schema-migration-guard job must not set continue-on-error; got ${JSON.stringify(job["continue-on-error"])}`,
    );
  }
  const steps = Array.isArray(job.steps) ? job.steps : [];
  const step = steps.find((entry) => entry?.name === IMMUTABILITY_STEP_NAME);
  if (!step) {
    throw new Error("missing immutability step");
  }
  if (Object.hasOwn(step, "if")) {
    throw new Error(
      `immutability step must have no if: (unconditional); got if: ${JSON.stringify(step.if)}`,
    );
  }
  if (step["continue-on-error"]) {
    throw new Error(
      `immutability step must not set continue-on-error; got ${JSON.stringify(step["continue-on-error"])}`,
    );
  }
  return { job, step };
}

/**
 * @param {object} doc  parsed schema-migration-guard workflow YAML
 */
export function analyzeImmutabilityWiring(doc) {
  try {
    const { step } = findImmutabilityStep(doc);
    return analyzeImmutabilityRun(String(step.run ?? ""));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/job must have no if/.test(message)) {
      return fail(KIND.JOB_IF, message);
    }
    if (/step must have no if/.test(message)) {
      return fail(KIND.STEP_IF, message);
    }
    if (/must not set continue-on-error/.test(message)) {
      return fail(KIND.CONTINUE_ON_ERROR, message);
    }
    return fail(KIND.UNANALYZABLE, message);
  }
}

/**
 * @param {object} doc
 */
export function assertImmutabilityWiring(doc) {
  const result = analyzeImmutabilityWiring(doc);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result;
}

/**
 * @param {string} run
 */
export function assertImmutabilityRun(run) {
  const result = analyzeImmutabilityRun(run);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result;
}
