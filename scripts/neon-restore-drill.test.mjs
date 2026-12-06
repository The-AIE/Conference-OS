/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "../tests/fixtures/operator-identifiers.mjs";

import assert from "node:assert/strict";
import test from "node:test";

import {
  assertSafeTarget,
  buildDrillBranchName,
  buildTimestamp,
  NONPROD_PROJECT_ID,
  parentSpec,
  parseArgs,
  PROD_PROJECT_ID,
  runDrill,
  safeErrorText,
} from "./neon-restore-drill.mjs";

test("parseArgs defaults to nonprod", () => {
  const opts = parseArgs([]);
  assert.equal(opts.projectId, NONPROD_PROJECT_ID());
  assert.equal(opts.parent, "main");
  assert.equal(opts.minutesAgo, 5);
  assert.equal(opts.keep, false);
  assert.equal(opts.allowProdBranch, false);
  assert.equal(opts.dryRun, false);
});

test("parseArgs accepts --dry-run", () => {
  const opts = parseArgs(["--dry-run"]);
  assert.equal(opts.dryRun, true);
});

test("safeErrorText redacts connection strings and password fragments", () => {
  const raw =
    "fail postgresql://u:s3cret@ep-x.neon.tech/neondb password=s3cret more";
  const cleaned = safeErrorText(raw);
  assert.equal(cleaned.includes("s3cret"), false);
  assert.match(cleaned, /redacted-connection-string/);
  assert.match(cleaned, /password=\[redacted\]/);
});

test("assertSafeTarget blocks production without flag", () => {
  assert.throws(
    () => assertSafeTarget({ projectId: PROD_PROJECT_ID(), allowProdBranch: false }),
    /refusing project/,
  );
  assert.doesNotThrow(() =>
    assertSafeTarget({ projectId: PROD_PROJECT_ID(), allowProdBranch: true }),
  );
  assert.doesNotThrow(() =>
    assertSafeTarget({ projectId: NONPROD_PROJECT_ID(), allowProdBranch: false }),
  );
});

test("buildTimestamp and parentSpec", () => {
  const now = new Date("2026-07-23T12:00:00.000Z");
  const ts = buildTimestamp(10, now);
  assert.equal(ts, "2026-07-23T11:50:00Z");
  assert.equal(parentSpec("main", ts), "main@2026-07-23T11:50:00Z");
  assert.match(buildDrillBranchName(now), /^pitr-drill-20260723T120000Z$/);
});

test("runDrill creates, waits, probes, deletes with fakes", async () => {
  const calls = [];
  const execFn = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args[0] === "branches" && args[1] === "create") {
      return JSON.stringify({
        branch: {
          id: "br-drill-1",
          name: "pitr-drill-test",
          current_state: "init",
        },
      });
    }
    if (args[0] === "branches" && args[1] === "restore") return "{}";
    if (args[0] === "branches" && args[1] === "get") {
      return JSON.stringify({
        branch: {
          id: "br-drill-1",
          name: "pitr-drill-test",
          current_state: "ready",
          logical_size: 1000,
        },
      });
    }
    if (args[0] === "connection-string") {
      return "postgresql://u:p@ep-test.neon.tech/neondb?sslmode=require\n";
    }
    if (cmd === "psql") {
      return " pitr_drill \n-----------\n         1\n";
    }
    if (args[0] === "branches" && args[1] === "delete") {
      return JSON.stringify({ branch: { id: "br-drill-1" } });
    }
    throw new Error(`unexpected: ${cmd} ${args.join(" ")}`);
  };

  const receipt = await runDrill(
    {
      projectId: NONPROD_PROJECT_ID(),
      parent: "main",
      minutesAgo: 5,
      keep: false,
      allowProdBranch: false,
      skipConnect: false,
    },
    {
      execFn,
      sleepFn: () => {},
      now: new Date("2026-07-23T12:00:00.000Z"),
    },
  );

  assert.equal(receipt.ok, true);
  assert.equal(receipt.projectId, NONPROD_PROJECT_ID());
  assert.ok(receipt.steps.some((s) => s.step === "created"));
  assert.ok(receipt.steps.some((s) => s.step === "ready"));
  assert.ok(receipt.steps.some((s) => s.step === "connect" && s.ok));
  assert.ok(receipt.steps.some((s) => s.step === "deleted"));
  assert.ok(calls.some((c) => c[0] === "neonctl" && c.includes("create")));
  assert.ok(calls.some((c) => c[0] === "neonctl" && c.includes("delete")));
});

test("runDrill refuses prod without flag", async () => {
  await assert.rejects(
    () =>
      runDrill({
        projectId: PROD_PROJECT_ID(),
        parent: "main",
        minutesAgo: 5,
        keep: false,
        allowProdBranch: false,
        skipConnect: true,
      }),
    /refusing project/,
  );
});

test("runDrill dry-run plans without calling neonctl", async () => {
  let called = false;
  const receipt = await runDrill(
    {
      projectId: NONPROD_PROJECT_ID(),
      parent: "main",
      minutesAgo: 5,
      keep: false,
      allowProdBranch: false,
      skipConnect: false,
      dryRun: true,
    },
    {
      execFn: () => {
        called = true;
        throw new Error("should not call exec in dry-run");
      },
      now: new Date("2026-07-23T12:00:00.000Z"),
    },
  );
  assert.equal(receipt.ok, true);
  assert.equal(receipt.dryRun, true);
  assert.equal(called, false);
  assert.ok(receipt.steps.some((s) => s.step === "dry-run"));
  assert.ok(receipt.steps.some((s) => s.step === "plan"));
});

test("runDrill deletes orphan branch when wait fails", async () => {
  const calls = [];
  const execFn = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args[0] === "branches" && args[1] === "create") {
      return JSON.stringify({
        branch: { id: "br-orphan", name: "pitr-drill-orphan", current_state: "init" },
      });
    }
    if (args[0] === "branches" && args[1] === "get") {
      return JSON.stringify({
        branch: { id: "br-orphan", name: "pitr-drill-orphan", current_state: "init" },
      });
    }
    if (args[0] === "branches" && args[1] === "delete") {
      return JSON.stringify({ branch: { id: "br-orphan" } });
    }
    throw new Error(`unexpected: ${cmd} ${args.join(" ")}`);
  };

  await assert.rejects(
    () =>
      runDrill(
        {
          projectId: NONPROD_PROJECT_ID(),
          parent: "main",
          minutesAgo: 5,
          keep: false,
          allowProdBranch: false,
          skipConnect: true,
        },
        {
          execFn,
          // zero attempts effectively: waitBranchReady will call get once then fail
          // after attempts loop — inject short path by throwing from get after create
          sleepFn: () => {},
          now: new Date("2026-07-23T12:00:00.000Z"),
        },
      ),
    /not ready/,
  );

  // Force wait to fail quickly: the default is 30 attempts. Override by
  // making get throw after create so we still hit cleanup... Actually the
  // current wait uses 30 attempts × sleep. With sleepFn no-op that's still
  // 30 get calls then throw. That's fine for the unit test.
  assert.ok(calls.some((c) => c[0] === "neonctl" && c.includes("create")));
  assert.ok(calls.some((c) => c[0] === "neonctl" && c.includes("delete")));
});

test("runDrill restores only its child from the named parent timestamp", async () => {
  for (const restoreFails of [false, true]) {
    const calls = [];
    const execFn = (cmd, args) => {
      assert.equal(cmd, "neonctl");
      calls.push(args);
      if (args[1] === "create") {
        assert.equal(args[args.indexOf("--parent") + 1], "selected-parent");
        return JSON.stringify({ branch: { id: "br-child", name: "pitr-drill-test" } });
      }
      if (args[1] === "restore") {
        assert.deepEqual(args, ["branches", "restore", "br-child",
          "selected-parent@2026-07-23T11:55:00Z",
          "--project-id", NONPROD_PROJECT_ID(), "--output", "json"]);
        if (restoreFails) throw new Error("restore failed");
        return "{}";
      }
      if (args[1] === "get") return JSON.stringify({ branch: { current_state: "ready" } });
      if (args[1] === "delete") return "{}";
      throw new Error("unexpected command");
    };
    const result = runDrill({ ...parseArgs([]), parent: "selected-parent", skipConnect: true },
      { execFn, sleepFn: () => {}, now: new Date("2026-07-23T12:00:00Z") });
    if (restoreFails) await assert.rejects(result, /restore failed/);
    else assert.equal((await result).ok, true);
    assert.deepEqual(calls.map((args) => args[1]), restoreFails
      ? ["create", "get", "restore", "delete"]
      : ["create", "get", "restore", "get", "delete"]);
  }
});

test("runDrill renders unknown logical size and preserves kept children", async () => {
  for (const logicalSize of [undefined, null, 0]) {
    for (const keep of [false, true]) {
      let deleted = false;
      const receipt = await runDrill({ ...parseArgs([]), keep, skipConnect: true }, {
        execFn: (cmd, args) => {
          assert.equal(cmd, "neonctl");
          if (args[1] === "create") return JSON.stringify({ branch: { id: "br-child" } });
          if (args[1] === "restore") return "{}";
          if (args[1] === "get") return JSON.stringify({ branch: {
            current_state: "ready", logical_size: logicalSize,
          } });
          if (args[1] === "delete") { deleted = true; return "{}"; }
          throw new Error("unexpected command");
        },
        sleepFn: () => {},
      });
      const rendered = JSON.parse(JSON.stringify(receipt));
      assert.equal(rendered.ok, true);
      assert.deepEqual(rendered.steps.find((step) => step.step === "ready"), {
        step: "ready", state: "ready", logicalSize: logicalSize ?? "unknown",
      });
      if (keep) {
        assert.ok(rendered.steps.some((step) => step.step === "kept"));
        assert.throws(() => JSON.stringify(receipt, () => { throw new Error("render failed"); }), /render failed/);
      }
      assert.equal(deleted, !keep);
    }
  }
});
