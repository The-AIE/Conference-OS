/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  FREEZE_LABEL,
  parseArgs,
  evaluateFreezeState,
  parseCliJson,
  stripAnsi,
  main,
} from "./check-freeze-window.mjs";

test("FREEZE_LABEL matches staged-promotion-pipeline.md", () => {
  assert.equal(FREEZE_LABEL, "freeze:live-event");
});

test("parseArgs defaults and override requires authorizer", () => {
  assert.equal(parseArgs([]).label, FREEZE_LABEL);
  assert.equal(parseArgs(["--json"]).json, true);
  assert.throws(() => parseArgs(["--override"]), /authorizer/);
  const o = parseArgs(["--override", "--authorizer", "mark"]);
  assert.equal(o.override, true);
  assert.equal(o.authorizer, "mark");
});

test("evaluateFreezeState clear when no issues", () => {
  const r = evaluateFreezeState([], { label: FREEZE_LABEL });
  assert.equal(r.state, "clear");
  assert.equal(r.go, true);
  assert.equal(r.freezeActive, false);
});

test("evaluateFreezeState active blocks go", () => {
  const r = evaluateFreezeState(
    [{ number: 1, title: "Event week freeze", url: "https://example/1" }],
    { label: FREEZE_LABEL },
  );
  assert.equal(r.state, "active");
  assert.equal(r.go, false);
  assert.equal(r.freezeActive, true);
});

test("evaluateFreezeState override with authorizer allows go", () => {
  const r = evaluateFreezeState(
    [{ number: 1, title: "Event week freeze", url: "https://example/1" }],
    { label: FREEZE_LABEL, override: true, authorizer: "mark" },
  );
  assert.equal(r.state, "overridden");
  assert.equal(r.go, true);
  assert.equal(r.overridden, true);
});

test("parseCliJson tolerates ANSI color around JSON arrays", () => {
  const colored = "\u001b[1;37m[\u001b[m\u001b[1;37m]\u001b[m\n";
  assert.deepEqual(parseCliJson(colored), []);
  assert.equal(stripAnsi("\u001b[31mred\u001b[0m"), "red");
});

test("main exits 0 when clear", async () => {
  const code = await main(["--json"], {
    listIssues: () => [],
  });
  assert.equal(code, 0);
});

test("main exits 2 when freeze active", async () => {
  const code = await main([], {
    listIssues: () => [{ number: 9, title: "freeze", url: "u" }],
  });
  assert.equal(code, 2);
});

test("main exits 0 when overridden", async () => {
  const code = await main(["--override", "--authorizer", "ops"], {
    listIssues: () => [{ number: 9, title: "freeze", url: "u" }],
  });
  assert.equal(code, 0);
});
