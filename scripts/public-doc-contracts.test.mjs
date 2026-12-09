/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { scanText } from "./check-doc-facts.mjs";
import { checkRepositoryMarkdownLinks, publicMarkdownFiles } from "./check-front-door-docs.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const read = (path) => readFileSync(resolve(repoRoot, path), "utf8");
const repositoryGit = (root, args, environment = process.env) => {
  const env = { ...environment };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  return execFileSync("git", args, { cwd: root, encoding: "utf8", env });
};
const markdownFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory()
    ? markdownFiles(resolve(dir, entry.name))
    : entry.name.endsWith(".md") ? [resolve(dir, entry.name)] : []
);
const trackedMarkdownFiles = (root, env = process.env) => repositoryGit(
  root,
  ["ls-files", "-z", "--", "*.md"],
  env,
).split("\0").filter(Boolean).sort().map((path) => resolve(root, path));
const retiredDocReferences = (root, env = process.env) => trackedMarkdownFiles(root, env).flatMap((path) =>
  readFileSync(path, "utf8")
    .split("\n")
    .map((text, index) => ({ path: relative(root, path), line: index + 1, text }))
    .filter(({ text }) => /\bFEATURES\.md\b/.test(text))
);
const cronEntryIsPresent = (text, { path, schedule }) => {
  const entries = [...text.matchAll(/`([^`]+)`\s+at\s+`([^`]+)`/g)];
  return entries.some(([, entryPath, entrySchedule]) =>
    entryPath === path && entrySchedule === schedule
  );
};

test("human documentation goals have unique, truthful destinations", () => {
  const index = read("docs/README.md");
  const humanTable = index
    .split("### If you are a person setting this up\n")[1]
    ?.split("\n### If you are an agent about to change the repo")[0];
  assert.ok(humanTable, "human navigation table is missing");

  const rows = humanTable.split("\n").filter((line) => /^\| [^|-].* \|$/.test(line));
  const destinations = rows.flatMap((line) =>
    [...line.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map((match) => match[1])
  );
  assert.equal(new Set(destinations).size, destinations.length, "navigation targets must be unique");

  const productRow = rows.find((line) => line.startsWith("| What the product does |"));
  assert.match(productRow, /\[root README feature summary\]\(\.\.\/README\.md#features\)/);
  assert.match(read("README.md"), /^## Features$/m);
});

test("tracked Markdown inventory detects retired-document references outside docs", () => {
  const root = mkdtempSync(join(tmpdir(), "retired-doc-contract-"));
  const victim = mkdtempSync(join(tmpdir(), "retired-doc-victim-"));
  const victimGit = (...args) => repositoryGit(victim, args);
  try {
    victimGit("init", "--quiet");
    mkdirSync(join(victim, "plugins", "example"), { recursive: true });
    writeFileSync(join(victim, "plugins", "example", "README.md"), "victim repository\n");
    const victimStatusBefore = victimGit("status", "--porcelain");

    mkdirSync(join(root, "plugins", "example"), { recursive: true });
    mkdirSync(join(root, "scratch"), { recursive: true });
    writeFileSync(join(root, "plugins", "example", "README.md"), "See FEATURES.md.\n");
    writeFileSync(join(root, "scratch", "untracked.md"), "See FEATURES.md.\n");
    const adversarialEnv = {
      ...process.env,
      GIT_DIR: join(victim, ".git"),
      GIT_WORK_TREE: victim,
    };
    repositoryGit(root, ["init", "--quiet"], adversarialEnv);
    repositoryGit(root, ["add", "--", "plugins/example/README.md"], adversarialEnv);

    assert.deepEqual(retiredDocReferences(root, adversarialEnv), [{
      path: "plugins/example/README.md",
      line: 1,
      text: "See FEATURES.md.",
    }]);
    assert.equal(victimGit("status", "--porcelain"), victimStatusBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(victim, { recursive: true, force: true });
  }
});

test("tracked Markdown does not cite deleted root documentation as a live page", () => {
  const maintainedFiles = trackedMarkdownFiles(repoRoot);
  assert.deepEqual(retiredDocReferences(repoRoot), []);
  assert.ok(maintainedFiles.includes(resolve(repoRoot, "README.md")));
  assert.ok(maintainedFiles.includes(resolve(repoRoot, "plugins/conference-os-admin/README.md")));
  assert.equal(maintainedFiles.includes(resolve(repoRoot, "FEATURES.md")), false);
});

test("durable job inventory names every configured Vercel cron", () => {
  const inventory = read("docs/design/durable-job-queue.md");
  const cronRow = inventory.split("\n").find((line) => line.startsWith("| Vercel Cron in `vercel.json` |"));
  const configuredCrons = JSON.parse(read("vercel.json")).crons;

  assert.ok(cronRow, "durable job inventory is missing its Vercel Cron row");
  for (const { path, schedule } of configuredCrons) {
    assert.equal(cronEntryIsPresent(cronRow, { path, schedule }), true, `${path} and its schedule are absent from the inventory`);
  }
  assert.deepEqual(scanText(inventory).filter(({ ruleId }) => ruleId === "cron-ownership"), []);
  assert.equal(
    scanText(`${inventory}\nScheduled work runs on Inngest.`).at(-1)?.ruleId,
    "cron-ownership",
    "the public-doc contract must exercise the production retired-fact scanner",
  );
});

test("Vercel cron inventory compares configured paths and schedules literally", () => {
  const fixture = "`api/no-leading/slash` at `1 2 * * *` and `/api/a.+(b)` at `3 4 * * *`";
  assert.equal(cronEntryIsPresent(fixture, { path: "api/no-leading/slash", schedule: "1 2 * * *" }), true);
  assert.equal(cronEntryIsPresent(fixture, { path: "/api/a.+(b)", schedule: "3 4 * * *" }), true);
  assert.equal(cronEntryIsPresent("`/api/axxxb` at `3 4 * * *`", { path: "/api/a.+(b)", schedule: "3 4 * * *" }), false);
  assert.equal(cronEntryIsPresent("`/api/meetup/sync-v2` at `0 13 * * *`", { path: "/api/meetup/sync", schedule: "0 13 * * *" }), false);
  const swapped = "`/api/meetup/sync` at `15 13 * * *` and `/api/meetup/recordings-sync` at `0 13 * * *`";
  assert.equal(cronEntryIsPresent(swapped, { path: "/api/meetup/sync", schedule: "0 13 * * *" }), false);
  assert.equal(cronEntryIsPresent(swapped, { path: "/api/meetup/recordings-sync", schedule: "15 13 * * *" }), false);
});

test("public documentation keeps historical identifiers honest and reachable", () => {
  const readme = read("docs/README.md");
  const risks = read("docs/RISKS.md");
  const milestones = read("docs/MILESTONES.md");
  const backlog = read("docs/BACKLOG.md");

  assert.match(readme, /^## Issue numbers in this tree$/m);
  assert.match(readme, /pre-publication private tracker/);
  assert.match(risks, /README\.md#issue-numbers-in-this-tree/);

  for (const definition of ["S-5", ...Array.from({ length: 14 }, (_, index) => `R-${index + 1}`)]) {
    assert.match(backlog, new RegExp(`\\| ${definition.replace("-", "\\-")} \\|`));
  }
  const definitions = new Set([...backlog.matchAll(/^\| (F-\d+) \|/gm)].map((match) => match[1]));
  const citations = new Set(markdownFiles(resolve(repoRoot, "docs"))
    .filter((path) => basename(path) !== "BACKLOG.md")
    .flatMap((path) => [...readFileSync(path, "utf8").matchAll(/\bF-\d+\b/g)].map((match) => match[0])));
  assert.deepEqual([...citations].filter((id) => !definitions.has(id)).sort(), []);

  for (const title of [
    "M0 — Launch foundation",
    "M1 — Luma path",
    "M2 — Core OS",
    "M3 — Later / nice-to-have",
  ]) {
    assert.match(milestones, new RegExp(title));
  }
});

test("scale runbooks link to the maintained acceptance gate and every local target exists", () => {
  for (const source of ["docs/runbooks/load-test.md", "docs/runbooks/query-indexes.md"]) {
    const markdown = read(source);
    assert.match(
      markdown,
      /\]\(\.\/scale-acceptance-gate\.md\)/,
      `${source} must link to the surviving scale acceptance gate`,
    );

    for (const [, rawTarget] of markdown.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
      const target = rawTarget.trim().replace(/^<|>$/g, "").split(/[?#]/, 1)[0];
      if (!target || /^(?:https?:|mailto:|tel:|#|\/)/i.test(target)) continue;
      const resolved = resolve(repoRoot, dirname(source), decodeURI(target));
      assert.equal(existsSync(resolved), true, `${source} links to missing ${target}`);
    }
  }
});

test("planning, status, and authorship pages name their maintained records", () => {
  const readme = read("docs/README.md");
  const status = read("docs/STATUS.md");
  const authorship = read("AUTHORSHIP.md");
  const triage = read("docs/runbooks/backlog-triage.md");
  const marketingSpec = read("docs/marketing-site-and-profiles-spec.md");
  const platformReviews = read("docs/research/platform-reviews.md");
  const stagedPromotion = read("docs/release-architecture/staged-promotion-pipeline.md");

  assert.match(readme, /November 12, 2026/);
  assert.match(stagedPromotion, /#585/);
  assert.doesNotMatch(readme, /pull\/(?:586|587)/);
  const schemaRow = readme.split("\n").find((line) => line.startsWith("| How does schema reach"));
  assert.match(schemaRow, /prisma migrate deploy/);
  assert.match(schemaRow, /protected production hosts never migrate during builds/);

  assert.match(status, /status-report/);
  assert.match(status, /status-refresh\.yml/);
  assert.match(status, /committed policy page/);
  assert.match(status, /default invocation reads current issues/i);
  assert.match(status, /prints an informational report to standard output/i);
  assert.match(status, /no mode writes to\s+the repository tree/i);
  assert.match(status, /--summary.*GITHUB_STEP_SUMMARY/s);
  assert.match(status, /--publish.*temporary.*GitHub issue/s);

  assert.match(authorship, /github\.com\/The-AIE\/Conference-OS\/commits\/main/);
  assert.match(authorship, /github\.com\/The-AIE\/Conference-OS\/pulls/);
  assert.match(authorship, /does not claim that this public record proves every listed decision contemporaneously/);

  assert.doesNotMatch(triage, /append-only|Never delete backlog rows|never dropped/i);
  assert.doesNotMatch(marketingSpec, /BACKLOG\.md is the living tracker/);
  assert.doesNotMatch(marketingSpec, /Prioritized in BACKLOG/);
  assert.doesNotMatch(platformReviews, /extracted into `\.\.\/BACKLOG\.md`/);

  for (const source of ["scripts/agent-harness-lib.mjs", "scripts/generate-status.mjs"]) {
    for (const [, target] of read(source).matchAll(/`((?:AGENTS|docs\/[^`]+)\.md)`/g)) {
      assert.equal(existsSync(resolve(repoRoot, target)), true, `${source} points to missing ${target}`);
    }
  }
});

test("case-study removal leaves truthful generated-directory comments and no dangling command", () => {
  const gitignore = read(".gitignore"), packageJson = JSON.parse(read("package.json"));
  assert.match(gitignore, /^\/tmp\/$/m); assert.match(gitignore, /^\/output\/$/m);
  assert.doesNotMatch(gitignore, /build-conferenceos-case-study-pdf|private appendices|(?:private|evidence)[ -]edition/i);
  assert.equal(packageJson.scripts["docs:case-study-pdf"], undefined);
  for (const path of ["scripts/build-conferenceos-case-study-pdf.mjs", "docs/BUILDING-CONFERENCEOS-CASE-STUDY.md", "docs/case-study-appendices", "docs/case-study-assets"]) assert.equal(existsSync(resolve(repoRoot, path)), false, `${path} must stay removed`);
  assert.doesNotMatch(read("docs/README.md"), /BUILDING-CONFERENCEOS-CASE-STUDY\.md/);
});
test("secret-scan exceptions keep only concise public-safe categories", () => {
  const comments = read(".gitleaksignore")
    .split("\n")
    .filter((line) => line.startsWith("#"));

  assert.deepEqual(comments, [
    "# Exact false-positive exceptions required by the full-history secret scan.",
    "# Synthetic test fixtures.",
    "# Documentation placeholders.",
    "# Source identifiers and programming-language syntax.",
    "# Scanner-comment false positives.",
    "# Migration checksum literals.",
  ]);
});
test("current public documentation retains the expected public inventory", () => {
  const files = publicMarkdownFiles(repoRoot);
  const expected = ["AGENTS.md", "CONTRIBUTING.md", "docs/README.md", "docs/testing-strategy.md", "plugins/conference-os-admin/README.md", ".agents/skills/principle-prove-it-works/SKILL.md"];
  assert.deepEqual(expected.filter((file) => !files.includes(file)), []);
});
test("production inventory includes archive, plugins, and agent skills", () => {
  const root = mkdtempSync(join(tmpdir(), "public-doc-inventory-")), fixture = { "docs/archive/history.md": "[Missing](./gone.md)\n", "plugins/example/README.md": "# Plugin\n", ".agents/skills/example/SKILL.md": "# Skill\n" };
  try { for (const [file, text] of Object.entries(fixture)) { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); } assert.deepEqual(publicMarkdownFiles(root), Object.keys(fixture).sort()); assert.deepEqual(checkRepositoryMarkdownLinks(root).violations.map(({ file, code }) => ({ file, code })), [{ file: "docs/archive/history.md", code: "broken-relative-link" }]); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
