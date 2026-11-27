#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { isMainModule } from "./lib/is-main.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const SOURCE_EXTENSIONS = new Set([".cjs", ".css", ".js", ".jsx", ".mjs", ".ts", ".tsx"]);
const CODE_EXTENSIONS = new Set([".cjs", ".js", ".jsx", ".mjs", ".ts", ".tsx"]);

const REVIEW_HISTORY_PATTERNS = [
  /\bround[- ]?\d+\b/i,
  /\breview findings?\b/i,
  /\b(?:Codex|Devin|Claude)\s*#/i,
  /\bper review\b/i,
  /\bPR\s*#\d+\s+review\b/i,
  /\breview\s+round\s*\d+\b/i,
  /\bre-review\b/i,
  /\breview\s+(?:fix|comments?|finding)\b/i,
  /\bCodeRabbit\s+review\b/i,
  /\b(?:HIGH|MEDIUM|LOW|BLOCKER)\s+finding\b/i,
  /\bfindings?\s+\d+\b/i,
  /\brounds?[- ]\d+\b/i,
];
const NUMBERED_REFERENCE_RE = /#(\d+)\b/g;
const REPOSITORY_URL_REFERENCE_RE =
  /https?:\/\/(?:www\.)?github\.com\/The-AIE\/Conference-OS\/(?:issues|pull)\/(\d+)\b/gi;
// GitHub uses one shared sequence for issues and pull requests. At the sensor's
// introduction, 436 was the latest public number in this repository. Newer
// references must update this bound after the referenced issue or PR exists.
const MAX_REPOSITORY_ISSUE_OR_PR = 436;

// These exact comments are being rewritten on the active data-subject-rights
// stack. Hashes keep only the current text exempt; any new comment still fails.
const DEFERRED_COMMENT_HASHES = new Map([
  ["src/inngest/data-subject-request-watchdog.ts", new Set([
    "229e7706c10c77deb2f02530768d17d44e95133dab372ea601e7ae79a350ee5e",
    "c51dfb9d966c803777107681a827c43246233180a5270d164d377fba1838be52",
  ])],
  ["src/lib/data-subject-rights/index.ts", new Set([
    "1210299dc9e6f6c7f3f612f096e0cd9cb9dd27e6675652ab42bc5125ae214e93",
  ])],
  ["src/lib/data-subject-rights/subject.ts", new Set([
    "49a7d91b562c4a1952b83636bb6b592d0b011170d4239a669af7557cb44eceb2",
  ])],
]);

function hashComment(text) {
  return createHash("sha256").update(text).digest("hex");
}

function sourceFiles(root) {
  const files = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      const relative = path.relative(root, absolute).split(path.sep).join("/");
      if (entry.isDirectory() && relative === "src/generated") continue;
      if (entry.isDirectory()) walk(absolute);
      else if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) files.push(absolute);
    }
  };
  walk(path.join(root, "src"));
  return files.sort();
}

function codeComments(file, text) {
  const scriptKind = /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind);
  const comments = new Map();
  const collect = (ranges) => {
    for (const range of ranges ?? []) {
      comments.set(range.pos, { start: range.pos, text: text.slice(range.pos, range.end) });
    }
  };
  const visit = (node) => {
    collect(ts.getLeadingCommentRanges(text, node.getFullStart()));
    collect(ts.getTrailingCommentRanges(text, node.getEnd()));
    if (ts.isJsxExpression(node) && node.expression === undefined) {
      const start = node.getStart(sourceFile) + 1;
      const inner = text.slice(start, node.getEnd() - 1);
      for (const match of inner.matchAll(/\/\*[\s\S]*?\*\//g)) {
        const position = start + match.index;
        comments.set(position, { start: position, text: match[0] });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...comments.values()].sort((left, right) => left.start - right.start);
}

function cssComments(text) {
  return [...text.matchAll(/\/\*[\s\S]*?\*\//g)].map((match) => ({
    start: match.index,
    text: match[0],
  }));
}

export function extractComments(file, text) {
  return CODE_EXTENSIONS.has(path.extname(file)) ? codeComments(file, text) : cssComments(text);
}

export function commentViolationReason(comment) {
  if (REVIEW_HISTORY_PATTERNS.some((pattern) => pattern.test(comment))) {
    return "narrates review history";
  }
  const references = [
    ...[...comment.matchAll(NUMBERED_REFERENCE_RE)].map((match) => Number(match[1])),
    ...[...comment.matchAll(REPOSITORY_URL_REFERENCE_RE)].map((match) => Number(match[1])),
  ];
  if (references.some((number) => number > MAX_REPOSITORY_ISSUE_OR_PR)) {
    return "uses an unverifiable issue or pull-request number; link a repository issue or an ADR instead";
  }
  return null;
}

export function findSourceCommentHistory(options = {}) {
  const root = options.root ?? REPO_ROOT;
  const files = options.files ?? sourceFiles(root);
  const findings = [];

  for (const absolute of files) {
    const relative = path.relative(root, absolute).split(path.sep).join("/");
    const text = fs.readFileSync(absolute, "utf8");
    for (const comment of extractComments(relative, text)) {
      const reason = commentViolationReason(comment.text);
      if (!reason) continue;
      if (DEFERRED_COMMENT_HASHES.get(relative)?.has(hashComment(comment.text))) continue;
      const line = text.slice(0, comment.start).split("\n").length;
      findings.push({ file: relative, line, reason, comment: comment.text });
    }
  }
  return findings;
}

export function formatSourceCommentHistory(findings) {
  return findings.map(({ file, line, reason }) => `${file}:${line}: ${reason}`);
}

function findingKey(finding) {
  return `${finding.file}\0${finding.reason}\0${hashComment(finding.comment)}`;
}

export function unexpectedSourceCommentHistory(current, baseline) {
  const remaining = new Map();
  for (const finding of baseline) {
    const key = findingKey(finding);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  return current.filter((finding) => {
    const key = findingKey(finding);
    const count = remaining.get(key) ?? 0;
    if (count === 0) return true;
    remaining.set(key, count - 1);
    return false;
  });
}

export function defaultBaseRef(root, execute = execFileSync) {
  try {
    return execute("git", ["merge-base", "origin/main", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
  } catch (error) {
    throw new Error("cannot resolve the merge-base of origin/main and HEAD", { cause: error });
  }
}

export function findNewSourceCommentHistory(options = {}) {
  const root = options.root ?? REPO_ROOT;
  const files = options.files ?? sourceFiles(root);
  const current = findSourceCommentHistory({ ...options, root, files });
  const baseRef = options.baseRef ?? defaultBaseRef(root);
  const baseline = [];

  for (const absolute of files) {
    const relative = path.relative(root, absolute).split(path.sep).join("/");
    let text;
    try {
      text = execFileSync("git", ["show", `${baseRef}:${relative}`], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 50 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      continue;
    }
    for (const comment of extractComments(relative, text)) {
      const reason = commentViolationReason(comment.text);
      if (!reason) continue;
      if (DEFERRED_COMMENT_HASHES.get(relative)?.has(hashComment(comment.text))) continue;
      const line = text.slice(0, comment.start).split("\n").length;
      baseline.push({ file: relative, line, reason, comment: comment.text });
    }
  }
  return unexpectedSourceCommentHistory(current, baseline);
}

export function runSourceCommentHistorySensor(options = {}) {
  const log = options.log ?? console.log;
  const error = options.error ?? console.error;
  let findings;
  try {
    findings = options.all
      ? findSourceCommentHistory(options)
      : findNewSourceCommentHistory(options);
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    error(`CANNOT EVALUATE: ${message}`);
    return 2;
  }
  if (findings.length === 0) {
    log("PASS: source comments contain no private issue shorthand or review-round narration");
    return 0;
  }
  for (const finding of formatSourceCommentHistory(findings)) error(`::error::${finding}`);
  return 1;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = runSourceCommentHistorySensor({ all: process.argv.includes("--all") });
}
