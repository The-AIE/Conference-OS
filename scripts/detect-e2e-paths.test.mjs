/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  E2E_PATH_PATTERN,
  classifyChangedFiles,
  formatGithubOutput,
} from "./detect-e2e-paths.mjs";

const workflow = readFileSync(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf8"
);
const detectorScript = fileURLToPath(
  new URL("./detect-e2e-paths.mjs", import.meta.url)
);

/**
 * Run the same CLI the workflow pipes changed files into.
 * @param {string[]} files
 */
function runDetector(files) {
  const dir = mkdtempSync(join(tmpdir(), "detect-e2e-paths-"));
  const githubOutput = join(dir, "github-output");
  writeFileSync(githubOutput, "");
  const result = spawnSync(process.execPath, [detectorScript], {
    encoding: "utf8",
    input: files.join("\n") + "\n",
    env: { ...process.env, GITHUB_OUTPUT: githubOutput },
  });
  const output = readFileSync(githubOutput, "utf8");
  rmSync(dir, { recursive: true, force: true });
  return { ...result, githubOutput: output };
}

test("the workflow calls this script and does not keep a second PATTERN copy", () => {
  assert.match(workflow, /node scripts\/detect-e2e-paths\.mjs/);
  assert.doesNotMatch(workflow, /\bPATTERN=/);
  assert.doesNotMatch(workflow, /\bPERF_PATTERN=/);
  assert.match(
    workflow,
    /persist-credentials: false/,
    "detect-e2e-paths checkout must not persist credentials (#1538)"
  );
  assert.match(
    workflow,
    /http\.https:\/\/github\.com\/\.extraheader/,
    "detect-e2e-paths origin fetches must use an in-memory extraheader after persist-credentials: false"
  );
});

test("a changed-file list of only .github/workflows/ci.yml emits e2e=true (#1407)", () => {
  const classified = classifyChangedFiles([".github/workflows/ci.yml"]);
  assert.equal(classified.e2e, true);
  assert.equal(classified.lighthouse, false);
  assert.equal(
    formatGithubOutput(classified),
    "e2e=true\nlighthouse=false\n"
  );

  const cli = runDetector([".github/workflows/ci.yml"]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.githubOutput, /^e2e=true$/m);
  assert.match(cli.githubOutput, /^lighthouse=false$/m);
  assert.match(cli.stdout, /build-e2e required/);
});

test("a changed-file list of only docs/** emits e2e=false (#648)", () => {
  const docsOnly = [
    "docs/README.md",
    "docs/runbooks/merge-cadence.md",
    "docs/BACKLOG.md",
  ];
  const classified = classifyChangedFiles(docsOnly);
  assert.equal(classified.e2e, false);
  assert.equal(classified.lighthouse, false);
  assert.equal(
    formatGithubOutput(classified),
    "e2e=false\nlighthouse=false\n"
  );

  const cli = runDetector(docsOnly);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.githubOutput, /^e2e=false$/m);
  assert.match(cli.githubOutput, /^lighthouse=false$/m);
  assert.match(cli.stdout, /build-e2e skipped/);
});

test("a changed-file list of only scripts/detect-e2e-paths.mjs emits e2e=true", () => {
  const classified = classifyChangedFiles(["scripts/detect-e2e-paths.mjs"]);
  assert.equal(classified.e2e, true);
  assert.equal(classified.lighthouse, false);
  assert.equal(
    formatGithubOutput(classified),
    "e2e=true\nlighthouse=false\n"
  );

  const cli = runDetector(["scripts/detect-e2e-paths.mjs"]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.githubOutput, /^e2e=true$/m);
  assert.match(cli.githubOutput, /^lighthouse=false$/m);
  assert.match(cli.stdout, /build-e2e required/);
});

test("scripts/playwright-ci-install.sh triggers e2e (#1428)", () => {
  assert.equal(E2E_PATH_PATTERN.test("scripts/playwright-ci-install.sh"), true);
  assert.equal(
    classifyChangedFiles(["scripts/playwright-ci-install.sh"]).e2e,
    true
  );
  // Irrelevant path stays false so a "match everything" regression fails.
  assert.equal(classifyChangedFiles(["docs/whatever.md"]).e2e, false);
});

test("disposable-stamp build control and its direct client dependency trigger e2e", () => {
  for (const file of [
    "scripts/build-disposable-stamp-guard.mjs",
    "scripts/lib/prisma-client.mjs",
  ]) {
    assert.equal(E2E_PATH_PATTERN.test(file), true, file);
    assert.equal(classifyChangedFiles([file]).e2e, true, file);
    assert.equal(classifyChangedFiles([`${file}.bak`]).e2e, false);
    assert.equal(classifyChangedFiles([file.replace(/\.mjs$/, ".test.mjs")]).e2e, false);
  }
});

test("other workflow files stay e2e-irrelevant so the #648 skip survives", () => {
  assert.equal(
    classifyChangedFiles([".github/workflows/preview-deploy.yml"]).e2e,
    false
  );
  assert.equal(
    classifyChangedFiles([".github/workflows/clerk-authz-matrix.yml"]).e2e,
    false
  );
});
