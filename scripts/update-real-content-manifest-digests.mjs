#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Sanctioned updater for `src/lib/seed-real-content-manifest.json` digests
 * (#1479 / #1576).
 *
 * Recomputes the SHA-256 of every path in the manifest's `paths` array
 * (raw file bytes, not re-serialized JSON) and rewrites only the top-level
 * `digests` object, leaving every other field byte-identical.
 *
 * Never run automatically in CI. Running this is a deliberate act that
 * shows up as a diff on `digests`.
 *
 * Scope limit: digest verification converts unacknowledged archive drift —
 * a change where nobody ran the updater (accidental corruption, a careless
 * script, a bad merge, a change nobody meant to make) — from silent to a
 * loud CI failure. It does not stop a deliberate fabricate-then-run-the-updater
 * sequence in one PR; that needs a reviewed-change gate (#1465's proposed
 * `- Archive-data: intentional #<issue>` PR-body marker, or equivalent),
 * which is out of scope here and tracked in #1576.
 *
 * Usage: npm run manifest:real-content-digests
 *        node scripts/update-real-content-manifest-digests.mjs
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isMainModule } from "./lib/is-main.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, "..");

export const REAL_CONTENT_MANIFEST_REL =
  "src/lib/seed-real-content-manifest.json";

/**
 * SHA-256 hex (lowercase) of a file's exact current raw bytes.
 *
 * @param {string} absPath
 * @returns {string}
 */
export function hashFileSha256(absPath) {
  return createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
}

/**
 * Compute a `digests` map for `paths`, keyed by the same repo-relative
 * strings, valued as lowercase hex SHA-256 of each file's raw bytes.
 *
 * @param {string[]} paths
 * @param {string} root
 * @returns {Record<string, string>}
 */
export function computeManifestDigests(paths, root) {
  if (!Array.isArray(paths)) {
    throw new Error("manifest paths must be an array of repo-relative strings");
  }
  /** @type {Record<string, string>} */
  const digests = {};
  for (const rel of paths) {
    if (typeof rel !== "string" || !rel) {
      throw new Error(`Invalid manifest path: ${JSON.stringify(rel)}`);
    }
    digests[rel] = hashFileSha256(path.resolve(root, rel));
  }
  return digests;
}

/**
 * @param {string} raw
 * @param {number} start
 * @returns {number}
 */
function skipWs(raw, start) {
  let i = start;
  while (
    i < raw.length &&
    (raw[i] === " " ||
      raw[i] === "\t" ||
      raw[i] === "\n" ||
      raw[i] === "\r")
  ) {
    i++;
  }
  return i;
}

/**
 * @param {string} raw
 * @param {number} start index of the opening quote
 * @returns {number} index after the closing quote
 */
function skipJsonString(raw, start) {
  let i = start + 1;
  while (i < raw.length) {
    const c = raw[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "\"") return i + 1;
    i++;
  }
  throw new Error("unterminated string in manifest");
}

/**
 * @param {string} raw
 * @param {number} start
 * @returns {number} index after the JSON value
 */
function skipJsonValue(raw, start) {
  let i = skipWs(raw, start);
  if (i >= raw.length) {
    throw new Error("expected JSON value in manifest");
  }
  const c = raw[i];
  if (c === "\"") return skipJsonString(raw, i);
  if (c === "{" || c === "[") {
    let depth = 0;
    let inString = false;
    let escape = false;
    for (; i < raw.length; i++) {
      const ch = raw[i];
      if (inString) {
        if (escape) {
          escape = false;
          continue;
        }
        if (ch === "\\") {
          escape = true;
          continue;
        }
        if (ch === "\"") inString = false;
        continue;
      }
      if (ch === "\"") {
        inString = true;
        continue;
      }
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") {
        depth--;
        if (depth === 0) return i + 1;
      }
    }
    throw new Error("unterminated structure in manifest");
  }
  const slice = raw.slice(i);
  const m = slice.match(/^(true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/);
  if (!m) {
    throw new Error(`expected JSON value in manifest at index ${i}`);
  }
  return i + m[0].length;
}

/**
 * Locate a top-level object's `"key": value` span.
 *
 * @param {string} raw
 * @param {string} key
 * @returns {{ keyStart: number, valueEnd: number } | null}
 */
function findTopLevelObjectKey(raw, key) {
  const needle = JSON.stringify(key);
  let depth = 0;
  let inString = false;
  let escape = false;
  let expectingKey = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (inString) {
      if (escape) {
        escape = false;
        continue;
      }
      if (c === "\\") {
        escape = true;
        continue;
      }
      if (c === "\"") inString = false;
      continue;
    }
    if (c === "\"") {
      if (depth === 1 && expectingKey && raw.startsWith(needle, i)) {
        const afterKey = skipWs(raw, i + needle.length);
        if (raw[afterKey] === ":") {
          const valueEnd = skipJsonValue(raw, afterKey + 1);
          return { keyStart: i, valueEnd };
        }
      }
      inString = true;
      continue;
    }
    if (c === "{") {
      depth++;
      if (depth === 1) expectingKey = true;
      continue;
    }
    if (c === "}") {
      depth--;
      expectingKey = false;
      continue;
    }
    if (c === "[") {
      depth++;
      expectingKey = false;
      continue;
    }
    if (c === "]") {
      depth--;
      continue;
    }
    if (c === ":" && depth === 1) {
      expectingKey = false;
      continue;
    }
    if (c === "," && depth === 1) {
      expectingKey = true;
    }
  }
  return null;
}

/**
 * Rewrite only the top-level `digests` object in a manifest JSON string.
 * Every other field is left byte-identical.
 *
 * @param {string} raw
 * @param {Record<string, string>} digests
 * @returns {string}
 */
export function applyDigestsToManifestRaw(raw, digests) {
  if (typeof raw !== "string") {
    throw new Error("manifest raw must be a string");
  }
  JSON.parse(raw);
  if (!digests || typeof digests !== "object" || Array.isArray(digests)) {
    throw new Error("digests must be an object keyed by path");
  }
  const formattedValue = JSON.stringify(digests, null, 2)
    .split("\n")
    .map((line, i) => (i === 0 ? line : `  ${line}`))
    .join("\n");
  const block = `"digests": ${formattedValue}`;
  const span = findTopLevelObjectKey(raw, "digests");
  if (span) {
    return raw.slice(0, span.keyStart) + block + raw.slice(span.valueEnd);
  }
  const lastBrace = raw.lastIndexOf("}");
  if (lastBrace === -1) {
    throw new Error("manifest is not a JSON object");
  }
  const head = raw.slice(0, lastBrace);
  const tail = raw.slice(lastBrace);
  const trimmedHead = head.replace(/[ \t\r\n]+$/, "");
  if (/^\s*\{\s*$/.test(trimmedHead)) {
    return `{\n  ${block}\n${tail}`;
  }
  return `${trimmedHead},\n  ${block}\n${tail}`;
}

/**
 * Recompute digests for every path in the manifest and rewrite `digests`.
 *
 * @param {{
 *   root?: string,
 *   manifestRel?: string,
 *   log?: (line: string) => void,
 * }} [options]
 * @returns {Record<string, string>}
 */
export function updateRealContentManifestDigests(options = {}) {
  const log = options.log ?? console.log;
  const root = options.root ?? REPO_ROOT;
  const manifestRel = options.manifestRel ?? REAL_CONTENT_MANIFEST_REL;
  const manifestPath = path.resolve(root, manifestRel);
  const raw = fs.readFileSync(manifestPath, "utf8");
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed.paths)) {
    throw new Error(`${manifestRel} is missing a "paths" array`);
  }
  const digests = computeManifestDigests(parsed.paths, root);
  const next = applyDigestsToManifestRaw(raw, digests);
  fs.writeFileSync(manifestPath, next, "utf8");
  log(
    `updated ${Object.keys(digests).length} digest${
      Object.keys(digests).length === 1 ? "" : "s"
    } in ${manifestRel}`
  );
  return digests;
}

if (isMainModule(import.meta.url)) {
  updateRealContentManifestDigests();
}
