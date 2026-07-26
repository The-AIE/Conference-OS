#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Deterministic gate before any model tokens are spent on an issue.
 *
 * Usage:
 *   node scripts/agent-preflight.mjs --issue 641
 *   node scripts/agent-preflight.mjs --issue 67 --allow-later
 *   node scripts/agent-preflight.mjs --issue 512 --json
 *
 * Exit 0 = safe to dispatch. Exit 1 = blockers (or usage error).
 * Warnings print to stderr but do not fail the gate.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

import { evaluatePreflight } from "./agent-harness-lib.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function gh(args) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    cwd: repoRoot,
    maxBuffer: 16 * 1024 * 1024,
  });
}

function ghJson(args) {
  return JSON.parse(gh(args));
}

export function parsePreflightArgs(argv) {
  const args = {
    issue: null,
    allowLater: false,
    allowClaimed: false,
    allowExistingPr: false,
    json: false,
    maxMutatingLanes: 3,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--issue" || a === "-i") {
      args.issue = Number(argv[i + 1]);
      i += 1;
    } else if (a === "--allow-later") {
      args.allowLater = true;
    } else if (a === "--allow-claimed") {
      args.allowClaimed = true;
    } else if (a === "--allow-existing-pr") {
      args.allowExistingPr = true;
    } else if (a === "--json") {
      args.json = true;
    } else if (a === "--max-lanes") {
      args.maxMutatingLanes = Number(argv[i + 1]);
      i += 1;
    } else if (a === "--help" || a === "-h") {
      args.help = true;
    } else if (/^\d+$/.test(a) && args.issue == null) {
      args.issue = Number(a);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }

  if (!args.help && (!Number.isFinite(args.issue) || args.issue <= 0)) {
    throw new Error("Usage: node scripts/agent-preflight.mjs --issue <n> [--allow-later] [--allow-claimed] [--allow-existing-pr] [--json]");
  }
  if (
    args.maxMutatingLanes != null &&
    (!Number.isFinite(args.maxMutatingLanes) || args.maxMutatingLanes < 1)
  ) {
    throw new Error("--max-lanes must be a positive number");
  }

  return args;
}

function readActiveWorkRows() {
  try {
    const content = readFileSync(resolve(repoRoot, "docs/active-work.md"), "utf8");
    return content
      .split("\n")
      .filter((line) => line.trim().startsWith("|"))
      .filter((line) => !line.includes("Claimed at") && !/^\|[\s-]+\|/.test(line));
  } catch {
    return [];
  }
}

export function fetchIssueForPreflight(number, ghJsonFn = ghJson) {
  return ghJsonFn([
    "issue",
    "view",
    String(number),
    "--json",
    "number,title,state,body,labels,milestone,url",
  ]);
}

export function fetchOpenPrsForPreflight(ghJsonFn = ghJson) {
  return ghJsonFn([
    "pr",
    "list",
    "--state",
    "open",
    "--limit",
    "100",
    "--json",
    "number,title,body,headRefName",
  ]);
}

export function runPreflight(args, deps = {}) {
  const fetchIssue = deps.fetchIssue ?? fetchIssueForPreflight;
  const fetchPrs = deps.fetchOpenPrs ?? fetchOpenPrsForPreflight;
  const claims = deps.claims ?? readActiveWorkRows();

  let issue;
  try {
    issue = fetchIssue(args.issue);
  } catch (err) {
    return {
      ok: false,
      blockers: [`Failed to load issue #${args.issue}: ${err.message ?? err}`],
      warnings: [],
      meta: {},
    };
  }

  let openPrs = [];
  try {
    openPrs = fetchPrs();
  } catch {
    // Network blip: warn, don't block on PR enumeration failure
    return evaluatePreflight(issue, {
      allowLater: args.allowLater,
      allowClaimed: args.allowClaimed,
      allowExistingPr: true,
      claims,
      openPrs: [],
      maxMutatingLanes: args.maxMutatingLanes,
    });
  }

  return evaluatePreflight(issue, {
    allowLater: args.allowLater,
    allowClaimed: args.allowClaimed,
    allowExistingPr: args.allowExistingPr,
    claims,
    openPrs,
    maxMutatingLanes: args.maxMutatingLanes,
  });
}

function printHuman(result) {
  const { ok, blockers, warnings, meta } = result;
  const head = ok ? "PASS" : "FAIL";
  console.log(`${head} preflight #${meta.number ?? "?"}${meta.title ? ` — ${meta.title}` : ""}`);
  if (meta.milestoneKey) {
    console.log(`  milestone: ${meta.milestoneKey}${meta.milestoneTitle ? ` (${meta.milestoneTitle})` : ""}`);
  }
  if (meta.size) console.log(`  size: ${meta.size}  tierC: ${meta.tierC ? "yes" : "no"}`);
  for (const b of blockers) console.log(`  blocker: ${b}`);
  for (const w of warnings) console.error(`  warning: ${w}`);
  if (ok) {
    console.log("  next: node scripts/agent-dispatch-packet.mjs --issue " + (meta.number ?? ""));
  }
}

function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parsePreflightArgs(argv);
  } catch (err) {
    console.error(err.message ?? err);
    process.exit(2);
  }

  if (args.help) {
    console.log(`Usage: node scripts/agent-preflight.mjs --issue <n> [options]

Deterministic gate before spending model tokens on an issue.

Options:
  --issue, -i <n>       Issue number (required)
  --allow-later         Allow M3 / later-labeled issues
  --allow-claimed       Allow agent-claimed or mini-pool issues
  --allow-existing-pr   Allow when an open PR already references the issue
  --max-lanes <n>       Soft warning threshold for active-work rows (default 3)
  --json                Machine-readable result
  --help                This help

Exit codes: 0 = ok to dispatch, 1 = blockers, 2 = usage error
`);
    process.exit(0);
  }

  const result = runPreflight(args);

  if (args.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } else {
    printHuman(result);
  }

  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
