/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Install / deploy / on-demand site hardening types (issue #667).
 *
 * Pure shapes only — no I/O. Severity is the grade when a check fails:
 * `fail` blocks production builds; `warn` is report-only; `info` is advisory.
 */

/** Outcome of a single check after run (and optional auto-fix). */
export type HardeningStatus = "pass" | "warn" | "fail" | "fixed" | "skipped";

/** How bad a failing finding is for the install. */
export type HardeningSeverity = "fail" | "warn" | "info";

/** Where remediation must be performed (never embeds secret values). */
export type HardeningRemediation = {
  /** One-line summary of what to do. */
  summary: string;
  /** Ordered operator steps (console clicks, env names only). */
  steps: string[];
  /** Human console name, e.g. "Vercel → Project → Settings → Environment Variables". */
  console?: string;
  /** Permission / role needed in that console. */
  permission?: string;
  /** Repo-relative runbook path (prefer linking over restating). */
  runbook?: string;
};

/** Log entry when an auto-fix mutates self-owned state. */
export type HardeningFixLog = {
  checkId: string;
  /** What changed (names/states only — never secret material). */
  changed: string;
  /** How an operator undoes the change. */
  revert: string;
};

export type HardeningCheckResult = {
  id: string;
  title: string;
  status: HardeningStatus;
  /** Declared severity of this check when it fails. */
  severity: HardeningSeverity;
  selfFixable: boolean;
  /** What's wrong or why it passed — never secret values. */
  message: string;
  remediation?: HardeningRemediation;
  fixLog?: HardeningFixLog;
};

export type HardeningReport = {
  /** ISO-8601 timestamp when the pass finished. */
  generatedAt: string;
  /** Detected deployment posture (no secret values). */
  environment: {
    vercelEnv: string | null;
    appEnv: string | null;
    isVercel: boolean;
    isProduction: boolean;
  };
  checks: HardeningCheckResult[];
  summary: {
    pass: number;
    warn: number;
    fail: number;
    fixed: number;
    skipped: number;
  };
  fixLogs: HardeningFixLog[];
  /** True when any check has status `fail` (build must exit non-zero). */
  hasFailures: boolean;
};

export type HardeningEnv = NodeJS.ProcessEnv | Record<string, string | undefined>;

export type HardeningContext = {
  env: HardeningEnv;
  /**
   * When true, run self-fixable remediations that mutate process-owned state
   * only (never third-party dashboards). Default false.
   */
  applyFixes: boolean;
  /**
   * When true, treat the run as a production-gate context (stricter messaging).
   * Detection still uses VERCEL_ENV / NEXT_PUBLIC_APP_ENV; this flag is for CLI
   * `--prod` so local doctor runs surface production findings.
   */
  forceProduction: boolean;
};

export type HardeningCheckDefinition = {
  id: string;
  title: string;
  severity: HardeningSeverity;
  selfFixable: boolean;
  remediation: HardeningRemediation;
  /**
   * Pure evaluation. Return status `pass`/`warn`/`fail`/`skipped` and a
   * message. Do not throw for expected findings — throw only on programmer error.
   * Never include secret values in message or remediation.
   */
  run: (ctx: HardeningContext) => HardeningCheckResult | Promise<HardeningCheckResult>;
  /**
   * Optional self-owned fix. Called only when `applyFixes` is true and `run`
   * returned a non-pass status with `selfFixable`. Must log revert path.
   */
  fix?: (
    ctx: HardeningContext,
    prior: HardeningCheckResult,
  ) => HardeningCheckResult | Promise<HardeningCheckResult>;
};

export type RunHardeningOptions = {
  env?: HardeningEnv;
  applyFixes?: boolean;
  forceProduction?: boolean;
  /** Override clock for tests. */
  now?: () => Date;
};
