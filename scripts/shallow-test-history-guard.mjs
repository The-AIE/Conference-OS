/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { isMainModule } from "./lib/is-main.mjs";

const FORBIDDEN_COMMANDS = new Set(["show", "cat-file", "log", "ls-tree", "rev-parse", "rev-list", "merge-base", "archive"]);
const GIT_BUILTIN_COMMANDS = new Set(`
  add am annotate apply archive backfill bisect blame branch bugreport bundle
  cat-file check-attr check-ignore check-mailmap check-ref-format checkout checkout--worker checkout-index
  cherry cherry-pick clean clone column commit commit-graph commit-tree config count-objects credential
  credential-cache credential-cache--daemon credential-store describe diagnose diff diff-files diff-index
  diff-pairs diff-tree difftool fast-export fast-import fetch fetch-pack fmt-merge-msg for-each-ref
  for-each-repo format-patch fsck fsck-objects fsmonitor--daemon gc get-tar-commit-id grep hash-object
  help hook index-pack init init-db interpret-trailers last-modified log ls-files ls-remote ls-tree
  mailinfo mailsplit maintenance merge merge-base merge-file merge-index merge-ours merge-recursive
  merge-recursive-ours merge-recursive-theirs merge-subtree merge-tree mktag mktree multi-pack-index mv
  name-rev notes pack-objects pack-redundant pack-refs patch-id pickaxe prune prune-packed pull push
  range-diff read-tree rebase receive-pack reflog refs remote remote-ext remote-fd repack replace replay
  repo rerere reset restore rev-list rev-parse revert rm send-pack shortlog show show-branch show-index
  show-ref sparse-checkout stage stash status stripspace submodule--helper switch symbolic-ref tag
  unpack-file unpack-objects update-index update-ref update-server-info upload-archive upload-archive--writer
  upload-pack var verify-commit verify-pack verify-tag version whatchanged worktree write-tree
`.trim().split(/\s+/));
const CHILD_PROCESS_MODULES = new Set(["child_process", "node:child_process"]);
const EXECA_MODULES = new Set(["execa"]);
const SUPPORTED_APIS = new Set(["exec", "execSync", "execFile", "execFileSync", "spawn", "spawnSync"]);
const EXECA_APIS = new Set(["execa", "execaSync"]);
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
  "command",
  "invocation",
  "path",
];

// Production exceptions contain only reviewed, exact invocations in checked-in
// unit tests that operate on temporary fixture repositories.
export const SHALLOW_HISTORY_EXCEPTIONS = Object.freeze([
  {
    api: "execFileSync",
    command: "dynamic-git-arguments",
    invocation: `execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        input: opts.input,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "r9",
          GIT_AUTHOR_EMAIL: "r9@example.test",
          GIT_COMMITTER_NAME: "r9",
          GIT_COMMITTER_EMAIL: "r9@example.test",
          GIT_TERMINAL_PROMPT: "0",
        },
      })`,
    path: "tests/unit/neon-rehearsal-rollback.test.ts",
    justification: "The helper operates only on a new temporary fixture repository and its exact invocation is reviewed.",
  },
  {
    api: "execFileSync",
    command: "dynamic-git-arguments",
    invocation: `execFileSync(
        "git",
        [
          "diff",
          "--raw",
          "-z",
          "--no-renames",
          "--abbrev=40",
          range,
          "--",
          "prisma/migrations",
          "prisma/schema.prisma",
        ],
        { cwd: dir, encoding: "utf8" },
      )`,
    path: "tests/unit/neon-rehearsal-rollback.test.ts",
    justification: "The exact call compares commits created inside a new temporary fixture repository.",
  },
]);

function stringValue(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

function bindingInScope(scope, name) {
  for (let current = scope; current; current = current.parent) {
    if (current.bindings.has(name)) return current.bindings.get(name);
  }
  return null;
}

function isChildProcessRequire(node, scope) {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "require" &&
    bindingInScope(scope, "require") === null &&
    node.arguments.length === 1 &&
    CHILD_PROCESS_MODULES.has(stringValue(node.arguments[0]))
  );
}

function loadedModule(node, scope) {
  if (isChildProcessRequire(node, scope)) return "child-process";
  if (ts.isCallExpression(node) && node.arguments.length >= 1) {
    const moduleName = stringValue(node.arguments[0]);
    if (!moduleName) return null;
    if (node.expression.kind === ts.SyntaxKind.ImportKeyword && CHILD_PROCESS_MODULES.has(moduleName)) return "child-process";
    if ((ts.isPropertyAccessExpression(node.expression) || ts.isElementAccessExpression(node.expression)) &&
        propertyName(ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression.argumentExpression, node.getSourceFile()) === "importActual" &&
        CHILD_PROCESS_MODULES.has(moduleName)) return "child-process";
  }
  return null;
}

function propertyName(node, sourceFile) {
  return stringValue(node) ?? node.getText(sourceFile);
}

function createScope(parent, kind) {
  return { bindings: new Map(), kind, parent };
}

function registerOtherBindingNames(name, scope) {
  if (ts.isIdentifier(name)) {
    scope.bindings.set(name.text, { kind: "other" });
    return;
  }
  for (const element of name.elements) {
    if (!ts.isOmittedExpression(element)) registerOtherBindingNames(element.name, scope);
  }
}

function registerVariableBinding(declaration, targetScope, lexicalScope, sourceFile) {
  const { initializer, name } = declaration;
  if (ts.isIdentifier(name)) {
    targetScope.bindings.set(
      name.text,
      initializer
        ? { expression: initializer, kind: "expression", scope: lexicalScope }
        : { kind: "other" },
    );
    return;
  }
  registerOtherBindingNames(name, targetScope);
  if (!initializer || !ts.isObjectBindingPattern(name)) return;
  for (const element of name.elements) {
    if (element.dotDotDotToken || !ts.isIdentifier(element.name)) continue;
    const member = propertyName(element.propertyName ?? element.name, sourceFile);
    targetScope.bindings.set(element.name.text, {
      expression: initializer,
      kind: "member",
      member,
      scope: lexicalScope,
    });
  }
}

function collectLexicalBindings(sourceFile) {
  const nodeScopes = new WeakMap();
  const rootScope = createScope(null, "source");

  const nearestVarScope = (scope) => {
    let current = scope;
    while (current.kind !== "function" && current.kind !== "source") {
      current = current.parent;
    }
    return current;
  };

  const walkBlockContents = (block, scope) => {
    nodeScopes.set(block, scope);
    for (const statement of block.statements) walk(statement, scope);
  };

  const walk = (node, scope) => {
    nodeScopes.set(node, scope);
    if (
      ts.isImportDeclaration(node) &&
      (CHILD_PROCESS_MODULES.has(stringValue(node.moduleSpecifier)) || EXECA_MODULES.has(stringValue(node.moduleSpecifier))) &&
      node.importClause &&
      !node.importClause.isTypeOnly
    ) {
      const clause = node.importClause;
      const execa = EXECA_MODULES.has(stringValue(node.moduleSpecifier));
      if (clause.name) scope.bindings.set(clause.name.text, { family: execa ? "execa" : "child-process", kind: "namespace" });
      if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
        scope.bindings.set(clause.namedBindings.name.text, { family: execa ? "execa" : "child-process", kind: "namespace" });
      } else if (clause.namedBindings) {
        for (const specifier of clause.namedBindings.elements) {
          const imported = (specifier.propertyName ?? specifier.name).text;
          if (!specifier.isTypeOnly && (execa ? EXECA_APIS : SUPPORTED_APIS).has(imported)) {
            scope.bindings.set(specifier.name.text, { api: imported, family: execa ? "execa" : "child-process", kind: "direct" });
          } else if (!specifier.isTypeOnly) {
            scope.bindings.set(specifier.name.text, { kind: "other" });
          }
        }
      }
      return;
    }

    if (ts.isFunctionLike(node)) {
      if (ts.isFunctionDeclaration(node) && node.name) {
        scope.bindings.set(node.name.text, { kind: "other" });
      }
      const functionScope = createScope(scope, "function");
      nodeScopes.set(node, functionScope);
      if (ts.isFunctionExpression(node) && node.name) {
        functionScope.bindings.set(node.name.text, { kind: "other" });
      }
      for (const parameter of node.parameters) {
        registerOtherBindingNames(parameter.name, functionScope);
      }
      for (const parameter of node.parameters) {
        if (parameter.initializer) walk(parameter.initializer, functionScope);
      }
      if (node.body) {
        if (ts.isBlock(node.body)) walkBlockContents(node.body, functionScope);
        else walk(node.body, functionScope);
      }
      return;
    }

    if (ts.isClassDeclaration(node) && node.name) {
      scope.bindings.set(node.name.text, { kind: "other" });
    }

    if (ts.isCatchClause(node)) {
      const catchScope = createScope(scope, "block");
      nodeScopes.set(node, catchScope);
      if (node.variableDeclaration) {
        registerOtherBindingNames(node.variableDeclaration.name, catchScope);
      }
      walkBlockContents(node.block, catchScope);
      return;
    }

    if (ts.isBlock(node)) {
      const blockScope = createScope(scope, "block");
      walkBlockContents(node, blockScope);
      return;
    }

    if (
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isSwitchStatement(node)
    ) {
      const controlScope = createScope(scope, "block");
      nodeScopes.set(node, controlScope);
      ts.forEachChild(node, (child) => walk(child, controlScope));
      return;
    }

    if (ts.isVariableDeclaration(node)) {
      const declarationList = node.parent;
      const targetScope =
        ts.isVariableDeclarationList(declarationList) &&
        !(declarationList.flags & ts.NodeFlags.BlockScoped)
          ? nearestVarScope(scope)
          : scope;
      registerVariableBinding(node, targetScope, scope, sourceFile);
    }

    ts.forEachChild(node, (child) => walk(child, scope));
  };

  walk(sourceFile, rootScope);
  return { nodeScopes, rootScope };
}

function resolvedBinding(binding, seen) {
  if (!binding || binding.kind === "other") return null;
  if (binding.kind === "direct" || binding.kind === "namespace") return binding;
  if (seen.has(binding)) return null;
  seen.add(binding);
  if (binding.kind === "expression") {
    return resolvedExpression(binding.expression, binding.scope, seen);
  }
  const object = resolvedExpression(binding.expression, binding.scope, seen);
  const apis = object?.family === "execa" ? EXECA_APIS : SUPPORTED_APIS;
  if (object?.kind === "namespace" && apis.has(binding.member)) {
    return { api: binding.member, family: object.family, kind: "direct" };
  }
  return null;
}

function resolvedExpression(node, scope, seen = new Set()) {
  if (ts.isIdentifier(node)) {
    return resolvedBinding(bindingInScope(scope, node.text), seen);
  }
  if (ts.isAwaitExpression(node)) return resolvedExpression(node.expression, scope, seen);
  const moduleFamily = loadedModule(node, scope);
  if (moduleFamily) return { family: moduleFamily, kind: "namespace" };
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    const member = ts.isPropertyAccessExpression(node)
      ? node.name.text
      : stringValue(node.argumentExpression);
    const object = resolvedExpression(node.expression, scope, seen);
    const apis = object?.family === "execa" ? EXECA_APIS : SUPPORTED_APIS;
    if (!member || !apis.has(member)) return null;
    return object?.kind === "namespace" ? { api: member, family: object.family, kind: "direct" } : null;
  }
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return resolvedExpression(node.expression, scope, seen);
  }
  return null;
}

function childProcessApi(call, scope) {
  const binding = resolvedExpression(call.expression, scope);
  return binding?.kind === "direct" ? binding.api : null;
}

function classifyGitCommand(command, args) {
  if (!command) return null;
  if (FORBIDDEN_COMMANDS.has(command)) return command;
  if (command === "diff") {
    if (args.some((token) => token === null)) return "dynamic-git-arguments";
    const divider = args.indexOf("--");
    const before = args.slice(0, divider === -1 ? undefined : divider);
    if (before.some((token) => token && !token.startsWith("-"))) return "diff";
  }
  if (command === "grep") {
    if (args.some((token) => token === null)) return "dynamic-git-arguments";
    const divider = args.indexOf("--");
    const tail = args.slice(0, divider === -1 ? undefined : divider).filter((token) => token && !token.startsWith("-"));
    if (tail.length > 1) return "grep";
  }
  return null;
}

function recordAliasConfig(aliases, value, dynamic) {
  if (value === null) return;
  const match = value.match(/^alias\.([^=]+)=([\s\S]*)$/i);
  if (match) aliases.set(match[1], dynamic ? null : match[2]);
}

function parseGitInvocation(tokens, inheritedAliases = new Map(), aliasChain = new Set()) {
  const aliases = new Map(inheritedAliases);
  let index = 0;
  let sawGlobalOption = false;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === null) {
      return { error: sawGlobalOption ? "malformed-global-option" : "dynamic-git-arguments" };
    }
    if (token === "--") {
      sawGlobalOption = true;
      index += 1;
      if (index >= tokens.length || tokens[index] === null) {
        return { error: "malformed-global-option" };
      }
      break;
    }
    if (!token.startsWith("-")) break;
    sawGlobalOption = true;
    if (GIT_GLOBAL_FLAGS.has(token)) {
      index += 1;
      continue;
    }
    const equals = token.indexOf("=");
    const option = equals === -1 ? token : token.slice(0, equals);
    if (GIT_GLOBAL_OPTIONS_WITH_VALUES.has(option)) {
      let value;
      if (equals !== -1) {
        value = token.slice(equals + 1);
        if (value.length === 0) return { error: "malformed-global-option" };
        index += 1;
      } else {
        if (index + 1 >= tokens.length || tokens[index + 1] === null) {
          return { error: "malformed-global-option" };
        }
        value = tokens[index + 1];
        index += 2;
      }
      if (option === "-c") recordAliasConfig(aliases, value, false);
      if (option === "--config-env") recordAliasConfig(aliases, value, true);
      continue;
    }
    return { error: "unknown-global-option" };
  }
  if (index >= tokens.length) {
    return { error: sawGlobalOption ? "malformed-global-option" : null };
  }

  const command = tokens[index];
  const args = tokens.slice(index + 1);
  if (GIT_BUILTIN_COMMANDS.has(command) || !aliases.has(command)) {
    return { args, command };
  }
  if (aliasChain.has(command)) return { error: "git-alias-cycle" };
  const aliasValue = aliases.get(command);
  if (aliasValue === null) return { error: "dynamic-git-alias" };
  const aliasTokens = tokenizeLiteralCommand(aliasValue);
  if (!aliasTokens || aliasTokens.length === 0 || aliasTokens[0].startsWith("!")) {
    return { error: "dynamic-git-alias" };
  }
  return parseGitInvocation(
    [...aliasTokens, ...args],
    aliases,
    new Set([...aliasChain, command]),
  );
}

function classifyGitTokens(tokens) {
  const invocation = parseGitInvocation(tokens);
  return invocation.error ?? classifyGitCommand(invocation.command, invocation.args ?? []);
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
    if (character === "\r" || character === "\n") return null;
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
    const first = call.arguments[0];
    const literal = first && stringValue(first);
    if (literal === null) {
      const text = first?.getText() ?? "";
      return /(?:^|[`"'])git\s/.test(text) ? "dynamic-command-string" : null;
    }
    const tokens = tokenizeLiteralCommand(literal);
    if (!tokens) {
      return /^\s*git(?:\s|$)/.test(literal) ? "malformed-command-string" : null;
    }
    if (tokens[0] !== "git") return null;
    return classifyGitTokens(tokens.slice(1));
  }
  if (call.arguments.length < 2 || stringValue(call.arguments[0]) !== "git") return null;
  const argv = call.arguments[1];
  if (!ts.isArrayLiteralExpression(argv)) return "dynamic-git-arguments";
  const args = argv.elements.map((element) => stringValue(element));
  return classifyGitTokens(args);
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
    if (typeof exception[field] !== "string" || !exception[field]) {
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
  const { nodeScopes, rootScope } = collectLexicalBindings(sourceFile);
  const findings = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const api = childProcessApi(node, nodeScopes.get(node) ?? rootScope);
      const command = api && commandForCall(node, api);
      if (command) {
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

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function scanUnitTestsForPinnedHistory(root = REPOSITORY_ROOT) {
  const files = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile() && /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) files.push(absolute);
    }
  };
  for (const directory of ["tests/unit", "tests/spec"]) visit(path.join(root, directory));
  const findings = files.sort().flatMap((absolute) => {
    const relative = path.relative(root, absolute).split(path.sep).join("/");
    return findForbiddenTestHistoryCommands(
      relative,
      readFileSync(absolute, "utf8"),
    );
  });
  return applyExactHistoryExceptions(findings, path.resolve(root) === REPOSITORY_ROOT ? SHALLOW_HISTORY_EXCEPTIONS : []);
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
