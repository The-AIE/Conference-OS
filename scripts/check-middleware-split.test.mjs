/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { evaluateSources } from "./check-middleware-split.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("identical declarations pass, including trailing whitespace and CRLF", () => {
  const base = "export function alpha() {\n  return 1;  \r\n}\r\n";
  const after = "export function alpha() {\n  return 1;\n}\n";
  const result = evaluateSources(base, [{ name: "src/middleware.ts", source: after }]);
  assert.equal(result.status, "ok");
  assert.equal(result.baseCount, 1);
  assert.deepEqual(result.names, ["alpha"]);
});

test("comment-only declaration edits pass while executable edits still fail", () => {
  const base = `function compilePattern() {
  // Historical explanation.
  return 1;
}
`;
  const commentOnly = `function compilePattern() {
  // Explain the current invariant.
  return 1;
}
`;
  const same = evaluateSources(base, [
    { name: "src/lib/middleware/routes.ts", source: commentOnly },
  ]);
  assert.equal(same.status, "ok");

  const changed = evaluateSources(base, [
    {
      name: "src/lib/middleware/routes.ts",
      source: commentOnly.replace("return 1", "return 2"),
    },
  ]);
  assert.equal(changed.status, "mismatch");

  for (const [before, after] of [
    ["function value() { return /a\\/\\/b/; }", "function value() { return /a\\/\\/c/; }"],
    ["function value() { return `a ${1} // first`; }", "function value() { return `a ${1} // second`; }"],
  ]) {
    const result = evaluateSources(before, [
      { name: "src/lib/middleware/routes.ts", source: after },
    ]);
    assert.equal(result.status, "mismatch");
  }
});

test("a one-character body change names the declaration and does not pass", () => {
  const base = "function compilePattern() {\n  return 1;\n}\n";
  const after = "function compilePattern() {\n  return 2;\n}\n";
  const result = evaluateSources(base, [{ name: "src/lib/middleware/routes.ts", source: after }]);
  assert.equal(result.status, "mismatch");
  assert.equal(result.baseCount, 1);
  assert.ok(result.problems.some((problem) => problem.includes("compilePattern")));
});

test("a new declaration, a missing declaration, and a duplicate are mismatches", () => {
  const base = "const A = 1;\nfunction b() {}\n";
  const added = evaluateSources(base, [
    { name: "src/middleware.ts", source: "const A = 1;\nfunction b() {}\nfunction extra() {}\n" },
  ]);
  assert.equal(added.status, "mismatch");
  assert.ok(added.problems.some((problem) => problem.includes("extra")));

  const missing = evaluateSources(base, [
    { name: "src/middleware.ts", source: "const A = 1;\n" },
  ]);
  assert.equal(missing.status, "mismatch");
  assert.ok(missing.problems.some((problem) => problem.includes("b")));

  const duplicated = evaluateSources(base, [
    { name: "src/middleware.ts", source: "const A = 1;\nfunction b() {}\n" },
    { name: "src/lib/middleware/routes.ts", source: "function b() {}\n" },
  ]);
  assert.equal(duplicated.status, "mismatch");
  assert.ok(duplicated.problems.some((problem) => problem.includes("b") && problem.includes("2")));
});

test("imports and re-exports are not new declarations", () => {
  const base = "function compilePattern() {\n  return 1;\n}\n";
  const after = `import type { NextRequest } from "next/server";
function compilePattern() {
  return 1;
}
export { compilePattern };
`;
  const result = evaluateSources(base, [{ name: "src/lib/middleware/routes.ts", source: after }]);
  assert.equal(result.status, "ok");
});

test("an unparseable file, an empty base, and an unclassified statement cannot evaluate", () => {
  const broken = evaluateSources("function {\n", [
    { name: "src/middleware.ts", source: "function {\n" },
  ]);
  assert.equal(broken.status, "cannot-evaluate");

  const empty = evaluateSources("import { x } from \"./x\";\n", [
    { name: "src/middleware.ts", source: "import { x } from \"./x\";\n" },
  ]);
  assert.equal(empty.status, "cannot-evaluate");
  assert.equal(empty.baseCount, 0);

  const namespace = evaluateSources("namespace Hidden { export const x = 1 }\n", [
    { name: "src/middleware.ts", source: "namespace Hidden { export const x = 1 }\n" },
  ]);
  assert.equal(namespace.status, "cannot-evaluate");
  assert.match(namespace.error, /unclassified/);
});

test("the Clerk if-block and the assert call are locked text, not skipped", () => {
  const base = `assertClerkProductionKeys();
const ready = true;
if (isClerkConfigured) {
  ready;
}
`;
  const same = evaluateSources(base, [{ name: "src/middleware.ts", source: base }]);
  assert.equal(same.status, "ok");

  const edited = evaluateSources(base, [
    {
      name: "src/middleware.ts",
      source: `assertClerkProductionKeys();
const ready = true;
if (isClerkConfigured) {
  ready;
  extra;
}
`,
    },
  ]);
  assert.equal(edited.status, "mismatch");
  assert.ok(edited.problems.some((problem) => problem.includes("if:isClerkConfigured")));
});

// The commit the middleware split (#373 / PR #376) was cut from. Pinned: after
// the split merged, a later merge-base holds the split file itself.
const SPLIT_BASE_SHA = "1e56d65c66771cd54ace8c60b6816838ffbd5c77";

test("the repo tree matches the pre-split middleware declarations", () => {
  const result = spawnSync(process.execPath, ["scripts/check-middleware-split.mjs", "--base", SPLIT_BASE_SHA], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
  assert.match(result.stdout, /^base-declarations: (\d+)$/m);
  const count = Number(/^base-declarations: (\d+)$/m.exec(result.stdout)?.[1]);
  assert.ok(count > 0);
  assert.match(result.stdout, /\nok\n$/);
  const names = result.stdout
    .split("\n")
    .filter((line) => line && line !== "ok" && !line.startsWith("base-declarations:"));
  assert.equal(names.length, count);
  assert.equal(new Set(names).size, count);
});


test("moved declarations preserve every eslint and TypeScript directive verbatim", () => {
  for (const directive of ["// eslint-disable-next-line no-console -- reason", "/* eslint-disable no-console */", "// eslint-disable-line no-console", "/* eslint-enable no-console */", "// @ts-ignore -- reason", "// @ts-expect-error -- reason", "// @ts-check", "// @ts-nocheck"]) {
    const plain = "function alpha() {\n  return 1;\n}\n";
    const guarded = `function alpha() {\n  ${directive}\n  return 1;\n}\n`;
    assert.equal(evaluateSources(guarded, [{ name: "part.ts", source: guarded }]).status, "ok");
    assert.equal(evaluateSources(guarded, [{ name: "part.ts", source: plain }]).status, "mismatch", `removed ${directive}`);
    assert.equal(evaluateSources(plain, [{ name: "part.ts", source: guarded }]).status, "mismatch", `added ${directive}`);
    if (directive.includes("reason")) assert.equal(evaluateSources(guarded, [{ name: "part.ts", source: guarded.replace("reason", "changed reason") }]).status, "mismatch", "directive explanation changed");
  }
});
