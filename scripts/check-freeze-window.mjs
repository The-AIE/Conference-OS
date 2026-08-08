#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Freeze-window signal check (#1090 / #462).
 *
 * The staged-promotion pipeline already chose the freeze signal (docs-first,
 * process-first — "not yet a hard CI lock"):
 *
 *   Primary:  GitHub issue label `freeze:live-event` on any open issue
 *   Secondary: human ops note on the standing ops / event issue (not automated)
 *
 * This script only checks the primary, machine-readable signal:
 *
 *   gh issue list -R <repo> --label freeze:live-event --state open
 *
 * Exit codes (promote scripts should honor these):
 *   0 — freeze clear (no open issues with the label)
 *   2 — freeze ACTIVE (one or more open labeled issues)
 *   1 — could not determine (gh missing, auth failure, bad args)
 *
 * Override for authorized HOTFIX-now (does not clear the signal; only the
 * exit code for automation that already recorded human authorization):
 *   --override --authorizer <who>
 *
 * Usage:
 *   node scripts/check-freeze-window.mjs
 *   node scripts/check-freeze-window.mjs --json
 *   node scripts/check-freeze-window.mjs --repo mrhinkle/conference-os
 *
 * Design: docs/release-architecture/staged-promotion-pipeline.md §Freeze-window signal
 * Sibling: docs/release-architecture/migration-safety-checklist.md
 * Parent: #462, ADR-001 (#1037), scaffolding #1090
 */

import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import path from "node:path";

/** Canonical freeze label from staged-promotion-pipeline.md. */
export const FREEZE_LABEL = "freeze:live-event";

export const DEFAULT_REPO = "mrhinkle/conference-os";

/**
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const out = {
    repo: DEFAULT_REPO,
    label: FREEZE_LABEL,
    json: false,
    help: false,
    override: false,
    authorizer: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--json") out.json = true;
    else if (a === "--override") out.override = true;
    else if (a === "--repo") {
      out.repo = need(argv, ++i, a);
    } else if (a === "--label") {
      out.label = need(argv, ++i, a);
    } else if (a === "--authorizer") {
      out.authorizer = need(argv, ++i, a);
    } else if (a.startsWith("--repo=")) out.repo = a.slice("--repo=".length);
    else if (a.startsWith("--label=")) out.label = a.slice("--label=".length);
    else if (a.startsWith("--authorizer="))
      out.authorizer = a.slice("--authorizer=".length);
    else if (a.startsWith("-")) throw new Error(`Unknown flag: ${a}`);
    else throw new Error(`Unexpected argument: ${a}`);
  }
  if (out.override && !out.authorizer) {
    throw new Error("--override requires --authorizer <who>");
  }
  return out;
}

function need(argv, i, flag) {
  if (i >= argv.length || String(argv[i]).startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return argv[i];
}

/**
 * @param {{ number: number, title: string, url?: string }[]} issues
 * @param {{ override?: boolean, authorizer?: string | null, label: string }} opts
 */
export function evaluateFreezeState(issues, opts) {
  const active = Array.isArray(issues) && issues.length > 0;
  if (!active) {
    return {
      state: "clear",
      freezeActive: false,
      overridden: false,
      label: opts.label,
      issues: [],
      go: true,
      message: `Freeze clear — no open issues with label \`${opts.label}\`.`,
    };
  }

  if (opts.override && opts.authorizer) {
    return {
      state: "overridden",
      freezeActive: true,
      overridden: true,
      authorizer: opts.authorizer,
      label: opts.label,
      issues,
      go: true,
      message:
        `Freeze ACTIVE (${issues.length} open issue(s) labeled \`${opts.label}\`) ` +
        `but overridden for HOTFIX-now by ${opts.authorizer}.`,
    };
  }

  return {
    state: "active",
    freezeActive: true,
    overridden: false,
    label: opts.label,
    issues,
    go: false,
    message:
      `Freeze ACTIVE — ${issues.length} open issue(s) labeled \`${opts.label}\`. ` +
      `Do not promote non-hotfix work. Re-check: gh issue list -R ${DEFAULT_REPO} --label ${opts.label} --state open`,
  };
}

/**
 * @param {{ repo: string, label: string, execFn?: typeof execFileSync }} opts
 * @returns {{ number: number, title: string, url: string }[]}
 */
/** Strip ANSI color codes (gh still colors JSON when FORCE_COLOR is set). */
export function stripAnsi(text) {
  return String(text).replace(/\u001b\[[0-9;]*m/g, "");
}

/**
 * Parse JSON from a CLI that may emit warnings or color codes around the payload.
 * @param {string} raw
 */
export function parseCliJson(raw) {
  const cleaned = stripAnsi(raw).trim();
  const start = cleaned.search(/[\[{]/);
  if (start < 0) {
    throw new Error(`no JSON payload in CLI output: ${cleaned.slice(0, 120)}`);
  }
  return JSON.parse(cleaned.slice(start));
}

export function listFreezeIssues(opts) {
  const execFn = opts.execFn ?? execFileSync;
  // Disable color even when the parent shell exports FORCE_COLOR (common in agent hosts).
  const env = {
    ...process.env,
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    CLICOLOR: "0",
    CLICOLOR_FORCE: "0",
  };
  const raw = execFn(
    "gh",
    [
      "issue",
      "list",
      "-R",
      opts.repo,
      "--label",
      opts.label,
      "--state",
      "open",
      "--json",
      "number,title,url",
      "--limit",
      "50",
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
      env,
    },
  );
  const parsed = parseCliJson(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("gh issue list returned non-array JSON");
  }
  return parsed.map((i) => ({
    number: i.number,
    title: i.title,
    url: i.url ?? `https://github.com/${opts.repo}/issues/${i.number}`,
  }));
}

function have(bin) {
  return spawnSync("which", [bin], { stdio: "ignore" }).status === 0;
}

function printHelp() {
  console.log(`Usage: node scripts/check-freeze-window.mjs [options]

Check the #462 freeze-window signal (label \`${FREEZE_LABEL}\` on open issues).

Options:
  --repo owner/name   GitHub repo (default: ${DEFAULT_REPO})
  --label NAME        Override label (default: ${FREEZE_LABEL})
  --json              Machine-readable report
  --override          HOTFIX-now path: exit 0 even when freeze is active
  --authorizer WHO    Required with --override (who authorized the hotfix)

Exit codes:
  0  freeze clear (or overridden with authorizer)
  2  freeze active
  1  error / indeterminate

See docs/release-architecture/staged-promotion-pipeline.md`);
}

/**
 * @returns {Promise<number>}
 */
export async function main(argv = process.argv.slice(2), deps = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`✗ ${err.message}`);
    return 1;
  }
  if (opts.help) {
    printHelp();
    return 0;
  }
  if (!have("gh") && !deps.listIssues) {
    console.error("✗ gh CLI not found. Install GitHub CLI and authenticate.");
    return 1;
  }

  let issues;
  try {
    issues = deps.listIssues
      ? deps.listIssues(opts)
      : listFreezeIssues({ repo: opts.repo, label: opts.label });
  } catch (err) {
    console.error(`✗ Failed to query freeze issues: ${err.message}`);
    return 1;
  }

  const report = evaluateFreezeState(issues, opts);
  report.checkedAt = new Date().toISOString();
  report.repo = opts.repo;

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const mark =
      report.state === "clear" ? "✓" : report.state === "overridden" ? "⚠" : "✗";
    console.log(`${mark} ${report.message}`);
    for (const issue of report.issues) {
      console.log(`    #${issue.number} ${issue.title}`);
      console.log(`       ${issue.url}`);
    }
    if (report.state === "active") {
      console.log(
        "  Start freeze: add label + announce. End freeze: remove label + announce. No silent expiry.",
      );
    }
  }

  if (report.go) return 0;
  return 2;
}

const isMain =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  main().then((code) => process.exit(code ?? 0));
}
