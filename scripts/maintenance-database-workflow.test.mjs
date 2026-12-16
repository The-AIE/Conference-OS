/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { load } from "js-yaml";

const workflow = readFileSync(".github/workflows/neon-rehearsal-cow-v2.yml", "utf8");
const legacyWorkflow = readFileSync(".github/workflows/neon-rehearsal-cow.yml", "utf8");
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
    assert.deepEqual(job.permissions ?? doc.permissions, id === "rehearse" ? { contents: "read" } : permissions);
    artifacts[id] = [];
    for (const step of job.steps) {
      const action = step.uses?.split("@")[0];
      if (!["actions/upload-artifact", "actions/download-artifact"].includes(action)) continue;
      const download = action === "actions/download-artifact";
      assert.equal(step.uses, `${action}@${download ? "9000827ccba6bdab643e8b6fd33ac0654aef8333" : "cf430e030ddbb5b0abf93d22962f4752f3646cd9"}`);
      assert.deepEqual(Object.keys(step.with).sort(), download
        ? ["artifact-ids", "digest-mismatch", "path", "skip-decompress"] : ["if-no-files-found", "name", "path", "retention-days"]);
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

test("legacy rehearsal checkout supplies immutable split-baseline objects without credentials", () => {
  assertRehearsalHistory(load(legacyWorkflow));
});

test("legacy rehearsal history contract rejects shallow checkout and persistent credentials", () => {
  for (const patch of [{ "fetch-depth": 1 }, { "fetch-depth": undefined }, { "persist-credentials": true }]) {
    const doc = load(legacyWorkflow);
    const checkout = doc.jobs.rehearse.steps.find(step => step.with?.ref === "refs/pull/${{ github.event.pull_request.number }}/merge");
    Object.assign(checkout.with, patch);
    assert.throws(() => assertRehearsalHistory(doc));
  }
});

const containerCommand = `docker run --rm -i --cap-drop=ALL --security-opt=no-new-privileges \\
  --mount "type=bind,source=$GITHUB_WORKSPACE,target=/source,readonly" --workdir /work \\
  --env DATABASE_URL --env NODE_OPTIONS \\
  node:22-bookworm@sha256:7c400d78797d8cbe3f6bb21d2227b86af4cd24b0014cc9f62ff989cc16de988e \\
  bash -euo pipefail <<'PR_CHECKS'`;
function assertIsolatedPrExecution(doc) {
  const job = doc.jobs.rehearse;
  for (const scope of [doc, job]) for (const key of ["defaults", "container", "services"]) assert.equal(scope[key], undefined);
  assert.equal(doc.env, undefined);
  assert.equal(job.steps.length, 7);
  assert.deepEqual(job.permissions, { contents: "read" });
  assert.equal(job.outputs, undefined);
  assert.deepEqual(job.env, { DATABASE_URL: "${{ needs.provision.outputs.database_url }}", NODE_OPTIONS: "--max-old-space-size=6144" });
  assert.equal(job.container, undefined);
  const executions = job.steps.filter(step => /npm ci|npx |vitest/.test((step.run ?? "").split("\n").filter(line => !line.trim().startsWith("#")).join("\n")));
  assert.equal(executions.length, 1, "all PR execution must share the isolated container");
  const execution = executions[0];
  assert.deepEqual(Object.keys(execution).sort(), ["name", "run"]);
  const [prefix, body, suffix] = execution.run.split(/\nPR_CHECKS\n/);
  assert.equal(suffix, undefined);
  assert.equal(body, "");
  const [host, commands] = prefix.split(`${containerCommand}\n`);
  assert.equal(host, 'set -euo pipefail\nSTOP=$(cat /proc/sys/kernel/random/uuid)\necho "::stop-commands::$STOP"\ntrap \'echo "::$STOP::"\' EXIT\n');
  assert.equal(commands, "cp -R --no-preserve=ownership /source/. /work/\ngit config --global --add safe.directory /work\nnpm ci --ignore-scripts\nnpx prisma generate\nnpx prisma migrate deploy\nnpx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code\nnpx vitest run --reporter=verbose");
  for (const step of job.steps) {
    assert.equal(step.with?.cache, undefined, "no post-job cache executes after PR code");
    assert.doesNotMatch(JSON.stringify(step.env ?? {}), /ACTIONS_|TOKEN|secrets\./);
    assert.deepEqual(step.env, step.name === "Reject destructive SQL in committed migrations" ? { PINNED_DIFF_GUARD: "${{ runner.temp }}/schema-diff-guard.mjs" } : undefined);
    assert.equal(step.shell, undefined);
    assert.equal(step["working-directory"], undefined);
    if (step.uses) assert.match(step.uses, /^actions\/(checkout|setup-node)@/);
    // These reviewed host scripts only decode the child URL, copy the trusted
    // verifier, and inspect SQL as data. Any new host execution needs review.
    if (step.run && step !== execution) assert.equal(createHash("sha256").update(step.run).digest("hex"), {
      "Decode throwaway DATABASE_URL": "d9456f0fd699677d9acd11d6522e0882fc1ced79f3c5df84da910d902129fe7c",
      "Pin verifiers off the PR tree": "d0e1c2e3f186e302fbd5515c63803d116b0757d936b0adb7376f5cb36899a167",
      "Reject destructive SQL in committed migrations": "08bf20d910abb2a1d3eb5d95d6504d3ed6622c719262d3fc0c107be28b135b87",
    }[step.name]);
  }
}
const transfers = [["provision", "pre_apply", "rehearsal-rollback"], ["apply", "post_apply", "rehearsal-post-apply"], ["apply", "ledger", "rehearsal-ledger"]];
function assertEvidenceBinding(doc) {
  const steps = doc.jobs.verify.steps;
  const downloads = steps.filter(step => step.uses?.startsWith("actions/download-artifact@"));
  assert.equal(downloads.length, 3);
  const ids = steps.find(step => step.name === "Require trusted artifact IDs");
  assert.ok(ids && steps.indexOf(ids) < steps.indexOf(downloads[0]));
  assert.deepEqual(ids.env, { PRE_ID: "${{ needs.provision.outputs.pre_apply_id }}", POST_ID: "${{ needs.apply.outputs.post_apply_id }}", LEDGER_ID: "${{ needs.apply.outputs.ledger_id }}" });
  for (const [index, [producer, id, directory]] of transfers.entries()) {
    const output = doc.jobs[producer].outputs;
    const upload = doc.jobs[producer].steps.find(step => step.id === id);
    assert.ok(upload?.uses.startsWith("actions/upload-artifact@"));
    for (const field of ["id", "digest"]) assert.equal(output[`${id}_${field}`], `\${{ steps.${id}.outputs.artifact-${field} }}`);
    assert.deepEqual(downloads[index].with, { "artifact-ids": `\${{ needs.${producer}.outputs.${id}_id }}`, "digest-mismatch": "error", "skip-decompress": true, path: `\${{ runner.temp }}/${directory}/archive` });
  }
  const check = steps.find(step => step.name === "Check producer digests before extracting evidence");
  assert.ok(check);
  assert.ok(steps.indexOf(check) > steps.indexOf(downloads[2]));
  assert.ok(steps.indexOf(check) < steps.findIndex(step => step.name === "Require trusted capture contents are non-empty"));
  for (const [producer, id] of transfers) assert.equal(check.env[id.toUpperCase()], `\${{ needs.${producer}.outputs.${id}_digest }}`);
}
test("v2 PR processes have no runner artifact authority and evidence binds trusted uploads", () => {
  const doc = load(workflow); assertIsolatedPrExecution(doc); assertEvidenceBinding(doc);
});
test("v2 rejects host execution, credential forwarding, host mounts and evidence substitution", () => {
  const original = load(workflow);
  const mutations = [
    doc => { doc.jobs.rehearse.steps.push({ run: "npx vitest run" }); },
    doc => { doc.jobs.rehearse.steps[0].run += "\nnode untrusted.js"; },
    doc => { doc.jobs.rehearse.defaults = { run: { shell: "untrusted {0}" } }; },
    doc => { doc.jobs.rehearse.steps[0].env = { BASH_ENV: "/work/untrusted.sh" }; },
    doc => { doc.jobs.rehearse.env.NODE_OPTIONS = "--require /work/untrusted.js"; },
    doc => { doc.jobs.rehearse.steps.find(s => s.run?.includes("docker run")).run = "npx prisma generate"; },
    doc => { const step = doc.jobs.rehearse.steps.find(s => s.run?.includes("docker run")); step.run = step.run.replace(",readonly", ""); },
    ...["--env ACTIONS_RUNTIME_TOKEN", "--env-file /tmp/credentials", "--volume /:/host", "--pid=host", "--privileged", "--network=host"].map(flag => doc => {
      const step = doc.jobs.rehearse.steps.find(s => s.run?.includes("docker run")); step.run = step.run.replace("docker run", `docker run ${flag}`);
    }),
    doc => { doc.jobs.rehearse.permissions.actions = "write"; },
    ...["artifact-ids", "digest-mismatch", "skip-decompress"].map(key => doc => { delete doc.jobs.verify.steps.find(s => s.uses?.startsWith("actions/download-artifact@")).with[key]; }),
    doc => { doc.jobs.provision.outputs.pre_apply_id = "${{ needs.rehearse.outputs.id }}"; },
    doc => { doc.jobs.verify.steps.find(s => s.name === "Check producer digests before extracting evidence").env.LEDGER = ""; },
  ];
  for (const mutate of mutations) { const doc = structuredClone(original); mutate(doc); assert.throws(() => { assertIsolatedPrExecution(doc); assertEvidenceBinding(doc); }); }
});
test("v2 extracts only archives matching the trusted producer digest", (t) => {
  const step = load(workflow).jobs.verify.steps.find(s => s.name === "Check producer digests before extracting evidence");
  assert.ok(step);
  const root = mkdtempSync(path.join(tmpdir(), "cos-evidence-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  const setup = `import hashlib, os, pathlib, zipfile\nr=pathlib.Path(os.environ['RUNNER_TEMP'])\nfor name in ['rehearsal-rollback','rehearsal-post-apply','rehearsal-ledger']:\n p=r/name/'archive'; p.mkdir(parents=True, exist_ok=True)\n with zipfile.ZipFile(p/'evidence.zip','w') as z: z.writestr(zipfile.ZipInfo('capture.txt'),'trusted capture')\nprint(hashlib.sha256((p/'evidence.zip').read_bytes()).hexdigest())`;
  const digest = execFileSync("python3", ["-c", setup], { env: { ...process.env, RUNNER_TEMP: root } }).toString().trim();
  const run = patch => execFileSync("bash", ["-euo", "pipefail", "-c", step.run], { env: { ...process.env, RUNNER_TEMP: root, PRE_APPLY: digest, POST_APPLY: digest, LEDGER: digest, ...patch }, stdio: "pipe" });
  for (const bad of ["", "0".repeat(64)]) assert.throws(() => run({ PRE_APPLY: bad }));
  assert.equal(existsSync(path.join(root, "rehearsal-rollback/capture.txt")), false);
  run({});
  for (const [, , directory] of transfers) assert.equal(readFileSync(path.join(root, directory, "capture.txt"), "utf8"), "trusted capture");
});
test("v2 missing or malformed artifact IDs cannot fall back to downloading by name", () => {
  const step = load(workflow).jobs.verify.steps.find(s => s.name === "Require trusted artifact IDs");
  const run = patch => execFileSync("bash", ["-euo", "pipefail", "-c", step.run], { env: { PRE_ID: "1", POST_ID: "2", LEDGER_ID: "3", ...patch }, stdio: "pipe" });
  run({});
  for (const key of ["PRE_ID", "POST_ID", "LEDGER_ID"]) for (const value of ["", "0", "1,2", "1junk"]) assert.throws(() => run({ [key]: value }));
});

test("each runner-temp copy imports its helpers and resolves only the workspace pg", (t) => {
  for (const job of Object.values(load(workflow).jobs)) for (const step of job.steps ?? []) {
    if (!step.run?.includes('cp scripts/neon-rehearsal-rollback.mjs ')) continue;
    const root = mkdtempSync(path.resolve(".maintenance-relocation-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dest = path.join(root, "runner-temp"), workspace = path.join(root, "workspace");
    mkdirSync(dest); mkdirSync(workspace); writeFileSync(path.join(workspace, "package.json"), "{}");
    for (const [dir, marker] of [[root, "ancestor"], [workspace, "workspace"]]) {
      mkdirSync(path.join(dir, "node_modules/pg"), { recursive: true });
      writeFileSync(path.join(dir, "node_modules/pg/index.js"), `module.exports.Client = class { constructor() { this.marker = ${JSON.stringify(marker)}; } };`);
    }
    execFileSync("bash", ["-euo", "pipefail", "-c", step.run.replaceAll("${{ runner.temp }}", dest)]);
    const copiedTool = path.join(dest, "neon-rehearsal-rollback.mjs");
    const probe = `const {createPgClient} = await import(${JSON.stringify(copiedTool)}); if(createPgClient("postgresql://reader@database.example/app").marker !== "workspace") process.exit(2);`;
    const run = () => execFileSync(process.execPath, ["--input-type=module", "-e", probe], { cwd: workspace, stdio: "pipe" });
    run();
    rmSync(path.join(workspace, "node_modules"), { recursive: true });
    assert.throws(run, "a missing workspace driver must not fall through to an ancestor");
    mkdirSync(path.join(workspace, "node_modules/pg"), { recursive: true });
    writeFileSync(path.join(workspace, "node_modules/pg/index.js"), 'module.exports.Client = class { constructor() { this.marker = "workspace"; } };');
    run();
    for (const helper of ["lib/maintenance-database-policy.mjs", "lib/is-main.mjs", "schema-diff-guard.mjs"]) {
      const file = path.join(dest, helper), contents = readFileSync(file);
      rmSync(file); assert.throws(run); writeFileSync(file, contents); run();
    }
  }
});
