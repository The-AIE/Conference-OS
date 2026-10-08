/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { isProductionDatabaseHost } from "../../scripts/database-env-guard.mjs";

/**
 * Deployment markers. NODE_ENV is intentionally absent: `next start` sets
 * NODE_ENV=production for a local production build, which is not a
 * Production deployment. There is no ALLOW_PRODUCTION escape hatch.
 */
export const PRODUCTION_MARKER_KEYS = Object.freeze([
  "VERCEL_ENV",
  "NEXT_PUBLIC_APP_ENV",
  "VERCEL_TARGET_ENV",
]);

const PRODUCTION_VALUES = new Set(["production", "prod"]);

/**
 * Same line grammar as dotenv 16.3.1 bundled by this repo's `@next/env`.
 * Unquoted `#` starts a comment. Quoted values keep the hash. The global
 * regex is created per parse so lastIndex cannot leak between files.
 */
const DOTENV_LINE =
  /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/gm;

/**
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function parseDotenv(text) {
  /** @type {Record<string, string>} */
  const values = {};
  const source = String(text ?? "").replace(/\r\n?/gm, "\n");
  const line = new RegExp(DOTENV_LINE.source, "gm");
  let match;
  while ((match = line.exec(source)) != null) {
    const key = match[1];
    let value = match[2] || "";
    value = value.trim();
    const quote = value[0];
    value = value.replace(/^(['"`])([\s\S]*)\1$/gm, "$2");
    if (quote === '"') {
      value = value.replace(/\\n/g, "\n");
      value = value.replace(/\\r/g, "\r");
    }
    values[key] = value;
  }
  return values;
}

/**
 * @param {string} value
 * @param {RegExp} pattern
 * @returns {number}
 */
function searchLast(value, pattern) {
  const matches = Array.from(value.matchAll(pattern));
  if (matches.length === 0 || matches[matches.length - 1].index == null) return -1;
  return matches[matches.length - 1].index;
}

/**
 * dotenv-expand interpolation used by `@next/env`. Lookup prefers the
 * shadow env, then the same-file default, then the file's own parsed value.
 * A function replacer avoids String.replace treating `$` in the value as a
 * pattern. The shadow object is a copy; the caller env is not written.
 *
 * @param {string} value
 * @param {Record<string, string>} lookup
 * @param {Record<string, string>} parsed
 * @returns {string}
 */
function interpolate(value, lookup, parsed) {
  const index = searchLast(value, /(?!(?<=\\))\$/g);
  if (index === -1) return value;
  const tail = value.slice(index);
  const match = tail.match(/((?!(?<=\\))\${?([\w]+)(?::-([^}\\]*))?}?)/);
  if (!match) return value;
  const full = match[1];
  const name = match[2];
  const fallback = match[3];
  const replacement = lookup[name] || fallback || parsed[name] || "";
  // String replacement, not a function: dotenv-expand interprets `$$` in the
  // substituted text. A function replacer would keep those dollars and diverge.
  return interpolate(value.replace(full, replacement), lookup, parsed);
}

/**
 * @param {Record<string, string>} parsed
 * @param {Record<string, string>} shadow
 */
function expandAssignments(parsed, shadow) {
  for (const key of Object.keys(parsed)) {
    const raw = Object.prototype.hasOwnProperty.call(shadow, key) ? shadow[key] : parsed[key];
    parsed[key] = interpolate(String(raw ?? ""), shadow, parsed).replace(/\\\$/g, "$");
  }
  // Same-file keys become visible to the next file only after this file is
  // fully expanded, matching dotenv-expand. The shadow is a copy.
  for (const key of Object.keys(parsed)) shadow[key] = parsed[key];
}

/**
 * Precedence matches Next's env loader for `next start` (mode production):
 * the process environment wins, then `.env.production.local`, `.env.local`,
 * `.env.production`, and `.env`. Earlier files win. Only marker keys and
 * DATABASE_URL are returned, and the caller env is not mutated.
 *
 * @param {string} repoRoot
 * @param {string} mode
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {{ ok: true, values: Record<string, string> } | { ok: false, error: string }}
 */
export function readEffectiveEnvFileValues(repoRoot, mode = "production", env = {}) {
  const files = [
    `.env.${mode}.local`,
    mode !== "test" ? ".env.local" : null,
    `.env.${mode}`,
    ".env",
  ].filter((name) => typeof name === "string");
  /** @type {Record<string, string>} */
  const initial = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") initial[key] = value;
  }
  /** @type {Record<string, string>} */
  const shadow = { ...initial };
  /** @type {Record<string, string>} */
  const values = {};
  const wanted = new Set([...PRODUCTION_MARKER_KEYS, "DATABASE_URL"]);
  for (const name of files) {
    const filePath = path.join(repoRoot, name);
    let text;
    try {
      text = readFileSync(filePath, "utf8");
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") continue;
      return { ok: false, error: "env-unreadable" };
    }
    const parsed = parseDotenv(text);
    expandAssignments(parsed, shadow);
    for (const [key, value] of Object.entries(parsed)) {
      if (!wanted.has(key)) continue;
      if (Object.prototype.hasOwnProperty.call(initial, key)) continue;
      if (values[key] === undefined) values[key] = value;
    }
  }
  return { ok: true, values };
}

/**
 * Classify the runtime the kit is allowed to launch. Production deployment
 * markers and any database host the shared guard cannot prove nonproduction
 * fail closed. The raw URL is not included in the result.
 *
 * @param {object} options
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {string} [options.repoRoot]
 * @param {string | null} [options.explicitTarget]
 * @param {string} [options.mode]
 */
export function classifyTarget(options = {}) {
  const env = options.env ?? process.env;
  const explicit = String(options.explicitTarget ?? "")
    .trim()
    .toLowerCase();
  /** @type {string[]} */
  const errors = [];
  if (explicit && PRODUCTION_VALUES.has(explicit)) {
    errors.push("production-target");
  }

  let fileValues = {};
  if (options.repoRoot) {
    const loaded = readEffectiveEnvFileValues(options.repoRoot, options.mode ?? "production", env);
    if (!loaded.ok) {
      return {
        ok: false,
        database: "unproven",
        errors: ["missing-prerequisite", "production-target"],
        messages: ["Env file could not be read, so isolation is unproven."],
      };
    }
    fileValues = loaded.values;
  }

  for (const key of PRODUCTION_MARKER_KEYS) {
    const value = env[key] ?? fileValues[key];
    if (value && PRODUCTION_VALUES.has(String(value).trim().toLowerCase())) {
      errors.push("production-target");
    }
  }

  const databaseUrl = env.DATABASE_URL ?? fileValues.DATABASE_URL;
  let database = "unset";
  if (databaseUrl == null || String(databaseUrl).trim() === "") {
    database = "unset";
  } else {
    try {
      const refused = isProductionDatabaseHost(databaseUrl);
      database = refused ? "refused" : "nonproduction";
      if (refused) errors.push("production-target");
    } catch {
      database = "unproven";
      errors.push("production-target");
    }
  }

  const unique = [...new Set(errors)];
  return {
    ok: unique.length === 0,
    database,
    errors: unique,
    messages: unique.includes("production-target")
      ? [
          "Refusing Production database host or deployment marker. The kit has no Production escape hatch.",
        ]
      : [],
  };
}
