/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { assertNamedMutationKilled } from "./invoice-dispute-mutations.mjs";
const file = "tests/integration/invoice-dispute-history.integration.ts", title = "named behavioral case";
const assertion = (name, status, messages = []) => ({ title: name, fullName: `suite ${name}`, status, failureMessages: messages });
const failure = assertion(title, "failed", ["AssertionError: expected blocked seat"]);
const result = assertions => ({ status: 1, output: `${title}\nFAIL ${file}\nAssertionError`, report: {
  testResults: [{ name: `/repo/${file}`, assertionResults: assertions }],
} });
test("accepts only the exact named behavioral failure", () => {
  assert.doesNotThrow(() => assertNamedMutationKilled(result([failure, assertion("unselected", "pending")]), file, title));
  assert.doesNotThrow(() => assertNamedMutationKilled(result([assertion(title, "failed", [
    'Error: promise resolved "{ handled: true }" instead of rejecting',
  ])]), file, title));
});
test("a passing named case and failing other case cannot false-kill", () => {
  assert.throws(() => assertNamedMutationKilled(result([assertion(title, "passed"), assertion("other", "failed", ["AssertionError"])]), file, title));
});
test("rejects absent duplicate wrong-file and compilation-only results", () => {
  for (const rows of [[], [failure, failure], [assertion(title, "failed", ["SyntaxError"])], [failure, assertion("other", "passed")]]) {
    assert.throws(() => assertNamedMutationKilled(result(rows), file, title));
  }
  const wrong = result([failure]); wrong.report.testResults[0].name = "/repo/other.ts";
  assert.throws(() => assertNamedMutationKilled(wrong, file, title));
  assert.throws(() => assertNamedMutationKilled({ ...result([failure]), status: 0 }, file, title));
});

// The live source must survive ordinary failure and an uncatchable interruption.
for (const mode of ["throw", "SIGKILL"]) test(`isolated mutation leaves live source unchanged after ${mode}`, async () => {
  const { mkdtempSync, readFileSync, writeFileSync, rmSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const root = mkdtempSync(`${tmpdir()}/cos-mutation-proof-`);
  const moduleUrl = new URL("./invoice-dispute-mutations.mjs", import.meta.url).href;
  try {
    writeFileSync(`${root}/source.ts`, "original");
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { createMutationCopy } from ${JSON.stringify(moduleUrl)};
      import { writeFileSync } from "node:fs";
      const copy = createMutationCopy(${JSON.stringify(root)}, ["source.ts"]);
      writeFileSync(${JSON.stringify(root + "/copy-path")}, copy.directory);
      writeFileSync(copy.directory + "/source.ts", "mutated");
      ${mode === "throw" ? 'throw new Error("intentional failure")' : 'process.kill(process.pid, "SIGKILL")'};
    `], { encoding: "utf8" });
    if (mode === "throw") assert.equal(child.status, 1); else assert.equal(child.signal, "SIGKILL");
    assert.equal(readFileSync(`${root}/source.ts`, "utf8"), "original");
    const directory = readFileSync(`${root}/copy-path`, "utf8");
    assert.notEqual(directory, root); assert.equal(readFileSync(`${directory}/source.ts`, "utf8"), "mutated");
    rmSync(directory, { recursive: true, force: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
