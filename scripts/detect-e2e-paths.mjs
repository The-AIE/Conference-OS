/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Path classifier for the detect-e2e-paths job in .github/workflows/ci.yml.
 *
 * Single source of truth for the e2e and Lighthouse matchers. The workflow
 * pipes `git diff --name-only` into this script; the tests call the same
 * functions so a PATTERN change cannot drift from what CI runs.
 *
 * Err toward INCLUDE when uncertain — a false positive costs minutes; a
 * false negative ships a broken main. Doc-only and other-workflow-only
 * changes do not match. `.github/workflows/ci.yml` and this detector
 * itself do match so a change to the e2e job or its path gate is
 * exercised by that job (issue #1407). The #648 cost control for
 * docs/** is unchanged.
 *
 * General rule (#1428): a file that decides whether a gate runs, or that a
 * gated job executes, must itself trigger that gate. Exact-file alternatives
 * therefore also cover helpers the e2e job runs (for example
 * `scripts/playwright-ci-install.sh`). Do not broaden to a bare `scripts/`
 * prefix — that would re-trigger the #648 cost control this narrow list
 * exists to preserve.
 *
 * Lighthouse is deliberately narrower than e2e: asset-only, script-only,
 * test-only, and workflow diffs skip the audit (issue #665).
 *
 * Usage (from the workflow):
 *   echo "$CHANGED" | node scripts/detect-e2e-paths.mjs
 *
 * Writes e2e=true|false and lighthouse=true|false to $GITHUB_OUTPUT when
 * that env var is set, and always prints the same key=value lines plus
 * the human-readable reasons to stdout.
 */

import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Same ERE shape the workflow used to grep -qE. Anchored at start of path;
// `$` inside an alternative is an exact-file match, otherwise a prefix.
export const E2E_PATH_PATTERN =
  /^(src\/|prisma\/|tests\/e2e\/|public\/|scripts\/build\.mjs$|scripts\/schema-diff-guard\.mjs$|scripts\/database-env-guard\.mjs$|scripts\/detect-e2e-paths\.mjs$|scripts\/playwright-ci-install\.sh$|vercel\.json$|playwright\.config\.|lighthouserc\.json$|next\.config\.|package\.json$|package-lock\.json$|tsconfig[^/]*\.json$|postcss\.config\.|tailwind\.config\.|components\.json$|\.github\/workflows\/ci\.yml$)/;

export const LIGHTHOUSE_PATH_PATTERN =
  /^(src\/|prisma\/|next\.config\.|package\.json$|package-lock\.json$|tsconfig[^/]*\.json$|postcss\.config\.|tailwind\.config\.|lighthouserc\.json$|public\/hero-)/;

/**
 * @param {string} text
 * @returns {string[]}
 */
export function parseChangedFiles(text) {
  return String(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * @param {string[]} files
 * @returns {{ e2e: boolean, lighthouse: boolean }}
 */
export function classifyChangedFiles(files) {
  return {
    e2e: files.some((file) => E2E_PATH_PATTERN.test(file)),
    lighthouse: files.some((file) => LIGHTHOUSE_PATH_PATTERN.test(file)),
  };
}

/**
 * @param {{ e2e: boolean, lighthouse: boolean }} classified
 * @returns {string}
 */
export function formatGithubOutput(classified) {
  return (
    `e2e=${classified.e2e ? "true" : "false"}\n` +
    `lighthouse=${classified.lighthouse ? "true" : "false"}\n`
  );
}

/**
 * @param {{ e2e: boolean, lighthouse: boolean }} classified
 * @param {{ githubOutput?: string, log?: (line: string) => void }} [io]
 */
export function emitDetection(classified, io = {}) {
  const log = io.log ?? console.log;
  const output = formatGithubOutput(classified);
  if (io.githubOutput) {
    appendFileSync(io.githubOutput, output);
  }
  if (classified.e2e) {
    log("e2e-relevant paths changed — build-e2e required.");
  } else {
    log(
      "No e2e-relevant path changes — build-e2e skipped (docs/other-workflow-only)."
    );
  }
  if (classified.lighthouse) {
    log("Rendered-output paths changed — Lighthouse audit required.");
  } else {
    log(
      "No rendered-output changes — Lighthouse audit skipped (asset/script/test-only)."
    );
  }
  log(output.trimEnd());
  return output;
}

/**
 * @param {{ input?: string, env?: NodeJS.ProcessEnv, log?: (line: string) => void }} [opts]
 */
export function main(opts = {}) {
  const env = opts.env ?? process.env;
  const input = opts.input ?? readFileSync(0, "utf8");
  const classified = classifyChangedFiles(parseChangedFiles(input));
  emitDetection(classified, {
    githubOutput: env.GITHUB_OUTPUT,
    log: opts.log,
  });
  return 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
