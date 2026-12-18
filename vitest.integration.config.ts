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
import { configDefaults, defineConfig } from "vitest/config";
import baseConfig from "./vitest.config";
import { integrationStrictReporterPlugin } from "./tests/helpers/integration-strict-reporter";

export const exactDisputeProofs = ["tests/integration/invoice-dispute-history.integration.ts", "tests/integration/invoice-capture-index.integration.ts"];
export const disputeProofExclusions = (args: string[]) => exactDisputeProofs.filter(file => !args.includes(file));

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
