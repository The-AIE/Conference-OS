/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Integration layer. Importing ./vitest.config applies its NODE_ENV,
 * RATE_LIMIT_DISABLED, and TZ initialization. resolve.alias and test.env
 * are the same objects as the unit config (not a copied alias list).
 * test.include is overridden so unit and spec files are not collected.
 *
 * Local command (PostgreSQL server binaries required: pg_config, initdb,
 * pg_ctl, postgres). Without those binaries, run this only in CI.
 *
 *   COS_REQUIRE_POSTGRES=1 npx vitest run --config vitest.integration.config.ts --reporter=verbose
 */
import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import baseConfig from "./vitest.config";
import { integrationStrictReporterPlugin } from "./tests/helpers/integration-strict-reporter";

export const exactDisputeProofs = ["tests/integration/invoice-dispute-history.integration.ts", "tests/integration/invoice-capture-index.integration.ts"];
// Mirrors Vitest's CLI filter parsing (parseFilter): a trailing `:<line>` selects a
// location inside the file. Windows drive letters and other suffixes are kept.
const stripLineSuffix = (arg: string) => {
  const colon = arg.lastIndexOf(":");
  if (colon === -1) return arg;
  return /^\d+$/.test(arg.slice(colon + 1)) ? arg.slice(0, colon) : arg;
};

const pathFor = (platform: NodeJS.Platform) => platform === "win32" ? win32 : posix;
const normalizeSeparators = (value: string) => value.replaceAll("\\", "/");

/**
 * True when a CLI argument selects `file` the way Vitest's filterTestFiles does:
 * relative, `./`-prefixed, absolute, backslash-separated, or partial substring
 * selectors, compared case-insensitively against the path relative to `root`.
 * `platform` selects the path implementation. Passing `"win32"` must use
 * `path.win32`, which returns backslashes, including before a trailing-directory slash.
 */
export const cliSelectorMatches = (arg: string, file: string, root: string, platform: NodeJS.Platform = process.platform) => {
  if (!arg || arg.startsWith("-")) return false;
  const pathApi = pathFor(platform);
  const filter = normalizeSeparators(stripLineSuffix(arg));
  const absoluteFile = pathApi.resolve(root, file);
  const relativeFile = normalizeSeparators(pathApi.relative(root, absoluteFile)).toLocaleLowerCase();
  // Resolve against the config root, not process.cwd(), so the comparison does
  // not depend on the directory Vitest was launched from.
  const resolvedFilter = pathApi.resolve(root, filter);
  const relativeFilter = normalizeSeparators(filter.endsWith("/")
    ? `${pathApi.relative(root, resolvedFilter)}/`
    : pathApi.relative(root, resolvedFilter)).toLocaleLowerCase();
  if (pathApi.isAbsolute(filter) && normalizeSeparators(absoluteFile).toLocaleLowerCase().startsWith(filter.toLocaleLowerCase())) return true;
  return relativeFile.includes(filter.toLocaleLowerCase()) || relativeFile.includes(relativeFilter);
};

// Vitest 5.1.2 CLI options that always take a separate value (from its
// cliOptionsConfig: argument "<...>"), in kebab-case plus short aliases.
const VALUE_OPTIONS = new Set([
  "c", "p", "r", "t", "a-annotation", "a-indicator", "attachments-dir", "auto-update", "b-annotation",
  "b-indicator", "branches", "browser", "checker", "common-indicator", "condition", "config", "config-loader",
  "connect-timeout", "context-lines", "count", "custom-provider-module", "danger", "delay", "details-panel-position",
  "diff", "dir", "empty-first-or-last-line-placeholder", "environment", "exclude", "exec-argv", "experimental",
  "fs-module-cache-path", "functions", "hook-timeout", "hooks", "html-dir", "ignore-class-methods", "include",
  "interval", "limit", "lines", "locators", "max-concurrency", "max-depth", "max-workers", "mode", "name",
  "output-file", "per-file", "pool", "print", "processing-concurrency", "project", "provider", "repeats",
  "reporter", "reporters", "reports-directory", "retry", "root", "seed", "sequence", "setup-files", "shard",
  "slow-test-threshold", "spawn-timeout", "statements", "tags-filter", "teardown-timeout", "test-name-pattern",
  "test-timeout", "timeout", "trace", "truncate-annotation", "truncate-threshold", "tsconfig", "vcs-provider",
  "vm-memory-limit", "warn",
]);
/**
 * Returns only the positional filename filters from a process argv, dropping the
 * node/vitest executables, the subcommand, flags, and separate option values
 * such as the "." in `--root .`.
 */
export const positionalFilters = (argv: string[]) => {
  const start = argv.findIndex((arg, index) => index >= 1 && /(^|[\\/])vitest(\.mjs|\.js)?$/.test(arg));
  // Callers that pass bare filters (no vitest executable) are used as-is.
  const rest = start === -1 ? (argv.some(arg => /(^|[\\/])(node|vitest)(\.mjs|\.js)?$/.test(arg)) ? argv.slice(2) : argv) : argv.slice(start + 1);
  const filters: string[] = [];
  let subcommandSeen = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--") { filters.push(...rest.slice(i + 1)); break; }
    if (arg.startsWith("-") && arg !== "-") {
      const name = arg.replace(/^--?/, "").replace(/^no-/, "");
      // Negated options such as --no-browser are booleans and never take the next token.
      if (!arg.includes("=") && !/^--?no-/.test(arg) && VALUE_OPTIONS.has(name)) i++;
      continue;
    }
    if (!subcommandSeen && ["run", "watch", "dev", "related", "bench", "list", "init"].includes(arg)) {
      subcommandSeen = true;
      continue;
    }
    filters.push(arg);
  }
  return filters;
};

const CONFIG_ROOT = fileURLToPath(new URL(".", import.meta.url));

// CI invokes each exact proof separately with a hard deadline. Exclude a proof
// from broad collection unless some CLI selector would collect that proof.
export const disputeProofExclusions = (args: string[], root: string = CONFIG_ROOT, platform: NodeJS.Platform = process.platform) => {
  const filters = positionalFilters(args);
  return exactDisputeProofs.filter(file => !filters.some(arg => cliSelectorMatches(arg, file, root, platform)));
};

export default defineConfig({
  plugins: [integrationStrictReporterPlugin()],
  resolve: baseConfig.resolve,
  test: {
    ...baseConfig.test,
    environment: "node",
    fileParallelism: false,
    passWithNoTests: false,
    // Override the inherited include. Spreading baseConfig.test would
    // otherwise collect tests/unit/** and tests/spec/**.
    include: ["tests/integration/**/*.{test,integration}.ts"],
    exclude: [
      ...configDefaults.exclude,
      // CI invokes each exact proof separately with a hard deadline. Exclude it
      // from broad collection; an explicit filename selects its required proof run.
      ...disputeProofExclusions(process.argv),
      // Standalone proof scripts, not Vitest suites. The coverage proof requires
      // a loopback database named dsar_coverage_proof and is run with tsx.
      "tests/integration/data-subject-coverage.integration.ts",
      // Importing any volunteer proof
      // calls process.exit(1) unless DATABASE_URL is that script's exact
      // disposable proof URL (user volunteer_dev, port 56327). Captured
      // 2026-11-24 by running each file with npx tsx:
      // volunteer-privacy.integration.ts exits 1:
      //   volunteer-privacy proof refused: DATABASE_URL is missing.
      // volunteer-program.integration.ts exits 1:
      //   volunteer-program proof refused: DATABASE_URL is missing.
      // volunteer-purge.integration.ts exits 1:
      //   volunteer-purge proof refused: DATABASE_URL is not the disposable volunteer purge proof database.
      "tests/integration/volunteer-privacy.integration.ts",
      "tests/integration/volunteer-program.integration.ts",
      "tests/integration/volunteer-purge.integration.ts",
    ],
  },
});
