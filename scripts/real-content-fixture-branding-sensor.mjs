#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Inverted real-content sensor (#1465 / #1469 / #1479 / #1576).
 *
 * Write-time guards keep real employers out of invented fixtures. This sensor
 * is the other direction: every path listed by
 * `listRealContentSourcePaths()` must stay free of fixture branding from
 * `src/lib/seed-fictional-company-allowlist.json` (an `allowedExact` name, or
 * a value starting with `allowedPrefix` "Seed Speaker Co (").
 *
 * It also verifies a SHA-256 digest of each listed file's raw bytes against
 * the `digests` map in `src/lib/seed-real-content-manifest.json`. A listed
 * path with no recorded digest is a fail-closed failure, never a silent skip.
 * Branding and digest checks both run every invocation; either failing is a
 * sensor failure, and both sets of findings are reported together.
 *
 * Scope limit: digest verification converts unacknowledged archive drift —
 * a change where nobody ran the updater (accidental corruption, a careless
 * script, a bad merge, a change nobody meant to make) — from silent to a
 * loud CI failure. It does not stop a deliberate fabricate-then-run-the-updater
 * sequence in one PR; that needs a reviewed-change gate (#1465's proposed
 * `- Archive-data: intentional #<issue>` PR-body marker, or equivalent),
 * which is out of scope here and tracked in #1576.
 *
 * Usage: node scripts/real-content-fixture-branding-sensor.mjs
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isMainModule } from "./lib/is-main.mjs";
import {
  isAllowedSeedCompanyName,
  listRealContentSourcePaths,
} from "./lib/seed-fixture-guards.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, "..");
const MANIFEST_REL = "src/lib/seed-real-content-manifest.json";

/**
 * Recursively collect every string leaf from a JSON value.
 * @param {unknown} value
 * @param {Set<string>} [out]
 * @returns {Set<string>}
 */
export function collectJsonStrings(value, out = new Set()) {
  if (typeof value === "string") {
    out.add(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectJsonStrings(item, out);
    return out;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) {
      collectJsonStrings(item, out);
    }
  }
  return out;
}

/**
 * True when a non-empty string is a known fixture brand (allowlist exact or
 * Seed Speaker Co prefix). Empty / whitespace-only is no attribution.
 * @param {unknown} value
 * @returns {boolean}
 */
export function carriesFixtureBranding(value) {
  if (typeof value !== "string") return false;
  if (!value.trim()) return false;
  return isAllowedSeedCompanyName(value);
}

/**
 * Scan listed real-content JSON files for fixture branding.
 *
 * `paths` injects an alternate path list (tests). Default is
 * `listRealContentSourcePaths()` — never re-parse the manifest here.
 * `root` resolves those repo-relative paths (defaults to the repo root).
 *
 * @param {{
 *   paths?: string[],
 *   root?: string,
 * }} [options]
 * @returns {Array<{ file: string, value: string }>}
 */
export function findFixtureBrandingInRealContent(options = {}) {
  const root = options.root ?? REPO_ROOT;
  const paths = options.paths ?? listRealContentSourcePaths();
  const findings = [];

  for (const rel of paths) {
    const abs = path.resolve(root, rel);
    const raw = fs.readFileSync(abs, "utf8");
    const parsed = JSON.parse(raw);
    for (const value of collectJsonStrings(parsed)) {
      if (carriesFixtureBranding(value)) {
        findings.push({ file: rel, value });
      }
    }
  }

  return findings;
}

/**
 * @param {Array<{ file: string, value: string }>} findings
 * @returns {string[]}
 */
export function formatFixtureBrandingErrors(findings) {
  return findings.map(
    ({ file, value }) =>
      `${file} carries fixture branding ${JSON.stringify(value)}`
  );
}

/**
 * @param {unknown} value
 * @returns {Record<string, string>}
 */
function normalizeDigestMap(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return /** @type {Record<string, string>} */ (value);
}

/**
 * Resolve the digest map for a sensor invocation.
 *
 * Injected `digests` / `manifest` win. Otherwise the manifest at
 * `<root>/src/lib/seed-real-content-manifest.json` is loaded. A missing
 * manifest at an injected `paths` tree returns `null` so `run()` keeps the
 * historical branding-only contract used by existing tests; default-path
 * runs fail closed (empty map → every listed path is a missing-digest
 * finding). Invalid JSON is an empty map (fail closed, not a skip).
 *
 * @param {{
 *   paths?: string[],
 *   root?: string,
 *   digests?: Record<string, string>,
 *   manifest?: { digests?: unknown },
 * }} options
 * @param {{ allowSkip?: boolean }} [policy]
 * @returns {Record<string, string> | null}
 */
function resolveDigestMap(options, policy = {}) {
  if (Object.hasOwn(options, "digests")) {
    return normalizeDigestMap(options.digests);
  }
  if (Object.hasOwn(options, "manifest")) {
    return normalizeDigestMap(options.manifest?.digests);
  }
  const root = options.root ?? REPO_ROOT;
  const manifestPath = path.join(root, MANIFEST_REL);
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    return normalizeDigestMap(parsed.digests);
  } catch (err) {
    if (err && /** @type {{ code?: string }} */ (err).code === "ENOENT") {
      if (policy.allowSkip && options.paths) return null;
      return {};
    }
    if (err instanceof SyntaxError) {
      return {};
    }
    throw err;
  }
}

/**
 * SHA-256 hex (lowercase) of a file's exact current raw bytes.
 *
 * @param {string} absPath
 * @returns {string}
 */
function hashFileSha256(absPath) {
  return createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
}

/**
 * Verify recorded SHA-256 digests for listed real-content files.
 *
 * A listed path with no recorded digest string is a fail-closed finding
 * (`missing-digest`), never a silent skip. A recorded digest that does not
 * match the file's live raw bytes is `digest-mismatch`. Findings do not
 * include digest values.
 *
 * `paths` / `root` / `digests` / `manifest` inject overrides (tests) so the
 * real archive is never mutated.
 *
 * @param {{
 *   paths?: string[],
 *   root?: string,
 *   digests?: Record<string, string>,
 *   manifest?: { digests?: unknown },
 * }} [options]
 * @returns {Array<{ file: string, reason: "missing-digest" | "digest-mismatch" }>}
 */
export function verifyRealContentDigests(options = {}) {
  const root = options.root ?? REPO_ROOT;
  const paths = options.paths ?? listRealContentSourcePaths();
  const recorded = resolveDigestMap(options) ?? {};
  /** @type {Array<{ file: string, reason: "missing-digest" | "digest-mismatch" }>} */
  const findings = [];

  for (const rel of paths) {
    const expected = recorded[rel];
    if (typeof expected !== "string" || expected.length === 0) {
      findings.push({ file: rel, reason: "missing-digest" });
      continue;
    }
    const actual = hashFileSha256(path.resolve(root, rel));
    if (actual !== expected) {
      findings.push({ file: rel, reason: "digest-mismatch" });
    }
  }

  return findings;
}

/**
 * @param {Array<{ file: string, reason: "missing-digest" | "digest-mismatch" }>} findings
 * @returns {string[]}
 */
export function formatDigestErrors(findings) {
  return findings.map(({ file, reason }) => {
    if (reason === "missing-digest") {
      return `${file} has no recorded digest in the real-content manifest`;
    }
    return `${file} digest does not match the recorded real-content manifest digest`;
  });
}

/**
 * @param {{
 *   paths?: string[],
 *   root?: string,
 *   digests?: Record<string, string>,
 *   manifest?: { digests?: unknown },
 *   log?: (line: string) => void,
 *   error?: (line: string) => void,
 * }} [options]
 * @returns {number} process exit code
 */
export function runRealContentFixtureBrandingSensor(options = {}) {
  const log = options.log ?? console.log;
  const error = options.error ?? console.error;
  const paths = options.paths ?? listRealContentSourcePaths();
  const branding = findFixtureBrandingInRealContent({
    paths,
    root: options.root,
  });
  const digestMap = resolveDigestMap(options, { allowSkip: true });
  const digestFindings =
    digestMap === null
      ? []
      : verifyRealContentDigests({
          paths,
          root: options.root,
          digests: digestMap,
        });

  let failed = false;
  if (branding.length > 0) {
    for (const line of formatFixtureBrandingErrors(branding)) {
      error(`::error::${line}`);
    }
    failed = true;
  }
  if (digestFindings.length > 0) {
    for (const line of formatDigestErrors(digestFindings)) {
      error(`::error::${line}`);
    }
    failed = true;
  }
  if (failed) return 1;

  log(
    `real-content fixture-branding sensor: PASS (${paths.length} listed file${
      paths.length === 1 ? "" : "s"
    })`
  );
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = runRealContentFixtureBrandingSensor();
}
