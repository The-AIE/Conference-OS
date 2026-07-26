#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Non-destructive Neon PITR restore drill (#90 / backlog I-5).
 *
 * Proves we can create a branch from a point-in-time parent, wait until it is
 * ready, optionally SELECT 1, then delete the drill branch.
 *
 * DEFAULT TARGET: conference-os-nonprod only (late-bird-18331789).
 * Refuses production project ids unless --allow-prod-branch is passed, and even
 * then only creates a *child* branch — it never runs `branches restore` against
 * main (that is a human emergency path; see the runbook).
 *
 * Auth: neonctl (preferred for branch ops) or NEON_API_KEY for REST.
 *
 * Usage:
 *   npm run neon:restore-drill
 *   node scripts/neon-restore-drill.mjs --keep   # leave drill branch for inspection
 *   node scripts/neon-restore-drill.mjs --minutes-ago 15
 *
 * Exit 0 on success, 1 on failure.
 */

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const NONPROD_PROJECT_ID = "late-bird-18331789";
export const PROD_PROJECT_ID = "quiet-dust-32833531";
export const DEFAULT_PARENT = "main";

export function parseArgs(argv) {
  const out = {
    projectId: NONPROD_PROJECT_ID,
    parent: DEFAULT_PARENT,
    minutesAgo: 5,
    keep: false,
    allowProdBranch: false,
    skipConnect: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--keep") out.keep = true;
    else if (a === "--allow-prod-branch") out.allowProdBranch = true;
    else if (a === "--skip-connect") out.skipConnect = true;
    else if (a === "--project-id") out.projectId = String(argv[++i] ?? "");
    else if (a.startsWith("--project-id=")) out.projectId = a.slice("--project-id=".length);
    else if (a === "--parent") out.parent = String(argv[++i] ?? "");
    else if (a.startsWith("--parent=")) out.parent = a.slice("--parent=".length);
    else if (a === "--minutes-ago") {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n < 1) throw new Error("--minutes-ago must be ≥ 1");
      out.minutesAgo = n;
    } else if (a.startsWith("--minutes-ago=")) {
      const n = Number(a.slice("--minutes-ago=".length));
      if (!Number.isFinite(n) || n < 1) throw new Error("--minutes-ago must be ≥ 1");
      out.minutesAgo = n;
    }
  }
  return out;
}

/**
 * Hard safety gate: production is refused unless explicitly allowed, and we
 * never accept a "restore main in place" mode from this script.
 */
export function assertSafeTarget(opts) {
  if (!opts.projectId) throw new Error("project id is required");
  if (opts.projectId === PROD_PROJECT_ID && !opts.allowProdBranch) {
    throw new Error(
      `refusing project ${PROD_PROJECT_ID} (production). Pass --allow-prod-branch to create a disposable child branch only — this script never restores production main.`,
    );
  }
  if (opts.projectId !== NONPROD_PROJECT_ID && opts.projectId !== PROD_PROJECT_ID) {
    // Allow unknown project ids only when explicitly set — operator responsibility.
    // Still never run in-place restore.
  }
}

export function buildTimestamp(minutesAgo, now = new Date()) {
  const ms = now.getTime() - minutesAgo * 60_000;
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function buildDrillBranchName(now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return `pitr-drill-${stamp}`;
}

export function parentSpec(parent, timestampIso) {
  return `${parent}@${timestampIso}`;
}

function neonctl(args, execFn = execFileSync) {
  return execFn("neonctl", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
    env: process.env,
  });
}

export function createPitrBranch(
  { projectId, name, parent, timestampIso },
  execFn = execFileSync,
) {
  const parentArg = parentSpec(parent, timestampIso);
  const raw = neonctl(
    [
      "branches",
      "create",
      "--project-id",
      projectId,
      "--name",
      name,
      "--parent",
      parentArg,
      "--output",
      "json",
    ],
    execFn,
  );
  // neonctl may print a JSON object or array; normalize.
  const data = JSON.parse(raw);
  const branch = data.branch ?? data[0]?.branch ?? data;
  return {
    id: branch.id ?? branch.branch_id,
    name: branch.name ?? name,
    parentTimestamp: branch.parent_timestamp ?? timestampIso,
    raw: branch,
  };
}

export function waitBranchReady(
  { projectId, nameOrId, attempts = 30, delayMs = 2000 },
  execFn = execFileSync,
  sleepFn = (ms) => {
    // Busy-wait avoided; Atomics.wait works in main thread on Node.
    const sab = new SharedArrayBuffer(4);
    const ia = new Int32Array(sab);
    Atomics.wait(ia, 0, 0, ms);
  },
) {
  let last = null;
  for (let i = 0; i < attempts; i++) {
    const raw = neonctl(
      ["branches", "get", nameOrId, "--project-id", projectId, "--output", "json"],
      execFn,
    );
    last = JSON.parse(raw);
    const branch = last.branch ?? last;
    const state = branch.current_state ?? branch.state;
    if (state === "ready") {
      return branch;
    }
    sleepFn(delayMs);
  }
  throw new Error(
    `branch ${nameOrId} not ready after ${attempts} attempts; last=${JSON.stringify(last)?.slice(0, 300)}`,
  );
}

export function connectionString(
  { projectId, branch },
  execFn = execFileSync,
) {
  return neonctl(
    [
      "connection-string",
      branch,
      "--project-id",
      projectId,
      "--database-name",
      "neondb",
      "--pooled",
    ],
    execFn,
  ).trim();
}

export function deleteBranch(
  { projectId, nameOrId },
  execFn = execFileSync,
) {
  neonctl(
    ["branches", "delete", nameOrId, "--project-id", projectId, "--output", "json"],
    execFn,
  );
}

/**
 * Optional SELECT 1 using pg-less approach: spawn `psql` if available, else skip.
 * We deliberately do not add a new dependency.
 */
export function probeConnection(connStr, execFn = execFileSync) {
  try {
    execFn(
      "psql",
      [connStr, "-v", "ON_ERROR_STOP=1", "-c", "SELECT 1 AS pitr_drill;"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 30_000,
        env: process.env,
      },
    );
    return { ok: true, method: "psql" };
  } catch (err) {
    if ((err).code === "ENOENT") {
      return { ok: true, method: "skipped-no-psql", note: "psql not installed; branch ready is sufficient" };
    }
    // Connection failures are real failures.
    throw new Error(`SELECT 1 failed: ${(err).stderr || (err).message}`);
  }
}

export async function runDrill(opts, deps = {}) {
  const execFn = deps.execFn ?? execFileSync;
  const sleepFn = deps.sleepFn;
  assertSafeTarget(opts);

  const now = deps.now ?? new Date();
  const timestampIso = buildTimestamp(opts.minutesAgo, now);
  const name = buildDrillBranchName(now);

  const receipt = {
    startedAt: now.toISOString(),
    projectId: opts.projectId,
    parent: opts.parent,
    restorePoint: timestampIso,
    branchName: name,
    steps: [],
  };

  receipt.steps.push({ step: "create", parent: parentSpec(opts.parent, timestampIso) });
  const created = createPitrBranch(
    {
      projectId: opts.projectId,
      name,
      parent: opts.parent,
      timestampIso,
    },
    execFn,
  );
  receipt.branchId = created.id;
  receipt.steps.push({ step: "created", id: created.id, name: created.name });

  const ready = waitBranchReady(
    { projectId: opts.projectId, nameOrId: created.name ?? name },
    execFn,
    sleepFn,
  );
  receipt.steps.push({
    step: "ready",
    state: ready.current_state ?? ready.state,
    logicalSize: ready.logical_size,
  });

  if (!opts.skipConnect) {
    try {
      const cs = connectionString(
        { projectId: opts.projectId, branch: created.name ?? name },
        execFn,
      );
      // Never log full connection string (contains password).
      const host = (() => {
        try {
          const u = new URL(cs.replace(/^postgresql:/, "http:"));
          return u.hostname;
        } catch {
          return "(host-parse-failed)";
        }
      })();
      const probe = probeConnection(cs, execFn);
      receipt.steps.push({ step: "connect", host, ...probe });
    } catch (err) {
      receipt.steps.push({ step: "connect", error: (err).message });
      // Connection probe failure is non-fatal if branch reached ready — still
      // clean up, then rethrow after delete attempt.
      if (!opts.keep) {
        try {
          deleteBranch(
            { projectId: opts.projectId, nameOrId: created.name ?? name },
            execFn,
          );
          receipt.steps.push({ step: "deleted-after-connect-error" });
        } catch {
          /* ignore */
        }
      }
      throw err;
    }
  }

  if (!opts.keep) {
    deleteBranch(
      { projectId: opts.projectId, nameOrId: created.name ?? name },
      execFn,
    );
    receipt.steps.push({ step: "deleted" });
  } else {
    receipt.steps.push({ step: "kept", branch: created.name ?? name });
  }

  receipt.finishedAt = new Date().toISOString();
  receipt.ok = true;
  return receipt;
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`✗ ${(err).message}`);
    return 1;
  }
  if (opts.help) {
    console.log(`Usage: node scripts/neon-restore-drill.mjs [options]
  --project-id ID     default: ${NONPROD_PROJECT_ID} (nonprod)
  --parent NAME       default: main
  --minutes-ago N     restore point N minutes in the past (default 5)
  --keep              do not delete the drill branch
  --skip-connect      skip connection-string + SELECT 1
  --allow-prod-branch allow creating a disposable child on production (never restores main)

Default is a full non-destructive drill on conference-os-nonprod.
Runbook: docs/runbooks/neon-pitr-restore.md`);
    return 0;
  }

  try {
    assertSafeTarget(opts);
  } catch (err) {
    console.error(`✗ ${(err).message}`);
    return 1;
  }

  try {
    execFileSync("neonctl", ["--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10_000,
    });
  } catch {
    console.error("✗ neonctl is required for the restore drill (branch create/delete). Install and run neon auth.");
    return 1;
  }

  console.log(`\nNeon restore drill (non-destructive)`);
  console.log(`  project: ${opts.projectId}`);
  console.log(`  parent:  ${opts.parent}`);
  console.log(`  point:   ${opts.minutesAgo} minutes ago`);
  console.log(`  cleanup: ${opts.keep ? "KEEP branch" : "delete branch after"}\n`);

  try {
    const receipt = await runDrill(opts);
    console.log(JSON.stringify(receipt, null, 2));
    console.log("\n✓ Drill succeeded — PITR branch create/ready/cleanup path works.");
    console.log("  Record this receipt before the event. Full emergency path: docs/runbooks/neon-pitr-restore.md\n");
    return 0;
  } catch (err) {
    console.error(`\n✗ Drill failed: ${(err).message}`);
    if ((err).stderr) console.error(String((err).stderr).slice(0, 500));
    console.error("  See docs/runbooks/neon-pitr-restore.md\n");
    return 1;
  }
}

const isDirect =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirect) {
  main().then((code) => process.exit(code));
}
