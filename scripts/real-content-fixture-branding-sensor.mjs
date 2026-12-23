#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Sample-archive sensor (#1465 / #1469 / #1479 / #1576, retargeted for the
 * open-source tree).
 *
 * The files listed in `src/lib/seed-real-content-manifest.json` are the
 * fictional Example Conf sample, provenance-locked by SHA-256. They are not
 * a sourced archive of a real event. `carriesFixtureBranding` / 
 * `findFixtureBrandingInRealContent` still report allowlist matches; the
 * process exit uses `carriesSampleArchiveResidue` instead, because the two
 * sample employers are themselves on that allowlist.
 *
 * A default run (no injected `paths`) fails closed when the manifest is
 * missing, unreadable, malformed, or lists no paths. It never treats that
 * as a pass. A listed file that is zero-length or whitespace-only fails
 * as `empty-input`. A listed JSON document that is an empty string, an
 * empty array, or an empty object fails the same way, except an empty
 * array or empty object whose manifest entry sets `"allowEmpty": true`.
 * That opt-in does not cover a blank file or an empty string. Digest
 * checks still fail on a missing digest or a byte mismatch. Residue
 * checks fail when a listed string is a known real employer, a
 * retired-tenant identifier, the generic Seed Speaker Co / Seed Fixture
 * Co placeholder, or any other fictional-allowlist company besides
 * Northstar Cognition Labs and Cascade Compute.
 *
 * Scope limit: digest verification converts unacknowledged byte drift into
 * a CI failure. A deliberate edit that also runs the digest updater still
 * has to pass the residue check; the updater does not bless a real employer
 * or a retired-tenant identifier.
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
  normalizeCompanyKey,
  seedTextContainsRealCompany,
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
 * Fictional employers the Example Conf sample is allowed to name.
 * Any other allowlist company is residue: the digest updater must not be
 * enough to swap the sample for a different fixture brand.
 */
export const SAMPLE_ARCHIVE_COMPANIES = new Set([
  "northstar cognition labs",
  "cascade compute",
]);

/**
 * Retired-tenant identifiers. The pattern is the check; a hit is a failure,
 * not a documentation comment.
 */
const RETIRED_TENANT_RESIDUE_RE =
  /allthingsai|all things ai|all-things-ai|all things open|conference-os-ata|\batai\b|ata\/release|events\.allthings|\bATA\b|2025\.allthings|2026\.allthings/i;

const GENERIC_FIXTURE_PLACEHOLDER_RE = /Seed Speaker Co|Seed Fixture Co/;

/**
 * True when a string must not appear in a provenance-locked sample file.
 * Empty / whitespace-only is no attribution. The two sample employers are
 * allowed. Every other allowlisted fictional company, the generic
 * placeholder, a known real employer, and a retired-tenant identifier are
 * residue.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function carriesSampleArchiveResidue(value) {
  if (typeof value !== "string") return false;
  if (!value.trim()) return false;
  if (GENERIC_FIXTURE_PLACEHOLDER_RE.test(value)) return true;
  if (seedTextContainsRealCompany(value)) return true;
  if (RETIRED_TENANT_RESIDUE_RE.test(value)) return true;
  if (isAllowedSeedCompanyName(value)) {
    return !SAMPLE_ARCHIVE_COMPANIES.has(normalizeCompanyKey(value));
  }
  return false;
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
 * @param {string} root
 * @param {string} rel
 * @returns {boolean}
 */
function pathStaysInRoot(root, rel) {
  if (typeof rel !== "string" || !rel || path.isAbsolute(rel)) return false;
  const abs = path.resolve(root, rel);
  const relative = path.relative(root, abs);
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/**
 * @param {unknown} value
 * @returns {Set<string>}
 */
function asAllowEmptySet(value) {
  if (value instanceof Set) return value;
  if (Array.isArray(value)) return new Set(value);
  return new Set();
}

/**
 * True when the parsed JSON document itself has no content.
 * Nested empty strings inside a non-empty document are not empty inputs.
 *
 * @param {unknown} parsed
 * @returns {boolean}
 */
function isEmptyJsonDocument(parsed) {
  if (typeof parsed === "string") return parsed.trim().length === 0;
  if (Array.isArray(parsed)) return parsed.length === 0;
  if (parsed !== null && typeof parsed === "object") {
    return Object.keys(parsed).length === 0;
  }
  return false;
}

/**
 * `allowEmpty` opts in only an empty array or an empty object.
 * A blank file and an empty or whitespace JSON string stay failures.
 *
 * @param {unknown} parsed
 * @param {string} rel
 * @param {Set<string>} allowEmpty
 * @returns {boolean}
 */
function emptyDocumentIsOptedIn(parsed, rel, allowEmpty) {
  if (!allowEmpty.has(rel)) return false;
  if (Array.isArray(parsed)) return true;
  return parsed !== null && typeof parsed === "object";
}

/**
 * Scan listed sample JSON files for residue.
 *
 * A missing, unreadable, malformed, or empty file is a finding. It is not
 * skipped and it is not treated as clean. `paths` / `root` inject overrides
 * for tests. `allowEmpty` is the set of paths whose manifest entry set
 * `allowEmpty: true`.
 *
 * @param {{
 *   paths?: string[],
 *   root?: string,
 *   allowEmpty?: Iterable<string>,
 * }} [options]
 * @returns {Array<{ file: string, value: string | null, reason: "residue" | "unreadable" | "malformed-json" | "escaped-path" | "empty-input" }>}
 */
export function findSampleArchiveResidue(options = {}) {
  const root = options.root ?? REPO_ROOT;
  const paths = options.paths ?? listRealContentSourcePaths();
  const allowEmpty = asAllowEmptySet(options.allowEmpty);
  /** @type {Array<{ file: string, value: string | null, reason: "residue" | "unreadable" | "malformed-json" | "escaped-path" | "empty-input" }>} */
  const findings = [];

  for (const rel of paths) {
    if (!pathStaysInRoot(root, rel)) {
      findings.push({ file: String(rel), value: null, reason: "escaped-path" });
      continue;
    }
    const abs = path.resolve(root, rel);
    let raw;
    try {
      raw = fs.readFileSync(abs, "utf8");
    } catch {
      findings.push({ file: rel, value: null, reason: "unreadable" });
      continue;
    }
    if (raw.trim().length === 0) {
      findings.push({ file: rel, value: null, reason: "empty-input" });
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      findings.push({ file: rel, value: null, reason: "malformed-json" });
      continue;
    }
    if (
      isEmptyJsonDocument(parsed) &&
      !emptyDocumentIsOptedIn(parsed, rel, allowEmpty)
    ) {
      findings.push({ file: rel, value: null, reason: "empty-input" });
      continue;
    }
    if (options.skipResidueStrings) continue;
    for (const value of collectJsonStrings(parsed)) {
      if (carriesSampleArchiveResidue(value)) {
        findings.push({ file: rel, value, reason: "residue" });
      }
    }
  }

  return findings;
}

/**
 * @param {Array<{ file: string, value: string | null, reason: string }>} findings
 * @returns {string[]}
 */
export function formatSampleArchiveResidueErrors(findings) {
  return findings.map(({ file, value, reason }) => {
    if (reason === "unreadable") {
      return `${file} could not be read`;
    }
    if (reason === "malformed-json") {
      return `${file} is not valid JSON`;
    }
    if (reason === "escaped-path") {
      return `${file} resolves outside the repository`;
    }
    if (reason === "empty-input") {
      return `${file} is an empty input (empty-input)`;
    }
    return `${file} carries disallowed sample residue ${JSON.stringify(value)}`;
  });
}

/**
 * A manifest path is a repo-relative string, or an object entry
 * `{ path, allowEmpty }`. `allowEmpty: true` is the only opt-in for an
 * empty array or empty object.
 *
 * @param {unknown} entry
 * @returns {{ path: string, allowEmpty: boolean } | null}
 */
function readManifestPathEntry(entry) {
  if (typeof entry === "string") {
    if (entry.length === 0) return null;
    return { path: entry, allowEmpty: false };
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const record = /** @type {{ path?: unknown, allowEmpty?: unknown }} */ (entry);
  if (typeof record.path !== "string" || record.path.length === 0) return null;
  if (record.allowEmpty !== undefined && typeof record.allowEmpty !== "boolean") {
    return null;
  }
  return { path: record.path, allowEmpty: record.allowEmpty === true };
}

/**
 * Load the manifest for a default (non-injected) sensor run.
 * Missing, unreadable, malformed, and empty path lists are errors.
 * They are never an empty success. String path entries stay valid.
 * An object entry may set `allowEmpty: true`.
 *
 * @param {string} root
 * @returns {{ manifest?: { paths: string[], digests?: unknown, allowEmpty: string[] }, error?: "missing-manifest" | "unreadable-manifest" | "malformed-manifest" | "empty-paths" }}
 */
export function loadManifestDocument(root) {
  const manifestPath = path.join(root, MANIFEST_REL);
  let raw;
  try {
    raw = fs.readFileSync(manifestPath, "utf8");
  } catch (err) {
    const code = err && /** @type {{ code?: string }} */ (err).code;
    if (code === "ENOENT") return { error: "missing-manifest" };
    return { error: "unreadable-manifest" };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: "malformed-manifest" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { error: "malformed-manifest" };
  }
  const rawPaths = /** @type {{ paths?: unknown }} */ (parsed).paths;
  if (!Array.isArray(rawPaths)) return { error: "malformed-manifest" };
  if (rawPaths.length === 0) return { error: "empty-paths" };
  /** @type {string[]} */
  const paths = [];
  /** @type {string[]} */
  const allowEmpty = [];
  for (const entry of rawPaths) {
    const read = readManifestPathEntry(entry);
    if (!read) return { error: "malformed-manifest" };
    paths.push(read.path);
    if (read.allowEmpty) allowEmpty.push(read.path);
  }
  // Optional installation declaration. Absent or "sample": the listed files
  // are the fictional sample archive and residue rules apply (default).
  // "sourced-real": the installation declares the listed files as its own
  // sourced archive of a real event, so residue rules do not apply to their
  // strings. Structural checks (missing, unreadable, malformed, empty,
  // escaped paths) and the SHA-256 digest lock still apply. Any other value
  // is malformed, so a typo cannot silently switch the residue rules off.
  const archiveKind = /** @type {{ archiveKind?: unknown }} */ (parsed).archiveKind;
  if (
    archiveKind !== undefined &&
    archiveKind !== "sample" &&
    archiveKind !== "sourced-real"
  ) {
    return { error: "malformed-manifest" };
  }
  return {
    manifest: /** @type {{ paths: string[], digests?: unknown, allowEmpty: string[], archiveKind?: string }} */ ({
      ...parsed,
      paths,
      allowEmpty,
      archiveKind: archiveKind ?? "sample",
    }),
  };
}

/**
 * @param {string} error
 * @returns {string}
 */
function formatManifestError(error) {
  if (error === "missing-manifest") {
    return `${MANIFEST_REL} is missing`;
  }
  if (error === "unreadable-manifest") {
    return `${MANIFEST_REL} could not be read`;
  }
  if (error === "empty-paths") {
    return `${MANIFEST_REL} lists no paths`;
  }
  return `${MANIFEST_REL} is malformed`;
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
 * @returns {Array<{ file: string, reason: "missing-digest" | "digest-mismatch" | "unreadable" | "escaped-path" }>}
 */
export function verifyRealContentDigests(options = {}) {
  const root = options.root ?? REPO_ROOT;
  const paths = options.paths ?? listRealContentSourcePaths();
  const recorded = resolveDigestMap(options) ?? {};
  /** @type {Array<{ file: string, reason: "missing-digest" | "digest-mismatch" | "unreadable" | "escaped-path" }>} */
  const findings = [];

  for (const rel of paths) {
    if (!pathStaysInRoot(root, rel)) {
      findings.push({ file: String(rel), reason: "escaped-path" });
      continue;
    }
    const expected = recorded[rel];
    if (typeof expected !== "string" || expected.length === 0) {
      findings.push({ file: rel, reason: "missing-digest" });
      continue;
    }
    let actual;
    try {
      actual = hashFileSha256(path.resolve(root, rel));
    } catch {
      findings.push({ file: rel, reason: "unreadable" });
      continue;
    }
    if (actual !== expected) {
      findings.push({ file: rel, reason: "digest-mismatch" });
    }
  }

  return findings;
}

/**
 * @param {Array<{ file: string, reason: "missing-digest" | "digest-mismatch" | "unreadable" | "escaped-path" }>} findings
 * @returns {string[]}
 */
export function formatDigestErrors(findings) {
  return findings.map(({ file, reason }) => {
    if (reason === "missing-digest") {
      return `${file} has no recorded digest in the real-content manifest`;
    }
    if (reason === "unreadable") {
      return `${file} could not be read for digest verification`;
    }
    if (reason === "escaped-path") {
      return `${file} resolves outside the repository`;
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
  const injectedPaths = Object.hasOwn(options, "paths");
  const root = options.root ?? REPO_ROOT;

  /** @type {string[]} */
  let paths;
  /** @type {Iterable<string> | undefined} */
  let allowEmpty;
  let sourcedRealArchive = false;
  /** @type {{ digests?: unknown, manifest?: { digests?: unknown }, paths?: string[], root?: string }} */
  let digestOptions = options;

  if (!injectedPaths) {
    const loaded = loadManifestDocument(root);
    if (loaded.error) {
      error(`::error::${formatManifestError(loaded.error)}`);
      return 1;
    }
    paths = loaded.manifest.paths;
    allowEmpty = loaded.manifest.allowEmpty;
    sourcedRealArchive = loaded.manifest.archiveKind === "sourced-real";
    if (root === REPO_ROOT) {
      const imported = listRealContentSourcePaths();
      if (JSON.stringify(paths) !== JSON.stringify(imported)) {
        error(
          "::error::real-content manifest paths do not match the guard module's loaded path list"
        );
        return 1;
      }
    }
    digestOptions = { ...options, manifest: loaded.manifest, paths };
  } else {
    paths = options.paths ?? [];
  }

  if (!Array.isArray(paths) || paths.length === 0) {
    error("::error::real-content sensor was given no paths");
    return 1;
  }

  const residue = findSampleArchiveResidue({
    paths,
    root,
    allowEmpty,
    skipResidueStrings: sourcedRealArchive,
  });
  const digestMap = resolveDigestMap(digestOptions, { allowSkip: injectedPaths });
  const digestFindings =
    digestMap === null
      ? []
      : verifyRealContentDigests({
          paths,
          root,
          digests: digestMap,
        });

  let failed = false;
  if (residue.length > 0) {
    for (const line of formatSampleArchiveResidueErrors(residue)) {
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
      paths.length === 1 ? "" : "s"}${sourcedRealArchive ? ", declared sourced-real archive" : ""}
    })`
  );
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = runRealContentFixtureBrandingSensor();
}
