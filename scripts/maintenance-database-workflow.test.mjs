/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { load } from "js-yaml";

const workflow = readFileSync(".github/workflows/neon-rehearsal-cow-v2.yml", "utf8");
const dependency = "scripts/lib/maintenance-database-policy.mjs";
function pinBlocks(source) {
  const blocks = source.split(/\n      - /).filter(block => block.includes('cp scripts/neon-rehearsal-rollback.mjs '));
  assert.equal(blocks.length, 3);
  for (const block of blocks) {
    assert.ok(block.includes(`if [ -f ${dependency} ]; then`));
    assert.ok(block.includes(`cp ${dependency} "\${DEST}/lib/maintenance-database-policy.mjs"`));
    assert.ok(block.includes('chmod a-w "${DEST}/lib/maintenance-database-policy.mjs"'));
  }
  const sparse = source.split('sparse-checkout: |').slice(1).filter(block => block.split('sparse-checkout-cone-mode:')[0].includes('scripts/neon-rehearsal-rollback.mjs'));
  assert.equal(sparse.length, 1);
  assert.ok(sparse[0].split('sparse-checkout-cone-mode:')[0].includes(dependency));
  return blocks;
}

test("trusted rollback pinning includes its TLS dependency in all three jobs", () => pinBlocks(workflow));
test("pinning guard refuses each missing copy, read-only step, and sparse dependency", () => {
  const lines = workflow.split("\n");
  const targets = lines.map((line, index) => line.includes("maintenance-database-policy.mjs") && !line.includes("if [") ? index : -1).filter(index => index >= 0);
  assert.equal(targets.length, 7);
  for (const index of targets) assert.throws(() => pinBlocks(lines.filter((_, i) => i !== index).join("\n")));
});
test("pinned dependency is read-only and old trusted revisions remain usable", (t) => {
  for (const block of pinBlocks(workflow)) {
    const root = mkdtempSync(path.join(tmpdir(), "cos-policy-pin-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dest = path.join(root, "pinned"); mkdirSync(path.join(dest, "lib"), { recursive: true });
    const shell = block.slice(block.indexOf(`if [ -f ${dependency}`), block.indexOf("fi", block.indexOf(`if [ -f ${dependency}`)) + 2);
    const run = () => execFileSync("bash", ["-euo", "pipefail", "-c", shell], { cwd: root, env: { ...process.env, DEST: dest } });
    run(); assert.equal(existsSync(path.join(dest, "lib/maintenance-database-policy.mjs")), false);
    mkdirSync(path.join(root, "scripts/lib"), { recursive: true });
    writeFileSync(path.join(root, dependency), "export const verified = true;\n");
    run();
    const copied = path.join(dest, "lib/maintenance-database-policy.mjs");
    assert.equal(readFileSync(copied, "utf8"), "export const verified = true;\n");
    assert.equal(statSync(copied).mode & 0o222, 0);
  }
});

function assertV2ActionsAndSecrets(doc) {
  // Pinned upload v7 / download v8 use ACTIONS_RUNTIME_TOKEN for same-run
  // artifacts. actions:read is needed only for download's github-token mode.
  // See download-artifact@9000827 README "Download Artifacts from other
  // Workflow Runs or Repositories" and both pinned dist clients' getRuntimeToken.
  const permissions = { contents: "read", "pull-requests": "read" };
  assert.deepEqual(doc.permissions, permissions);
  const artifacts = {};
  for (const [id, job] of Object.entries(doc.jobs)) {
    assert.deepEqual(job.permissions ?? doc.permissions, permissions);
    artifacts[id] = [];
    for (const step of job.steps) {
      const action = step.uses?.split("@")[0];
      if (!["actions/upload-artifact", "actions/download-artifact"].includes(action)) continue;
      const download = action === "actions/download-artifact";
      assert.equal(step.uses, `${action}@${download ? "9000827ccba6bdab643e8b6fd33ac0654aef8333" : "cf430e030ddbb5b0abf93d22962f4752f3646cd9"}`);
      assert.deepEqual(Object.keys(step.with).sort(), download
        ? ["name", "path"] : ["if-no-files-found", "name", "path", "retention-days"]);
      artifacts[id].push(download ? "download" : "upload");
    }
  }
  assert.deepEqual(artifacts, {
    provision: ["upload", "upload"], apply: ["upload", "upload"], rehearse: [],
    verify: ["download", "download", "download", "upload"], cleanup: ["upload"],
  });
  const allowed = ["NEON_API_KEY", "NEON_PROJECT_ID"];
  assert.deepEqual(Object.keys(doc.on.workflow_call.secrets).sort(), allowed);
  function walk(value) {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (key === "uses") assert.match(child, /^[^/]+\/[^@]+@[0-9a-f]{40}$/);
      if (key === "secrets") assert.notEqual(child, "inherit");
      if (typeof child === "string") {
        for (const expression of child.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
          if (!/\bsecrets\b/.test(expression[1])) continue;
          assert.match(expression[1].trim(), /^secrets\.(?:NEON_API_KEY|NEON_PROJECT_ID|GITHUB_TOKEN)$/);
        }
      } else walk(child);
    }
  }
  walk(doc);
}

test("v2 pins every action and permits only the existing named secrets", () => {
  assertV2ActionsAndSecrets(load(workflow));
});

test("v2 artifact flow keeps same-run authentication and minimum token permissions", () => {
  assertV2ActionsAndSecrets(load(workflow));
});

test("v2 artifact contract rejects permission escalation and cross-run authentication", () => {
  const original = load(workflow);
  const mutations = [
    doc => { delete doc.permissions; },
    doc => { doc.permissions.actions = "write"; },
    doc => { doc.permissions.actions = "read"; },
    doc => { doc.permissions.contents = "write"; },
  ];
  for (const id of Object.keys(original.jobs)) {
    for (const permissions of ["write-all", { actions: "write" }, { contents: "write" }]) {
      mutations.push(doc => { doc.jobs[id].permissions = permissions; });
    }
    for (const [index, step] of original.jobs[id].steps.entries()) {
      if (!step.uses?.startsWith("actions/download-artifact@")) continue;
      for (const key of ["github-token", "repository", "run-id"]) {
        mutations.push(doc => { doc.jobs[id].steps[index].with[key] = "unexpected"; });
      }
      mutations.push(doc => { doc.jobs[id].steps[index].uses = step.uses.replace(/@.*/, `@${"a".repeat(40)}`); });
    }
  }
  for (const mutate of mutations) {
    const doc = structuredClone(original);
    mutate(doc);
    assert.throws(() => assertV2ActionsAndSecrets(doc));
  }
});

test("v2 rejects mutable action references and extra or inherited secrets", () => {
  const original = load(workflow);
  for (const [jobId, job] of Object.entries(original.jobs)) {
    for (const [index, step] of job.steps.entries()) {
      if (!step.uses) continue;
      for (const ref of ["main", "v7", "abcdef0"]) {
        const doc = structuredClone(original);
        doc.jobs[jobId].steps[index].uses = step.uses.replace(/@.*/, `@${ref}`);
        assert.throws(() => assertV2ActionsAndSecrets(doc));
      }
    }
  }
  for (const mutation of [
    doc => { doc.on.workflow_call.secrets.EXTRA = { required: true }; },
    doc => { doc.jobs.apply.secrets = "inherit"; },
    doc => { doc.jobs.apply.env.EXTRA = "${{ secrets.EXTRA }}"; },
    doc => { doc.jobs.apply.env.EXTRA = "${{ secrets['EXTRA'] }}"; },
  ]) {
    const doc = structuredClone(original);
    mutation(doc);
    assert.throws(() => assertV2ActionsAndSecrets(doc));
  }
});

function assertRehearsalHistory(doc) {
  const steps = doc.jobs.rehearse.steps;
  const checkout = steps.find(step => step.with?.ref === "refs/pull/${{ github.event.pull_request.number }}/merge");
  assert.ok(checkout, "rehearsal must test the PR merge ref");
  assert.equal(checkout.with["fetch-depth"], 0, "main-reachable baseline guards require complete history at checkout");
  assert.equal(checkout.with["persist-credentials"], false);
}

test("v2 rehearsal checkout supplies main history without persistent credentials", () => {
  assertRehearsalHistory(load(workflow));
});

test("v2 rehearsal history contract rejects shallow checkout and persistent credentials", () => {
  for (const patch of [{ "fetch-depth": 1 }, { "fetch-depth": undefined }, { "persist-credentials": true }]) {
    const doc = load(workflow);
    const checkout = doc.jobs.rehearse.steps.find(step => step.with?.ref === "refs/pull/${{ github.event.pull_request.number }}/merge");
    Object.assign(checkout.with, patch);
    assert.throws(() => assertRehearsalHistory(doc));
  }
});
