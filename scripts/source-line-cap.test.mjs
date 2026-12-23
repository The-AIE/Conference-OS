/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ESLint } from "eslint";

import {
  auditSourceLineBaseline,
  baselineRatchetProblems,
  countEffectiveLines,
  loadSourceLineBaseline,
  loadOriginMainBaseline,
} from "./source-line-cap.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const baselinePath = fileURLToPath(
  new URL("./source-line-cap.baseline.json", import.meta.url),
);
const baselineRelativePath = "scripts/source-line-cap.baseline.json";
const entries = loadSourceLineBaseline(baselinePath);
let currentAudit;
const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfig: [
    {
      files: ["src/**/*.{cjs,cts,js,jsx,mjs,mts,ts,tsx}"],
      languageOptions: {
        parserOptions: { project: false, projectService: false },
      },
      rules: {
        "@typescript-eslint/await-thenable": "off",
        "@typescript-eslint/no-floating-promises": "off",
        "@typescript-eslint/no-misused-promises": "off",
      },
    },
  ],
});

function effectiveSource(lines) {
  return Array.from({ length: lines }, (_, index) => `void ${index};`).join("\n");
}

function sourceWithLeadingDirective(directive, lines) {
  return `${directive}\n${effectiveSource(lines)}`;
}

function grandfatheredEntry() {
  return entries.find((entry) => entry.path.includes("[")) ?? entries[0];
}

async function maxLinesMessages(source, filePath) {
  const [result] = await eslint.lintText(source, { filePath });
  return result.messages.filter((message) => message.ruleId?.endsWith("/max-lines"));
}

function auditCurrentBaseline() {
  currentAudit ??= auditSourceLineBaseline({ root: repoRoot, entries });
  return currentAudit;
}

test("checked-in baseline is sorted, minimal, path-safe, and exact", () => {
  const audit = auditCurrentBaseline();
  assert.deepEqual(audit.problems, []);
  assert.equal(audit.inventory.length, entries.length);
  assert.ok(entries.length > 0, "baseline must exercise the grandfathered path");
});

test("checked-in baseline never adds a path or raises a count from origin/main", () => {
  const priorEntries = loadOriginMainBaseline({
    root: repoRoot,
    relativePath: baselineRelativePath,
  });
  assert.deepEqual(baselineRatchetProblems(entries, priorEntries), []);
});

test("ESLint rejects a new 601-effective-line source file", async () => {
  const messages = await maxLinesMessages(
    effectiveSource(601),
    "src/__source_line_cap_fixture__.ts",
  );
  assert.equal(messages.length, 1);
  assert.match(messages[0].message, /601/);
  assert.equal(messages[0].severity, 2);
});

for (const directive of [
  "/* eslint-disable */",
  "/* eslint-disable max-lines, source-lines/max-lines */",
]) {
  test(`inline directive cannot hide source lines: ${directive}`, (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "source-line-cap-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(path.join(root, "src"));

    const overCapPath = "src/directive-fixture.ts";
    const overCapSource = sourceWithLeadingDirective(directive, 601);
    writeFileSync(path.join(root, overCapPath), overCapSource);

    assert.equal(countEffectiveLines(overCapSource, overCapPath), 601);
    const overCapAudit = auditSourceLineBaseline({ root, entries: [] });
    assert.deepEqual(overCapAudit.inventory, [{ path: overCapPath, lines: 601 }]);
    assert.deepEqual(overCapAudit.problems, [
      `${overCapPath}: 601 effective lines exceeds 600 but is missing from the baseline`,
    ]);

    const atCapSource = sourceWithLeadingDirective(directive, 600);
    writeFileSync(path.join(root, overCapPath), atCapSource);

    assert.equal(countEffectiveLines(atCapSource, overCapPath), 600);
    const atCapAudit = auditSourceLineBaseline({ root, entries: [] });
    assert.deepEqual(atCapAudit, { inventory: [], problems: [] });
  });
}

test("a baseline file may not gain one effective line", async () => {
  const entry = grandfatheredEntry();
  const source = readFileSync(path.join(repoRoot, entry.path), "utf8");
  const messages = await maxLinesMessages(`${source}\nvoid 0;`, entry.path);
  assert.equal(messages.length, 1);
  assert.match(messages[0].message, new RegExp(`\\(${entry.lines + 1}\\)`));
  assert.equal(messages[0].severity, 2);
});

test("a fabricated baseline entry fails the repository contract", () => {
  const fabricated = [
    ...entries,
    { path: "src/fabricated-source-line-cap-entry.ts", lines: 601 },
  ].sort((left, right) => left.path.localeCompare(right.path));
  const audit = auditSourceLineBaseline({
    root: repoRoot,
    entries: fabricated,
    inventory: auditCurrentBaseline().inventory,
  });
  assert.ok(
    audit.problems.some((problem) => problem.includes("fabricated-source-line-cap-entry.ts")),
    audit.problems.join("\n"),
  );
  assert.ok(
    baselineRatchetProblems(fabricated, entries).some((problem) =>
      problem.includes("new baseline entries are forbidden"),
    ),
  );
});

test("the baseline ratchet allows removals and reduced counts", () => {
  const reduced = entries.slice(1).map((entry, index) =>
    index === 0 ? { ...entry, lines: entry.lines - 1 } : entry,
  );
  assert.deepEqual(baselineRatchetProblems(reduced, entries), []);
});

test("contributor guidance explains how to ratchet a shrinking baseline entry", () => {
  const contributing = readFileSync(path.join(repoRoot, "CONTRIBUTING.md"), "utf8")
    .replace(/\s+/gu, " ");
  assert.ok(
    contributing.includes(
      "When a grandfathered file shrinks but remains over 600 effective lines, update its entry in `scripts/source-line-cap.baseline.json` to the new effective-line count. Remove the entry once the file reaches 600 effective lines or fewer. Run `node --test scripts/source-line-cap.test.mjs` to verify the baseline change.",
    ),
  );
});

test("whitespace and comments cannot hide effective growth", async () => {
  const entry = grandfatheredEntry();
  const source = readFileSync(path.join(repoRoot, entry.path), "utf8");
  const mutation = `${source}\n\n// irrelevant padding\n/* more padding */\nvoid 0;\n`;
  const messages = await maxLinesMessages(mutation, entry.path);
  assert.equal(messages.length, 1);
  assert.match(messages[0].message, new RegExp(`\\(${entry.lines + 1}\\)`));
});

test("blank and comment-only growth remains allowed", async () => {
  const entry = grandfatheredEntry();
  const source = readFileSync(path.join(repoRoot, entry.path), "utf8");
  const mutation = `${source}\n\n// allowed padding\n/* allowed\n * padding\n */\n`;
  assert.deepEqual(await maxLinesMessages(mutation, entry.path), []);
});

test("#105 schedule track extraction retains its exact lower line cap", async () => {
  const file = "src/app/(admin)/organizer/events/[slug]/schedule/actions.ts";
  const entry = entries.find(entry => entry.path === file);
  assert.equal(entry.lines, 976);
  const source = readFileSync(path.join(repoRoot, file), "utf8");
  assert.equal(countEffectiveLines(source, file), entry.lines);
  const messages = await maxLinesMessages(`${source}\nvoid 0;`, file);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].severity, 2);
});

for (const relativePath of [
  "src/app/(admin)/organizer/events/[slug]/crm/actions.ts",
  "src/lib/crm/contact-spine.ts",
]) {
  test(`collision snapshot extraction keeps the exact line cap for ${relativePath} (#471)`, async () => {
    const entry = entries.find(({ path: entryPath }) => entryPath === relativePath);
    assert.ok(entry);
    const source = readFileSync(path.join(repoRoot, relativePath), "utf8");
    assert.equal(countEffectiveLines(source, relativePath), entry.lines);
    const messages = await maxLinesMessages(`${source}\nvoid 0;`, relativePath);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].severity, 2);
    const raised = entries.map(row => row.path === relativePath ? { ...row, lines: row.lines + 1 } : row);
    assert.deepEqual(baselineRatchetProblems(raised, entries), [
      `${relativePath}: baseline count grew from ${entry.lines} to ${entry.lines + 1}`,
    ]);
    assert.ok(auditSourceLineBaseline({ root: repoRoot, entries: raised,
      inventory: auditCurrentBaseline().inventory }).problems.some(problem => problem.includes(relativePath)));
  });
}

test('#726 schedule save extraction retains its exact lower line cap', async () => {
  const file = 'src/app/(admin)/organizer/events/[slug]/schedule/schedule-builder.tsx';
  const entry = entries.find(entry => entry.path === file);
  assert.equal(entry.lines, 938);
  const source = readFileSync(path.join(repoRoot, file), 'utf8');
  assert.equal(countEffectiveLines(source, file), entry.lines);
  const messages = await maxLinesMessages(`${source}\nvoid 0;`, file);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].severity, 2);
});

test('retry hardening baseline reductions still reject growth and stale counts (#429)', async () => {
  for (const filePath of [
    'src/app/(admin)/organizer/events/[slug]/crm/actions.ts',
    'src/app/(admin)/organizer/events/[slug]/projects/playbook-actions.ts',
    'src/lib/nav-items-actions.ts',
    'src/lib/services/sponsorship.ts',
    'src/lib/site-footer-write.ts',
    'src/app/(admin)/organizer/events/[slug]/projects/actions.ts',
    'src/app/(admin)/organizer/events/[slug]/settings/sections/event-details.tsx',
    'src/app/(admin)/organizer/events/[slug]/sponsorship/actions.ts',
  ]) {
    const entry = entries.find((row) => row.path === filePath);
    assert.ok(entry);
    const source = readFileSync(path.join(repoRoot, filePath), 'utf8');
    assert.equal(countEffectiveLines(source, filePath), entry.lines);
    const messages = await maxLinesMessages(`${source}\nvoid 0;`, filePath);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].severity, 2);
    const stale = entries.map((row) => row.path === filePath ? { ...row, lines: row.lines + 1 } : row);
    const audit = auditSourceLineBaseline({ root: repoRoot, entries: stale, inventory: auditCurrentBaseline().inventory });
    assert.ok(audit.problems.some((problem) => problem.includes(filePath)));
  }
});

test('invoice read extraction lowers exact caps and rejects renewed growth (#564)', async () => {
  for (const filePath of ['src/lib/crm/sponsorship-deal-detail-read.ts', 'src/lib/crm/sponsorship-workspace-read.ts']) {
    const entry = entries.find(row => row.path === filePath);
    const source = readFileSync(path.join(repoRoot, filePath), 'utf8');
    assert.equal(countEffectiveLines(source, filePath), entry.lines);
    const messages = await maxLinesMessages(`${source}\nvoid 0;`, filePath);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].severity, 2);
    const raised = entries.map(row => row.path === filePath ? { ...row, lines: row.lines + 1 } : row);
    assert.ok(baselineRatchetProblems(raised, entries).some(problem => problem.includes(filePath)));
  }
});
