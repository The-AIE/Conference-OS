"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from "react";
import { runSiteHardeningCheck } from "./actions";
import type { HardeningCheckResult, HardeningReport } from "@/lib/hardening";

function statusStyles(status: HardeningCheckResult["status"]): string {
  switch (status) {
    case "pass":
    case "fixed":
      return "border-emerald-700/50 bg-emerald-950/30 text-emerald-100";
    case "warn":
      return "border-amber-700/50 bg-amber-950/30 text-amber-100";
    case "fail":
      return "border-red-700/50 bg-red-950/30 text-red-100";
    default:
      return "border-gray-700 bg-gray-900/40 text-gray-300";
  }
}

function statusLabel(status: HardeningCheckResult["status"]): string {
  switch (status) {
    case "pass":
      return "Pass";
    case "warn":
      return "Warn";
    case "fail":
      return "Fail";
    case "fixed":
      return "Fixed";
    case "skipped":
      return "Skipped";
    default:
      return status;
  }
}

export default function HardeningClient({
  initialReport,
}: {
  initialReport: HardeningReport | null;
}) {
  const [report, setReport] = useState<HardeningReport | null>(initialReport);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleRun() {
    setError(null);
    startTransition(async () => {
      const result = await runSiteHardeningCheck();
      if (result.ok) {
        setReport(result.report);
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={handleRun}
          disabled={isPending}
          className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-60"
        >
          {isPending ? "Running…" : "Run hardening check"}
        </button>
        <p className="text-sm text-gray-400">
          Report-only in the admin UI. Self-owned auto-fixes:{" "}
          <code className="rounded bg-gray-800 px-1.5 py-0.5 text-xs">
            npm run harden -- --fix
          </code>
          . Agent JSON:{" "}
          <code className="rounded bg-gray-800 px-1.5 py-0.5 text-xs">
            npm run harden -- --json
          </code>
          .
        </p>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-red-700/60 bg-red-950/40 p-4 text-sm text-red-100"
        >
          {error}
        </div>
      ) : null}

      {report ? (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-3 text-sm text-gray-300">
            <span>
              Generated{" "}
              <time dateTime={report.generatedAt}>
                {new Date(report.generatedAt).toLocaleString()}
              </time>
            </span>
            <span aria-hidden>·</span>
            <span>
              {report.summary.pass} pass · {report.summary.warn} warn ·{" "}
              {report.summary.fail} fail · {report.summary.skipped} skipped
            </span>
            <span aria-hidden>·</span>
            <span>
              {report.environment.isVercel ? "Vercel" : "Self-hosted / local"}
              {report.environment.vercelEnv
                ? ` (${report.environment.vercelEnv})`
                : ""}
            </span>
          </div>

          <ul className="space-y-3">
            {report.checks.map((check) => (
              <li
                key={check.id}
                className={`rounded-lg border p-4 ${statusStyles(check.status)}`}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-semibold">{check.title}</h3>
                  <span className="text-xs font-semibold uppercase tracking-wide">
                    {statusLabel(check.status)}
                    {check.selfFixable ? " · self-fixable" : ""}
                  </span>
                </div>
                <p className="mt-1 text-sm opacity-90">{check.message}</p>
                {check.remediation &&
                (check.status === "fail" || check.status === "warn") ? (
                  <div className="mt-3 space-y-1 text-sm opacity-90">
                    <p className="font-medium">{check.remediation.summary}</p>
                    {check.remediation.console ? (
                      <p>Console: {check.remediation.console}</p>
                    ) : null}
                    {check.remediation.permission ? (
                      <p>Permission: {check.remediation.permission}</p>
                    ) : null}
                    {check.remediation.runbook ? (
                      <p>
                        Runbook:{" "}
                        <code className="rounded bg-black/30 px-1">
                          {check.remediation.runbook}
                        </code>
                      </p>
                    ) : null}
                    {check.remediation.steps.length > 0 ? (
                      <ol className="list-decimal space-y-0.5 pl-5">
                        {check.remediation.steps.map((step, stepIndex) => (
                          <li key={`${stepIndex}-${step}`}>{step}</li>
                        ))}
                      </ol>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-sm text-gray-400">
          No report yet. Run the check to grade this install&apos;s security
          posture (secrets are never shown — names and states only).
        </p>
      )}
    </div>
  );
}
