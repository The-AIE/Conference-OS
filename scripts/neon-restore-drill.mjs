#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Non-destructive Neon PITR restore drill (#90 / backlog I-5).
 *
 * Creates a disposable child at the selected parent head, waits for create and
 * compute operations, restores only that child to the requested parent timestamp,
 * waits for restored state and operations, optionally SELECT 1, then deletes it.
 *
 * DEFAULT TARGET: conference-os-nonprod only (private canonical preview project).
 * Refuses production project ids unless --allow-prod-branch is passed, and even
 * then only creates and restores a proven disposable *child* — never the selected
 * parent or main (in-place recovery is a human emergency path; see the runbook).
 *
 * Auth: neonctl 2.22.0 with CLI auth or NEON_API_KEY.
 *
 * Usage:
 *   npm run neon:restore-drill
 *   node scripts/neon-restore-drill.mjs --keep   # retain only after successful verification; delete on failure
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
  text = text.replace(/https?:\/\/[^\s"'\\]+/gi, "[redacted-url]");
  text = text.replace(/(authorization\s*:\s*(?:bearer|basic)\s+)\S+/gi, "$1[redacted]");
  text = text.replace(/((?:token|credential))=[^\s&"']+/gi, "$1=[redacted]");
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

// neonctl 2.22.0 utils/formats.js: seconds, optional milliseconds, explicit zone.
// Preserve the literal accepted value; never rebuild an incident restore point.
export const RESTORE_POINT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:[+-]\d{2}:\d{2}|Z)$/;
function isTimestamp(value) {
  if (typeof value !== "string" || !RESTORE_POINT_RE.test(value) ||
      !Number.isFinite(Date.parse(value))) return false;
  // Check the written calendar date independently of the offset's UTC day shift.
  const date = value.slice(0, 10);
  return new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
}
export function validateRestorePoint(value, now = new Date()) {
  if (!isTimestamp(value)) {
    throw new Error("Restore point must be a neonctl timestamp with seconds and an explicit timezone");
  }
  if (Date.parse(value) > now.getTime() - 60_000) {
    throw new Error("Restore point must be at least one minute in the past");
  }
  return value;
}

export function buildDrillBranchName(now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return `pitr-drill-${stamp}`;
}

export function parentSpec(parent, timestampIso) {
  return `${parent}@${timestampIso}`;
}

// Classify untrusted CLI errors; never copy arbitrary payloads or identifiers.
function commandFailure(err) {
  const text = safeErrorText(`${err?.code ?? ""} ${err?.stderr ?? ""} ${err?.message ?? ""}`, 4000);
  const status = text.match(/\b(?:HTTP(?:\/\d(?:\.\d)?)?|status(?:[ -]code)?)\s*[:=]?\s*(\d{3})\b/i)?.[1];
  if (["401", "403"].includes(status) || /unauthorized|forbidden|authentication/i.test(text)) return "authentication or authorization failed";
  if (status === "404" || /not found/i.test(text)) return "branch or project not found";
  if (status === "429" || /rate.?limit/i.test(text)) return "rate limit exceeded";
  if (/ETIMEDOUT|timed? ?out|timeout/i.test(text)) return "request timeout";
  if (/history (?:retention )?window/i.test(text)) return "timestamp is outside history window";
  return "command failed (details withheld)";
}
function neonctl(args, execFn = execFileSync) {
  try {
    return execFn("neonctl", args, {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000, env: process.env,
    });
  } catch (err) {
    throw new Error(`Neon ${commandFailure(err)}`);
  }
}

/** One branch only: CLI object, API wrapper, or singleton array of either. */
export function parseBranchResponse(raw, { projectId, id, name } = {}) {
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error("Neon returned invalid JSON for branch"); }
  if (Array.isArray(data)) {
    if (data.length !== 1) throw new Error("Neon returned ambiguous branch data");
    data = data[0];
  }
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  if (!object(data)) throw new Error("Neon returned no branch id");
  if (["branches", "restored_branch", "backup_branch"].some(key => key in data)) {
    throw new Error("Neon returned ambiguous branch data");
  }
  const branch = Object.hasOwn(data, "branch") ? data.branch : data;
  if (!object(branch) || (branch !== data && ("id" in data || "branch_id" in data))) {
    throw new Error("Neon returned ambiguous branch data");
  }
  for (const field of ["name", "parent_id", "current_state", "state", "parent_timestamp"]) {
    if (branch[field] != null && (typeof branch[field] !== "string" || !branch[field].trim())) {
      throw new Error("Neon returned malformed branch metadata");
    }
  }
  if (branch.logical_size != null && (typeof branch.logical_size !== "number" || !Number.isFinite(branch.logical_size))) {
    throw new Error("Neon returned malformed branch size");
  }
  const branchId = branch.id ?? branch.branch_id;
  if (typeof branchId !== "string" || !/^br-[a-zA-Z0-9-]+$/.test(branchId)) {
    throw new Error("Neon returned no branch id");
  }
  if (branch.id != null && branch.branch_id != null && branch.id !== branch.branch_id) {
    throw new Error("Neon returned conflicting branch ids");
  }
  if ([data.project_id, branch.project_id].some(value => value != null && value !== projectId)) {
    throw new Error("Neon returned a branch from a different project");
  }
  if (id != null && branchId !== id) throw new Error("Neon returned a different branch id");
  if (name != null && branch.name !== name) throw new Error("Neon returned a different branch name");
  return { ...branch, id: branchId };
}

export function resolveParentBranch({ projectId, parent }, execFn = execFileSync) {
  let raw;
  try {
    raw = neonctl(["branches", "get", parent, "--project-id", projectId, "--output", "json"], execFn);
  } catch (err) {
    throw new Error(`Neon parent branch lookup failed: ${safeErrorText(err.message, 160)}`);
  }
  const branch = parseBranchResponse(raw, { projectId });
  if (parent !== branch.id && branch.name !== parent) {
    throw new Error("Neon parent lookup returned a different branch name");
  }
  return { id: branch.id, name: branch.name ?? parent };
}

// Despite its legacy name, this creates at parent head; restore applies PITR.
export function createPitrBranch({ projectId, name, parentId }, execFn = execFileSync) {
  return parseBranchResponse(neonctl([
    "branches", "create", "--project-id", projectId, "--name", name,
    "--parent", parentId, "--output", "json",
  ], execFn), { projectId });
}

function assertCreatedChild(branch, { id, name, parentId, parentName }) {
  if (branch.id !== id || branch.name !== name || branch.parent_id !== parentId ||
      [parentId, parentName].includes(branch.id) || [parentId, parentName].includes(branch.name)) {
    throw new Error("Neon restore target is not the proven disposable child");
  }
}

export function restorePitrBranch({ projectId, nameOrId, parentId, timestampIso }, execFn = execFileSync) {
  return parseBranchResponse(neonctl([
    "branches", "restore", nameOrId, parentSpec(parentId, timestampIso),
    "--project-id", projectId, "--output", "json",
  ], execFn), { projectId, id: nameOrId });
}

const BENIGN_COMPUTE_ACTIONS = new Set(["start_compute", "suspend_compute", "restart_compute"]);
const benignTerminal = op => ["skipped", "cancelled"].includes(op.status) && BENIGN_COMPUTE_ACTIONS.has(op.action);

function branchOperations(projectId, branchId, execFn) {
  const raw = neonctl(["operations", "list", "--project-id", projectId, "--limit", "1000", "--output", "json"], execFn);
  let operations;
  try { operations = JSON.parse(raw); } catch { throw new Error("Neon returned invalid operations JSON"); }
  if (!Array.isArray(operations)) throw new Error("Neon returned incomplete or malformed operations");
  // Real projects return project-level operations with no branch_id (for example
  // epc_sync) and routinely fill the 1000-row page, newest first. Only this
  // child's operations are evidence, so validate those and ignore the rest.
  const matching = operations.filter(op => op && op.branch_id === branchId);
  if (matching.some(op => typeof op.id !== "string" || !op.id ||
    !["scheduling", "running", "finished", "failed", "error", "cancelling", "cancelled", "skipped"].includes(op.status))) {
    throw new Error("Neon returned incomplete or malformed operations");
  }
  if (new Set(matching.map(op => op.id)).size !== matching.length) throw new Error("Neon returned ambiguous operations");
  if (matching.some(op => ["failed", "error", "cancelled", "skipped"].includes(op.status) && !benignTerminal(op))) {
    throw new Error("Neon child operation failed");
  }
  return matching;
}

export function waitBranchReady(
  { projectId, nameOrId, name, parentId, parentName, timestampIso, previousOperationIds, attempts = 30, delayMs = 2000 },
  execFn = execFileSync,
  sleepFn = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
) {
  for (let i = 0; i < attempts; i++) {
    const branch = parseBranchResponse(neonctl([
      "branches", "get", nameOrId, "--project-id", projectId, "--output", "json",
    ], execFn), { projectId, id: nameOrId, name });
    assertCreatedChild(branch, { id: nameOrId, name, parentId, parentName });
    const restored = !timestampIso || (isTimestamp(branch.parent_timestamp) && Date.parse(branch.parent_timestamp) === Date.parse(timestampIso));
    if ((branch.current_state ?? branch.state) === "ready" && restored) {
      const operations = branchOperations(projectId, nameOrId, execFn);
      const completed = operations.length > 0 && operations.every(op => op.status === "finished" || benignTerminal(op));
      const newOperation = operations.some(op => op.status === "finished" && !previousOperationIds?.includes(op.id));
      if (completed && newOperation) return { ...branch, operationIds: operations.map(op => op.id) };
    }
    sleepFn(delayMs);
  }
  throw new Error("Neon child not ready after bounded operation/state checks");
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
    throw new Error(`SELECT 1 failed: ${commandFailure(err)}`);
  }
}

export async function runDrill(opts, deps = {}) {
  const execFn = deps.execFn ?? execFileSync;
  const sleepFn = deps.sleepFn;
  assertSafeTarget(opts);

  const now = deps.now ?? new Date();
  const timestampIso = Object.hasOwn(opts, "restorePoint")
    ? validateRestorePoint(opts.restorePoint, now)
    : buildTimestamp(opts.minutesAgo, now);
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

  try {
    const resolvedParent = resolveParentBranch(
      { projectId: opts.projectId, parent: opts.parent },
      execFn,
    );
    receipt.steps.push({
      step: "resolved-parent",
      id: resolvedParent.id,
      name: resolvedParent.name,
    });
    receipt.steps.push({ step: "create", parent: resolvedParent.id });
    const created = createPitrBranch(
      {
        projectId: opts.projectId,
        name,
        parentId: resolvedParent.id,
      },
      execFn,
    );
    const identity = { id: created.id, name, parentId: resolvedParent.id, parentName: resolvedParent.name };
    // Preserve a parsed id even if the later disposable-child proof fails.
    receipt.branchId = created.id;
    receipt.steps.push({ step: "created", id: created.id, name: created.name });

    const branchRef = created.id;
    let failure = null;
    let verified = false;
    let proven = false;

    try {
      assertCreatedChild(created, identity);
      proven = true;
      const readyOptions = { projectId: opts.projectId, nameOrId: branchRef, ...identity };
      const createdReady = waitBranchReady(readyOptions, execFn, sleepFn);
      receipt.steps.push({ step: "create-ready", state: createdReady.current_state ?? createdReady.state });
      const restored = restorePitrBranch(
        {
          projectId: opts.projectId,
          nameOrId: branchRef,
          parentId: resolvedParent.id,
          timestampIso,
        },
        execFn,
      );
      assertCreatedChild(restored, identity);
      receipt.steps.push({
        step: "restored",
        parentId: resolvedParent.id,
        restorePoint: timestampIso,
      });

      const ready = waitBranchReady(
        { ...readyOptions, timestampIso, previousOperationIds: createdReady.operationIds },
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
        const probe = probeConnection(cs, execFn);
        receipt.steps.push({ step: "connect", ...probe });
      }
      renderReceipt(receipt); // A retained child must have a safely renderable receipt.
      verified = true;
    } catch (err) {
      failure = err;
      receipt.steps.push({
        step: "error",
        error: safeErrorText((err).message ?? err, 300),
      });
    }

    // A failed create assertion permits only a read by the returned id. Cleanup
    // still requires the exact generated name and selected parent, never a guess.
    if (!proven) {
      try {
        const observed = parseBranchResponse(neonctl([
          "branches", "get", branchRef, "--project-id", opts.projectId, "--output", "json",
        ], execFn), { projectId: opts.projectId, id: branchRef });
        assertCreatedChild(observed, identity);
        proven = true;
      } catch (err) {
        receipt.steps.push({ step: "cleanup-refused", error: safeErrorText(err.message, 300) });
      }
    }
    // Retain only a fully verified restore. Delete only a proven disposable id.
    const shouldDelete = !opts.keep || !verified;
    if (shouldDelete && proven) {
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
    } else if (!shouldDelete) {
      receipt.steps.push({ step: "kept", branch: branchRef });
    }

    receipt.finishedAt = new Date().toISOString();
    if (failure) {
      failure.receipt = receipt;
      throw failure;
    }
    receipt.ok = true;
    return receipt;
  } catch (err) {
    if (!err.receipt) {
      receipt.steps.push({ step: "error", error: safeErrorText(err.message, 300) });
      receipt.finishedAt = new Date().toISOString();
      err.receipt = receipt;
    }
    throw err;
  }
}

const INTERNAL_ERRORS = new Set([
  "Neon child not ready after bounded operation/state checks",
  "Neon child operation failed",
  "Neon returned ambiguous branch data",
  "Neon restore target is not the proven disposable child",
]);

/** Render only the receipt vocabulary; withhold unexpected metadata, never dump it. */
export function renderReceipt(receipt) {
  const timestamp = RESTORE_POINT_RE;
  const identifier = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,119}$/;
  const branchName = /^[a-zA-Z0-9_./-]{1,120}$/;
  const parent = new RegExp(`^${branchName.source.slice(1, -1)}(?:@${timestamp.source.slice(1, -1)})?$`);
  const strings = {
    startedAt: timestamp, finishedAt: timestamp, restorePoint: timestamp,
    branchName: /^pitr-drill-\d{8}T\d{6}Z$/, branchId: /^br-[a-zA-Z0-9-]{1,120}$/,
    projectId: identifier, parent,
    id: /^br-[a-zA-Z0-9-]{1,120}$/, parentId: /^br-[a-zA-Z0-9-]{1,120}$/,
    branch: /^br-[a-zA-Z0-9-]{1,120}$/, name: branchName,
    step: /^(?:plan|dry-run|resolved-parent|create|created|create-ready|restored|ready|connect|error|deleted-after-error|deleted|delete-failed|cleanup-refused|kept)$/,
    state: /^ready$/, method: /^(?:psql|skipped-no-psql)$/,
    note: /^(?:no branch create\/delete performed|psql not installed; branch ready is sufficient)$/,
  };
  const reject = () => { throw new Error("Receipt withheld: unsafe or oversized data"); };
  const rendered = JSON.stringify(receipt, (key, value) => {
    if (key === "" || /^\d+$/.test(key)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) return reject();
      return value;
    }
    if (key === "steps") return Array.isArray(value) && value.length <= 30 ? value : reject();
    if (key === "error") return INTERNAL_ERRORS.has(value) ? value : commandFailure({ message: value });
    if (["startedAt", "finishedAt", "restorePoint"].includes(key) && !isTimestamp(value)) return reject();
    if (key === "parent" && typeof value === "string" && value.includes("@") && !isTimestamp(value.split("@")[1])) return reject();
    if (value === undefined) return value;
    if (strings[key] && typeof value === "string" && strings[key].test(value)) return value;
    if (["dryRun", "ok"].includes(key) && typeof value === "boolean") return value;
    if (key === "logicalSize" && typeof value === "number" && Number.isFinite(value)) return value;
    return reject();
  }, 2);
  if (typeof rendered !== "string" || rendered.length > 12000) reject();
  const safe = safeErrorText(rendered, 12000);
  if (safe !== rendered) reject();
  return safe;
}

/** Failure-only fallback: preserve the returned id and its cleanup outcome. */
export function renderFailureReceipt(receipt) {
  try { return renderReceipt(receipt); }
  catch {
    // Never salvage arbitrary metadata or infer an id from a name/parent.
    const cleanup = receipt?.steps?.at(-1)?.step;
    if (receipt?.branchId && ["deleted", "deleted-after-error", "delete-failed", "cleanup-refused", "kept"].includes(cleanup)) {
      try { return renderReceipt({ branchId: receipt.branchId, steps: [{ step: cleanup }] }); }
      catch { /* Withhold an invalid or oversized identity as well. */ }
    }
    return "Receipt withheld: unsafe or oversized data";
  }
}

export async function main(argv = process.argv.slice(2), deps = {}) {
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
  --keep              retain the child only after successful restore verification
  --skip-connect      skip connection-string + SELECT 1
  --dry-run           plan only (assert safety gates; no neonctl mutations)
  --allow-prod-branch allow creating and restoring a disposable child on production (never main)

Default is a full non-destructive drill on conference-os-nonprod
(create child at parent head → wait operations → restore child to parent timestamp
 → wait restored state/operations → optional SELECT 1 → delete or keep verified child).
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
      (deps.execFn ?? execFileSync)("neonctl", ["--version"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 10_000,
      });
    } catch {
      console.error("✗ neonctl is required for the restore drill (child create/restore/delete). Install and run neon auth.");
      return 1;
    }
  }

  console.log(`\nNeon restore drill (non-destructive${opts.dryRun ? ", DRY-RUN" : ""})`);
  console.log(`  project: ${opts.projectId}`);
  console.log(`  parent:  ${opts.parent}`);
  console.log(`  point:   ${opts.minutesAgo} minutes ago`);
  console.log(`  cleanup: ${opts.dryRun ? "n/a (dry-run)" : opts.keep ? "retain only after successful verification; delete on failure" : "delete branch after"}\n`);

  try {
    const receipt = await runDrill(opts, deps);
    console.log(renderReceipt(receipt));
    if (opts.dryRun) {
      console.log("\n✓ Dry-run OK — safety gates passed; no Neon mutation performed.");
      console.log("  Re-run without --dry-run to execute the nonprod drill.\n");
    } else {
      console.log("\n✓ Drill succeeded — child create/restore/verify completed; cleanup policy applied.");
      console.log("  Record this receipt before the event. Full emergency path: docs/runbooks/neon-pitr-restore.md\n");
    }
    return 0;
  } catch (err) {
    console.error(`\n✗ Drill failed: ${safeErrorText((err).message ?? err)}`);
    if (err.receipt) {
      console.error(renderFailureReceipt(err.receipt));
    }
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
