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

// CLI operation fixtures accompany the branch fixtures below.
function withOperations(execFn, calls) {
  let childId;
  let timestamp;
  return (cmd, args) => {
    if (args[0] === "operations") {
      calls.push([cmd, ...args]);
      return JSON.stringify([
      { id: "op-create", branch_id: childId, status: "finished" },
      ...(timestamp ? [{ id: "op-restore", branch_id: childId, status: "finished" }] : []),
      ]);
    }
    const result = execFn(cmd, args);
    if (args[1] === "create") childId = JSON.parse(result).branch.id;
    if (args[1] === "restore") timestamp = args[3].split("@")[1];
    if (args[1] === "get" && args[2] === childId && timestamp) {
      const data = JSON.parse(result);
      data.branch.parent_timestamp = timestamp;
      return JSON.stringify(data);
    }
    return result;
  };
}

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
    if (args[0] === "branches" && args[1] === "get" && args[2] === "main") {
      return JSON.stringify({ branch: { id: "br-parent-main", name: "main" } });
    }
    if (args[0] === "branches" && args[1] === "create") {
      return JSON.stringify({
        branch: {
          id: "br-drill-1",
          name: "pitr-drill-20260723T120000Z", parent_id: "br-parent-main",
          current_state: "init",
        },
      });
    }
    if (args[0] === "branches" && args[1] === "restore") {
      return JSON.stringify({ branch: { id: "br-drill-1", name: "pitr-drill-20260723T120000Z", parent_id: "br-parent-main" } });
    }
    if (args[0] === "branches" && args[1] === "get") {
      return JSON.stringify({
        branch: {
          id: "br-drill-1",
          name: "pitr-drill-20260723T120000Z", parent_id: "br-parent-main",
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
      execFn: withOperations(execFn, calls),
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
  assert.deepEqual(calls.slice(0, 5), [
    [
      "neonctl",
      "branches",
      "get",
      "main",
      "--project-id",
      NONPROD_PROJECT_ID(),
      "--output",
      "json",
    ],
    [
      "neonctl",
      "branches",
      "create",
      "--project-id",
      NONPROD_PROJECT_ID(),
      "--name",
      "pitr-drill-20260723T120000Z",
      "--parent",
      "br-parent-main",
      "--output",
      "json",
    ],
    ["neonctl", "branches", "get", "br-drill-1", "--project-id", NONPROD_PROJECT_ID(), "--output", "json"],
    ["neonctl", "operations", "list", "--project-id", NONPROD_PROJECT_ID(), "--limit", "1000", "--output", "json"],
    [
      "neonctl",
      "branches",
      "restore",
      "br-drill-1",
      "br-parent-main@2026-07-23T11:55:00Z",
      "--project-id",
      NONPROD_PROJECT_ID(),
      "--output",
      "json",
    ],
  ]);
  assert.ok(calls.some((c) => c[0] === "neonctl" && c.includes("delete")));
});

test("runDrill anchors a non-default named parent and timestamp", async () => {
  const calls = [];
  const execFn = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args[0] === "branches" && args[1] === "get" && args[2] === "release-candidate") {
      return JSON.stringify({ branch: { id: "br-parent-release", name: "release-candidate" } });
    }
    if (args[0] === "branches" && args[1] === "create") {
      return JSON.stringify({ branch: { id: "br-drill-nondefault", name: "pitr-drill-20260723T120000Z", parent_id: "br-parent-release" } });
    }
    if (args[0] === "branches" && args[1] === "restore") {
      return JSON.stringify({ branch: { id: "br-drill-nondefault", name: "pitr-drill-20260723T120000Z", parent_id: "br-parent-release" } });
    }
    if (args[0] === "branches" && args[1] === "get") {
      return JSON.stringify({
        branch: { id: "br-drill-nondefault", name: "pitr-drill-20260723T120000Z", parent_id: "br-parent-release", current_state: "ready" },
      });
    }
    if (args[0] === "branches" && args[1] === "delete") {
      return JSON.stringify({ branch: { id: "br-drill-nondefault" } });
    }
    throw new Error(`unexpected: ${cmd} ${args.join(" ")}`);
  };

  await runDrill(
    {
      projectId: NONPROD_PROJECT_ID(),
      parent: "release-candidate",
      minutesAgo: 15,
      keep: false,
      allowProdBranch: false,
      skipConnect: true,
    },
    {
      execFn: withOperations(execFn, calls),
      sleepFn: () => {},
      now: new Date("2026-07-23T12:00:00.000Z"),
    },
  );

  const createCall = calls.find((call) => call[1] === "branches" && call[2] === "create");
  assert.deepEqual(createCall?.slice(createCall.indexOf("--parent"), -2), [
    "--parent",
    "br-parent-release",
  ]);
  assert.ok(
    calls.some(
      (call) =>
        call[1] === "branches" &&
        call[2] === "restore" &&
        call[3] === "br-drill-nondefault" &&
        call[4] === "br-parent-release@2026-07-23T11:45:00Z",
    ),
  );
  assert.equal(
    calls.some((call) => call.includes("2026-07-23T11:45:00Z") && !call.includes("br-parent-release@2026-07-23T11:45:00Z")),
    false,
  );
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
    if (args[0] === "branches" && args[1] === "get" && args[2] === "main") {
      return JSON.stringify({ branch: { id: "br-parent-main", name: "main" } });
    }
    if (args[0] === "branches" && args[1] === "create") {
      return JSON.stringify({
        branch: { id: "br-orphan", name: "pitr-drill-20260723T120000Z", parent_id: "br-parent-main", current_state: "init" },
      });
    }
    if (args[0] === "branches" && args[1] === "restore") {
      return JSON.stringify({ branch: { id: "br-orphan", name: "pitr-drill-20260723T120000Z", parent_id: "br-parent-main" } });
    }
    if (args[0] === "branches" && args[1] === "get") {
      return JSON.stringify({
        branch: { id: "br-orphan", name: "pitr-drill-20260723T120000Z", parent_id: "br-parent-main", current_state: "init" },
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
          execFn: withOperations(execFn, calls),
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

test("runDrill deletes the created branch when timestamp restore fails", async () => {
  const calls = [];
  const execFn = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args[0] === "branches" && args[1] === "get" && args[2] === "release-candidate") {
      return JSON.stringify({ branch: { id: "br-parent-release", name: "release-candidate" } });
    }
    if (args[0] === "branches" && args[1] === "create") {
      return JSON.stringify({ branch: { id: "br-partial", name: "pitr-drill-20260723T120000Z", parent_id: "br-parent-release" } });
    }
    if (args[0] === "branches" && args[1] === "get") {
      return JSON.stringify({ branch: { id: "br-partial", name: "pitr-drill-20260723T120000Z",
        parent_id: "br-parent-release", current_state: "ready" } });
    }
    if (args[0] === "branches" && args[1] === "restore") {
      throw new Error("timestamp is outside history window");
    }
    if (args[0] === "branches" && args[1] === "delete") {
      return JSON.stringify({ branch: { id: "br-partial" } });
    }
    throw new Error(`unexpected: ${cmd} ${args.join(" ")}`);
  };

  await assert.rejects(
    () =>
      runDrill(
        {
          projectId: NONPROD_PROJECT_ID(),
          parent: "release-candidate",
          minutesAgo: 15,
          keep: false,
          allowProdBranch: false,
          skipConnect: true,
        },
        {
          execFn: withOperations(execFn, calls),
          sleepFn: () => {},
          now: new Date("2026-07-23T12:00:00.000Z"),
        },
      ),
    /timestamp is outside history window/,
  );

  const deleteCall = calls.find((call) => call[1] === "branches" && call[2] === "delete");
  assert.deepEqual(deleteCall?.slice(0, 4), ["neonctl", "branches", "delete", "br-partial"]);
});

test("runDrill deletes the created branch when restore fails despite --keep", async () => {
  const calls = [];
  const execFn = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args[0] === "branches" && args[1] === "get" && args[2] === "release-candidate") {
      return JSON.stringify({
        branch: {
          id: "br-parent-release",
          name: "release-candidate",
          project_id: NONPROD_PROJECT_ID(),
        },
      });
    }
    if (args[0] === "branches" && args[1] === "create") {
      return JSON.stringify({ branch: { id: "br-partial-keep", name: "pitr-drill-20260723T120000Z", parent_id: "br-parent-release" } });
    }
    if (args[0] === "branches" && args[1] === "get") {
      return JSON.stringify({ branch: { id: "br-partial-keep", name: "pitr-drill-20260723T120000Z",
        parent_id: "br-parent-release", current_state: "ready" } });
    }
    if (args[0] === "branches" && args[1] === "restore") {
      throw new Error("timestamp is outside history window");
    }
    if (args[0] === "branches" && args[1] === "delete") {
      return JSON.stringify({ branch: { id: "br-partial-keep" } });
    }
    throw new Error(`unexpected: ${cmd} ${args.join(" ")}`);
  };

  await assert.rejects(
    () =>
      runDrill(
        {
          projectId: NONPROD_PROJECT_ID(),
          parent: "release-candidate",
          minutesAgo: 15,
          keep: true,
          allowProdBranch: false,
          skipConnect: true,
        },
        {
          execFn: withOperations(execFn, calls),
          sleepFn: () => {},
          now: new Date("2026-07-23T12:00:00.000Z"),
        },
      ),
    /timestamp is outside history window/,
  );

  const deleteCall = calls.find((call) => call[1] === "branches" && call[2] === "delete");
  assert.deepEqual(deleteCall?.slice(0, 4), ["neonctl", "branches", "delete", "br-partial-keep"]);
  assert.equal(calls.some((call) => call.includes("connection-string")), false);
});

test("runDrill keeps a verified child after successful restore with --keep", async () => {
  const calls = [];
  const execFn = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args[0] === "branches" && args[1] === "get" && args[2] === "main") {
      return JSON.stringify({
        branch: { id: "br-parent-main", name: "main", project_id: NONPROD_PROJECT_ID() },
      });
    }
    if (args[0] === "branches" && args[1] === "create") {
      return JSON.stringify({ branch: { id: "br-kept", name: "pitr-drill-20260723T120000Z", parent_id: "br-parent-main" } });
    }
    if (args[0] === "branches" && args[1] === "restore") {
      return JSON.stringify({ branch: { id: "br-kept", name: "pitr-drill-20260723T120000Z", parent_id: "br-parent-main" } });
    }
    if (args[0] === "branches" && args[1] === "get") {
      return JSON.stringify({
        branch: { id: "br-kept", name: "pitr-drill-20260723T120000Z", parent_id: "br-parent-main", current_state: "ready" },
      });
    }
    throw new Error(`unexpected: ${cmd} ${args.join(" ")}`);
  };

  const receipt = await runDrill(
    {
      projectId: NONPROD_PROJECT_ID(),
      parent: "main",
      minutesAgo: 5,
      keep: true,
      allowProdBranch: false,
      skipConnect: true,
    },
    {
      execFn: withOperations(execFn, calls),
      sleepFn: () => {},
      now: new Date("2026-07-23T12:00:00.000Z"),
    },
  );

  assert.equal(receipt.ok, true);
  assert.ok(receipt.steps.some((step) => step.step === "restored"));
  assert.ok(receipt.steps.some((step) => step.step === "ready"));
  assert.deepEqual(receipt.steps.find((step) => step.step === "kept"), {
    step: "kept",
    branch: "br-kept",
  });
  assert.equal(calls.some((call) => call.includes("delete")), false);
});

for (const lookupCase of [
  {
    name: "lookup failure",
    response: () => {
      throw new Error("sensitive lookup payload");
    },
    error: /parent branch lookup failed/,
    absent: "sensitive lookup payload",
  },
  {
    name: "malformed JSON",
    response: () => "not-json-sensitive-payload",
    error: /invalid JSON/,
    absent: "sensitive-payload",
  },
  {
    name: "missing id",
    response: () => JSON.stringify({
      branch: { name: "release-candidate", project_id: NONPROD_PROJECT_ID() },
    }),
    error: /no branch id/,
  },
  {
    name: "project mismatch",
    response: () => JSON.stringify({
      branch: { id: "br-wrong-project", name: "release-candidate", project_id: "project-other" },
    }),
    error: /different project/,
    absent: "project-other",
  },
  {
    name: "name mismatch",
    response: () => JSON.stringify({
      branch: { id: "br-wrong-name", name: "main", project_id: NONPROD_PROJECT_ID() },
    }),
    error: /different branch name/,
    absent: "main",
  },
]) {
  test(`runDrill rejects parent ${lookupCase.name} before branch creation`, async () => {
    const calls = [];
    const execFn = (cmd, args) => {
      calls.push([cmd, ...args]);
      if (args[0] === "branches" && args[1] === "get") {
        return lookupCase.response();
      }
      throw new Error(`unexpected mutation: ${cmd} ${args.join(" ")}`);
    };

    let failure;
    try {
      await runDrill(
        {
          projectId: NONPROD_PROJECT_ID(),
          parent: "release-candidate",
          minutesAgo: 15,
          keep: false,
          allowProdBranch: false,
          skipConnect: true,
        },
        {
          execFn: withOperations(execFn, calls),
          sleepFn: () => {},
          now: new Date("2026-07-23T12:00:00.000Z"),
        },
      );
    } catch (err) {
      failure = err;
    }

    assert.ok(failure instanceof Error);
    assert.match(failure.message, lookupCase.error);
    if (lookupCase.absent) assert.equal(failure.message.includes(lookupCase.absent), false);
    assert.equal(
      calls.some((call) => call[1] === "branches" && call[2] === "create"),
      false,
    );
  });
}
