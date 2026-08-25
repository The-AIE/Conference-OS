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
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "./lib/is-main.mjs";

export const ACTIONLINT_VERSION = "1.7.12";

/** Official release digests from actionlint_1.7.12_checksums.txt. */
export const ACTIONLINT_CHECKSUMS = Object.freeze({
  linux_amd64:
    "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8",
  darwin_arm64:
    "aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f",
});

/**
 * SHA-256 of the *extracted* actionlint binary for each release tarball above.
 *
 * The tarball digests pin what we download; these pin what we actually execute.
 * Without them a warm cache was trusted on the say-so of a sibling stamp file,
 * so the one binary this gate runs was the only executable in the `quality` job
 * whose post-extraction bytes were pinned by nothing. Derived by verifying the
 * tarball against ACTIONLINT_CHECKSUMS, extracting, and hashing the result.
 */
export const ACTIONLINT_BINARY_CHECKSUMS = Object.freeze({
  linux_amd64:
    "c872d6db8c6bf83a8eaa704fc93999f027d55dffbc63b8a6abdccb47df5f4cd4",
  darwin_arm64:
    "8db11704dc296f096216db4db65d86cd7f0ebfdf4c38453a1da276b137b88388",
});

/**
 * Path-scoped waivers. NOT actionlint's `-ignore` flag: that matches error
 * messages repo-wide and silently pre-waives the same diagnostic in every
 * future workflow. See the file itself for the reasoning behind each entry.
 */
export const ACTIONLINT_CONFIG_PATH = ".github/actionlint.yaml";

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
 * Build the exact actionlint argv the quality gate runs (config file + targets).
 * Prefer no-args auto-discovery; never quote a glob; never pass `-shellcheck=`.
 * Waivers come from the path-scoped config file, never from a repo-wide
 * `-ignore` flag — see ACTIONLINT_CONFIG_PATH.
 * @param {string[]} [files]
 * @param {string} [configPath] absolute path to the actionlint config file
 */
export function buildActionlintArgs(
  files = [],
  configPath = join(repoRoot, ACTIONLINT_CONFIG_PATH)
) {
  if (!existsSync(configPath)) {
    throw new Error(
      `actionlint config file is missing: ${configPath}. The path-scoped ` +
        `waivers live there; refusing to lint with an unknown waiver set.`
    );
  }
  const args = ["-config-file", configPath];
  for (const file of files) {
    args.push(file);
  }
  return args;
}

/**
 * Hash a file that already exists on disk.
 * @param {string} path
 */
function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * Download, verify, and cache the pinned actionlint binary.
 *
 * A cached binary is trusted only when its own bytes hash to the recorded
 * digest — never on the word of a sibling stamp file. A cache that fails that
 * check is re-downloaded and re-verified rather than used, so a poisoned or
 * truncated cache cannot reach the gate.
 * @param {{
 *   platformKey?: keyof typeof ACTIONLINT_CHECKSUMS,
 *   checksums?: Readonly<Record<string, string>>,
 *   binaryChecksums?: Readonly<Record<string, string>>,
 *   cacheDir?: string,
 *   curlPath?: string,
 * }} [opts]
 * @returns {string} absolute path to the actionlint binary
 */
export function ensureActionlintBinary(opts = {}) {
  const platformKey = opts.platformKey ?? resolveActionlintPlatform();
  const checksums = opts.checksums ?? ACTIONLINT_CHECKSUMS;
  const binaryChecksums = opts.binaryChecksums ?? ACTIONLINT_BINARY_CHECKSUMS;
  const expected = checksums[platformKey];
  if (!expected || typeof expected !== "string") {
    throw new Error(`No checksum recorded for actionlint asset ${platformKey}`);
  }
  const expectedBinary = binaryChecksums[platformKey];
  if (!expectedBinary || typeof expectedBinary !== "string") {
    throw new Error(
      `No extracted-binary checksum recorded for actionlint asset ${platformKey}`
    );
  }
  const asset = actionlintAssetName(platformKey, checksums);
  const cacheDir =
    opts.cacheDir ??
    join(tmpdir(), "conference-os-actionlint", ACTIONLINT_VERSION, platformKey);
  mkdirSync(cacheDir, { recursive: true });
  const binaryPath = join(cacheDir, "actionlint");

  if (existsSync(binaryPath) && sha256File(binaryPath) === expectedBinary) {
    return binaryPath;
  }

  const staging = mkdtempSync(join(tmpdir(), "actionlint-dl-"));
  const tarballPath = join(staging, asset);
  const url = `${RELEASE_BASE}/${asset}`;
  const curlPath = opts.curlPath ?? "curl";

  try {
    const curl = spawnSync(
      curlPath,
      [
        "--fail",
        "--location",
        "--silent",
        "--show-error",
        // A required gate must not go red because a release CDN blipped: PR
        // #1503's `secrets` job died at curl exit 35 (TLS connect) on the very
        // day this landed. Retries fail closed — they cannot mask a bad digest.
        "--retry",
        "3",
        "--retry-all-errors",
        "--max-time",
        String(DOWNLOAD_TIMEOUT_SECS),
        "--output",
        tarballPath,
        url,
      ],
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
    assertSha256(
      readFileSync(extracted),
      expectedBinary,
      `${asset} (extracted actionlint binary)`
    );
    chmodSync(extracted, 0o755);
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
 *   binaryChecksums?: Readonly<Record<string, string>>,
 *   configPath?: string,
 *   cacheDir?: string,
 * }} [opts]
 * @returns {{ status: number, stdout: string, stderr: string, args: string[], binaryPath: string }}
 */
export function runActionlint(opts = {}) {
  const binaryPath = ensureActionlintBinary({
    platformKey: opts.platformKey,
    checksums: opts.checksums,
    binaryChecksums: opts.binaryChecksums,
    cacheDir: opts.cacheDir,
  });
  const args = buildActionlintArgs(opts.files ?? [], opts.configPath);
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

if (isMainModule(import.meta.url)) {
  main();
}
