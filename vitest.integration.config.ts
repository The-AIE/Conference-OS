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
import { isAbsolute, relative, resolve } from "node:path";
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

/**
 * True when a CLI argument selects `file` the way Vitest's filterTestFiles does:
 * relative, `./`-prefixed, absolute, backslash-separated, or partial substring
 * selectors, compared case-insensitively against the path relative to `root`.
 */
export const cliSelectorMatches = (arg: string, file: string, root: string, platform: NodeJS.Platform = process.platform) => {
  if (!arg || arg.startsWith("-")) return false;
  let filter = stripLineSuffix(arg);
  if (platform === "win32") filter = filter.replaceAll("\\", "/");
  const absoluteFile = resolve(root, file);
  const relativeFile = relative(root, absoluteFile).toLocaleLowerCase();
  // Resolve against the config root, not process.cwd(), so the comparison does
  // not depend on the directory Vitest was launched from.
  const resolvedFilter = resolve(root, filter);
  const relativeFilter = filter.endsWith("/")
    ? `${relative(root, resolvedFilter)}/`
    : relative(root, resolvedFilter);
  if (isAbsolute(filter) && absoluteFile.startsWith(filter)) return true;
  return relativeFile.includes(filter.toLocaleLowerCase()) || relativeFile.includes(relativeFilter.toLocaleLowerCase());
};

const CONFIG_ROOT = fileURLToPath(new URL(".", import.meta.url));

// CI invokes each exact proof separately with a hard deadline. Exclude a proof
// from broad collection unless some CLI selector would collect that proof.
export const disputeProofExclusions = (args: string[], root: string = CONFIG_ROOT) =>
  exactDisputeProofs.filter(file => !args.some(arg => cliSelectorMatches(arg, file, root)));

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
