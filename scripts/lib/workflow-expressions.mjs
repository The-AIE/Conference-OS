/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";

// Tokenize quoted literals before identifiers: text adjacent to a context read
// must neither hide that read nor turn a quoted example into a context access.
export function inventoryReferences(value, path = []) {
  if (typeof value === "string") {
    let found = false;
    for (const expression of value.match(/\$\{\{(?:'(?:[^']|'')*'|}(?!})|[^'}])*}}/g) ?? []) {
      const tokens = expression.match(/'(?:[^']|'')*'|[a-zA-Z_][a-zA-Z0-9_-]*|[^\s]/g) ?? [];
      for (let i = 0; i < tokens.length; i++) {
        if (tokens[i].toLowerCase() !== "secrets" || tokens[i - 1] === ".") continue;
        const dot = tokens[i + 1] === "." && /^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(tokens[i + 2] ?? "");
        const bracket = tokens[i + 1] === "[" && /^'[a-zA-Z_][a-zA-Z0-9_-]*'$/.test(tokens[i + 2] ?? "") && tokens[i + 3] === "]";
        assert.ok(dot || bracket, "bare/serialized contexts and computed secrets indices are forbidden; use a static lookup");
        const key = dot ? tokens[i + 2] : tokens[i + 2].slice(1, -1);
        found ||= key.toUpperCase() === "CONFERENCEOS_DATABASE_IDENTIFIERS";
      }
    }
    return found ? [path] : [];
  }
  if (Array.isArray(value)) return value.flatMap((entry, index) => inventoryReferences(entry, [...path, index]));
  if (value && typeof value === "object") {
    // No callee is approved to receive the entire private secrets context.
    assert.notEqual(value.secrets, "inherit", "secrets: inherit is forbidden; pass named secrets to approved callees");
    return Object.entries(value).flatMap(([key, entry]) => inventoryReferences(entry, [...path, key]));
  }
  return [];
}

export function isPrCheckoutRef(ref) {
  const value = String(ref ?? "");
  return /refs\/pull\//.test(value) || /^\$\{\{needs\.apply\.outputs\.merge_sha\}\}$/.test(value.replace(/\s/g, ""));
}
