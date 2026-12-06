/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "../tests/fixtures/operator-identifiers.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import * as drill from "./neon-restore-drill.mjs";

const now = new Date("2026-07-23T12:00:00Z");
const projectId = drill.NONPROD_PROJECT_ID();
const parent = { id: "br-parent", name: "preview/foo" };
const child = { id: "br-child", name: drill.buildDrillBranchName(now), parent_id: parent.id, current_state: "ready" };
const timestamp = "2026-07-23T11:55:00Z";
function run(override = () => undefined, extra = {}) {
  const calls = [];
  let restored = false;
  const execFn = (cmd, args) => {
    calls.push([cmd, ...args]);
    const replacement = override(args, restored, calls);
    if (replacement !== undefined) return JSON.stringify(replacement);
    if (args[1] === "get" && args[2] === parent.name) return JSON.stringify(parent);
    if (args[1] === "restore") restored = true;
    if (args[0] === "operations") return JSON.stringify([
      { id: "op-create", branch_id: child.id, action: "create_branch", status: "finished" },
      ...(restored ? [{ id: "op-restore", branch_id: child.id, action: "restore_branch", status: "finished" }] : []),
    ]);
    return JSON.stringify({ ...child, ...(restored ? { parent_timestamp: timestamp } : {}) });
  };
  return { calls, result: drill.runDrill({ projectId, parent: parent.name, minutesAgo: 5,
    skipConnect: true, keep: true, ...extra }, { execFn, now, sleepFn: () => {} }) };
}

for (const fails of [false, true]) {
  test(`slash-bearing parent renders a complete ${fails ? "failure" : "kept success"} receipt`, async () => {
    const { result, calls } = run(args => {
      if (fails && args[1] === "restore") throw new Error("request timeout");
    });
    const receipt = fails ? await result.catch(err => err.receipt) : await result;
    const rendered = JSON.parse(drill.renderReceipt(receipt));
    assert.equal(rendered.parent, parent.name);
    assert.equal(rendered.steps.find(s => s.step === "resolved-parent").name, parent.name);
    assert.equal(rendered.branchId, child.id);
    assert.equal(rendered.steps.at(-1).step, fails ? "deleted-after-error" : "kept");
    assert.equal(calls.some(c => c[2] === "delete"), fails);
  });
}
test("receipt accepts slash-bearing child names but rejects unsafe free text", () => {
  assert.deepEqual(JSON.parse(drill.renderReceipt({ steps: [{ step: "created", id: child.id, name: "preview/foo" }] })),
    { steps: [{ step: "created", id: child.id, name: "preview/foo" }] });
  for (const value of ["https://fixture.invalid", "preview/foo\noperator", "preview/foo token=fixture", "a".repeat(121)]) {
    assert.throws(() => drill.renderReceipt({ name: value }), /Receipt withheld/);
  }
});
test("unsafe metadata cannot retain a verified child without a usable receipt", async () => {
  const { result, calls } = run(args => args[1] === "get" && args[2] === parent.id
    ? { ...parent, name: "operator=fixture" } : undefined, { parent: parent.id });
  // Select by id to permit a parent whose returned name is unsafe for a receipt.
  await assert.rejects(result);
  assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), [child.id]);
});

const valid = ["2024-02-29T00:00:00Z", "2026-04-30T23:59:59.999Z", "2026-01-01T00:15:00+02:00",
  "2025-12-31T23:15:00-02:00", "2026-07-23T13:55:00.123+02:00"];
const invalid = ["2026-02-31T00:00:00Z", "2026-02-29T00:00:00Z", "2026-04-31T00:00:00Z",
  "2024-02-30T00:00:00Z", "2026-00-01T00:00:00Z", "2026-13-01T00:00:00Z", "2026-01-00T00:00:00Z",
  "2026-02-31T02:00:00+02:00", "2026-04-31T23:00:00-02:00", "2026-01-01T00:00:00+24:00",
  "2026-01-01T00:00:00", "2026-01-01T00:00:00.12Z", "2026-01-01T00:00:00Z\n"];
for (const value of valid) {
  test(`timestamp validation and receipt consumers preserve ${value}`, () => {
    assert.equal(drill.validateRestorePoint(value, now), value);
    assert.equal(drill.RESTORE_POINT_RE.test(value), true);
    const receipt = { startedAt: value, finishedAt: value, restorePoint: value, parent: drill.parentSpec(parent.name, value) };
    assert.deepEqual(JSON.parse(drill.renderReceipt(receipt)), receipt);
  });
}
for (const value of invalid) {
  test(`timestamp validation and receipt consumers reject ${JSON.stringify(value)}`, () => {
    assert.throws(() => drill.validateRestorePoint(value, now), /neonctl timestamp/);
    for (const key of ["startedAt", "finishedAt", "restorePoint", "parent"]) {
      assert.throws(() => drill.renderReceipt({ [key]: key === "parent" ? drill.parentSpec(parent.name, value) : value }), /Receipt withheld/);
    }
  });
}
for (const [cause, category] of [
  ["LSN 0/1401AB timeout", "request timeout"], ["request-id req40399 timeout", "request timeout"],
  ["LSN 0/1404AB history retention window", "timestamp is outside history window"],
  ["request-id req42999", "command failed (details withheld)"],
  ["HTTP 401", "authentication or authorization failed"], ["status-code: 403", "authentication or authorization failed"],
  ["status 404", "branch or project not found"], ["HTTP/1.1 404", "branch or project not found"],
  ["outside history window", "timestamp is outside history window"], ["outside history retention window", "timestamp is outside history window"],
]) {
  test(`command classification requires status context: ${cause}`, async () => {
    const { result } = run(args => { if (args[1] === "restore") throw new Error(cause); });
    await assert.rejects(result, { message: `Neon ${category}` });
  });
}
for (const message of ["Neon child not ready after bounded operation/state checks", "Neon child operation failed",
  "Neon returned ambiguous branch data", "Neon restore target is not the proven disposable child"]) {
  test(`receipt preserves exact internal cause: ${message}`, () => {
    assert.equal(JSON.parse(drill.renderReceipt({ steps: [{ step: "error", error: message }] })).steps[0].error, message);
    for (const unsafe of [`${message} operator=fixture`, `prefix ${message}`, "arbitrary stderr fixture"]) {
      assert.equal(JSON.parse(drill.renderReceipt({ steps: [{ step: "error", error: unsafe }] })).steps[0].error,
        "command failed (details withheld)");
    }
  });
}

const readinessParagraph = `Readiness polls the child's branch state with bounded checks, then lists up to
1,000 project operations once per phase when the branch is ready (and the restored
timestamp matches). It filters to the exact child id before validating operations;
unrelated and unscoped rows are ignored, even on a saturated page. Missing child
operations, pending operations, or no new operation after restore are retried within
the same bounded checks. Duplicate child operation ids and malformed child rows
fail immediately. Child operations with failed/error status always fail; skipped
or cancelled operations are accepted only for known compute lifecycle actions
(start_compute, suspend_compute, restart_compute). A skipped or cancelled create,
restore, or unknown action fails. Pre-restore ready state alone never proves
recovery: the requested parent_timestamp and new completed child operations must
both be confirmed before probing or retention. If operations are still pending,
operation listings repeat only while branch state and timestamp are ready. Missing
proof times out and requires operator reconciliation; it never authorizes a probe
or retention of an unverified child.`;
test("runbook pins filter-first readiness and remaining child-scoped failure controls", () => {
  const runbook = readFileSync(new URL("../docs/runbooks/neon-pitr-restore.md", import.meta.url), "utf8");
  assert.ok(runbook.includes(readinessParagraph));
});

for (const action of ["start_compute", "suspend_compute", "restart_compute"]) {
  for (const status of ["skipped", "cancelled", "failed", "error"]) {
    test(`compute lifecycle ${action} ${status} is ${["failed", "error"].includes(status) ? "fatal" : "benign"}`, async () => {
      const { result, calls } = run((args, restored) => args[0] === "operations" ? [
        { id: "op-create", branch_id: child.id, action: "create_branch", status: "finished" },
        ...(restored ? [{ id: "op-restore", branch_id: child.id, action: "restore_branch", status: "finished" }] : []),
        { id: "op-compute", branch_id: child.id, action, status },
      ] : undefined);
      if (["failed", "error"].includes(status)) {
        await assert.rejects(result, { message: "Neon child operation failed" });
        assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), [child.id]);
        assert.equal(calls.some(c => c[2] === "restore"), false);
      } else {
        assert.equal((await result).steps.at(-1).step, "kept");
        assert.equal(calls.filter(c => c[1] === "operations").length, 2);
      }
    });
  }
}
for (const action of ["create_branch", "restore_branch", "unknown", undefined]) {
  for (const status of ["skipped", "cancelled", "failed", "error"]) {
    test(`critical or unknown action ${action} ${status} fails closed`, async () => {
      const { result, calls } = run((args, restored) => args[0] === "operations" && (action !== "restore_branch" || restored)
        ? [{ id: "op-critical", branch_id: child.id, action, status }] : undefined);
      await assert.rejects(result, { message: "Neon child operation failed" });
      assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), [child.id]);
    });
  }
}
for (const failPhase of [undefined, "create", "restore"]) {
  test(`delayed branch readiness lists operations once per ready phase: ${failPhase ?? "success"}`, async () => {
    const reads = { create: 0, restore: 0 };
    const { result, calls } = run((args, restored) => {
      const phase = restored ? "restore" : "create";
      if (args[1] === "get" && args[2] === child.id) {
        reads[phase]++;
        return { ...child, current_state: reads[phase] < 25 ? "init" : "ready",
          ...(restored ? { parent_timestamp: timestamp } : {}) };
      }
      if (args[0] === "operations" && phase === failPhase) {
        return [{ id: "op-failed", branch_id: child.id, action: `${phase}_branch`, status: "failed" }];
      }
    });
    if (failPhase) {
      await assert.rejects(result, { message: "Neon child operation failed" });
      assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), [child.id]);
    } else assert.equal((await result).ok, true);
    assert.equal(reads.create, 25);
    assert.equal(reads.restore, failPhase === "create" ? 0 : 25);
    assert.equal(calls.filter(c => c[1] === "operations").length, failPhase === "create" ? 1 : 2);
  });
}
test("never-ready branch times out within 30 reads without fetching project operations", async () => {
  const { result, calls } = run(args => args[1] === "get" && args[2] === child.id ? { ...child, current_state: "init" } : undefined);
  await assert.rejects(result, { message: "Neon child not ready after bounded operation/state checks" });
  assert.equal(calls.filter(c => c[2] === "get" && c[3] === child.id).length, 30);
  assert.equal(calls.filter(c => c[1] === "operations").length, 0);
  assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), [child.id]);
});
for (const parentId of [undefined, "br-other"]) {
  for (const cleanup of ["deleted-after-error", "delete-failed", "cleanup-refused"]) {
    test(`create parent_id ${parentId} records id and ${cleanup} without restore`, async () => {
      const { result, calls } = run(args => {
        if (args[1] === "create" || (cleanup === "cleanup-refused" && args[1] === "get" && args[2] === child.id)) {
          return { ...child, parent_id: parentId };
        }
        if (cleanup === "delete-failed" && args[1] === "delete") throw new Error("request timeout");
      });
      await assert.rejects(result, err => {
        assert.equal(err.message, "Neon restore target is not the proven disposable child");
        assert.equal(err.receipt.branchId, child.id);
        assert.equal(err.receipt.steps.at(-1).step, cleanup);
        assert.equal(JSON.parse(drill.renderFailureReceipt(err.receipt)).branchId, child.id);
        return true;
      });
      assert.equal(calls.some(c => c[2] === "restore"), false);
      assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), cleanup === "cleanup-refused" ? [] : [child.id]);
    });
  }
}
for (const bad of [{ id: parent.id }, { name: parent.name }, { name: "preview/other" }]) {
  test(`single identity assertion rejects unsafe create and cleanup identity: ${JSON.stringify(bad)}`, async () => {
    const { result, calls } = run(args => ["create", "get"].includes(args[1]) && args[2] !== parent.name
      ? { ...child, ...bad } : undefined);
    await assert.rejects(result, err => {
      assert.equal(err.receipt.branchId, bad.id ?? child.id);
      assert.equal(err.receipt.steps.at(-1).step, "cleanup-refused");
      return true;
    });
    assert.equal(calls.some(c => ["restore", "delete"].includes(c[2])), false);
  });
}
for (const bad of [{ id: parent.id }, { name: "preview/other" }, { parent_id: "br-other" }]) {
  test(`single readiness assertion rejects changed identity before restore: ${JSON.stringify(bad)}`, async () => {
    const { result, calls } = run(args => args[1] === "get" && args[2] === child.id ? { ...child, ...bad } : undefined);
    await assert.rejects(result, /Neon/);
    assert.equal(calls.some(c => c[2] === "restore"), false);
    assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), [child.id]);
  });
}

for (const phase of ["create", "restore"]) {
  test(`benign terminal operations alone cannot prove completed ${phase}`, async () => {
    const { result, calls } = run((args, restored) => args[0] === "operations" && (phase === "create" || restored) ? [
      ...(restored ? [{ id: "op-create", branch_id: child.id, action: "create_branch", status: "finished" }] : []),
      { id: "op-compute", branch_id: child.id, action: "start_compute", status: "skipped" },
    ] : undefined);
    await assert.rejects(result, { message: "Neon child not ready after bounded operation/state checks" });
    assert.deepEqual(calls.filter(c => c[2] === "delete").map(c => c[3]), [child.id]);
  });
}
