/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Path classifier for the detect-prisma-paths job in
 * .github/workflows/neon-schema-rehearsal.yml.
 *
 * Single source of truth for the Neon schema-rehearsal trigger. The workflow
 * feeds `git diff --name-only` into this script; the tests call the same
 * functions so a trigger-list change cannot drift from what CI runs.
 *
 * General rule (#1428): a file that decides whether a gate runs, or that a
 * gated job executes, must itself trigger that gate.
 *
 * Scoping boundary: exact-file alternatives cover gate-deciding and
 * gate-executing machinery only — not the transitive closure of every file
 * the rehearsal might load (all test entrypoints, src/**, package-lock.json).
 * Broadening to that closure would make rehearsal run on every PR and
 * defeat the #648 cost control. Do not broaden to a bare `scripts/` prefix.
 *
 * Included:
 * - prisma/ (prefix) — schema + migrations
 * - .github/workflows/schema-migration-guard.yml — git-only migration guards
 * - .github/workflows/neon-schema-rehearsal.yml — pull_request_target caller
 * - .github/workflows/neon-rehearsal-cow.yml — trusted-ref Neon create/delete
 * - scripts/neon-rehearsal-cow-guard.mjs — callee caller-auth / delete-namespace guard
 * - scripts/neon-rehearsal-resources.mjs — create, delete, and publish CLI the callee executes
 * - scripts/neon-rehearsal-initialize.mjs — trusted-checkout initializer the callee executes
 * - scripts/neon-rehearsal-rollback.mjs — rollback helper the job executes
 * - scripts/schema-diff-guard.mjs — inspectCommittedMigrations()
 * - prisma.config.ts — prisma generate / migrate deploy / migrate diff
 * - vitest.config.ts — rehearsal `npx vitest run`
 * - scripts/detect-schema-paths.mjs — this detector
 *
 * Usage (from the workflow):
 *   node scripts/detect-schema-paths.mjs < changed-files.txt
 *
 * Writes schema=true|false to $GITHUB_OUTPUT when that env var is set, and
 * always prints the same key=value line plus the human-readable reason
 * (and matched paths) to stdout.
 *
 * The decision consumes the complete changed-file stream. It does not pipe
 * into an early-exiting reader (grep -q), which under `set -o pipefail`
 * SIGPIPEs on large diffs and fails the gate open.
 */

import { appendFileSync, readFileSync } from "node:fs";
import { isMainModule } from "./lib/is-main.mjs";

/** Prefix alternatives. A changed path starting with one of these matches. */
export const SCHEMA_PATH_PREFIXES = Object.freeze(["prisma/"]);

/**
 * Exact-file alternatives ($-terminated in the POSIX ERE form). Gate-deciding
 * and gate-executing machinery only — see the header scoping boundary.
 */
export const SCHEMA_PATH_EXACT_FILES = Object.freeze([
  ".github/workflows/schema-migration-guard.yml",
  ".github/workflows/neon-schema-rehearsal.yml",
  ".github/workflows/neon-rehearsal-cow.yml",
  "scripts/neon-rehearsal-cow-guard.mjs",
  "scripts/neon-rehearsal-resources.mjs",
  "scripts/neon-rehearsal-initialize.mjs",
  "scripts/neon-rehearsal-rollback.mjs",
  "scripts/schema-diff-guard.mjs",
  "scripts/detect-schema-paths.mjs",
  "prisma.config.ts",
  "vitest.config.ts",
]);

/**
 * Escape a path for POSIX ERE (grep -E). Do not feed this string to
 * `new RegExp` — JavaScript and grep -E are different engines.
 * @param {string} value
 */
export function posixEreEscape(value) {
  return String(value).replace(/[\\.^$|()*+?[\]{}]/g, "\\$&");
}

/**
 * POSIX ERE equivalent of SCHEMA_PATH_PREFIXES + SCHEMA_PATH_EXACT_FILES.
 * For grep -E checks only — never `new RegExp` this string.
 */
export function schemaPathPosixEre() {
  const alternatives = [
    ...SCHEMA_PATH_PREFIXES.map(posixEreEscape),
    ...SCHEMA_PATH_EXACT_FILES.map((file) => `${posixEreEscape(file)}$`),
  ];
  return `^(${alternatives.join("|")})`;
}

/**
 * @param {string} file
 */
export function isSchemaRelevantPath(file) {
  const path = String(file);
  for (const prefix of SCHEMA_PATH_PREFIXES) {
    if (path.startsWith(prefix)) return true;
  }
  return SCHEMA_PATH_EXACT_FILES.includes(path);
}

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
 * @returns {{ schema: boolean, matched: string[] }}
 */
export function classifyChangedFiles(files) {
  const matched = files.filter((file) => isSchemaRelevantPath(file));
  return {
    schema: matched.length > 0,
    matched,
  };
}

/**
 * @param {{ schema: boolean }} classified
 * @returns {string}
 */
export function formatGithubOutput(classified) {
  return `schema=${classified.schema ? "true" : "false"}\n`;
}

/**
 * @param {{ schema: boolean, matched: string[] }} classified
 * @param {{ githubOutput?: string, log?: (line: string) => void }} [io]
 */
export function emitDetection(classified, io = {}) {
  const log = io.log ?? console.log;
  const output = formatGithubOutput(classified);
  if (io.githubOutput) {
    appendFileSync(io.githubOutput, output);
  }
  if (classified.schema) {
    log("Schema-relevant paths changed — Neon schema rehearsal required.");
    log("Matched trigger path(s):");
    for (const file of classified.matched) {
      log(file);
    }
  } else {
    log("No schema-relevant path changes — Neon schema rehearsal skipped.");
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

if (isMainModule(import.meta.url)) {
  process.exitCode = main();
}
