/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { isMainModule } from "./lib/is-main.mjs";

const FORBIDDEN_COMMANDS = new Set(["show", "cat-file", "log"]);

function stringValue(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

/**
 * Find direct child-process-style Git history reads in one unit-test source.
 * The check intentionally applies to every direct `git show`, `git cat-file`,
 * and `git log` invocation; unit tests must use checked-in fixtures instead.
 */
export function findForbiddenTestHistoryCommands(filePath, source) {
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const findings = [];
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.arguments.length >= 2) {
      const executable = stringValue(node.arguments[0]);
      const argv = node.arguments[1];
      if (executable === "git" && ts.isArrayLiteralExpression(argv) && argv.elements[0]) {
        const command = stringValue(argv.elements[0]);
        if (FORBIDDEN_COMMANDS.has(command)) {
          findings.push({
            command,
            line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
            path: filePath,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
}

export function scanUnitTestsForPinnedHistory(root = process.cwd()) {
  const unitDir = path.join(root, "tests/unit");
  const files = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile() && /\.test\.[cm]?[jt]sx?$/.test(entry.name)) files.push(absolute);
    }
  };
  visit(unitDir);
  return files.sort().flatMap((absolute) => {
    const relative = path.relative(root, absolute).split(path.sep).join("/");
    return findForbiddenTestHistoryCommands(
      relative,
      readFileSync(absolute, "utf8"),
    );
  });
}

function main() {
  const findings = scanUnitTestsForPinnedHistory();
  if (findings.length === 0) {
    console.log("Shallow-test history guard passed.");
    return;
  }
  for (const finding of findings) {
    console.error(
      `${finding.path}:${finding.line}: unit test shells out to forbidden git ${finding.command}`,
    );
  }
  process.exitCode = 1;
}

if (isMainModule(import.meta.url)) main();
