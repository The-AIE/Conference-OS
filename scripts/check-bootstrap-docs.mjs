#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Bootstrap doctor documentation drift gate (issue #1262 / F-34).
 *
 * A bare `npm run bootstrap` is the wrong CI check: CI has no secrets, and the
 * doctor's `required` level includes DATABASE_URL / NEXT_PUBLIC_APP_URL, so the
 * job would fail spuriously or be fed dummy values that prove nothing.
 *
 * This gate needs no secrets at all. It fails when the doctor's catalog,
 * `.env.example`, and the production-setup runbook drift apart:
 *
 *   1. Every key in scripts/bootstrap.ts CHECKS appears in `.env.example`
 *   2. Every registered (non-unregistered) key in `.env.example` appears in
 *      the doctor's catalog
 *   3. Every `required-prod` or `required-secrets` catalog key is mentioned in
 *      docs/runbooks/production-setup.md
 *
 * Unregistered keys are intentional: `.env.example` documents app/tooling vars
 * the doctor does not catalog. Mark them with `(unregistered)` on the
 * assignment line, a contiguous preceding comment, or a section banner of
 * `All (unregistered)` (until the next `# ---` / `# ===` divider).
 *
 * Never prints secret values — only key names and file paths.
 *
 * Usage: node scripts/check-bootstrap-docs.mjs
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "./lib/is-main.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

/**
 * Parse CHECKS entries from scripts/bootstrap.ts source.
 * Returns `{ key, level }[]`. Does not evaluate the doctor or read process.env.
 *
 * @param {string} source
 * @returns {{ key: string, level: 'required' | 'required-prod' | 'required-secrets' | 'feature' | 'optional' }[]}
 */
export function parseBootstrapCatalog(source) {
  const checks = [];
  // Catalog rows always put `key:` then `level:` on the same object literal.
  const re =
    /\{\s*key:\s*['"]([A-Z][A-Z0-9_]*)['"]\s*,\s*level:\s*['"](required|required-prod|required-secrets|feature|optional)['"]/g;
  let match;
  while ((match = re.exec(source)) !== null) {
    checks.push({
      key: match[1],
      level: /** @type {'required' | 'required-prod' | 'required-secrets' | 'feature' | 'optional'} */ (match[2]),
    });
  }
  return checks;
}

/**
 * Parse KEY= assignment lines from `.env.example` text.
 * Values are discarded — only key names and unregistered status matter.
 *
 * @param {string} source
 * @returns {{ key: string, unregistered: boolean }[]}
 */
export function parseEnvExampleKeys(source) {
  const lines = source.split("\n");
  const keys = [];
  let sectionAllUnregistered = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Section / subsection dividers clear the sticky "All (unregistered)" flag.
    if (/^#\s*={3,}/.test(line) || /^#\s*-{3,}/.test(line)) {
      sectionAllUnregistered = false;
    }
    if (/All\s*\(unregistered\)/i.test(line)) {
      sectionAllUnregistered = true;
    }

    const assign = line.match(/^([A-Z][A-Z0-9_]*)\s*=/);
    if (!assign) continue;

    let unregistered =
      sectionAllUnregistered || /\(unregistered\)/.test(line);

    if (!unregistered) {
      // Contiguous preceding comment lines only (stop at blank or code).
      for (let j = i - 1; j >= 0; j--) {
        const prev = lines[j];
        if (prev.trim() === "") break;
        if (!prev.trimStart().startsWith("#")) break;
        if (/\(unregistered\)/.test(prev)) {
          unregistered = true;
          break;
        }
      }
    }

    keys.push({ key: assign[1], unregistered });
  }

  return keys;
}

/**
 * Compute drift between catalog, .env.example, and the production runbook.
 *
 * @param {{
 *   catalog: { key: string, level: string }[],
 *   envKeys: { key: string, unregistered: boolean }[],
 *   runbookText: string,
 * }} input
 * @returns {{
 *   missingFromEnvExample: string[],
 *   missingFromCatalog: string[],
 *   missingFromRunbook: string[],
 * }}
 */
export function findBootstrapDocDrift({ catalog, envKeys, runbookText }) {
  const catalogKeys = new Set(catalog.map((c) => c.key));
  const envKeySet = new Set(envKeys.map((e) => e.key));
  const registeredEnvKeys = envKeys
    .filter((e) => !e.unregistered)
    .map((e) => e.key);

  const missingFromEnvExample = [...catalogKeys]
    .filter((k) => !envKeySet.has(k))
    .sort();

  const missingFromCatalog = [...new Set(registeredEnvKeys)]
    .filter((k) => !catalogKeys.has(k))
    .sort();

  const requiredProd = catalog
    .filter((c) => (c.level === "required-prod" || c.level === "required-secrets"))
    .map((c) => c.key);
  const missingFromRunbook = requiredProd
    .filter((k) => !runbookText.includes(k))
    .sort();

  return {
    missingFromEnvExample,
    missingFromCatalog,
    missingFromRunbook,
  };
}

/**
 * @param {{
 *   missingFromEnvExample: string[],
 *   missingFromCatalog: string[],
 *   missingFromRunbook: string[],
 * }} drift
 */
export function formatDriftReport(drift) {
  const lines = [];
  if (drift.missingFromEnvExample.length > 0) {
    lines.push(
      "Catalog keys missing from .env.example (add a KEY= line):",
      ...drift.missingFromEnvExample.map((k) => `  - ${k}`)
    );
  }
  if (drift.missingFromCatalog.length > 0) {
    lines.push(
      "Registered .env.example keys missing from scripts/bootstrap.ts catalog",
      "(add to CHECKS, or mark the .env.example entry (unregistered)):",
      ...drift.missingFromCatalog.map((k) => `  - ${k}`)
    );
  }
  if (drift.missingFromRunbook.length > 0) {
    lines.push(
      "Production-required catalog keys not mentioned in docs/runbooks/production-setup.md:",
      ...drift.missingFromRunbook.map((k) => `  - ${k}`)
    );
  }
  return lines.join("\n");
}

export function isDriftFree(drift) {
  return (
    drift.missingFromEnvExample.length === 0 &&
    drift.missingFromCatalog.length === 0 &&
    drift.missingFromRunbook.length === 0
  );
}

function main() {
  const catalogSource = readFileSync(
    join(ROOT, "scripts", "bootstrap.ts"),
    "utf8"
  );
  const envSource = readFileSync(join(ROOT, ".env.example"), "utf8");
  const runbookText = readFileSync(
    join(ROOT, "docs", "runbooks", "production-setup.md"),
    "utf8"
  );

  const catalog = parseBootstrapCatalog(catalogSource);
  if (catalog.length === 0) {
    console.error(
      "[bootstrap-docs] FATAL: parsed zero catalog keys from scripts/bootstrap.ts — parser broken?"
    );
    process.exitCode = 1;
    return;
  }

  const envKeys = parseEnvExampleKeys(envSource);
  const drift = findBootstrapDocDrift({ catalog, envKeys, runbookText });

  if (isDriftFree(drift)) {
    const requiredProd = catalog.filter((c) => (c.level === "required-prod" || c.level === "required-secrets"))
      .length;
    console.log(
      `[bootstrap-docs] OK — ${catalog.length} catalog keys, ` +
        `${envKeys.length} .env.example keys, ` +
        `${requiredProd} production-required keys in runbook.`
    );
    return;
  }

  console.error("[bootstrap-docs] documentation drift detected:\n");
  console.error(formatDriftReport(drift));
  console.error(
    "\nFix: document the key in .env.example and/or production-setup.md, " +
      "or register it in scripts/bootstrap.ts CHECKS. " +
      "App-only vars the doctor should not track: mark (unregistered) in .env.example."
  );
  process.exitCode = 1;
}

if (isMainModule(import.meta.url)) {
  main();
}
