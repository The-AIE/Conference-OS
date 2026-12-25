/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { load } from "js-yaml";
import ts from "typescript";
import { expect, it } from "vitest";

type Step = { name?: string; run?: string; env?: Record<string, string>; "timeout-minutes"?: number; if?: unknown; "continue-on-error"?: unknown };
type Job = Step & { steps: Step[]; needs?: string[]; strategy?: unknown };
type Workflow = { jobs: Record<string, Job> };
const workflow = () => load(readFileSync(".github/workflows/ci.yml", "utf8")) as Workflow;
const exact = [
  "COS_REQUIRE_POSTGRES=1 timeout --kill-after=10s 75s npx vitest run --config vitest.integration.config.ts tests/integration/invoice-dispute-history.integration.ts --maxWorkers=2",
  "COS_REQUIRE_POSTGRES=1 timeout --kill-after=10s 75s npx vitest run --config vitest.integration.config.ts tests/integration/invoice-capture-index.integration.ts --maxWorkers=2",
].join("\n") + "\n";
const mutations = "COS_REQUIRE_POSTGRES=1 timeout --kill-after=10s 900s node tests/integration/invoice-dispute-mutations.mjs";
const scripts = () => Object.fromEntries(readdirSync("scripts").filter(name => name.endsWith(".test.mjs"))
  .map(name => [name, readFileSync(`scripts/${name}`, "utf8")]));

function unconditional(step: Step) {
  expect(step).not.toHaveProperty("if");
  expect(step).not.toHaveProperty("continue-on-error");
}

function qualityContract(doc: Workflow, files: Record<string, string>) {
  const step = doc.jobs.quality.steps.find(value => value.name === "Repository script tests")!;
  expect(step.run).toBe("node --test scripts/*.test.mjs");
  unconditional(step);
  for (const source of Object.values(files)) {
    // Scan every glob member, including new files; pure mutation guard imports are allowed.
    expect(source).not.toMatch(/COS_REQUIRE_POSTGRES["']?(?:\])?\s*[:=]/);
    expect(source).not.toMatch(/invoice-dispute-mutations\.mjs/);
    // Inspect call arguments, not fixture text describing a workflow command.
    // This covers Node entrypoints and package-manager flags before "vitest".
    const ast = ts.createSourceFile("quality.mjs", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    function checkArgument(node: ts.Node) {
      if (ts.isStringLiteralLike(node)) expect(node.text).not.toMatch(/(?:^|[\/\s])vitest(?:[\/\s]|\.mjs\b|$)/);
      ts.forEachChild(node, checkArgument);
    }
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && /(?:^|\.)(?:exec(?:File)?(?:Sync)?|spawn(?:Sync)?|run)$/.test(node.expression.getText(ast))) {
        node.arguments.forEach(checkArgument);
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }
  expect(files["invoice-dispute-proof.test.mjs"]).toContain('import "../tests/integration/invoice-dispute-mutations.test.mjs";');
}

function postgresContract(doc: Workflow) {
  const job = doc.jobs.integration;
  unconditional(job);
  expect(job).not.toHaveProperty("needs");
  expect(job).not.toHaveProperty("strategy");
  const steps = job.steps;
  steps.forEach(unconditional);
  const install = steps.findIndex(step => step.name === "Install PostgreSQL 16");
  const preflight = steps.findIndex(step => step.name === "PostgreSQL binary preflight");
  const integration = steps.findIndex(step => step.name === "Integration tests");
  const proof = steps.findIndex(step => step.run === exact);
  const mutation = steps.findIndex(step => step.run === mutations);
  expect(install).toBeGreaterThanOrEqual(0);
  expect(steps[install].run).toContain("sudo apt-get install -y postgresql-16");
  expect(preflight).toBeGreaterThan(install);
  const preflightRun = steps[preflight].run!;
  expect(preflightRun).toContain("set -euo pipefail");
  expect(preflightRun).toContain("command -v pg_config >/dev/null 2>&1");
  expect(preflightRun).toContain('bindir="$(pg_config --bindir)"');
  expect(preflightRun).toContain('echo "${bindir}" >> "${GITHUB_PATH}"');
  expect(preflightRun).toContain("for name in pg_config initdb pg_ctl postgres pg_isready createdb; do");
  expect(preflightRun).toMatch(/if \[ ! -x "\$\{path\}" \]; then[\s\S]*?exit 1\s+fi/);
  expect(integration).toBeGreaterThan(preflight);
  expect(steps[integration].run).toBe("COS_REQUIRE_POSTGRES=1 npx vitest run --config vitest.integration.config.ts --reporter=verbose --maxWorkers=2");
  expect(proof).toBeGreaterThan(integration);
  expect(mutation).toBeGreaterThan(proof);
  expect(steps[integration]["timeout-minutes"]).toBe(12);
  expect(steps[proof]["timeout-minutes"]! * 60).toBeGreaterThan(2 * (75 + 10));
  expect(steps[mutation]["timeout-minutes"]! * 60).toBeGreaterThan(900 + 10);
  const budgets = steps.map(step => step["timeout-minutes"]!);
  expect(budgets.every(value => Number.isInteger(value) && value > 0)).toBe(true);
  expect(job["timeout-minutes"]).toBeLessThanOrEqual(45);
  expect(job["timeout-minutes"]! - budgets.reduce((sum, value) => sum + value, 0)).toBeGreaterThanOrEqual(1);
  const required = doc.jobs["build-e2e-required"];
  expect(required.needs).toContain("integration");
  expect(required.if).toBe("always()");
  const enforce = required.steps.find(step => step.name === "Enforce integration result")!;
  unconditional(enforce);
  expect(enforce.env).toEqual({ INTEGRATION_RESULT: "${{ needs.integration.result }}" });
  for (const result of ["success", "failure", "skipped", "cancelled", ""]) {
    const child = spawnSync("bash", ["-e", "-c", enforce.run!], { env: { ...process.env, INTEGRATION_RESULT: result } });
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status).toBe(result === "success" ? 0 : 1);
  }
}

it("keeps the required quality scripts glob free of PostgreSQL and Vitest executors", () => {
  qualityContract(workflow(), scripts());
});

it("keeps CI-mandatory booth PostgreSQL suites in the integration collection", () => {
  for (const name of ["booth-badge-capture-flow-postgres", "booth-badge-consent-lock-postgres"]) {
    expect(existsSync(`tests/unit/${name}.test.ts`)).toBe(false);
    expect(existsSync(`tests/integration/${name}.test.ts`)).toBe(true);
  }
});

it("rejects database or proof execution added to any quality glob member", () => {
  qualityContract(workflow(), scripts());
  for (const source of ['const env = { COS_REQUIRE_POSTGRES: "1" };', 'process.env["COS_REQUIRE_POSTGRES"] = "1";', 'spawnSync("npx", ["vitest", "run"]);', 'spawnSync("npx", ["--no-install", "vitest", "run"]);', 'spawnSync("pnpm", ["vitest", "run"]);', 'execSync("npx vitest run");', 'spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run"]);', 'run(process.execPath, ["tests/integration/invoice-dispute-mutations.mjs"]);']) {
    expect(() => qualityContract(workflow(), { ...scripts(), "unexpected.test.mjs": source })).toThrow();
  }
});

it("keeps PostgreSQL, exact index and isolated mutations reachable from the explicit required integration job", () => {
  postgresContract(workflow());
});

it("rejects omitted, reordered, optional, unbounded or advisory dispute proofs", () => {
  const original = workflow();
  postgresContract(original);
  const changes: ((doc: Workflow) => void)[] = [
    doc => { doc.jobs.integration.if = "false"; },
    doc => { doc.jobs.integration["continue-on-error"] = true; },
    doc => { doc.jobs.integration["timeout-minutes"] = 30; },
    doc => { doc.jobs.integration["timeout-minutes"] = 100; },
    doc => { doc.jobs.integration.steps.find(step => step.name === "Integration tests")!["timeout-minutes"] = 8; },
    doc => { doc.jobs.integration.steps.find(step => step.name === "Integration tests")!["timeout-minutes"] = 13; },
    doc => { doc.jobs["build-e2e-required"].needs = ["lint"]; },
    doc => { doc.jobs["build-e2e-required"].steps.find(step => step.name === "Enforce integration result")!.run = "exit 0"; },
  ];
  for (const name of ["Install PostgreSQL 16", "PostgreSQL binary preflight", "Integration tests", "Invoice dispute PostgreSQL proof", "Invoice dispute isolated mutations"]) {
    changes.push(
      doc => { doc.jobs.integration.steps = doc.jobs.integration.steps.filter(step => step.name !== name); },
      doc => { doc.jobs.integration.steps.find(step => step.name === name)!.if = "false"; },
      doc => { doc.jobs.integration.steps.find(step => step.name === name)!["continue-on-error"] = true; },
      doc => { delete doc.jobs.integration.steps.find(step => step.name === name)!["timeout-minutes"]; },
    );
  }
  for (const needle of ["invoice-dispute-history.integration.ts", "invoice-capture-index.integration.ts", "invoice-dispute-mutations.mjs", "COS_REQUIRE_POSTGRES=1", "--kill-after=10s"]) {
    changes.push(doc => { for (const step of doc.jobs.integration.steps) step.run = step.run?.replaceAll(needle, "removed"); });
  }
  changes.push(doc => { doc.jobs.integration.steps.reverse(); });
  changes.push(doc => { const step = doc.jobs.integration.steps.find(value => value.name === "PostgreSQL binary preflight")!; step.run = step.run!.replace("exit 1", "exit 0"); });
  for (const change of changes) {
    const mutated = structuredClone(original); change(mutated);
    expect(() => postgresContract(mutated)).toThrow();
  }
});

function collectionContract(doc: Workflow, collected: string[], source: string, runner: string) {
  const proof = "tests/hosted/fictional-inventory-import.test.mjs";
  expect(collected.some(file => file.includes("fictional-inventory-import"))).toBe(false);
  expect(existsSync(proof)).toBe(true);
  const step = doc.jobs.integration.steps.find(value => value.run === mutations)!;
  expect(step).toBeDefined(); unconditional(step); unconditional(doc.jobs.integration);
  const ast = ts.createSourceFile("runner.mjs", runner, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const main = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "main") as ts.FunctionDeclaration;
  expect(main.body!.statements[0].getText(ast)).toBe("runHostedInventoryProof();");
  expect(runner).toContain('runHostedInventoryProof();');
  expect(runner).toContain('"--test", "tests/hosted/fictional-inventory-import.test.mjs"');
  expect(runner).toContain('timeout: 300_000');
  expect(runner).toContain('"fetch", "--no-tags", "--depth=1", "origin", "main:refs/remotes/origin/main"');
  expect(runner).toContain('timeout: 60_000');
  expect(runner).toContain('assert.equal(proof.status, 0');
  expect(source).toContain('from "node:test"');
  expect(source).toContain('test("fictional fixture and Vitest import from main plus the PR diff without the example",');
  expect(source).not.toMatch(/test\.(?:skip|todo)|\b(?:skip|todo):\s*true/);
}
it("collects the fictional inventory proof in the mandatory hosted gate", async () => {
  const { globSync } = await import("tinyglobby");
  const { default: config } = await import("../../vitest.config");
  const collected = globSync(config.test!.include!, { ignore: config.test!.exclude });
  const source = readFileSync("tests/hosted/fictional-inventory-import.test.mjs", "utf8");
  const runner = readFileSync("tests/integration/invoice-dispute-mutations.mjs", "utf8");
  collectionContract(workflow(), collected, source, runner);
  expect(() => collectionContract(workflow(), [...collected, "tests/unit/fictional-inventory-import.test.ts"], source, runner)).toThrow();
  expect(() => collectionContract(workflow(), collected, source, runner.replace('runHostedInventoryProof();', 'if (false) runHostedInventoryProof();'))).toThrow();
  for (const needle of ['runHostedInventoryProof();', 'fictional-inventory-import.test.mjs', 'timeout: 300_000', 'timeout: 60_000', 'assert.equal(proof.status, 0'])
    expect(() => collectionContract(workflow(), collected, source, runner.replaceAll(needle, "removed"))).toThrow();
  for (const mutation of [{ if: "false" }, { "continue-on-error": true }, { run: "true" }]) {
    const doc = workflow(); Object.assign(doc.jobs.integration.steps.find(step => step.run === mutations)!, mutation);
    expect(() => collectionContract(doc, collected, source, runner)).toThrow();
  }
  expect(() => collectionContract(workflow(), collected, source.replace('test("fictional', 'test.skip("fictional'), runner)).toThrow();
});

it("collects each exact PostgreSQL proof once across the required commands", async () => {
  const { globSync } = await import("tinyglobby");
  const { default: config, disputeProofExclusions } = await import("../../vitest.integration.config");
  const files = ["tests/integration/invoice-dispute-history.integration.ts", "tests/integration/invoice-capture-index.integration.ts"];
  const collected = globSync(config.test!.include!, { ignore: config.test!.exclude });
  const commands = workflow().jobs.integration.steps.flatMap(step => step.run?.split("\n") ?? []).filter(command => command.includes("npx vitest run"));
  function contract(runs: string[], broad: string[]) {
    for (const file of files) expect(runs.reduce((count, run) => count + (run.includes(file) || (run.includes("--reporter=verbose") && broad.includes(file)) ? 1 : 0), 0)).toBe(1);
  }
  contract(commands, collected);
  for (const file of files) {
    const excluded = config.test!.exclude!.filter(value => !files.includes(value));
    const direct = globSync(config.test!.include!, { ignore: [...excluded, ...disputeProofExclusions([file])] });
    expect(direct).toContain(file);
    expect(direct).not.toContain(files.find(other => other !== file));
  }
  expect(() => contract(commands, [...collected, ...files])).toThrow();
  for (const file of files) {
    expect(() => contract(commands.filter(command => !command.includes(file)), collected)).toThrow();
    expect(() => contract([...commands, commands.find(command => command.includes(file))!], collected)).toThrow();
  }
});
