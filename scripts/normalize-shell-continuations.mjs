/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Join bash `\` line continuations so phrase-regexes over shell `run` text
 * see one logical command.
 *
 * Models bash: `\`+newline is removed with nothing (bash inserts no space).
 * The next line's indentation survives as ordinary argument whitespace.
 * Horizontal-whitespace runs are then collapsed so phrase regexes that
 * expect a single space still match.
 *
 * Two defective rules, one in each direction:
 *
 * - Naive collapse of `\`+newline+indent to one space: `if git diff \`
 *   already has a space before the backslash, so that form yields two
 *   spaces and `/if\s+git diff --quiet/` still misses.
 * - Unconditional space on every continuation: bash inserts nothing, so
 *   `...mjs\` + `--base` (no whitespace either side) becomes
 *   `...mjs--base` in the shell, but would be rewritten to `...mjs --base`
 *   and a required-invocation regex would certify a command the shell
 *   would not run.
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
  return String(text).replace(/\\\r?\n/g, "").replace(/[ \t]+/g, " ");
}
