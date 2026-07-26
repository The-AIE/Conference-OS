#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Emit a bounded worker brief for one GitHub issue so agents start with a
 * fixed contract instead of re-exploring the whole backlog.
 *
 * Usage:
 *   node scripts/agent-dispatch-packet.mjs --issue 641
 *   node scripts/agent-dispatch-packet.mjs 641 --json
 *   node scripts/agent-dispatch-packet.mjs --issue 67 --force   # skip preflight fail
 *
 * Prefer running agent-preflight first; this script reuses the same checks
 * and refuses to print a "ready" packet when blockers exist unless --force.
 */

import { writeFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

import { buildDispatchPacket, evaluatePreflight } from "./agent-harness-lib.mjs";
import {
  fetchIssueForPreflight,
  fetchOpenPrsForPreflight,
} from "./agent-preflight.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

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

export function parseDispatchArgs(argv) {
  // Reuse preflight flags, add --force / --out / --skip-preflight
  const base = {
    issue: null,
    allowLater: false,
    allowClaimed: false,
    allowExistingPr: false,
    json: false,
    maxMutatingLanes: 3,
    force: false,
    skipPreflight: false,
    out: null,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--issue" || a === "-i") {
      base.issue = Number(argv[i + 1]);
      i += 1;
    } else if (a === "--allow-later") {
      base.allowLater = true;
    } else if (a === "--allow-claimed") {
      base.allowClaimed = true;
    } else if (a === "--allow-existing-pr") {
      base.allowExistingPr = true;
    } else if (a === "--json") {
      base.json = true;
    } else if (a === "--max-lanes") {
      base.maxMutatingLanes = Number(argv[i + 1]);
      i += 1;
    } else if (a === "--force") {
      base.force = true;
    } else if (a === "--skip-preflight") {
      base.skipPreflight = true;
    } else if (a === "--out") {
      base.out = argv[i + 1];
      i += 1;
    } else if (a === "--help" || a === "-h") {
      base.help = true;
    } else if (/^\d+$/.test(a) && base.issue == null) {
      base.issue = Number(a);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }

  if (!base.help && (!Number.isFinite(base.issue) || base.issue <= 0)) {
    throw new Error(
      "Usage: node scripts/agent-dispatch-packet.mjs --issue <n> [--force] [--json] [--out path]"
    );
  }
  return base;
}

export function buildPacketForIssue(issueNumber, options = {}, deps = {}) {
  const fetchIssue = deps.fetchIssue ?? fetchIssueForPreflight;
  const fetchPrs = deps.fetchOpenPrs ?? fetchOpenPrsForPreflight;
  const claims = deps.claims ?? readActiveWorkRows();

  const issue = fetchIssue(issueNumber);
  let openPrs = [];
  try {
    openPrs = fetchPrs();
  } catch {
    openPrs = [];
  }

  const preflight = options.skipPreflight
    ? {
        ok: true,
        blockers: [],
        warnings: ["Preflight skipped (--skip-preflight)."],
        meta: {
          number: issue.number,
          title: issue.title,
          milestoneKey: null,
          milestoneTitle: issue.milestone?.title ?? null,
          size: null,
          tierC: false,
          labels: (issue.labels ?? []).map((l) => l.name),
          relatedPrNumbers: [],
        },
      }
    : evaluatePreflight(issue, {
        allowLater: options.allowLater,
        allowClaimed: options.allowClaimed,
        allowExistingPr: options.allowExistingPr,
        claims,
        openPrs,
        maxMutatingLanes: options.maxMutatingLanes ?? 3,
      });

  // Always recompute meta fields via evaluate when skipped partially
  const full = options.skipPreflight
    ? evaluatePreflight(issue, {
        allowLater: true,
        allowClaimed: true,
        allowExistingPr: true,
        claims,
        openPrs,
        maxMutatingLanes: 99,
      })
    : preflight;

  const packetMeta = options.skipPreflight
    ? { ...full, warnings: preflight.warnings, blockers: [], ok: true }
    : full;

  const markdown = buildDispatchPacket(issue, packetMeta, {
    maxBodyChars: options.maxBodyChars ?? 2500,
  });

  return { issue, preflight: packetMeta, markdown, ready: packetMeta.ok || options.force };
}

function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseDispatchArgs(argv);
  } catch (err) {
    console.error(err.message ?? err);
    process.exit(2);
  }

  if (args.help) {
    console.log(`Usage: node scripts/agent-dispatch-packet.mjs --issue <n> [options]

Emit a bounded worker brief (one issue → one PR contract).

Options:
  --issue, -i <n>       Issue number (required)
  --force               Emit packet even when preflight fails (marks blockers)
  --skip-preflight      Do not run readiness checks (not recommended)
  --allow-later         Allow M3 / later issues
  --allow-claimed       Allow agent-claimed / mini-pool
  --allow-existing-pr   Allow when an open PR already exists
  --out <path>          Write markdown to a file
  --json                { ready, preflight, markdown }
  --help

Exit: 0 if ready (or --force), 1 if preflight blocked, 2 on usage error
`);
    process.exit(0);
  }

  let result;
  try {
    result = buildPacketForIssue(args.issue, args);
  } catch (err) {
    console.error(`Failed to build packet for #${args.issue}: ${err.message ?? err}`);
    process.exit(1);
  }

  if (!result.ready && !args.force) {
    console.error(`Preflight blocked #${args.issue}. Re-run with --force to inspect, or clear blockers:`);
    for (const b of result.preflight.blockers) console.error(`  - ${b}`);
    process.exit(1);
  }

  if (args.json) {
    const payload = {
      ready: result.ready,
      preflight: result.preflight,
      markdown: result.markdown,
    };
    process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
  } else {
    if (args.out) {
      writeFileSync(args.out, result.markdown);
      console.error(`Wrote ${args.out}`);
    }
    process.stdout.write(result.markdown);
    if (!result.markdown.endsWith("\n")) process.stdout.write("\n");
  }

  process.exit(result.ready ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
