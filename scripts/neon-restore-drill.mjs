#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Non-destructive Neon PITR restore drill (#90 / backlog I-5).
 *
 * Proves we can create a branch from a point-in-time parent, wait until it is
 * ready, optionally SELECT 1, then delete the drill branch.
 *
 * DEFAULT TARGET: conference-os-nonprod only (private canonical preview project).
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

import { loadInstallMap } from "./lib/operator-identifiers.mjs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const canonical = () => loadInstallMap().installs["conference-os-vercel"].neon;
export const NONPROD_PROJECT_ID = () => canonical().preview.projectId;
export const PROD_PROJECT_ID = () => canonical().production.projectId;
export const DEFAULT_PARENT = "main";

export function parseArgs(argv) {
  const out = {
    get projectId() { return NONPROD_PROJECT_ID(); },
    set projectId(value) { Object.defineProperty(this, "projectId", { value, writable: true, enumerable: true }); },
    parent: DEFAULT_PARENT,
    minutesAgo: 5,
    keep: false,
    allowProdBranch: false,
    skipConnect: false,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--keep") out.keep = true;
    else if (a === "--allow-prod-branch") out.allowProdBranch = true;
    else if (a === "--skip-connect") out.skipConnect = true;
    else if (a === "--dry-run") out.dryRun = true;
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

/** Redact connection-string-shaped material before logging child-process stderr. */
export function safeErrorText(value, max = 500) {
  if (value == null) return "";
  let text = String(value);
  // postgresql://user:password@host/... and similar
  text = text.replace(
    /(?:postgres(?:ql)?|neon):\/\/[^\s"'\\]+/gi,
    "[redacted-connection-string]",
  );
  // password=… / pwd=… query fragments that may appear without a full URI
  text = text.replace(
    /((?:password|pwd|pass|secret|api[_-]?key))=[^\s&"']+/gi,
    "$1=[redacted]",
  );
  return text.slice(0, max);
}

/**
 * Hard safety gate: production is refused unless explicitly allowed, and we
 * never accept a "restore main in place" mode from this script.
 */
export function assertSafeTarget(opts) {
  if (!opts.projectId) throw new Error("project id is required");
  if (opts.projectId === PROD_PROJECT_ID() && !opts.allowProdBranch) {
    throw new Error(
      `refusing project ${PROD_PROJECT_ID()} (production). Pass --allow-prod-branch to create a disposable child branch only — this script never restores production main.`,
    );
  }
  if (opts.projectId !== NONPROD_PROJECT_ID() && opts.projectId !== PROD_PROJECT_ID()) {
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

export function resolveParentBranch({ projectId, parent }, execFn = execFileSync) {
  let raw;
  try {
    raw = neonctl(
      ["branches", "get", parent, "--project-id", projectId, "--output", "json"],
      execFn,
    );
  } catch {
    throw new Error("Neon parent branch lookup failed");
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error("Neon returned invalid JSON for parent branch lookup");
  }
  const branch =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data.branch ?? data)
      : null;
  if (!branch || typeof branch !== "object" || Array.isArray(branch)) {
    throw new Error("Neon returned no branch id for parent lookup");
  }
  const id = branch.id ?? branch.branch_id;
  if (typeof id !== "string" || id.trim() === "") {
    throw new Error("Neon returned no branch id for parent lookup");
  }
  const returnedProjectId = branch.project_id ?? data.project_id;
  if (returnedProjectId != null && returnedProjectId !== projectId) {
    throw new Error("Neon parent lookup returned a branch from a different project");
  }
  if (parent !== id && branch.name !== parent) {
    throw new Error("Neon parent lookup returned a different branch name");
  }
  return { id, name: branch.name ?? parent, raw: branch };
}

export function createPitrBranch(
  { projectId, name, parentId, timestampIso },
  execFn = execFileSync,
) {
  const raw = neonctl(
    [
      "branches",
      "create",
      "--project-id",
      projectId,
      "--name",
      name,
      "--parent",
      parentId,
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

export function restorePitrBranch(
  { projectId, nameOrId, parentId, timestampIso },
  execFn = execFileSync,
) {
  const raw = neonctl(
    [
      "branches",
      "restore",
      nameOrId,
      parentSpec(parentId, timestampIso),
      "--project-id",
      projectId,
      "--output",
      "json",
    ],
    execFn,
  );
  const data = JSON.parse(raw);
  return data.branch ?? data;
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
    dryRun: Boolean(opts.dryRun),
    steps: [],
  };

  const plannedParent = parentSpec(opts.parent, timestampIso);
  receipt.steps.push({ step: "plan", parent: plannedParent, branchName: name });

  // --dry-run: assert safety + print plan only. No neonctl mutations.
  if (opts.dryRun) {
    receipt.steps.push({ step: "dry-run", note: "no branch create/delete performed" });
    receipt.finishedAt = new Date().toISOString();
    receipt.ok = true;
    return receipt;
  }

  receipt.steps.push({ step: "create", parent: plannedParent });
  const resolvedParent = resolveParentBranch(
    { projectId: opts.projectId, parent: opts.parent },
    execFn,
  );
  receipt.steps.push({
    step: "resolved-parent",
    id: resolvedParent.id,
    name: resolvedParent.name,
  });
  const created = createPitrBranch(
    {
      projectId: opts.projectId,
      name,
      parentId: resolvedParent.id,
      timestampIso,
    },
    execFn,
  );
  receipt.branchId = created.id;
  receipt.steps.push({ step: "created", id: created.id, name: created.name });

  const branchRef = created.id ?? created.name ?? name;
  let failure = null;
  let restoreSucceeded = false;

  try {
    restorePitrBranch(
      {
        projectId: opts.projectId,
        nameOrId: branchRef,
        parentId: resolvedParent.id,
        timestampIso,
      },
      execFn,
    );
    restoreSucceeded = true;
    receipt.steps.push({
      step: "restored",
      parentId: resolvedParent.id,
      restorePoint: timestampIso,
    });

    const ready = waitBranchReady(
      { projectId: opts.projectId, nameOrId: branchRef },
      execFn,
      sleepFn,
    );
    receipt.steps.push({
      step: "ready",
      state: ready.current_state ?? ready.state,
      logicalSize: ready.logical_size,
    });

    if (!opts.skipConnect) {
      const cs = connectionString(
        { projectId: opts.projectId, branch: branchRef },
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
    }
  } catch (err) {
    failure = err;
    receipt.steps.push({
      step: "error",
      error: safeErrorText((err).message ?? err, 300),
    });
  }

  // --keep applies only after the timestamp restore succeeds. A failed restore
  // leaves the newly created child at parent head, so it must always be deleted.
  const shouldDelete = !opts.keep || !restoreSucceeded;
  if (shouldDelete) {
    try {
      deleteBranch(
        { projectId: opts.projectId, nameOrId: branchRef },
        execFn,
      );
      receipt.steps.push({
        step: failure ? "deleted-after-error" : "deleted",
      });
    } catch (delErr) {
      receipt.steps.push({
        step: "delete-failed",
        error: safeErrorText((delErr).message ?? delErr, 200),
      });
      if (!failure) failure = delErr;
    }
  } else {
    receipt.steps.push({ step: "kept", branch: branchRef });
  }

  receipt.finishedAt = new Date().toISOString();
  if (failure) {
    throw failure;
  }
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
  --project-id ID     default: configured canonical preview project (nonprod)
  --parent NAME       default: main
  --minutes-ago N     restore point N minutes in the past (default 5)
  --keep              do not delete the drill branch
  --skip-connect      skip connection-string + SELECT 1
  --dry-run           plan only (assert safety gates; no neonctl mutations)
  --allow-prod-branch allow creating a disposable child on production (never restores main)

Default is a full non-destructive drill on conference-os-nonprod
(create disposable child → wait ready → optional SELECT 1 → delete).
Use --dry-run to verify args/safety without touching Neon.
Runbook: docs/runbooks/neon-pitr-restore.md`);
    return 0;
  }

  try {
    assertSafeTarget(opts);
  } catch (err) {
    console.error(`✗ ${(err).message}`);
    return 1;
  }

  if (!opts.dryRun) {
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
  }

  console.log(`\nNeon restore drill (non-destructive${opts.dryRun ? ", DRY-RUN" : ""})`);
  console.log(`  project: ${opts.projectId}`);
  console.log(`  parent:  ${opts.parent}`);
  console.log(`  point:   ${opts.minutesAgo} minutes ago`);
  console.log(`  cleanup: ${opts.dryRun ? "n/a (dry-run)" : opts.keep ? "KEEP branch" : "delete branch after"}\n`);

  try {
    const receipt = await runDrill(opts);
    console.log(JSON.stringify(receipt, null, 2));
    if (opts.dryRun) {
      console.log("\n✓ Dry-run OK — safety gates passed; no Neon mutation performed.");
      console.log("  Re-run without --dry-run to execute the nonprod drill.\n");
    } else {
      console.log("\n✓ Drill succeeded — PITR branch create/ready/cleanup path works.");
      console.log("  Record this receipt before the event. Full emergency path: docs/runbooks/neon-pitr-restore.md\n");
    }
    return 0;
  } catch (err) {
    console.error(`\n✗ Drill failed: ${safeErrorText((err).message ?? err)}`);
    if ((err).stderr) console.error(safeErrorText((err).stderr));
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
