/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  classifyVercelArgv,
  findGenericCheckoutPaths,
  findUnboundVercelInvocationsInJs,
  findUnboundVercelInvocationsInPackageJson,
  findUnboundVercelInvocationsInShell,
  findUnboundVercelInvocationsInYaml,
  formatFindings,
  scanRepo,
  tokenizeShellLine,
  vercelArgvFromTokens,
} from "./vercel-auto-create-guard.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CI_WORKFLOW = path.join(ROOT, ".github", "workflows", "ci.yml");

const BAD_CHECKOUT = `
jobs:
  quality:
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 1
          path: repo
`;

const GOOD_CHECKOUT = `
jobs:
  sensors:
    steps:
      - uses: actions/checkout@v7
        with:
          ref: \${{ github.event.pull_request.base.sha }}
          path: trusted-base
      - uses: actions/checkout@v7
        with:
          path: untrusted-head
      - uses: actions/checkout@v7
        with:
          path: pinned-payload
      - uses: actions/cache@v4
        with:
          path: ~/.cache/ms-playwright
`;

test("generic checkout path repo is rejected", () => {
  const findings = findGenericCheckoutPaths(BAD_CHECKOUT, "ci.yml");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].basename, "repo");
  assert.equal(findings[0].path, "repo");
});

test("specific checkout paths and cache paths are allowed", () => {
  const findings = findGenericCheckoutPaths(GOOD_CHECKOUT, "wf.yml");
  assert.deepEqual(findings, []);
});

test("quoted generic checkout path is still rejected", () => {
  const yaml = `
      - uses: actions/checkout@v7
        with:
          path: "tmp"
`;
  const findings = findGenericCheckoutPaths(yaml);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].basename, "tmp");
});

test("classifyVercelArgv treats bare and creating subcommands as creating", () => {
  assert.deepEqual(classifyVercelArgv([]), {
    bound: false,
    creating: true,
    subcommand: "",
  });
  assert.equal(classifyVercelArgv(["deploy", "--yes"]).creating, true);
  assert.equal(classifyVercelArgv(["link", "--yes"]).creating, true);
  assert.equal(classifyVercelArgv(["pull"]).creating, true);
  assert.equal(classifyVercelArgv(["build"]).creating, true);
  assert.equal(classifyVercelArgv(["inspect", "dpl_x"]).creating, false);
  assert.equal(classifyVercelArgv(["whoami"]).creating, false);
  assert.equal(classifyVercelArgv(["env", "pull", ".env"]).creating, false);
});

test("classifyVercelArgv requires --project to bind a creating command", () => {
  assert.equal(classifyVercelArgv(["deploy", "--yes", "--scope", "the-aie"]).bound, false);
  assert.equal(
    classifyVercelArgv(["link", "--yes", "--project", "conference-os-ata"]).bound,
    true,
  );
  assert.equal(
    classifyVercelArgv(["deploy", "--yes", "--project=conference-os-vercel"]).bound,
    true,
  );
});

test("JS spawn of vercel deploy without --project is rejected", () => {
  const source = `
    const deployOut = run(
      "vercel",
      ["deploy", "--yes", "--scope", opts.scope],
      { cwd: tmp },
    );
  `;
  const findings = findUnboundVercelInvocationsInJs(source, "scripts/rehearse.mjs");
  assert.equal(findings.length, 1);
  assert.match(findings[0].reason, /deploy without --project/);
});

test("JS spawn of vercel link with --project is allowed", () => {
  const source = `
    run("vercel", ["link", "--yes", "--project", install.vercelProject, "--scope", opts.scope], { cwd: tmp });
  `;
  assert.deepEqual(findUnboundVercelInvocationsInJs(source), []);
});

test("JS inspect/env/whoami lookback args are not treated as creating", () => {
  const source = `
    const args = ["inspect", ref, "--format", "json"];
    if (opts.scope) args.push("--scope", opts.scope);
    execFileSync("vercel", args, { encoding: "utf8" });
    const cmdArgs = ["env", "pull", file, "--yes"];
    spawnSync("vercel", cmdArgs, { cwd, encoding: "utf8" });
    tryRun("vercel", ["whoami"], { cwd: link.cwd });
  `;
  assert.deepEqual(findUnboundVercelInvocationsInJs(source), []);
});

test("YAML run of npx vercel deploy without --project is rejected", () => {
  const yaml = `
jobs:
  deploy:
    steps:
      - name: Deploy
        run: npx vercel deploy --yes
`;
  const findings = findUnboundVercelInvocationsInYaml(yaml, "deploy.yml");
  assert.equal(findings.length, 1);
  assert.match(findings[0].reason, /deploy without --project/);
});

test("YAML multiline unbound vercel is rejected", () => {
  const yaml = `
      - name: Link and deploy
        run: |
          vercel link --yes
          echo done
`;
  const findings = findUnboundVercelInvocationsInYaml(yaml);
  assert.equal(findings.length, 1);
  assert.match(findings[0].reason, /link without --project/);
});

test("YAML vercel deploy with --project is allowed", () => {
  const yaml = `
      - run: vercel deploy --yes --project conference-os-vercel --scope the-aie
`;
  assert.deepEqual(findUnboundVercelInvocationsInYaml(yaml), []);
});

test("package.json script vercel deploy without --project is rejected", () => {
  const json = JSON.stringify({
    scripts: { "vercel:preview": "vercel deploy --yes" },
  });
  const findings = findUnboundVercelInvocationsInPackageJson(json);
  assert.equal(findings.length, 1);
  assert.match(findings[0].file, /scripts\.vercel:preview/);
});

test("shell tokenizer splits on operators and ignores comments", () => {
  const commands = tokenizeShellLine("vercel whoami # vercel deploy --yes");
  assert.deepEqual(commands, [["vercel", "whoami"]]);
  assert.deepEqual(vercelArgvFromTokens(["npx", "vercel", "deploy", "--yes"]), [
    "deploy",
    "--yes",
  ]);
});

test("shell vercel deploy without --project is rejected", () => {
  const findings = findUnboundVercelInvocationsInShell(
    "vercel deploy --prod --scope the-aie\n",
    "docs-snippet.sh",
  );
  assert.equal(findings.length, 1);
});

test("live repo has no generic checkout path and no unbound creating vercel invocation", () => {
  const result = scanRepo(ROOT);
  const lines = formatFindings(result);
  assert.deepEqual(
    lines,
    [],
    `in-repo auto-create patterns:\n${lines.map((l) => `  - ${l}`).join("\n")}`,
  );
});

test("quality job runs the guard as a named step so it cannot silently drop", async () => {
  const ci = await readFile(CI_WORKFLOW, "utf8");
  assert.match(ci, /node scripts\/vercel-auto-create-guard\.mjs/);
  assert.match(ci, /Vercel CLI stays project-bound/);
});
