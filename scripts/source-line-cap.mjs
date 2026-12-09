/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Linter } from "eslint";
import { builtinRules } from "eslint/use-at-your-own-risk";
import typescriptParser from "@typescript-eslint/parser";

export const SOURCE_LINE_CAP = 600;
const SOURCE_EXTENSIONS = new Set([
  ".cjs",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".mts",
  ".ts",
  ".tsx",
]);
const SOURCE_GLOB = "src/**/*.{cjs,cts,js,jsx,mjs,mts,ts,tsx}";
const GENERATED_PREFIX = "src/generated/prisma/";
const linter = new Linter();
const sourceLinePlugin = {
  rules: { "max-lines": builtinRules.get("max-lines") },
};

export const sourceLineRule = (max) => [
  "error",
  { max, skipBlankLines: true, skipComments: true },
];

export function sourceLineCapConfig(entries) {
  return [
    {
      files: [SOURCE_GLOB],
      plugins: { "source-lines": sourceLinePlugin },
      rules: { "source-lines/max-lines": sourceLineRule(SOURCE_LINE_CAP) },
    },
    ...entries.map((entry) => ({
      files: [escapeGlobPath(entry.path)],
      rules: { "source-lines/max-lines": sourceLineRule(entry.lines) },
    })),
  ];
}

export function loadSourceLineBaseline(baselinePath) {
  return parseSourceLineBaseline(readFileSync(baselinePath, "utf8"), baselinePath);
}

export function loadOriginMainBaseline({ root, relativePath }) {
  const baseRef = spawnSync("git", ["cat-file", "-e", "origin/main^{commit}"], {
    cwd: root,
    encoding: "utf8",
  });
  if (baseRef.status !== 0) {
    throw new Error(`cannot audit source-line baseline without origin/main: ${baseRef.stderr.trim()}`);
  }
  const result = spawnSync("git", ["show", `origin/main:${relativePath}`], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.status !== 0) return null;
  return parseSourceLineBaseline(result.stdout, `origin/main:${relativePath}`);
}

export function baselineRatchetProblems(entries, priorEntries) {
  if (!priorEntries) return [];
  const priorByPath = new Map(priorEntries.map((entry) => [entry.path, entry.lines]));
  const problems = [];
  for (const entry of entries) {
    const priorLines = priorByPath.get(entry.path);
    if (priorLines === undefined) {
      problems.push(`${entry.path}: new baseline entries are forbidden`);
    } else if (entry.lines > priorLines) {
      problems.push(`${entry.path}: baseline count grew from ${priorLines} to ${entry.lines}`);
    }
  }
  return problems;
}

function parseSourceLineBaseline(text, label) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${label}: source-line baseline is unreadable: ${error.message}`);
  }
  const problems = baselineShapeProblems(parsed);
  if (problems.length > 0) {
    throw new Error(`${label}: source-line baseline is invalid:\n${problems.join("\n")}`);
  }
  return parsed;
}

export function auditSourceLineBaseline({ root, entries, inventory: suppliedInventory }) {
  const problems = baselineShapeProblems(entries);
  const inventory = suppliedInventory ??
    discoverSourceFiles(root)
      .map((relativePath) => ({
        path: relativePath,
        lines: countEffectiveLines(
          readFileSync(path.join(root, relativePath), "utf8"),
          relativePath,
        ),
      }))
      .filter((entry) => entry.lines > SOURCE_LINE_CAP);

  if (!Array.isArray(entries)) return { inventory, problems };

  const actualByPath = new Map(inventory.map((entry) => [entry.path, entry.lines]));
  const baselineByPath = new Map();
  for (const entry of entries) {
    if (!isBaselineEntry(entry)) continue;
    baselineByPath.set(entry.path, entry.lines);
    const actual = actualByPath.get(entry.path);
    if (actual === undefined) {
      problems.push(`${entry.path}: baseline entry is not a current source file over ${SOURCE_LINE_CAP} effective lines`);
    } else if (actual !== entry.lines) {
      problems.push(`${entry.path}: baseline records ${entry.lines} effective lines but current source has ${actual}`);
    }
  }
  for (const entry of inventory) {
    if (!baselineByPath.has(entry.path)) {
      problems.push(`${entry.path}: ${entry.lines} effective lines exceeds ${SOURCE_LINE_CAP} but is missing from the baseline`);
    }
  }
  return { inventory, problems };
}

export function countEffectiveLines(source, filename = "source.ts") {
  const messages = linter.verify(
    source,
    {
      files: ["**/*.{cjs,cts,js,jsx,mjs,mts,ts,tsx}"],
      linterOptions: { noInlineConfig: true },
      languageOptions: {
        parser: typescriptParser,
        parserOptions: {
          ecmaFeatures: { jsx: true },
          ecmaVersion: "latest",
          sourceType: "module",
        },
      },
      rules: { "max-lines": sourceLineRule(0) },
    },
    { filename },
  );
  const parseFailure = messages.find((message) => message.fatal);
  if (parseFailure) {
    throw new Error(`${filename}: ESLint could not count effective lines: ${parseFailure.message}`);
  }
  const report = messages.find(
    (message) => message.ruleId === "max-lines" && message.messageId === "exceed",
  );
  if (!report) return 0;
  const match = report.message.match(/\((\d+)\)/u);
  if (!match) throw new Error(`${filename}: ESLint returned an unreadable max-lines report`);
  return Number(match[1]);
}

function baselineShapeProblems(entries) {
  if (!Array.isArray(entries)) return ["baseline root must be an array"];
  const problems = [];
  let previous = "";
  const seen = new Set();
  for (const [index, entry] of entries.entries()) {
    if (!isBaselineEntry(entry)) {
      problems.push(`baseline entry ${index} must contain only a path string and integer line count`);
      continue;
    }
    if (!isSafeSourcePath(entry.path)) {
      problems.push(`${entry.path}: baseline path must be a normalized src/** source path`);
    }
    if (entry.lines <= SOURCE_LINE_CAP) {
      problems.push(`${entry.path}: baseline count must exceed ${SOURCE_LINE_CAP}`);
    }
    if (seen.has(entry.path)) problems.push(`${entry.path}: duplicate baseline entry`);
    if (previous && previous >= entry.path) {
      problems.push(`${entry.path}: baseline entries must be strictly sorted by path`);
    }
    seen.add(entry.path);
    previous = entry.path;
  }
  return problems;
}

function isBaselineEntry(entry) {
  return Boolean(
    entry &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      Object.keys(entry).length === 2 &&
      typeof entry.path === "string" &&
      Number.isInteger(entry.lines),
  );
}

function isSafeSourcePath(relativePath) {
  return (
    relativePath.startsWith("src/") &&
    !relativePath.startsWith(GENERATED_PREFIX) &&
    !relativePath.includes("\\") &&
    path.posix.normalize(relativePath) === relativePath &&
    SOURCE_EXTENSIONS.has(path.posix.extname(relativePath))
  );
}

function discoverSourceFiles(root) {
  const sourceRoot = path.join(root, "src");
  if (!existsSync(sourceRoot)) return [];
  const files = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(absolute);
      } else if (entry.isFile()) {
        const relative = path.relative(root, absolute).split(path.sep).join("/");
        if (isSafeSourcePath(relative)) files.push(relative);
      }
    }
  };
  visit(sourceRoot);
  return files.sort();
}

function escapeGlobPath(relativePath) {
  return relativePath.replace(/[\[\]]/gu, (character) =>
    character === "[" ? "[[]" : "[]]",
  );
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const baselinePath = fileURLToPath(
    new URL("./source-line-cap.baseline.json", import.meta.url),
  );
  const entries = loadSourceLineBaseline(baselinePath);
  const audit = auditSourceLineBaseline({ root, entries });
  if (audit.problems.length > 0) {
    console.error(audit.problems.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(`source-line baseline: ${entries.length} exact entries`);
  }
}
