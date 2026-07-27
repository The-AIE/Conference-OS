/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Human and agent-readable hardening report formatters (issue #667).
 * Never embelishes with secret values — reports only use check messages.
 */

import type { HardeningReport, HardeningStatus } from "./types";

const STATUS_GLYPH: Record<HardeningStatus, string> = {
  pass: "✓",
  warn: "△",
  fail: "✗",
  fixed: "✓ fixed",
  skipped: "○",
};

function pad(value: string, width: number): string {
  if (value.length >= width) return `${value.slice(0, width - 1)}…`;
  return value.padEnd(width);
}

/**
 * Multi-line human report for CLI / admin UI (preformatted text).
 */
export function formatHardeningReportText(report: HardeningReport): string {
  const envLabel = report.environment.isProduction
    ? "PRODUCTION"
    : report.environment.vercelEnv ||
      report.environment.appEnv ||
      "development";

  const lines: string[] = [
    `Conference OS site hardening — mode: ${envLabel}`,
    `Generated: ${report.generatedAt}`,
    `Host: ${report.environment.isVercel ? "Vercel" : "self-hosted / local"}` +
      (report.environment.vercelEnv
        ? ` (VERCEL_ENV=${report.environment.vercelEnv})`
        : ""),
    "",
    `${pad("STATUS", 12)} ${pad("CHECK", 36)} DETAIL`,
    "─".repeat(100),
  ];

  for (const check of report.checks) {
    const status = `${STATUS_GLYPH[check.status]} ${check.status}`;
    lines.push(
      `${pad(status, 12)} ${pad(check.id, 36)} ${check.message}`,
    );
    if (
      check.remediation &&
      (check.status === "fail" || check.status === "warn")
    ) {
      lines.push(`             → ${check.remediation.summary}`);
      if (check.remediation.console) {
        lines.push(`             Console: ${check.remediation.console}`);
      }
      if (check.remediation.permission) {
        lines.push(`             Permission: ${check.remediation.permission}`);
      }
      if (check.remediation.runbook) {
        lines.push(`             Runbook: ${check.remediation.runbook}`);
      }
      for (const step of check.remediation.steps) {
        lines.push(`               • ${step}`);
      }
    }
    if (check.fixLog) {
      lines.push(`             Fixed: ${check.fixLog.changed}`);
      lines.push(`             Revert: ${check.fixLog.revert}`);
    }
  }

  const { summary } = report;
  lines.push("");
  lines.push(
    `Summary: ${summary.pass} pass, ${summary.warn} warn, ${summary.fail} fail, ${summary.fixed} fixed, ${summary.skipped} skipped`,
  );

  if (report.fixLogs.length > 0) {
    lines.push("");
    lines.push("Auto-fix log:");
    for (const log of report.fixLogs) {
      lines.push(`  [${log.checkId}] ${log.changed}`);
      lines.push(`    revert: ${log.revert}`);
    }
  }

  if (report.hasFailures) {
    lines.push("");
    lines.push(
      "Result: FAIL — fix the items above before a production deploy. See docs/runbooks/production-setup.md",
    );
  } else if (summary.warn > 0) {
    lines.push("");
    lines.push(
      "Result: WARN — deploy gates that still fail-closed are green; address warnings before launch.",
    );
  } else {
    lines.push("");
    lines.push("Result: PASS");
  }

  return lines.join("\n");
}

/**
 * Structured report for agents (`npm run harden -- --json`).
 * Same shape as HardeningReport — re-export serializer for a stable CLI contract.
 */
export function formatHardeningReportJson(
  report: HardeningReport,
  space = 2,
): string {
  return `${JSON.stringify(report, null, space)}\n`;
}
