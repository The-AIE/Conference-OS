/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Join bash `\` line continuations so phrase-regexes over shell `run` text
 * see one logical command.
 *
 * Consumes optional horizontal whitespace on both sides of the continuation
 * and emits exactly one space. The naive rule ("collapse `\`+newline+indent
 * to one space") is wrong: `if git diff \` already has a space before the
 * backslash, so that form yields two spaces and `/if\s+git diff --quiet/`
 * still misses.
 *
 * Scope: this only closes the line-continuation encoding. A phrase-regex
 * over shell text stays evadable by quoting, eval, extra argv, `&& exit 0`,
 * variable indirection (`$FLAG`), and `${{ }}` interpolation. Do not treat
 * a match against this-normalized text as proof the gate is unevadable.
 * Structural follow-up (parse argv / detect an end-state skip): #1540.
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeShellContinuations(text) {
  return String(text).replace(/[ \t]*\\\r?\n[ \t]*/g, " ");
}
