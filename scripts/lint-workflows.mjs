#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared actionlint runner for the required `quality` job and its tests (#1502).
 *
 * Downloads a pinned rhysd/actionlint release binary, verifies SHA-256 against
 * digests recorded in this file, then runs actionlint. CI and tests must call
 * this script (not a divergent argv) so the behavioural proof covers what the
 * required gate actually executes.
 *
 * Fail closed: missing binary, failed download, checksum mismatch, or lint
 * findings all exit non-zero. There is no skip-if-missing path.
 */

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ACTIONLINT_VERSION = "1.7.12";

/** Official release digests from actionlint_1.7.12_checksums.txt. */
export const ACTIONLINT_CHECKSUMS = Object.freeze({
  linux_amd64:
    "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8",
  darwin_arm64:
    "aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f",
});

/**
 * Narrow `-ignore` regexes over actionlint error messages.
 *
 * Each pattern must be proven NOT to match CANCELLED_NOT_ALLOWED_DIAGNOSTIC
 * (see scripts/lint-workflows.test.mjs). Broad patterns like `not allowed` or
 * `expression` would swallow the #1462-class defect this gate exists to catch.
 *
 * production-migrate.yml:169 — `node --input-type=module -e '… ${sym} …'` is a
 * JS template literal inside single quotes. Double-quoting would expand
 * `${sym}` under `set -u` and break the #1375 trusted-script gate. Do not
 * rewrite those quotes; deferred as #1505.
 */
export const ACTIONLINT_IGNORE_PATTERNS = Object.freeze([
  // production-migrate.yml SC2016 (JS template literal in single-quoted -e); #1505
  "SC2016:.*Expressions don't expand in single quotes",
]);

/** Substring actionlint emits for `${{ cancelled() }}` outside an `if:`. */
export const CANCELLED_NOT_ALLOWED_DIAGNOSTIC =
  'calling function "cancelled" is not allowed here';

export const QUALITY_STEP_NAME = "Lint GitHub Actions workflows";

export const RUNNER_SCRIPT_PATH = "scripts/lint-workflows.mjs";

const DOWNLOAD_TIMEOUT_SECS = 60;
const RELEASE_BASE = `https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}`;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Map Node's process.platform/arch to an actionlint release asset key.
 * @param {{ platform?: string, arch?: string }} [opts]
 * @returns {keyof typeof ACTIONLINT_CHECKSUMS}
 */
export function resolveActionlintPlatform(opts = {}) {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  if (platform === "linux" && arch === "x64") return "linux_amd64";
  if (platform === "darwin" && arch === "arm64") return "darwin_arm64";
  throw new Error(
    `Unsupported platform for actionlint ${ACTIONLINT_VERSION}: ${platform}/${arch}. ` +
      `Recorded digests cover: ${Object.keys(ACTIONLINT_CHECKSUMS).join(", ")}.`
  );
}

/**
 * @param {keyof typeof ACTIONLINT_CHECKSUMS} platformKey
 * @param {Readonly<Record<string, string>>} [checksums]
 */
export function actionlintAssetName(
  platformKey,
  checksums = ACTIONLINT_CHECKSUMS
) {
  if (!checksums[platformKey]) {
    throw new Error(`No checksum recorded for actionlint asset ${platformKey}`);
  }
  return `actionlint_${ACTIONLINT_VERSION}_${platformKey}.tar.gz`;
}

/**
 * @param {Buffer | string} bytes
 * @param {string} expectedHex
 * @param {string} label
 */
export function assertSha256(bytes, expectedHex, label) {
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expectedHex) {
    throw new Error(
      `Checksum mismatch for ${label}: expected ${expectedHex}, got ${actual}`
    );
  }
  return actual;
}

/**
 * Build the exact actionlint argv the quality gate runs (ignore list + targets).
 * Prefer no-args auto-discovery; never quote a glob; never pass `-shellcheck=`.
 * @param {string[]} [files]
 * @param {readonly string[]} [ignorePatterns]
 */
export function buildActionlintArgs(
  files = [],
  ignorePatterns = ACTIONLINT_IGNORE_PATTERNS
) {
  const args = [];
  for (const pattern of ignorePatterns) {
    args.push("-ignore", pattern);
  }
  for (const file of files) {
    args.push(file);
  }
  return args;
}

/**
 * Download, verify, and cache the pinned actionlint binary.
 * @param {{
 *   platformKey?: keyof typeof ACTIONLINT_CHECKSUMS,
 *   checksums?: Readonly<Record<string, string>>,
 *   cacheDir?: string,
 *   curlPath?: string,
 * }} [opts]
 * @returns {string} absolute path to the actionlint binary
 */
export function ensureActionlintBinary(opts = {}) {
  const platformKey = opts.platformKey ?? resolveActionlintPlatform();
  const checksums = opts.checksums ?? ACTIONLINT_CHECKSUMS;
  const expected = checksums[platformKey];
  if (!expected || typeof expected !== "string") {
    throw new Error(`No checksum recorded for actionlint asset ${platformKey}`);
  }
  const asset = actionlintAssetName(platformKey, checksums);
  const cacheDir =
    opts.cacheDir ??
    join(tmpdir(), "conference-os-actionlint", ACTIONLINT_VERSION, platformKey);
  mkdirSync(cacheDir, { recursive: true });
  const binaryPath = join(cacheDir, "actionlint");
  const stampPath = join(cacheDir, "sha256");

  if (existsSync(binaryPath) && existsSync(stampPath)) {
    const stamp = readFileSync(stampPath, "utf8").trim();
    if (stamp === expected) {
      return binaryPath;
    }
  }

  const staging = mkdtempSync(join(tmpdir(), "actionlint-dl-"));
  const tarballPath = join(staging, asset);
  const url = `${RELEASE_BASE}/${asset}`;
  const curlPath = opts.curlPath ?? "curl";

  try {
    const curl = spawnSync(
      curlPath,
      ["--fail", "--location", "--silent", "--show-error", "--max-time", String(DOWNLOAD_TIMEOUT_SECS), "--output", tarballPath, url],
      { encoding: "utf8" }
    );
    if (curl.status !== 0) {
      throw new Error(
        `Failed to download ${url} (exit ${curl.status}): ${curl.stderr || curl.stdout || "no output"}`
      );
    }

    const tarball = readFileSync(tarballPath);
    assertSha256(tarball, expected, asset);

    const extract = spawnSync("tar", ["-xzf", tarballPath, "-C", staging, "actionlint"], {
      encoding: "utf8",
    });
    if (extract.status !== 0) {
      throw new Error(
        `Failed to extract ${asset}: ${extract.stderr || extract.stdout || "no output"}`
      );
    }

    const extracted = join(staging, "actionlint");
    if (!existsSync(extracted)) {
      throw new Error(`Extracted archive ${asset} did not contain actionlint`);
    }
    chmodSync(extracted, 0o755);
    writeFileSync(stampPath, `${expected}\n`);
    renameSync(extracted, binaryPath);
    return binaryPath;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/**
 * Run the shipping actionlint invocation.
 * @param {{
 *   files?: string[],
 *   cwd?: string,
 *   platformKey?: keyof typeof ACTIONLINT_CHECKSUMS,
 *   checksums?: Readonly<Record<string, string>>,
 *   ignorePatterns?: readonly string[],
 *   cacheDir?: string,
 * }} [opts]
 * @returns {{ status: number, stdout: string, stderr: string, args: string[], binaryPath: string }}
 */
export function runActionlint(opts = {}) {
  const binaryPath = ensureActionlintBinary({
    platformKey: opts.platformKey,
    checksums: opts.checksums,
    cacheDir: opts.cacheDir,
  });
  const args = buildActionlintArgs(opts.files ?? [], opts.ignorePatterns);
  const result = spawnSync(binaryPath, args, {
    cwd: opts.cwd ?? repoRoot,
    encoding: "utf8",
  });
  if (result.error) {
    throw result.error;
  }
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    args,
    binaryPath,
  };
}

function main(argv = process.argv.slice(2)) {
  try {
    const result = runActionlint({ files: argv });
    const out = `${result.stdout}${result.stderr}`;
    if (out) process.stdout.write(out);
    if (result.status !== 0) {
      process.exit(result.status);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`::error::actionlint runner failed: ${message}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
