/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, relative, resolve } from "node:path";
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
const maskMarkdown = (markdown) => markdown.replace(/[^\r\n]/g, " ");
const renderedMarkdown = (markdown) => {
  let fence;
  const withoutBlockCode = markdown.split(/(?<=\n)/).map((line) => {
    const content = line.replace(/[\r\n]+$/, "");
    if (fence) {
      const closing = content.match(/^ {0,3}(`+|~+)[ \t]*$/);
      if (closing && closing[1][0] === fence.marker && closing[1].length >= fence.length) {
        fence = undefined;
      }
      return maskMarkdown(line);
    }

    const opening = content.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (opening && (opening[1][0] === "~" || !opening[2].includes("`"))) {
      fence = { marker: opening[1][0], length: opening[1].length };
      return maskMarkdown(line);
    }
    return /^(?: {4}|\t)/.test(content) ? maskMarkdown(line) : line;
  }).join("");
  const withoutCode = inlineCodeRanges(withoutBlockCode).reduce((rendered, [start, end]) =>
    rendered.slice(0, start) + maskMarkdown(rendered.slice(start, end)) + rendered.slice(end),
  withoutBlockCode);
  return [...withoutCode.matchAll(/<!--[\s\S]*?(?:-->|$)/g)].reduce((rendered, match) => {
    const end = match.index + match[0].length;
    return rendered.slice(0, match.index) + maskMarkdown(rendered.slice(match.index, end)) + rendered.slice(end);
  }, withoutBlockCode);
};
const inlineCodeRanges = (markdown) => {
  const ranges = [];
  for (let start = markdown.indexOf("`"); start !== -1;) {
    let openerEnd = start;
    while (markdown[openerEnd] === "`") openerEnd += 1;
    const length = openerEnd - start;
    let cursor = openerEnd;
    let closingEnd;
    while (cursor < markdown.length) {
      const closingStart = markdown.indexOf("`", cursor);
      if (closingStart === -1) break;
      closingEnd = closingStart;
      while (markdown[closingEnd] === "`") closingEnd += 1;
      if (closingEnd - closingStart === length) break;
      cursor = closingEnd;
      closingEnd = undefined;
    }
    if (closingEnd) ranges.push([start, closingEnd]);
    start = markdown.indexOf("`", closingEnd ?? openerEnd);
  }
  return ranges;
};
const matchesOutsideInlineCode = (markdown, pattern) => {
  const ranges = inlineCodeRanges(markdown);
  return [...markdown.matchAll(pattern)].filter((match) =>
    !ranges.some(([start, end]) => match.index >= start && match.index < end)
  );
};
const githubHeadingAnchors = (markdown) => {
  const occurrences = new Map();
  return new Set(matchesOutsideInlineCode(renderedMarkdown(markdown), /^#{1,6}\s+(.+)$/gm)
    .map(([, heading]) => {
    const baseAnchor = githubHeadingAnchor(heading);
    let anchor = baseAnchor;
    while (occurrences.has(anchor)) {
      const suffix = (occurrences.get(baseAnchor) ?? 0) + 1;
      occurrences.set(baseAnchor, suffix);
      anchor = `${baseAnchor}-${suffix}`;
    }
    occurrences.set(anchor, 0);
    return anchor;
  }));
};
const markdownFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.name === "archive" ? [] : entry.isDirectory()
    ? markdownFiles(resolve(dir, entry.name))
    : entry.name.endsWith(".md") ? [resolve(dir, entry.name)] : []
);
const assertSameFileAnchors = (dir) => {
  for (const path of markdownFiles(dir)) {
    const markdown = readFileSync(path, "utf8");
    const headingAnchors = githubHeadingAnchors(markdown);
    const sameFileAnchors = matchesOutsideInlineCode(renderedMarkdown(markdown), /\]\(#([^)]+)\)/g)
      .map((match) => match[1]);
    for (const anchor of sameFileAnchors) {
      const label = relative(repoRoot, path);
      assert.equal(headingAnchors.has(anchor), true, `${label} points to missing #${anchor}`);
    }
  }
};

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
  const gitignore = read(".gitignore");
  const packageJson = JSON.parse(read("package.json"));

  assert.match(gitignore, /^\/tmp\/$/m);
  assert.match(gitignore, /^\/output\/$/m);
  assert.doesNotMatch(gitignore, /build-conferenceos-case-study-pdf|private appendices|(?:private|evidence)[ -]edition/i);
  assert.equal(packageJson.scripts["docs:case-study-pdf"], undefined);
  assert.equal(existsSync(resolve(repoRoot, "scripts/build-conferenceos-case-study-pdf.mjs")), false);
  assert.equal(existsSync(resolve(repoRoot, "docs/BUILDING-CONFERENCEOS-CASE-STUDY.md")), false);
  assert.equal(existsSync(resolve(repoRoot, "docs/case-study-appendices")), false);
  assert.equal(existsSync(resolve(repoRoot, "docs/case-study-assets")), false);
  assert.doesNotMatch(read("docs/README.md"), /BUILDING-CONFERENCEOS-CASE-STUDY\.md/);
});

test("GitHub heading anchors preserve spaces and literal hyphens", () => {
  assert.equal(githubHeadingAnchor("Adjacent  spaces"), "adjacent--spaces");
  assert.equal(githubHeadingAnchor("Repeated   spaces"), "repeated---spaces");
  assert.equal(githubHeadingAnchor("Literal-hyphen heading"), "literal-hyphen-heading");
  assert.equal(githubHeadingAnchor("Audio & Video"), "audio--video");
  assert.notEqual(githubHeadingAnchor("Audio & Video"), "audio-video");
  assert.equal(githubHeadingAnchor("Audio- Video"), "audio--video");
  assert.notEqual(githubHeadingAnchor("Audio- Video"), "audio-video");
  assert.equal(githubHeadingAnchor("SECRETS_ENCRYPTION_KEY"), "secrets_encryption_key");
  assert.notEqual(githubHeadingAnchor("SECRETS_ENCRYPTION_KEY"), "secretsencryptionkey");
  assert.equal(githubHeadingAnchor("ERR_AUTH_*"), "err_auth_");
});

test("GitHub heading extraction follows ATX and Setext structure", () => {
  const root = mkdtempSync(resolve(tmpdir(), "conferenceos-public-doc-headings-"));
  const fixture = resolve(root, "fixture.md");
  try {
    writeFileSync(fixture, [
      "   ## Setup ##",
      "[ATX](#setup)",
      "###\tTabbed heading ###",
      "[Tabbed](#tabbed-heading)",
      "Setext title",
      "============",
      "[Setext](#setext-title)",
      "## See [docs](./guide.md)",
      "[Link label](#see-docs)",
      "## `SECRETS_ENCRYPTION_KEY` and ERR_AUTH_*",
      "[Underscores](#secrets_encryption_key-and-err_auth_)",
    ].join("\n"));
    assert.doesNotThrow(() => assertSameFileAnchors(root));

    writeFileSync(fixture, "#\nMissing\n[Bare marker](#missing)\n");
    assert.throws(() => assertSameFileAnchors(root), /fixture\.md points to missing #missing/);

    writeFileSync(fixture, "## SECRETS_ENCRYPTION_KEY\n[Wrong](#secretsencryptionkey)\n");
    assert.throws(() => assertSameFileAnchors(root), /points to missing #secretsencryptionkey/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("same-file anchor validation handles duplicate headings per Markdown file", () => {
  const root = mkdtempSync(resolve(tmpdir(), "conferenceos-public-doc-contracts-"));
  try {
    writeFileSync(resolve(root, "first.md"), [
      "# Setup",
      "[First](#setup)",
      "## Setup",
      "[Second](#setup-1)",
      "## Setup",
      "[Third](#setup-2)",
      "## Setup-1",
      "[Collision](#setup-1-1)",
      "## Ordinary unique heading",
      "[Unique](#ordinary-unique-heading)",
    ].join("\n"));
    writeFileSync(resolve(root, "second.md"), [
      "# Setup",
      "[Fresh first](#setup)",
      "## Setup",
      "[Fresh second](#setup-1)",
    ].join("\n"));

    assert.doesNotThrow(() => assertSameFileAnchors(root));

    writeFileSync(resolve(root, "broken.md"), "# Present\n[Missing](#missing)\n");
    assert.throws(() => assertSameFileAnchors(root), /broken\.md points to missing #missing/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("same-file anchor validation ignores Markdown code and HTML comments", () => {
  const root = mkdtempSync(resolve(tmpdir(), "conferenceos-public-doc-code-contracts-"));
  const fixture = resolve(root, "fixture.md");
  try {
    writeFileSync(fixture, [
      "# Present",
      "`[Inline sample](#placeholder)`",
      "<!-- [Commented sample](#comment-placeholder) -->",
      "[Present](#present)",
    ].join("\n"));
    assert.doesNotThrow(() => assertSameFileAnchors(root));

    for (const [code, missingAnchor] of [
      ["```md\n# Fenced example\n```", "fenced-example"],
      ["    # Indented example", "indented-example"],
      ["<!--\n# Commented example\n-->", "commented-example"],
    ]) {
      writeFileSync(fixture, `${code}\n[Broken](#${missingAnchor})\n`);
      assert.throws(
        () => assertSameFileAnchors(root),
        new RegExp(`fixture\\.md points to missing #${missingAnchor}`),
      );
    }

    for (const markdown of [
      "`<!--`\n[Missing](#missing)",
      "```md\n<!--\n```\n[Missing](#missing)",
      "Open with `<!--` then [Missing](#missing) before `-->`.",
      "\\<!-- literal opener\n[Missing](#missing)",
    ]) {
      writeFileSync(fixture, markdown);
      assert.throws(() => assertSameFileAnchors(root), /fixture\.md points to missing #missing/);
    }

    writeFileSync(fixture, "[Setup](#setup)\n```md\n<!--\n```\n## Setup\n");
    assert.doesNotThrow(() => assertSameFileAnchors(root));

    for (const closer of ["``` -->", "    -->", "`-->`"]) {
      writeFileSync(fixture, `<!-- comment\n${closer}\n[Missing](#missing)\n`);
      assert.throws(() => assertSameFileAnchors(root), /fixture\.md points to missing #missing/);
    }

    writeFileSync(fixture, "[Setup](#setup)\n<!-- comment\n``` -->\n## Setup\n");
    assert.doesNotThrow(() => assertSameFileAnchors(root));

    for (const markdown of [
      "<!-- closed -->\n# Present\n[Present](#present)",
      "# Present\n[Present](#present)\n<!-- unclosed",
      "```md\n<!-- code marker -->\n```\n# Present\n[Present](#present)",
      "`<!-- inline marker -->`\n# Present\n[Present](#present)",
    ]) {
      writeFileSync(fixture, markdown);
      assert.doesNotThrow(() => assertSameFileAnchors(root));
    }

    writeFileSync(fixture, "# Present\n[Actually missing](#missing)\n");
    assert.throws(() => assertSameFileAnchors(root), /fixture\.md points to missing #missing/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("code spans stop at CommonMark block boundaries", () => {
  const root = mkdtempSync(resolve(tmpdir(), "conferenceos-public-doc-code-spans-"));
  const fixture = resolve(root, "fixture.md");
  try {
    writeFileSync(fixture, "Press the ` key.\n\n## Setup\n[Setup](#setup)\n");
    assert.doesNotThrow(() => assertSameFileAnchors(root));

    writeFileSync(fixture, "Press the ` key.\n## `Setup`\n[Setup](#setup)\n");
    assert.doesNotThrow(() => assertSameFileAnchors(root));

    for (const markdown of [
      "Press the ` key.\n\n[Missing](#missing)\n",
      "Press the ` key.\n## Later\n`sample` and [Missing](#missing)\n",
    ]) {
      writeFileSync(fixture, markdown);
      assert.throws(() => assertSameFileAnchors(root), /fixture\.md points to missing #missing/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("indented code masking respects paragraph and list continuation context", () => {
  const root = mkdtempSync(resolve(tmpdir(), "conferenceos-public-doc-indented-"));
  const fixture = resolve(root, "fixture.md");
  try {
    for (const markdown of [
      "Paragraph text\n    [Missing](#missing)\n",
      "1. Step\n    see [Missing](#missing)\n",
    ]) {
      writeFileSync(fixture, markdown);
      assert.throws(() => assertSameFileAnchors(root), /fixture\.md points to missing #missing/);
    }

    for (const markdown of [
      "    [Code sample](#missing)\n",
      "Intro\n\n    [Code sample](#missing)\n",
      "\t[Code sample](#missing)\n",
    ]) {
      writeFileSync(fixture, markdown);
      assert.doesNotThrow(() => assertSameFileAnchors(root));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("current documentation maps same-file anchors to surviving headings", () => {
  const checked = assertSameFileAnchors(resolve(repoRoot, "docs"), [
    "README.md",
    "GETTING_STARTED.md",
    "AGENTS.md",
  ]);
  assert.ok(checked >= 25, `expected at least 25 maintained same-file links, checked ${checked}`);
});
