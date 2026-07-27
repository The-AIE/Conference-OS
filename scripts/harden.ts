#!/usr/bin/env tsx
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Conference OS — Site Hardening CLI (issue #667)
 * =================================================
 * Security counterpart to `npm run bootstrap` (services doctor).
 * Answers: "is this install secure?" with graded checks, optional
 * process-local auto-fixes, and operator remediation.
 *
 *   npm run harden                # report current environment
 *   npm run harden -- --prod      # grade as production
 *   npm run harden -- --fix       # apply self-owned reversible fixes
 *   npm run harden -- --json      # structured agent output
 *
 * Exit codes: 0 = no fail findings, 1 = one or more fail checks.
 * Never prints secret values — names and states only.
 *
 * Full install order: docs/runbooks/production-setup.md
 */

import {
  formatHardeningReportJson,
  formatHardeningReportText,
  runHardeningPass,
} from "../src/lib/hardening";

const args = new Set(process.argv.slice(2));
const asJson = args.has("--json");
const applyFixes = args.has("--fix");
const forceProduction =
  args.has("--prod") ||
  process.env.VERCEL_ENV === "production" ||
  process.env.NEXT_PUBLIC_APP_ENV === "production";

if (args.has("--help") || args.has("-h")) {
  console.log(`Usage: npm run harden -- [options]

Options:
  --prod    Grade checks as production (stricter)
  --fix     Apply self-owned reversible fixes (process env only)
  --json    Emit structured JSON for agents
  --help    Show this help

Exit 0 when no fail-severity findings; exit 1 otherwise.
See docs/runbooks/production-setup.md
`);
  process.exit(0);
}

async function main() {
  const report = await runHardeningPass({
    applyFixes,
    forceProduction,
  });

  if (asJson) {
    process.stdout.write(formatHardeningReportJson(report));
  } else {
    console.log(`\n${formatHardeningReportText(report)}\n`);
  }

  process.exitCode = report.hasFailures ? 1 : 0;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
