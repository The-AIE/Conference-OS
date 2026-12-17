/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { MAX_SEMANTIC_INPUT_BYTES } from "./input-bounds.mjs";

export function markdownEscaped(text, index) {
  let backslashes = 0;
  while (text[index - backslashes - 1] === "\\") backslashes += 1;
  return backslashes % 2 === 1;
}

// Evaluate the tag grammar backwards, once per character. Each state stores
// the exclusive end of a complete tag, or zero if that suffix cannot finish it.
// A failed candidate never consumes a later opener, even inside an unmatched
// quote. Fixed-size state arrays avoid both backtracking and suffix rescanning.
export function inlineHtmlTagEnds(text, diagnostics, records = [], rawPrefixes = []) {
  if (Buffer.byteLength(text) > MAX_SEMANTIC_INPUT_BYTES) throw new Error("Markdown exceeds 2 MiB");
  const OPEN = 0, NAME = 1, CLOSE = 2, CLOSE_NAME = 3, CLOSE_SPACE = 4,
    BETWEEN = 5, ATTRIBUTE = 6, AFTER_ATTRIBUTE = 7, VALUE = 8,
    DOUBLE = 9, SINGLE = 10, UNQUOTED = 11, AFTER_VALUE = 12, SELF_CLOSE = 13,
    RAW_OPEN = 14, RAW = 15, RAW_DOUBLE = 16, RAW_SINGLE = 17;
  let next = new Int32Array(18), current = new Int32Array(18), line = records.length - 1;
  const ends = new Map();
  const first = text.indexOf("<"), last = text.lastIndexOf(">");
  if (diagnostics) diagnostics.htmlScannerSteps = (diagnostics.htmlScannerSteps ?? 0) + 2 * text.length;
  if (first < 0 || last < first) return ends;
  for (let cursor = last; cursor >= first; cursor -= 1) {
    if (diagnostics) diagnostics.htmlScannerSteps = (diagnostics.htmlScannerSteps ?? 0) + 18;
    while (line >= 0 && cursor < records[line].start) line -= 1;
    const record = records[line];
    // Quote/list markers are structural bytes, never part of tag attributes.
    if (record && cursor < record.start + (rawPrefixes[line] ?? record.context.quoted.contentIndex)) continue;
    const character = text[cursor], letter = /[A-Za-z]/.test(character),
      name = /[A-Za-z0-9-]/.test(character), space = /[ \t\r\n\f]/.test(character),
      attributeStart = /[A-Za-z_:]/.test(character), attribute = /[A-Za-z0-9_.:-]/.test(character),
      unquoted = !/[ \t\r\n\f"'=<>`]/.test(character), end = character === ">" ? cursor + 1 : 0;
    const tagEnd = next[rawPrefixes[line] === undefined ? OPEN : RAW_OPEN];
    if (character === "<" && tagEnd) ends.set(cursor, tagEnd);
    current[OPEN] = letter ? next[NAME] : character === "/" ? next[CLOSE] : 0;
    current[NAME] = name ? next[NAME] : space ? next[BETWEEN] : character === "/" ? next[SELF_CLOSE] : end;
    current[CLOSE] = letter ? next[CLOSE_NAME] : 0;
    current[CLOSE_NAME] = name ? next[CLOSE_NAME] : space ? next[CLOSE_SPACE] : end;
    current[CLOSE_SPACE] = space ? next[CLOSE_SPACE] : end;
    current[BETWEEN] = space ? next[BETWEEN] : attributeStart ? next[ATTRIBUTE] : character === "/" ? next[SELF_CLOSE] : end;
    current[ATTRIBUTE] = attribute ? next[ATTRIBUTE] : space ? next[AFTER_ATTRIBUTE] : character === "=" ? next[VALUE] : character === "/" ? next[SELF_CLOSE] : end;
    current[AFTER_ATTRIBUTE] = space ? next[AFTER_ATTRIBUTE] : character === "=" ? next[VALUE] : attributeStart ? next[ATTRIBUTE] : character === "/" ? next[SELF_CLOSE] : end;
    current[VALUE] = space ? next[VALUE] : character === '"' ? next[DOUBLE] : character === "'" ? next[SINGLE] : unquoted ? next[UNQUOTED] : 0;
    current[DOUBLE] = character === '"' ? next[AFTER_VALUE] : next[DOUBLE];
    current[SINGLE] = character === "'" ? next[AFTER_VALUE] : next[SINGLE];
    current[UNQUOTED] = space ? next[BETWEEN] : unquoted ? next[UNQUOTED] : end;
    current[AFTER_VALUE] = space ? next[BETWEEN] : character === "/" ? next[SELF_CLOSE] : end;
    current[SELF_CLOSE] = end;
    // Raw blocks retain their existing permissive attributes. An unquoted
    // opener still terminates a malformed candidate instead of swallowing it.
    current[RAW_OPEN] = letter || character === "/" ? next[RAW] : 0;
    current[RAW] = character === '"' ? next[RAW_DOUBLE] : character === "'" ? next[RAW_SINGLE] : character === "<" ? 0 : end || next[RAW];
    current[RAW_DOUBLE] = character === '"' ? next[RAW] : next[RAW_DOUBLE];
    current[RAW_SINGLE] = character === "'" ? next[RAW] : next[RAW_SINGLE];
    [next, current] = [current, next];
  }
  return ends;
}
