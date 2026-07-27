/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Hardening pass runner (issue #667).
 *
 * Evaluates the declarative registry, optionally applies self-owned fixes,
 * and produces a graded report. Never logs secret values.
 */

import { HARDENING_CHECKS } from "./checks";
import type {
  HardeningCheckResult,
  HardeningContext,
  HardeningFixLog,
  HardeningReport,
  RunHardeningOptions,
} from "./types";

function summarize(checks: HardeningCheckResult[]): HardeningReport["summary"] {
  const summary = {
    pass: 0,
    warn: 0,
    fail: 0,
    fixed: 0,
    skipped: 0,
  };
  for (const check of checks) {
    summary[check.status] += 1;
  }
  return summary;
}

function environmentSnapshot(
  env: HardeningContext["env"],
  forceProduction: boolean,
): HardeningReport["environment"] {
  const vercelEnv = env.VERCEL_ENV?.trim() || null;
  const appEnv = env.NEXT_PUBLIC_APP_ENV?.trim() || null;
  const isProduction =
    forceProduction ||
    vercelEnv === "production" ||
    appEnv === "production";
  return {
    vercelEnv,
    appEnv,
    isVercel: env.VERCEL === "1",
    isProduction,
  };
}

/**
 * Run every registered hardening check.
 * Pure with respect to third-party services: only optional process-env fixes.
 */
export async function runHardeningPass(
  options: RunHardeningOptions = {},
): Promise<HardeningReport> {
  const env = options.env ?? process.env;
  const applyFixes = options.applyFixes === true;
  const forceProduction = options.forceProduction === true;
  const now = options.now ?? (() => new Date());

  const ctx: HardeningContext = {
    env,
    applyFixes,
    forceProduction,
  };

  const results: HardeningCheckResult[] = [];
  const fixLogs: HardeningFixLog[] = [];

  for (const check of HARDENING_CHECKS) {
    let result = await check.run(ctx);

    if (
      applyFixes &&
      check.selfFixable &&
      typeof check.fix === "function" &&
      (result.status === "fail" || result.status === "warn")
    ) {
      result = await check.fix(ctx, result);
    }

    if (result.fixLog) {
      fixLogs.push(result.fixLog);
    }
    results.push(result);
  }

  const summary = summarize(results);
  return {
    generatedAt: now().toISOString(),
    environment: environmentSnapshot(env, forceProduction),
    checks: results,
    summary,
    fixLogs,
    hasFailures: summary.fail > 0,
  };
}

/**
 * Throw when the report has fail-severity findings.
 * Used by build / boot paths that must not weaken existing gates.
 */
export function assertHardeningReport(report: HardeningReport): void {
  if (!report.hasFailures) return;

  const failures = report.checks.filter((c) => c.status === "fail");
  const lines = failures.map(
    (f) => `- [${f.id}] ${f.message}${f.remediation ? ` → ${f.remediation.summary}` : ""}`,
  );
  throw new Error(
    `Site hardening failed (${failures.length} check(s)):\n${lines.join("\n")}`,
  );
}

/**
 * Build-time / boot entry: run the pass and throw on failures.
 * Does not apply auto-fixes (external env must be fixed by operators).
 */
export async function assertHardeningPass(
  options: Omit<RunHardeningOptions, "applyFixes"> = {},
): Promise<HardeningReport> {
  const report = await runHardeningPass({ ...options, applyFixes: false });
  assertHardeningReport(report);
  return report;
}
