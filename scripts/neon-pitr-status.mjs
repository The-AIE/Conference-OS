#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Neon PITR / instant-restore status check (#90 / backlog I-5).
 *
 * Read-only. Reports history retention + plan for the known ConferenceOS Neon
 * projects and exits non-zero when production is not event-week ready.
 *
 * Auth (first match wins):
 *   1. NEON_API_KEY env (Bearer token for console.neon.tech API)
 *   2. neonctl CLI (uses ~/.config/neonctl OAuth credentials)
 *
 * Usage:
 *   node scripts/neon-pitr-status.mjs
 *   node scripts/neon-pitr-status.mjs --min-hours 168   # default 7d for prod
 *   npm run neon:pitr-status
 *
 * Exit codes:
 *   0 — production history retention meets --min-hours (and plan is paid if
 *       required by the retention target)
 *   1 — missing auth, API error, or production not ready
 */

import { loadInstallMap } from "./lib/operator-identifiers.mjs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const canonical = () => loadInstallMap().installs["conference-os-vercel"].neon;

/** Canonical ConferenceOS Neon projects (see docs/RELEASING.md). */
export const CANONICAL_PROJECTS = () => Object.freeze([
  {
    id: canonical().production.projectId,
    role: "production",
    name: canonical().production.projectName,
  },
  {
    id: canonical().preview.projectId,
    role: "nonprod",
    name: "conference-os-nonprod",
  },
]);

/** Free plan hard max for history window (6 hours). */
export const FREE_PLAN_MAX_HOURS = 6;

/** Default production gate: 7 days (event-week recovery window). */
export const DEFAULT_MIN_PROD_HOURS = 24 * 7;

/** Paid plans that allow multi-day history (Launch ≤7d, Scale ≤30d). */
export const PAID_SUBSCRIPTION_TYPES = new Set([
  "launch",
  "scale",
  "business",
  "enterprise",
  "launch_v2",
  "scale_v2",
  "launch_v3",
  "scale_v3",
]);

export function parseArgs(argv) {
  const out = {
    minHours: DEFAULT_MIN_PROD_HOURS,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--json") out.json = true;
    else if (a === "--min-hours" || a === "--minHours") {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n < 0) {
        throw new Error(`--min-hours requires a non-negative number, got ${argv[i]}`);
      }
      out.minHours = n;
    } else if (a.startsWith("--min-hours=")) {
      const n = Number(a.slice("--min-hours=".length));
      if (!Number.isFinite(n) || n < 0) {
        throw new Error(`--min-hours requires a non-negative number, got ${a}`);
      }
      out.minHours = n;
    }
  }
  return out;
}

export function hoursFromSeconds(seconds) {
  if (seconds == null || !Number.isFinite(Number(seconds))) return null;
  return Number(seconds) / 3600;
}

export function formatHours(hours) {
  if (hours == null) return "unknown";
  if (hours < 24) {
    const rounded = Math.round(hours * 10) / 10;
    return `${rounded}h`;
  }
  const days = Math.round((hours / 24) * 10) / 10;
  return `${days}d (${Math.round(hours)}h)`;
}

/**
 * Evaluate readiness for one project.
 * @param {{ role: string, historyRetentionSeconds?: number|null, subscriptionType?: string|null }} project
 * @param {{ minHours: number }} opts
 */
export function evaluateProject(project, opts) {
  const hours = hoursFromSeconds(project.historyRetentionSeconds);
  const plan = (project.subscriptionType ?? "unknown").toLowerCase();
  const isFree = plan.includes("free");
  const isPaid = PAID_SUBSCRIPTION_TYPES.has(plan) || (!isFree && plan !== "unknown" && !plan.includes("free"));
  const issues = [];

  if (hours == null) {
    issues.push("history_retention_seconds missing from API response");
  }

  if (project.role === "production") {
    if (hours != null && hours + 1e-9 < opts.minHours) {
      issues.push(
        `history retention ${formatHours(hours)} is below required ${formatHours(opts.minHours)}`,
      );
    }
    if (opts.minHours > FREE_PLAN_MAX_HOURS && isFree) {
      issues.push(
        `subscription is ${project.subscriptionType ?? "free"} — Free plan caps history at ${FREE_PLAN_MAX_HOURS}h; upgrade to Launch (≤7d) or Scale (≤30d) then set Settings → Instant restore`,
      );
    }
    if (opts.minHours > FREE_PLAN_MAX_HOURS && plan === "unknown") {
      issues.push("could not determine subscription plan; verify paid plan for multi-day PITR");
    }
  }

  return {
    ready: issues.length === 0,
    hours,
    isFree,
    isPaid,
    issues,
  };
}

export async function fetchProjectViaApi(projectId, apiKey, fetchImpl = fetch) {
  const res = await fetchImpl(
    `https://console.neon.tech/api/v2/projects/${encodeURIComponent(projectId)}`,
    {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
    },
  );
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(
      `Neon API GET /projects/${projectId} → ${res.status} ${res.statusText}${body ? `: ${body.slice(0, 200)}` : ""}`,
    );
  }
  const data = await res.json();
  const p = data.project ?? data;
  return normalizeProject(p);
}

export function fetchProjectViaNeonctl(projectId, execFn = execFileSync) {
  const raw = execFn(
    "neonctl",
    ["projects", "get", projectId, "--output", "json"],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
      env: process.env,
    },
  );
  const data = JSON.parse(raw);
  const p = data.project ?? data;
  return normalizeProject(p);
}

function normalizeProject(p) {
  const owner = p.owner ?? {};
  return {
    id: p.id,
    name: p.name,
    historyRetentionSeconds: p.history_retention_seconds ?? null,
    subscriptionType: owner.subscription_type ?? p.subscription_type ?? null,
    regionId: p.region_id ?? null,
    pgVersion: p.pg_version ?? null,
    updatedAt: p.updated_at ?? null,
  };
}

/**
 * Resolve how to talk to Neon. Prefer explicit API key (CI-friendly).
 */
export function resolveAuth(env = process.env) {
  const apiKey = env.NEON_API_KEY?.trim();
  if (apiKey) return { mode: "api", apiKey };
  return { mode: "neonctl" };
}

export async function loadProjects(auth, projects = CANONICAL_PROJECTS()) {
  const results = [];
  for (const meta of projects) {
    const remote =
      auth.mode === "api"
        ? await fetchProjectViaApi(meta.id, auth.apiKey)
        : fetchProjectViaNeonctl(meta.id);
    results.push({
      ...meta,
      ...remote,
      // Prefer canonical name if API returns empty
      name: remote.name || meta.name,
    });
  }
  return results;
}

export function buildReport(loaded, opts) {
  const rows = loaded.map((p) => {
    const evaluation = evaluateProject(
      {
        role: p.role,
        historyRetentionSeconds: p.historyRetentionSeconds,
        subscriptionType: p.subscriptionType,
      },
      opts,
    );
    return { ...p, evaluation };
  });
  const production = rows.find((r) => r.role === "production");
  const ready = Boolean(production?.evaluation.ready);
  return {
    checkedAt: new Date().toISOString(),
    minHours: opts.minHours,
    ready,
    projects: rows,
  };
}

function printHuman(report) {
  console.log(`\nNeon PITR / instant-restore status  (${report.checkedAt})`);
  console.log(`Production gate: history ≥ ${formatHours(report.minHours)}\n`);
  for (const p of report.projects) {
    const e = p.evaluation;
    const mark = e.ready ? "✓" : p.role === "production" ? "✗" : "○";
    console.log(
      `${mark} [${p.role}] ${p.name} (${p.id})`,
    );
    console.log(
      `    plan=${p.subscriptionType ?? "unknown"}  history=${formatHours(e.hours)}  pg=${p.pgVersion ?? "?"}  region=${p.regionId ?? "?"}`,
    );
    for (const issue of e.issues) {
      console.log(`    → ${issue}`);
    }
  }
  console.log("");
  if (report.ready) {
    console.log("✓ READY — production history retention meets the gate.");
    console.log("  Next: run the nonprod restore drill (npm run neon:restore-drill).");
    console.log("  Runbook: docs/runbooks/neon-pitr-restore.md");
  } else {
    console.log("✗ NOT READY — production cannot recover far enough for event week.");
    console.log("  Mark actions (billing / console):");
    console.log("    1. Neon Console → org Billing → upgrade off Free (Launch for ≤7d, Scale for ≤30d).");
    console.log(`    2. Project ${canonical().production.projectId} → Settings → Instant restore → set history window ≥ 7 days.`);
    console.log("    3. Re-run: npm run neon:pitr-status");
    console.log("  Code/docs already ship the check + nonprod drill + runbook (issue #90).");
    console.log("  Runbook: docs/runbooks/neon-pitr-restore.md");
  }
  console.log("");
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`✗ ${(err).message}`);
    return 1;
  }
  if (opts.help) {
    console.log(`Usage: node scripts/neon-pitr-status.mjs [--min-hours N] [--json]
  --min-hours N   Minimum production history hours (default ${DEFAULT_MIN_PROD_HOURS})
  --json          Machine-readable report on stdout
Auth: NEON_API_KEY or neonctl (neon auth).`);
    return 0;
  }

  let auth, projects;
  try {
    projects = CANONICAL_PROJECTS();
    auth = resolveAuth(env);
    if (auth.mode === "neonctl") {
      // Fail fast with a clear message if neonctl is missing.
      try {
        execFileSync("neonctl", ["--version"], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 10_000,
        });
      } catch {
        console.error(
          "✗ No NEON_API_KEY and neonctl is not available. Set NEON_API_KEY or install/auth neonctl.",
        );
        return 1;
      }
    }
  } catch (err) {
    console.error(`✗ Auth resolution failed: ${(err).message}`);
    return 1;
  }

  let loaded;
  try {
    loaded = await loadProjects(auth, projects);
  } catch (err) {
    console.error(`✗ Failed to load Neon projects: ${(err).message}`);
    return 1;
  }

  const report = buildReport(loaded, opts);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printHuman(report);
  }
  return report.ready ? 0 : 1;
}

const isDirect =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirect) {
  main().then((code) => process.exit(code));
}
