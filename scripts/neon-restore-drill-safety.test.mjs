/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "../tests/fixtures/operator-identifiers.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import * as drill from "./neon-restore-drill.mjs";

const now = new Date("2026-07-23T12:00:00Z");
const name = drill.buildDrillBranchName(now);
const timestampIso = "2026-07-23T11:55:00Z";
const projectId = drill.NONPROD_PROJECT_ID();
const parent = { id: "br-parent-release", name: "release-candidate", project_id: projectId };
const child = { id: "br-child", name, parent_id: parent.id, project_id: projectId, current_state: "ready" };
const opts = { projectId, parent: parent.name, minutesAgo: 5, skipConnect: false };
const shapes = [v => v, v => ({ branch: v }), v => [v], v => [{ branch: v }]];

function fakeRun({ shape = shapes[0], override = () => undefined, keep = false, restorePoint, main = false, parentName = parent.name, childId = child.id } = {}) {
  const selectedParent = { ...parent, name: parentName };
  const createdChild = { ...child, id: childId };
  const calls = [];
  let restored = false;
  const execFn = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args[0] === "--version") return "2.22.0";
    const replacement = override(cmd, args, calls);
    if (replacement !== undefined) return replacement;
    if (args[0] === "operations") return JSON.stringify([
      { id: "op-create", branch_id: createdChild.id, status: "finished" },
      ...(restored ? [{ id: "op-restore", branch_id: createdChild.id, status: "finished" }] : []),
    ]);
    if (args[1] === "get" && args[2] === selectedParent.name) return JSON.stringify(shape(selectedParent));
    if (args[1] === "create") return JSON.stringify(shape(createdChild));
    if (args[1] === "restore") restored = true;
    if (["get", "restore"].includes(args[1])) return JSON.stringify(shape({
      ...createdChild, ...(restored ? { parent_timestamp: restorePoint ?? timestampIso } : {}),
    }));
    if (args[1] === "delete") return "{}";
    if (args[0] === "connection-string") return "postgresql://fixture/db";
    if (cmd === "psql") return "1";
    throw new Error("unexpected fake command");
  };
  const deps = { execFn, now, sleepFn: () => {} };
  return { calls, result: main
    ? drill.main(["--project-id", projectId, "--parent", parentName, ...(keep ? ["--keep"] : [])], deps)
    : drill.runDrill({ ...opts, parent: parentName, keep, ...(restorePoint === undefined ? {} : { restorePoint }) }, deps) };
}

for (const [index, shape] of shapes.entries()) {
  test(`all branch paths accept legitimate response shape ${index}`, async () => {
    const { result } = fakeRun({ shape });
    assert.equal((await result).ok, true);
  });
}

const malformed = [null, [], [child, child], { branch: null }, { branch: child, id: child.id },
  { ...child, id: "" }, { ...child, id: "br-child", branch_id: "br-other" },
  { ...child, project_id: "other" }, { branch: child, project_id: "other" },
  { branch: [child] }, { name }, { ...child, id: "main" }];
for (const [index, value] of malformed.entries()) {
  test(`branch parser rejects malformed or ambiguous response ${index} without payload`, () => {
    assert.throws(() => drill.parseBranchResponse(JSON.stringify(value), { projectId }), /Neon/);
  });
}

test("create returns an identified head child without a fabricated timestamp", () => {
  let argsSeen;
  const created = drill.createPitrBranch({ projectId, name, parentId: parent.id, timestampIso }, (_cmd, args) => {
    argsSeen = args;
    return JSON.stringify(child);
  });
  assert.equal(Object.hasOwn(created, "parentTimestamp"), false);
  assert.deepEqual(argsSeen, ["branches", "create", "--project-id", projectId, "--name", name,
    "--parent", parent.id, "--output", "json"]);
});

test("receipt records resolved parent then head create and timestamp restore exactly", async () => {
  const receipt = await fakeRun().result;
  assert.deepEqual(receipt.steps.slice(1, 6), [
    { step: "resolved-parent", id: parent.id, name: parent.name },
    { step: "create", parent: parent.id },
    { step: "created", id: child.id, name },
    { step: "create-ready", state: "ready" },
    { step: "restored", parentId: parent.id, restorePoint: timestampIso },
  ]);
  assert.equal(Object.hasOwn(receipt.steps.find(s => s.step === "connect"), "host"), false);
});

test("restore waits for create and compute operations; probe waits for a new completed restore and timestamp", async () => {
  let operations = 0;
  let restores = 0;
  let postReads = 0;
  const { result, calls } = fakeRun({ override: (cmd, args) => {
    if (args[0] === "operations") {
      operations++;
      return JSON.stringify([
        { id: "op-create", branch_id: child.id, status: "finished" },
        { id: "op-compute", branch_id: child.id, status: operations < 3 ? "running" : "finished" },
        ...(restores && operations >= 5 ? [{ id: "op-restore", branch_id: child.id,
          status: operations < 6 ? "running" : "finished" }] : []),
      ]);
    }
    if (args[1] === "restore") {
      assert.ok(operations >= 3, "restore before compute readiness");
      restores++;
    }
    if (args[1] === "get" && args[2] === child.id && restores) {
      postReads++;
      return JSON.stringify({ ...child, parent_timestamp: postReads < 4 ? "2026-07-23T11:59:00Z" : timestampIso });
    }
    if (args[0] === "connection-string" || cmd === "psql") {
      assert.ok(operations >= 6 && postReads >= 4, "probe before completed restored state");
    }
  } });
  assert.equal((await result).ok, true);
  assert.equal(restores, 1);
  assert.equal(calls.filter(c => c[2] === "delete").length, 1);
});

for (const bad of [
  { ...child, id: parent.id }, { ...child, id: parent.name }, { ...child, name: parent.name },
  { ...child, name: "another-child" }, { ...child, parent_id: "br-other" },
  { ...child, parent_id: child.id }, { ...child, parent_id: undefined }, [child, child],
]) {
  test(`unproven child never reaches restore or deletion: ${JSON.stringify(bad)}`, async () => {
    const { result, calls } = fakeRun({ override: (_cmd, args) => ["create", "get"].includes(args[1]) && args[2] !== parent.name ? JSON.stringify(bad) : undefined });
    await assert.rejects(result, /Neon|child/);
    assert.equal(calls.some(c => ["restore", "delete"].includes(c[2])), false);
  });
}

for (const phase of ["create", "restore"]) {
  for (const failure of ["pending", "malformed", "mismatched", "failed-operation", "missing-operation"]) {
    test(`${phase} readiness ${failure} fails closed and cleans immutable child despite keep`, async () => {
      let restored = false;
      const { result, calls } = fakeRun({ keep: true, override: (_cmd, args) => {
        if (args[1] === "restore") restored = true;
        if ((phase === "restore") !== restored) return;
        if (args[1] === "get" && args[2] === child.id) {
          if (failure === "malformed") return "{";
          if (failure === "mismatched") return JSON.stringify({ ...child, id: "br-other" });
          if (failure === "pending") return JSON.stringify({ ...child, current_state: "init" });
        }
        if (args[0] === "operations") {
          if (failure === "failed-operation") return JSON.stringify([{ id: "op-failed", branch_id: child.id, status: "failed" }]);
          if (failure === "missing-operation") return "[]";
        }
      } });
      await assert.rejects(result);
      assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), [child.id]);
      assert.equal(calls.some(c => c[1] === "connection-string"), false);
      if (phase === "create") assert.equal(calls.some(c => c[2] === "restore"), false);
    });
  }
}

for (const [cause, category] of [["401 Unauthorized", "authentication"], ["404 branch not found", "not found"],
  ["429 rate limit", "rate limit"], ["ETIMEDOUT", "timeout"]]) {
  test(`lookup preserves safe cause: ${category}`, async () => {
    const sensitive = "https://fixture.invalid/private password=fixture-value operator=fixture-person";
    const { result, calls } = fakeRun({ override: (_cmd, args) => {
      if (args[1] === "get" && args[2] === parent.name) throw Object.assign(new Error("failed"), { stderr: `${cause} ${sensitive}` });
    } });
    await assert.rejects(result, err => {
      assert.match(err.message, new RegExp(category));
      assert.doesNotMatch(err.message, /fixture|https|password|operator/);
      assert.ok(err.message.length < 200);
      return true;
    });
    assert.equal(calls.length, 1);
  });
}

test("error redaction strips URLs and credentials before bounding output", () => {
  const raw = "https://fixture.invalid/path?token=fixture-value postgresql://fixture/db token=fixture-value Authorization: Bearer fixture-value";
  assert.doesNotMatch(drill.safeErrorText(raw), /fixture/);
});

const runbook = readFileSync(new URL("../docs/runbooks/neon-pitr-restore.md", import.meta.url), "utf8");
const incident = runbook.split("### Option 1")[1].match(/```bash\n([\s\S]*?)```/)[1];
test("incident snippet isolates fail-fast, refuses sentinel, and preserves operator shell", () => {
  assert.match(incident, /^\(\nset -euo pipefail/);
  const shell = spawnSync("bash", ["--noprofile", "--norc"], {
    input: `neonctl() { echo UNEXPECTED; }\nexport NEON_PROJECT_ID=example-preview-1234\n${incident}\necho OPERATOR-SHELL-ALIVE\n`, encoding: "utf8", env: { PATH: process.env.PATH },
  });
  assert.equal(shell.status, 0);
  assert.match(shell.stdout, /OPERATOR-SHELL-ALIVE/);
  assert.doesNotMatch(shell.stdout, /UNEXPECTED/);
  assert.match(shell.stderr, /example/);
});

for (const payload of ["{", JSON.stringify([child, child]), JSON.stringify({ ...child, id: "br-other" }),
  JSON.stringify({ ...child, project_id: "other" })]) {
  test(`invalid restore response cleans only the proven child: ${payload}`, async () => {
    const { result, calls } = fakeRun({ keep: true, override: (_cmd, args) => args[1] === "restore" ? payload : undefined });
    await assert.rejects(result, /Neon/);
    assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), [child.id]);
    assert.equal(calls.some(c => c[1] === "connection-string"), false);
  });
}

test("cleanup failure preserves the proven immutable identity and is attempted only once", async () => {
  const { result, calls } = fakeRun({ override: (_cmd, args) => {
    if (args[1] === "restore" || args[1] === "delete") throw new Error("request timeout");
  } });
  await assert.rejects(result, err => {
    assert.equal(err.receipt.branchId, child.id);
    assert.equal(err.receipt.steps.at(-1).step, "delete-failed");
    return true;
  });
  assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), [child.id]);
});

for (const receiptName of ["main_pre_restore", "release.candidate", "operator=fixture-person"]) {
test("incident failure announces a persistent receipt and leaves the operator shell alive", () => {
  const dir = mkdtempSync(join(process.cwd(), ".incident-receipt-"));
  const receiptPath = join(dir, "receipt.json");
  const loader = join(dir, "fake-loader.mjs");
  // Replace runDrill independently of its source signature, while executing
  // the literal heredoc and the real receipt renderer and writeFileSync path.
  writeFileSync(loader, `
    export async function load(url, context, nextLoad) {
      if (!url.endsWith('/scripts/neon-restore-drill.mjs')) return nextLoad(url, context);
      return { format: 'module', shortCircuit: true, source: \`
        export { renderReceipt, renderFailureReceipt, safeErrorText } from \${JSON.stringify(url + '?actual')};
        export async function runDrill(opts) {
          if (opts.restorePoint !== '2026-07-20T18:00:00Z') throw new Error('Literal restore point was not passed');
          const error = new Error('SIMULATED-FAILURE');
          error.receipt = { parent: ${JSON.stringify(receiptName)}, branchName: 'pitr-drill-20260723T120000Z', branchId: 'br-child-proof',
            steps: [{ step: 'delete-failed', error: 'postgresql://fixture.invalid/db https://fixture.invalid/private fixture.invalid operator=fixture-person' }] };
          throw error;
        }
      \` };
    }
  `);
  try {
    const shell = spawnSync("bash", ["--noprofile", "--norc"], {
      input: `mktemp() { echo "$FAKE_RECEIPT"; }\nexport NEON_PROJECT_ID=fixture-project\n${incident}\necho OPERATOR-SHELL-ALIVE\n`,
      encoding: "utf8", env: { PATH: process.env.PATH, FAKE_RECEIPT: receiptPath,
        NODE_OPTIONS: `--no-warnings --experimental-loader=${loader}`,
        CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS },
    });
    assert.equal(shell.status, 0);
    assert.ok(shell.stdout.includes(`Recovery receipt (private; retain even on failure): ${receiptPath}`));
    assert.match(shell.stdout, /OPERATOR-SHELL-ALIVE/);
    assert.match(shell.stderr, /SIMULATED-FAILURE/);
    const saved = readFileSync(receiptPath, "utf8");
    assert.equal(JSON.parse(saved).branchId, "br-child-proof");
    assert.equal(JSON.parse(saved).steps.at(-1).step, "delete-failed");
    assert.doesNotMatch(saved, /fixture\.invalid|fixture-person|https:/);
    assert.match(incident, /if \(error.receipt\) writeFileSync\(process.env.RECOVERY_RECEIPT/);
    assert.match(runbook, /neonctl branches delete <branchId> --project-id <projectId>/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

}

test("help and success text describe the complete child-only lifecycle", async () => {
  const logs = [];
  const original = console.log;
  try {
    console.log = value => logs.push(value);
    assert.equal(await drill.main(["--help"]), 0);
  } finally { console.log = original; }
  assert.deepEqual(logs, [`Usage: node scripts/neon-restore-drill.mjs [options]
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
Runbook: docs/runbooks/neon-pitr-restore.md`]);
  const source = readFileSync(new URL("./neon-restore-drill.mjs", import.meta.url), "utf8");
  assert.ok(source.includes(JSON.stringify("\n✓ Drill succeeded — child create/restore/verify completed; cleanup policy applied.")));
});

for (const extra of [{ name: {} }, { parent_id: 1 }, { current_state: [] }, { parent_timestamp: {} },
  { logical_size: { unexpected: "payload" } }, { branch: child, branches: [child] }]) {
  test(`branch parser rejects malformed metadata ${JSON.stringify(extra)}`, () => {
    const payload = "branch" in extra ? extra : { ...child, ...extra };
    assert.throws(() => drill.parseBranchResponse(JSON.stringify(payload), { projectId }), /Neon/);
  });
}

test("unproven creation failure retains the attempted child name without authorizing cleanup", async () => {
  const { result, calls } = fakeRun({ override: (_cmd, args) => args[1] === "create" ? "{}" : undefined });
  await assert.rejects(result, err => {
    assert.equal(err.receipt.branchName, name);
    assert.equal(err.receipt.branchId, undefined);
    assert.equal(err.receipt.steps.at(-1).step, "error");
    return true;
  });
  assert.equal(calls.some(c => ["restore", "delete"].includes(c[2])), false);
});

test("full operations page tolerates unrelated unscoped rows and selects child operations", async () => {
  let restored = false;
  const { result, calls } = fakeRun({ keep: true, override: (_cmd, args) => {
    if (args[1] === "restore") restored = true;
    if (args[0] === "operations") {
      const childOperations = [
        { id: "op-create", branch_id: child.id, status: "finished" },
        ...(restored ? [{ id: "op-restore", branch_id: child.id, status: "finished" }] : []),
      ];
      return JSON.stringify([
        ...childOperations,
        ...Array.from({ length: 1000 - childOperations.length }, (_, i) => ({ id: `op-project-${i}`, status: "finished" })),
      ]);
    }
  } });
  assert.equal((await result).ok, true);
  assert.ok(calls.some(c => c[0] === "psql"));
  assert.equal(calls.some(c => c[2] === "delete"), false);
});

test("unverifiable API state fails closed: empty restore timestamp", async () => {
  let restored = false;
  const { result, calls } = fakeRun({ keep: true, override: (_cmd, args) => {
    if (args[1] === "restore") restored = true;
    if (restored && args[1] === "get") return JSON.stringify(child);
  } });
  await assert.rejects(result);
  assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), [child.id]);
  assert.equal(calls.some(c => c[1] === "connection-string"), false);
});

for (const changed of [{ name: "other-child" }, { parent_id: "br-other-parent" }]) {
  test(`restore acknowledgement must match the proven child: ${JSON.stringify(changed)}`, async () => {
    const { result, calls } = fakeRun({ override: (_cmd, args) => args[1] === "restore" ? JSON.stringify({ ...child, ...changed }) : undefined });
    await assert.rejects(result);
    const afterRestore = calls.slice(calls.findIndex(c => c[2] === "restore") + 1);
    assert.deepEqual(afterRestore.map(c => c.slice(1, 4)), [["branches", "delete", child.id]]);
  });
}

for (const restorePoint of ["2026-07-23T11:55:00.123Z", "2026-07-23T11:55:00Z", "2026-07-23T13:55:00.123+02:00"]) {
  test(`explicit restore point round-trips unchanged: ${restorePoint}`, async () => {
    const { result, calls } = fakeRun({ restorePoint });
    const receipt = await result;
    assert.equal(receipt.restorePoint, restorePoint);
    assert.equal(receipt.steps.find(s => s.step === "restored").restorePoint, restorePoint);
    assert.equal(calls.find(c => c[2] === "restore")[4], `${parent.id}@${restorePoint}`);
    assert.equal(receipt.ok, true);
  });
}
for (const restorePoint of ["2026-07-23", "2026-07-23T11:55:00", "2026-07-23T11:55:00.12Z", "", "2026-07-23T12:00:00Z"]) {
  test(`invalid explicit restore point fails before any command: ${restorePoint}`, async () => {
    const { result, calls } = fakeRun({ restorePoint });
    await assert.rejects(result, { message: restorePoint === "2026-07-23T12:00:00Z"
      ? "Restore point must be at least one minute in the past"
      : "Restore point must be a neonctl timestamp with seconds and an explicit timezone" });
    assert.deepEqual(calls, []);
  });
}
test("millisecond mismatch cannot verify or retain the child", async () => {
  const { result, calls } = fakeRun({ keep: true, restorePoint: "2026-07-23T11:55:00.123Z", override: (_cmd, args) => {
    if (args[1] === "get" && args[2] === child.id) return JSON.stringify({ ...child, parent_timestamp: timestampIso });
  } });
  await assert.rejects(result, /not ready/);
  assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), [child.id]);
  assert.equal(calls.some(c => c[1] === "connection-string"), false);
});

for (const deleteFails of [false, true]) {
  test(`CLI keep failure reports proven cleanup outcome with no sensitive output: ${deleteFails}`, async () => {
    const logs = [];
    const original = { log: console.log, error: console.error };
    let calls;
    try {
      console.log = console.error = value => logs.push(value);
      const run = fakeRun({ main: true, keep: true, override: (_cmd, args) => {
        if (args[1] === "restore" || (deleteFails && args[1] === "delete")) {
          throw new Error("postgresql://fixture.invalid/db https://fixture.invalid/private fixture.invalid operator=fixture-person password=fixture-value");
        }
      } });
      calls = run.calls;
      assert.equal(await run.result, 1);
    } finally { console.log = original.log; console.error = original.error; }
    const output = logs.join("\n");
    assert.match(output, /br-child/);
    assert.match(output, new RegExp(name));
    assert.match(output, new RegExp(deleteFails ? "delete-failed" : "deleted-after-error"));
    assert.doesNotMatch(output, /KEEP branch|fixture\.invalid|fixture-person|fixture-value/);
    assert.ok(logs.includes("  cleanup: retain only after successful verification; delete on failure\n"));
    assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), [child.id]);
  });
}

test("receipt renderer refuses unexpected payloads rather than leaking them", () => {
  for (const bad of [
    { branchId: "fixture.invalid" }, { branchName: "operator=fixture-person" },
    { steps: [{ step: "delete-failed", host: "fixture.invalid" }] },
    { steps: ["fixture.invalid"] }, { steps: [{ step: "x".repeat(13000) }] },
  ]) {
    assert.throws(() => drill.renderReceipt(bad), { message: "Receipt withheld: unsafe or oversized data" });
  }
});

test("incident missing private map fails before Node, neonctl, or receipt creation", () => {
  const shell = spawnSync("bash", ["--noprofile", "--norc"], {
    input: `neonctl() { echo UNEXPECTED-NEON; }\nnode() { echo UNEXPECTED-NODE; }\nmktemp() { echo UNEXPECTED-TEMP; }\nexport NEON_PROJECT_ID=fixture-project\n${incident}\necho OPERATOR-SHELL-ALIVE\n`,
    encoding: "utf8", env: { PATH: process.env.PATH },
  });
  assert.equal(shell.status, 0);
  assert.match(shell.stdout, /OPERATOR-SHELL-ALIVE/);
  assert.match(shell.stderr, /CONFERENCEOS_DATABASE_IDENTIFIERS/);
  assert.doesNotMatch(shell.stdout, /UNEXPECTED/);
});

for (const parentName of ["main_pre_restore", "release.candidate", "preview/foo", parent.id]) {
  test(`CLI preserves proven cleanup identity for legal names and receipt fallback: ${parentName}`, async () => {
    const logs = [];
    const original = { log: console.log, error: console.error };
    const sensitive = "https://fixture.invalid/private token=fixture-value operator=fixture-person";
    let calls;
    try {
      console.log = console.error = value => logs.push(value);
      const run = fakeRun({ main: true, keep: true, parentName, childId: "br-child-proof", override: (_cmd, args) => {
        if (parentName === parent.id && args[1] === "get" && args[2] === parent.id) {
          return JSON.stringify({ ...parent, name: sensitive });
        }
        if (["restore", "delete"].includes(args[1])) throw new Error(sensitive);
      } });
      calls = run.calls;
      assert.equal(await run.result, 1);
    } finally { console.log = original.log; console.error = original.error; }
    const output = logs.join("\n");
    assert.match(output, /br-child-proof/);
    assert.match(output, /delete-failed/);
    assert.doesNotMatch(output, /fixture\.invalid|fixture-person|fixture-value|https:/);
    assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), ["br-child-proof"]);
  });
}

test("receipt names accept bounded underscores and dots but reject unsafe names and metadata", () => {
  for (const value of ["main_pre_restore", "release.candidate", "path/name", "a".repeat(120)]) {
    for (const key of ["parent", "name"]) assert.equal(JSON.parse(drill.renderReceipt({ [key]: value }))[key], value);
  }
  for (const value of ["operator=fixture-person", "two names", "https://fixture.invalid", "a".repeat(121)]) {
    for (const key of ["parent", "name"]) assert.throws(() => drill.renderReceipt({ [key]: value }), /Receipt withheld/);
  }
});

test("failure receipt fallback emits only bounded proven identity and cleanup outcome", async () => {
  const { result } = fakeRun({ override: (_cmd, args) => {
    if (["restore", "delete"].includes(args[1])) throw new Error("simulated failure");
  } });
  await assert.rejects(result, err => {
    const receipt = { ...err.receipt, unexpected: "https://fixture.invalid token=fixture-value operator=fixture-person" };
    assert.deepEqual(JSON.parse(drill.renderFailureReceipt(receipt)), {
      branchId: child.id, steps: [{ step: "delete-failed" }],
    });
    for (const branchId of [undefined, parent.name, "br-" + "x".repeat(121), "https://fixture.invalid"]) {
      assert.equal(drill.renderFailureReceipt({ ...receipt, branchId }), "Receipt withheld: unsafe or oversized data");
    }
    assert.equal(drill.renderFailureReceipt({ ...receipt, steps: [{ step: "created" }] }), "Receipt withheld: unsafe or oversized data");
    return true;
  });
});

for (const branchId of ["br-foreign", child.id]) {
  test(`documented error operation is scoped to immutable child: ${branchId}`, async () => {
    let restored = false;
    const { result, calls } = fakeRun({ keep: true, override: (_cmd, args) => {
      if (args[1] === "restore") restored = true;
      if (args[0] === "operations") return JSON.stringify([
        { id: "op-create", branch_id: child.id, status: "finished" },
        ...(restored ? [{ id: "op-restore", branch_id: child.id, status: "finished" }] : []),
        { id: "op-error", branch_id: branchId, status: "error" },
      ]);
    } });
    if (branchId === child.id) {
      await assert.rejects(result, { message: "Neon child operation failed" });
      assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), [child.id]);
      assert.equal(calls.some(c => c[2] === "restore" || c[1] === "connection-string" || c[0] === "psql"), false);
    } else {
      const receipt = await result;
      assert.equal(receipt.ok, true);
      assert.equal(receipt.steps.at(-1).step, "kept");
      assert.ok(calls.some(c => c[0] === "psql"));
      assert.equal(calls.some(c => c[2] === "delete"), false);
    }
  });
}

test("malformed operation for the immutable child remains rejected", async () => {
  const { result, calls } = fakeRun({ keep: true, override: (_cmd, args) => {
    if (args[0] === "operations") return JSON.stringify([
      { id: "op-create", branch_id: child.id, status: "finished" },
      { id: "op-unknown", branch_id: child.id, status: "unknown" },
    ]);
  } });
  await assert.rejects(result, { message: "Neon returned incomplete or malformed operations" });
  assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), [child.id]);
  assert.equal(calls.some(c => c[1] === "connection-string" || c[0] === "psql"), false);
});

test("incident sentinel uses a portable case and in-place restore quotes its source", () => {
  assert.match(incident, /case "\$NEON_PROJECT_ID" in\s*example-\*\) echo "refusing example- project sentinel" >&2; exit 1 ;;\s*esac/);
  assert.doesNotMatch(incident, /\[\[.*example-\*/);
  assert.match(runbook.split("### Option 2")[1], /neonctl branches restore main "\^self@2026-07-20T18:00:00Z"/);
});

const zshAvailable = !spawnSync("zsh", ["-f", "-c", "exit 0"]).error;
for (const shellName of ["bash", ...(zshAvailable ? ["zsh"] : [])]) {
  for (const project of ["fixture-project", "example-preview-1234"]) {
    test(`${shellName} incident refuses missing map or example project before any execution: ${project}`, () => {
      const dir = mkdtempSync(join(process.cwd(), ".incident-shell-"));
      try {
        const shell = spawnSync(shellName, shellName === "zsh" ? ["-f"] : ["--noprofile", "--norc"], {
          cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH },
          input: `node() { echo UNEXPECTED-NODE; }\nneonctl() { echo UNEXPECTED-NEON; }\nmktemp() { echo UNEXPECTED-TEMP; }\nexport NEON_PROJECT_ID=${project}\n${incident}\necho OPERATOR-SHELL-ALIVE\n`,
        });
        assert.equal(shell.status, 0);
        assert.match(shell.stdout, /OPERATOR-SHELL-ALIVE/);
        assert.match(shell.stderr, project.startsWith("example-") ? /refusing example- project sentinel/ : /CONFERENCEOS_DATABASE_IDENTIFIERS/);
        assert.doesNotMatch(shell.stdout + shell.stderr, /no matches found|UNEXPECTED/);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });
  }
}


test("CLI keep success with slash-bearing parent prints retained child id", async () => {
  const logs = [];
  const original = { log: console.log, error: console.error };
  try {
    console.log = console.error = value => logs.push(value);
    const { result, calls } = fakeRun({ main: true, keep: true, parentName: "preview/foo" });
    assert.equal(await result, 0);
    assert.equal(calls.some(c => c[2] === "delete"), false);
  } finally { console.log = original.log; console.error = original.error; }
  const receipt = JSON.parse(logs.find(line => line.startsWith("{")));
  assert.equal(receipt.branchId, child.id);
  assert.equal(receipt.parent, "preview/foo");
  assert.equal(receipt.steps.at(-1).step, "kept");
});
