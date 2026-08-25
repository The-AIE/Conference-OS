#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Inverted real-content sensor (#1465 / #1469).
 *
 * Write-time guards keep real employers out of invented fixtures. This sensor
 * is the other direction: every path listed by
 * `listRealContentSourcePaths()` must stay free of fixture branding from
 * `src/lib/seed-fictional-company-allowlist.json` (an `allowedExact` name, or
 * a value starting with `allowedPrefix` "Seed Speaker Co (").
 *
 * Usage: node scripts/real-content-fixture-branding-sensor.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  isAllowedSeedCompanyName,
  listRealContentSourcePaths,
} from "./lib/seed-fixture-guards.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, "..");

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
 * @param {{
 *   paths?: string[],
 *   root?: string,
 *   log?: (line: string) => void,
 *   error?: (line: string) => void,
 * }} [options]
 * @returns {number} process exit code
 */
export function runRealContentFixtureBrandingSensor(options = {}) {
  const log = options.log ?? console.log;
  const error = options.error ?? console.error;
  const paths = options.paths ?? listRealContentSourcePaths();
  const findings = findFixtureBrandingInRealContent({
    paths,
    root: options.root,
  });

  if (findings.length > 0) {
    for (const line of formatFixtureBrandingErrors(findings)) {
      error(`::error::${line}`);
    }
    return 1;
  }

  log(
    `real-content fixture-branding sensor: PASS (${paths.length} listed file${
      paths.length === 1 ? "" : "s"
    })`
  );
  return 0;
}

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  process.exitCode = runRealContentFixtureBrandingSensor();
}
