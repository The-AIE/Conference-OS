/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

// #2145: GitHub moves the `ubuntu-latest` label to Ubuntu 26 beginning
// 2026-10-19 (actions/runner-images#14748). Every workflow pins an explicit
// image so the runner changes only when we bump it. Mutation proof: put
// `runs-on: ubuntu-latest` back in any workflow and this test fails.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const WORKFLOWS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  ".github",
  "workflows"
);

export const PINNED_RUNNER = "ubuntu-24.04";
const FLOATING_LABEL = /\bubuntu-latest\b/;
const RUNS_ON = /^\s*runs-on:\s*(.+?)\s*$/gm;

export function findFloatingRunners(source) {
  const hits = [];
  for (const match of source.matchAll(RUNS_ON)) {
    const value = match[1];
    if (FLOATING_LABEL.test(value)) {
      const line = source.slice(0, match.index).split("\n").length;
      hits.push({ line, value });
    }
  }
  return hits;
}

async function workflowFiles() {
  const entries = await readdir(WORKFLOWS_DIR);
  return entries.filter((f) => /\.ya?ml$/.test(f)).sort();
}

test("every workflow pins its runner image instead of ubuntu-latest", async () => {
  const files = await workflowFiles();
  assert.ok(files.length > 0, "expected workflows under .github/workflows");

  const offenders = [];
  for (const file of files) {
    const source = await readFile(path.join(WORKFLOWS_DIR, file), "utf8");
    for (const hit of findFloatingRunners(source)) {
      offenders.push(`.github/workflows/${file}:${hit.line} runs-on: ${hit.value}`);
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `Floating runner label found; pin to ${PINNED_RUNNER} (#2145):\n${offenders.join("\n")}`
  );
});

test("findFloatingRunners catches the label in scalar and expression forms", () => {
  assert.deepEqual(findFloatingRunners("jobs:\n  a:\n    runs-on: ubuntu-24.04\n"), []);
  assert.equal(findFloatingRunners("    runs-on: ubuntu-latest\n").length, 1);
  assert.equal(
    findFloatingRunners("    runs-on: ${{ matrix.os || 'ubuntu-latest' }}\n").length,
    1
  );
  assert.equal(findFloatingRunners("    runs-on: [self-hosted, ubuntu-latest]\n").length, 1);
});
