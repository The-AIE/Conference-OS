/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { isMainModule } from "./lib/is-main.mjs";

const FORBIDDEN_COMMANDS = new Set(["show", "cat-file", "log"]);
const CHILD_PROCESS_MODULES = new Set(["child_process", "node:child_process"]);
const SUPPORTED_APIS = new Set(["exec", "execSync", "execFile", "execFileSync"]);
const GIT_GLOBAL_FLAGS = new Set([
  "--bare",
  "--no-pager",
  "--no-replace-objects",
  "--paginate",
]);
const GIT_GLOBAL_OPTIONS_WITH_VALUES = new Set([
  "-C",
  "-c",
  "--config-env",
  "--git-dir",
  "--namespace",
  "--super-prefix",
  "--work-tree",
]);
const EXACT_EXCEPTION_FIELDS = [
  "api",
  "column",
  "command",
  "invocation",
  "line",
  "path",
];

// Production exceptions stay empty until a checked-in unit test has a reviewed,
// exact invocation that genuinely must read history.
export const SHALLOW_HISTORY_EXCEPTIONS = Object.freeze([]);

function stringValue(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

function isChildProcessRequire(node) {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "require" &&
    node.arguments.length === 1 &&
    CHILD_PROCESS_MODULES.has(stringValue(node.arguments[0]))
  );
}

function collectChildProcessBindings(sourceFile) {
  const direct = new Map();
  const namespaces = new Set();
  for (const statement of sourceFile.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      CHILD_PROCESS_MODULES.has(stringValue(statement.moduleSpecifier)) &&
      statement.importClause &&
      !statement.importClause.isTypeOnly
    ) {
      const clause = statement.importClause;
      if (clause.name) namespaces.add(clause.name.text);
      if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
        namespaces.add(clause.namedBindings.name.text);
      } else if (clause.namedBindings) {
        for (const specifier of clause.namedBindings.elements) {
          const imported = (specifier.propertyName ?? specifier.name).text;
          if (!specifier.isTypeOnly && SUPPORTED_APIS.has(imported)) {
            direct.set(specifier.name.text, imported);
          }
        }
      }
      continue;
    }
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const initializer = declaration.initializer;
      if (!initializer) continue;
      if (isChildProcessRequire(initializer)) {
        if (ts.isIdentifier(declaration.name)) {
          namespaces.add(declaration.name.text);
        } else if (ts.isObjectBindingPattern(declaration.name)) {
          for (const element of declaration.name.elements) {
            if (!ts.isIdentifier(element.name)) continue;
            const imported = element.propertyName
              ? stringValue(element.propertyName) ?? element.propertyName.getText(sourceFile)
              : element.name.text;
            if (SUPPORTED_APIS.has(imported)) direct.set(element.name.text, imported);
          }
        }
      } else if (
        ts.isIdentifier(declaration.name) &&
        ts.isPropertyAccessExpression(initializer) &&
        isChildProcessRequire(initializer.expression) &&
        SUPPORTED_APIS.has(initializer.name.text)
      ) {
        direct.set(declaration.name.text, initializer.name.text);
      }
    }
  }
  return { direct, namespaces };
}

function childProcessApi(call, bindings) {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return bindings.direct.get(callee.text) ?? null;
  if (ts.isPropertyAccessExpression(callee)) {
    const api = callee.name.text;
    if (!SUPPORTED_APIS.has(api)) return null;
    if (ts.isIdentifier(callee.expression) && bindings.namespaces.has(callee.expression.text)) {
      return api;
    }
    if (isChildProcessRequire(callee.expression)) return api;
  }
  if (ts.isElementAccessExpression(callee)) {
    const api = stringValue(callee.argumentExpression);
    if (!api || !SUPPORTED_APIS.has(api)) return null;
    if (ts.isIdentifier(callee.expression) && bindings.namespaces.has(callee.expression.text)) {
      return api;
    }
    if (isChildProcessRequire(callee.expression)) return api;
  }
  return null;
}

function gitSubcommand(tokens) {
  let index = 0;
  let sawGlobalOption = false;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === null) {
      return sawGlobalOption ? "malformed-global-option" : null;
    }
    if (token === "--") {
      sawGlobalOption = true;
      index += 1;
      if (index >= tokens.length || tokens[index] === null) {
        return "malformed-global-option";
      }
      return tokens[index];
    }
    if (!token.startsWith("-")) return token;
    sawGlobalOption = true;
    if (GIT_GLOBAL_FLAGS.has(token)) {
      index += 1;
      continue;
    }
    const equals = token.indexOf("=");
    const option = equals === -1 ? token : token.slice(0, equals);
    if (GIT_GLOBAL_OPTIONS_WITH_VALUES.has(option)) {
      if (equals !== -1) {
        if (token.slice(equals + 1).length === 0) return "malformed-global-option";
        index += 1;
        continue;
      }
      if (index + 1 >= tokens.length || tokens[index + 1] === null) {
        return "malformed-global-option";
      }
      index += 2;
      continue;
    }
    return "unknown-global-option";
  }
  return sawGlobalOption ? "malformed-global-option" : null;
}

function tokenizeLiteralCommand(command) {
  const tokens = [];
  let token = "";
  let quote = null;
  let escaped = false;
  let started = false;
  for (const character of command) {
    if (escaped) {
      token += character;
      started = true;
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = null;
      else token += character;
      started = true;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      started = true;
      continue;
    }
    if (/\s/.test(character)) {
      if (started) tokens.push(token);
      token = "";
      started = false;
      continue;
    }
    if (";&|<>`$(){}".includes(character)) return null;
    token += character;
    started = true;
  }
  if (escaped || quote) return null;
  if (started) tokens.push(token);
  return tokens;
}

function commandForCall(call, api) {
  if (api === "exec" || api === "execSync") {
    const literal = call.arguments[0] && stringValue(call.arguments[0]);
    if (literal === null) return null;
    const tokens = tokenizeLiteralCommand(literal);
    if (!tokens) {
      return /^\s*git(?:\s|$)/.test(literal) ? "malformed-command-string" : null;
    }
    if (tokens[0] !== "git") return null;
    return gitSubcommand(tokens.slice(1));
  }
  if (call.arguments.length < 2 || stringValue(call.arguments[0]) !== "git") return null;
  const argv = call.arguments[1];
  if (!ts.isArrayLiteralExpression(argv)) return null;
  return gitSubcommand(argv.elements.map((element) => stringValue(element)));
}

function findingIdentityMatches(finding, exception) {
  return EXACT_EXCEPTION_FIELDS.every((field) => finding[field] === exception[field]);
}

function validateExactException(exception) {
  if (!exception || typeof exception !== "object") {
    throw new Error("exact history exception must be an object");
  }
  if (typeof exception.justification !== "string" || !exception.justification.trim()) {
    throw new Error("exact history exception requires a non-empty justification");
  }
  const keys = Object.keys(exception).sort();
  const expected = [...EXACT_EXCEPTION_FIELDS, "justification"].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    throw new Error("exact history exception must contain only exact identity fields and justification");
  }
  if (
    typeof exception.path !== "string" ||
    !/^tests\/unit\/.+\.test\.[cm]?[jt]sx?$/.test(exception.path) ||
    exception.path.includes("..") ||
    /[*?{}[\]]/.test(exception.path)
  ) {
    throw new Error("exact history exception path must name one exact unit-test file");
  }
  for (const field of EXACT_EXCEPTION_FIELDS) {
    if (field === "line" || field === "column") {
      if (!Number.isInteger(exception[field]) || exception[field] < 1) {
        throw new Error(`exact history exception ${field} must be a positive integer`);
      }
    } else if (typeof exception[field] !== "string" || !exception[field]) {
      throw new Error(`exact history exception ${field} must be a non-empty string`);
    }
  }
}

export function applyExactHistoryExceptions(findings, exceptions) {
  const remaining = [...findings];
  for (const exception of exceptions) {
    validateExactException(exception);
    const matches = remaining
      .map((finding, index) => (findingIdentityMatches(finding, exception) ? index : -1))
      .filter((index) => index !== -1);
    if (matches.length !== 1) {
      throw new Error("exact history exception must match exactly one forbidden invocation");
    }
    remaining.splice(matches[0], 1);
  }
  return remaining;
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
  const bindings = collectChildProcessBindings(sourceFile);
  const findings = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const api = childProcessApi(node, bindings);
      const command = api && commandForCall(node, api);
      if (
        command &&
        (FORBIDDEN_COMMANDS.has(command) || command.endsWith("-global-option") || command === "malformed-command-string")
      ) {
        const location = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        findings.push({
          api,
          column: location.character + 1,
          command,
          invocation: node.getText(sourceFile),
          line: location.line + 1,
          path: filePath,
        });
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
  const findings = files.sort().flatMap((absolute) => {
    const relative = path.relative(root, absolute).split(path.sep).join("/");
    return findForbiddenTestHistoryCommands(
      relative,
      readFileSync(absolute, "utf8"),
    );
  });
  return applyExactHistoryExceptions(findings, SHALLOW_HISTORY_EXCEPTIONS);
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
