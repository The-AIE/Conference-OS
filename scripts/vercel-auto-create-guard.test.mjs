/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
const REHEARSE = path.join(ROOT, "scripts", "rehearse-install-upgrade.mjs");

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

test("classifyVercelArgv treats bare, creating, and path deploys as creating", () => {
  assert.equal(classifyVercelArgv([]).creating, true);
  assert.equal(classifyVercelArgv([]).subcommand, "");
  assert.equal(classifyVercelArgv(["deploy", "--yes"]).creating, true);
  assert.equal(classifyVercelArgv(["link", "--yes"]).creating, true);
  assert.equal(classifyVercelArgv(["pull"]).creating, true);
  assert.equal(classifyVercelArgv(["build"]).creating, true);
  assert.equal(classifyVercelArgv(["."]).creating, true);
  assert.equal(classifyVercelArgv(["./app"]).creating, true);
  assert.equal(classifyVercelArgv(["inspect", "dpl_x"]).creating, false);
  assert.equal(classifyVercelArgv(["whoami"]).creating, false);
  assert.equal(classifyVercelArgv(["env", "pull", ".env"]).creating, false);
});

test("classifyVercelArgv binds deploy via env or prior link, not --project", () => {
  assert.equal(classifyVercelArgv(["deploy", "--yes", "--scope", "the-aie"]).bound, false);
  assert.equal(
    classifyVercelArgv(["deploy", "--yes", "--project", "conference-os-ata"]).bound,
    false,
  );
  assert.equal(
    classifyVercelArgv(["deploy", "--yes", "--project=conference-os-vercel"]).bound,
    false,
  );
  assert.equal(
    classifyVercelArgv(["link", "--yes", "--project", "conference-os-ata"]).bound,
    true,
  );
  assert.equal(classifyVercelArgv(["link", "--yes"]).bound, false);
  assert.equal(
    classifyVercelArgv(["deploy", "--yes"], { env: { VERCEL_PROJECT_ID: "prj_x" } }).bound,
    true,
  );
  assert.equal(
    classifyVercelArgv(["deploy", "--yes"], { linkedProject: true }).bound,
    true,
  );
  for (const argv of [["deploy", "-p"], ["deploy", "--public"], ["deploy", "--project", "conference-os-ata"]]) {
    assert.equal(classifyVercelArgv(argv, { linkedProject: true }).bound, false);
  }
  for (const argv of [["-p"], ["--public"], ["--public=true"], ["--project", "example"], [".", "--public"]]) {
    assert.equal(classifyVercelArgv(argv, { linkedProject: true }).bound, false, argv.join(" "));
  }
  for (const argv of [["-p", "conference-os"], ["--public", "true"]]) { const classified = classifyVercelArgv(argv, { linkedProject: true }); assert.equal(classified.creating, true, argv.join(" ")); assert.equal(classified.bound, false, argv.join(" ")); }
  for (const argv of [["link", "--project", "example"], ["pull"], ["build"]]) {
    assert.equal(classifyVercelArgv(argv, { linkedProject: true }).bound, true, argv.join(" "));
  }
  assert.equal(
    classifyVercelArgv(["."], { env: { VERCEL_PROJECT_ID: "prj_x" } }).bound,
    true,
  );
});

test("JS spawn of vercel deploy without a prior link is rejected", () => {
  const source = `
    const deployOut = run(
      "vercel",
      ["deploy", "--yes", "--scope", opts.scope],
      { cwd: tmp },
    );
  `;
  const findings = findUnboundVercelInvocationsInJs(source, "scripts/rehearse.mjs");
  assert.equal(findings.length, 1);
  assert.match(findings[0].reason, /unbound vercel deploy/);
});

test("JS spawn of vercel deploy --project is still unbound (flag is not a bind)", () => {
  const source = `
    run("vercel", ["deploy", "--yes", "--project", install.vercelProject, "--scope", opts.scope], { cwd: tmp });
  `;
  const findings = findUnboundVercelInvocationsInJs(source, "scripts/rehearse.mjs");
  assert.equal(findings.length, 1);
  assert.match(findings[0].reason, /unbound vercel deploy/);
});

test("JS spawn of vercel link with --project is allowed", () => {
  const source = `
    run("vercel", ["link", "--yes", "--project", install.vercelProject, "--scope", opts.scope], { cwd: tmp });
  `;
  assert.deepEqual(findUnboundVercelInvocationsInJs(source), []);
});

test("JS link-then-deploy in the same cwd is accepted", () => {
  const source = `
    run(
      "vercel",
      ["link", "--yes", "--project", install.vercelProject, "--scope", opts.scope],
      { cwd: tmp, timeout: 120_000 },
    );
    const deployOut = run(
      "vercel",
      ["deploy", "--yes", "--scope", opts.scope],
      { cwd: tmp, timeout: Math.max(opts.waitMs, 120_000) },
    );
  `;
  assert.deepEqual(findUnboundVercelInvocationsInJs(source, "scripts/rehearse.mjs"), []);
});

test("JS deploy after link in a different cwd is rejected", () => {
  const source = `
    run("vercel", ["link", "--yes", "--project", "conference-os-ata", "--scope", "the-aie"], { cwd: other });
    run("vercel", ["deploy", "--yes", "--scope", "the-aie"], { cwd: tmp });
  `;
  const findings = findUnboundVercelInvocationsInJs(source);
  assert.equal(findings.length, 1);
  assert.match(findings[0].reason, /unbound vercel deploy/);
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

test("YAML run of npx vercel deploy without a link is rejected", () => {
  const yaml = `
jobs:
  deploy:
    steps:
      - name: Deploy
        run: npx vercel deploy --yes
`;
  const findings = findUnboundVercelInvocationsInYaml(yaml, "deploy.yml");
  assert.equal(findings.length, 1);
  assert.match(findings[0].reason, /unbound vercel deploy/);
});

test("YAML multiline unbound vercel link is rejected", () => {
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

test("YAML vercel deploy --project is rejected (flag is not a bind)", () => {
  const yaml = `
      - run: vercel deploy --yes --project conference-os-vercel --scope the-aie
`;
  const findings = findUnboundVercelInvocationsInYaml(yaml);
  assert.equal(findings.length, 1);
  assert.match(findings[0].reason, /unbound vercel deploy/);
});

test("YAML link-then-deploy in the same run block is accepted", () => {
  const yaml = `
      - name: Link and deploy
        run: |
          vercel link --yes --project conference-os-ata --scope the-aie
          vercel deploy --yes --scope the-aie
`;
  assert.deepEqual(findUnboundVercelInvocationsInYaml(yaml), []);
});

test("package.json script vercel deploy without a link is rejected", () => {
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
  assert.deepEqual(vercelArgvFromTokens(["env", "vercel", "deploy", "--yes"]), [
    "deploy",
    "--yes",
  ]);
});

test("shell vercel deploy without a link is rejected", () => {
  const findings = findUnboundVercelInvocationsInShell(
    "vercel deploy --prod --scope the-aie\n",
    "docs-snippet.sh",
  );
  assert.equal(findings.length, 1);
  assert.match(findings[0].reason, /unbound vercel deploy/);
});

test("shell vercel . is rejected as an unbound path deploy", () => {
  const findings = findUnboundVercelInvocationsInShell("vercel .\n", "path-deploy.sh");
  assert.equal(findings.length, 1);
  assert.match(findings[0].reason, /path deploy/);
});

test("command substitution $(vercel deploy) is rejected", () => {
  const findings = findUnboundVercelInvocationsInShell(
    "url=$(vercel deploy --yes --scope the-aie)\n",
    "subshell.sh",
  );
  assert.equal(findings.length, 1);
  assert.match(findings[0].reason, /unbound vercel deploy/);
});

test("env vercel deploy without a project id is rejected", () => {
  const findings = findUnboundVercelInvocationsInShell(
    "env vercel deploy --yes\n",
    "env-deploy.sh",
  );
  assert.equal(findings.length, 1);
  assert.match(findings[0].reason, /unbound vercel deploy/);
});

test("env VERCEL_PROJECT_ID=... vercel deploy is bound", () => {
  assert.deepEqual(
    findUnboundVercelInvocationsInShell(
      "env VERCEL_PROJECT_ID=prj_x vercel deploy --yes\n",
    ),
    [],
  );
  assert.deepEqual(
    findUnboundVercelInvocationsInShell(
      "VERCEL_PROJECT_ID=prj_x vercel deploy --yes\n",
    ),
    [],
  );
});

test("shell link-then-deploy is accepted; deploy in an unlinked cwd is not", () => {
  assert.deepEqual(
    findUnboundVercelInvocationsInShell(
      "vercel link --yes --project conference-os-ata --scope the-aie\nvercel deploy --yes --scope the-aie\n",
    ),
    [],
  );
  const unlinked = findUnboundVercelInvocationsInShell(
    "vercel link --yes --project conference-os-ata --scope the-aie\ncd otherdir\nvercel deploy --yes\n",
  );
  assert.equal(unlinked.length, 1);
  assert.match(unlinked[0].reason, /unbound vercel deploy/);
});

test("shell rejects public flags with separated values even in a linked checkout", () => { const findings = findUnboundVercelInvocationsInShell("vercel link --yes --project conference-os-ata\nvercel -p conference-os\nvercel --public true\n", "linked-checkout.sh"); assert.equal(findings.length, 2); assert.deepEqual(findings.map((finding) => finding.argv), [["-p", "conference-os"], ["--public", "true"]]); });

test("rehearse-install-upgrade uses link-then-deploy and is accepted", async () => {
  const source = await readFile(REHEARSE, "utf8");
  assert.match(
    source,
    /"link"[\s\S]*"--project"[\s\S]*install\.vercelProject/,
  );
  assert.doesNotMatch(
    source,
    /\[\s*"deploy"[\s\S]*?"--project"/,
  );
  assert.deepEqual(
    findUnboundVercelInvocationsInJs(source, "scripts/rehearse-install-upgrade.mjs"),
    [],
  );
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

test("public flags preserve read-only subcommands in either order", () => {   for (const flag of ["--public", "-p", "--public=true", "-p=true"]) {     for (const command of ["ls", "whoami", "inspect", "env"]) {       for (const argv of [[flag, command], [command, flag], ["--scope", "team", flag, command]]) assert.equal(classifyVercelArgv(argv).creating, false, argv.join(" "));     }     for (const command of ["deploy", ".", "./build", "true", "project-name"]) {       for (const argv of [[flag, command], [command, flag]]) {         const result = classifyVercelArgv(argv, { linkedProject: true });         assert.equal(result.creating, true, argv.join(" "));         assert.equal(result.bound, false, argv.join(" "));       }     }   } });
