/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const read = (path) => readFileSync(resolve(repoRoot, path), "utf8");
const githubHeadingAnchor = (heading) => heading
  .trim()
  .toLowerCase()
  .replace(/[`*_~]/g, "")
  .replace(/[^\p{L}\p{N}\s-]/gu, "")
  .replace(/ /g, "-");
const markdownFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.name === "archive" ? [] : entry.isDirectory()
    ? markdownFiles(resolve(dir, entry.name))
    : entry.name.endsWith(".md") ? [resolve(dir, entry.name)] : []
);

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

test("planning, status, authorship, and case-study pages name their maintained records", () => {
  const readme = read("docs/README.md");
  const status = read("docs/STATUS.md");
  const authorship = read("AUTHORSHIP.md");
  const triage = read("docs/runbooks/backlog-triage.md");
  const marketingSpec = read("docs/marketing-site-and-profiles-spec.md");
  const platformReviews = read("docs/research/platform-reviews.md");
  const stagedPromotion = read("docs/release-architecture/staged-promotion-pipeline.md");

  assert.doesNotMatch(readme, /BUILDING-CONFERENCEOS-CASE-STUDY\.md/);
  assert.equal(existsSync(resolve(repoRoot, "docs/BUILDING-CONFERENCEOS-CASE-STUDY.md")), false);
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
  const gitignore = read(".gitignore");
  const packageJson = JSON.parse(read("package.json"));

  assert.match(
    gitignore,
    /^# Repository-local scratch artifacts\.\n\/tmp\/\n# Repository-local generated output\.\n\/output\/$/m,
  );
  assert.doesNotMatch(gitignore, /build-conferenceos-case-study-pdf|private appendices|private.*edition/i);
  assert.equal(packageJson.scripts["docs:case-study-pdf"], undefined);
  assert.equal(existsSync(resolve(repoRoot, "scripts/build-conferenceos-case-study-pdf.mjs")), false);
});

test("the case-study map contains only anchors backed by surviving headings", () => {
  const caseStudyPath = resolve(repoRoot, "docs/BUILDING-CONFERENCEOS-CASE-STUDY.md");
  assert.equal(existsSync(caseStudyPath), false, "removed case-study map must not return");
  assert.doesNotMatch(read("docs/README.md"), /BUILDING-CONFERENCEOS-CASE-STUDY\.md/);
});

test("GitHub heading anchors preserve space-created and literal hyphen runs", () => {
  const positiveFixtures = [
    { name: "punctuation-created adjacent spaces", heading: "Audio & Video", anchor: "audio--video" },
    { name: "repeated spaces", heading: "Audio  Video", anchor: "audio--video" },
    { name: "literal hyphen plus space", heading: "Audio- Video", anchor: "audio--video" },
  ];
  const negativeFixtures = positiveFixtures.map((fixture) => ({ ...fixture, anchor: "audio-video" }));

  for (const fixture of positiveFixtures) assert.equal(githubHeadingAnchor(fixture.heading), fixture.anchor, `positive: ${fixture.name}`);
  for (const fixture of negativeFixtures) assert.notEqual(githubHeadingAnchor(fixture.heading), fixture.anchor, `negative: ${fixture.name}`);
});
