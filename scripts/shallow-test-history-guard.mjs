/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { isMainModule } from "./lib/is-main.mjs";

const FORBIDDEN_COMMANDS = new Set([
  "archive", "blame", "cat-file", "describe", "diff-tree", "format-patch",
  "log", "ls-tree", "merge-base", "name-rev", "reflog", "rev-list",
  "rev-parse", "shortlog", "show", "show-branch", "whatchanged",
]);
const DEEPEN_OPTIONS = new Set([
  "--deepen", "--depth", "--shallow-exclude", "--shallow-since",
  "--unshallow", "--update-shallow",
]);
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

function stringValue(node, scope, seen = new Set()) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (scope && ts.isIdentifier(node)) {
    const binding = bindingInScope(scope, node.text);
    if (!binding || binding.kind !== "expression" || seen.has(binding)) return null;
    seen.add(binding);
    return stringValue(binding.expression, binding.scope, seen);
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
  const callee = ts.isCallExpression(node) && ts.isIdentifier(node.expression)
    ? bindingInScope(scope, node.expression.text)
    : null;
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    ((node.expression.text === "require" && callee === null) ||
      resolvedBinding(callee, new Set())?.kind === "require") &&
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

function isImportMetaUrl(node) {
  return ts.isPropertyAccessExpression(node) && node.name.text === "url" &&
    ts.isMetaProperty(node.expression) && node.expression.keywordToken === ts.SyntaxKind.ImportKeyword;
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
        : { kind: "uninitialized", scope: lexicalScope },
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
    if (ts.isImportDeclaration(node) && node.importClause && !node.importClause.isTypeOnly) {
      const moduleName = stringValue(node.moduleSpecifier);
      const clause = node.importClause;
      if (moduleName === "node:module" || moduleName === "module") {
        if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
          scope.bindings.set(clause.namedBindings.name.text, { family: "module", kind: "namespace" });
        } else if (clause.namedBindings) {
          for (const specifier of clause.namedBindings.elements) {
            const imported = (specifier.propertyName ?? specifier.name).text;
            scope.bindings.set(specifier.name.text, imported === "createRequire"
              ? { api: imported, family: "module", kind: "direct" }
              : { kind: "other" });
          }
        }
      }
      const trusted = new Map([
        ["node:fs", new Set(["mkdtempSync"])],
        ["node:os", new Set(["tmpdir"])],
        ["node:path", new Set(["join"])],
      ]).get(moduleName);
      if (trusted && clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const specifier of clause.namedBindings.elements) {
          const imported = (specifier.propertyName ?? specifier.name).text;
          if (trusted.has(imported)) {
            scope.bindings.set(specifier.name.text, { api: imported, family: "trusted-fixture", kind: "direct" });
          }
        }
      }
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

    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left)) {
      const binding = bindingInScope(scope, node.left.text);
      if (binding?.kind === "uninitialized") {
        Object.assign(binding, { expression: node.right, kind: "expression", scope });
      } else if (binding) {
        Object.assign(binding, { kind: "ambiguous", wasChildProcess: !!resolvedBinding(binding, new Set()) });
      }
    }

    ts.forEachChild(node, (child) => walk(child, scope));
  };

  walk(sourceFile, rootScope);
  return { nodeScopes, rootScope };
}

function resolvedBinding(binding, seen) {
  if (!binding || binding.kind === "other" || binding.kind === "uninitialized" || binding.kind === "ambiguous") return null;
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
  if (ts.isCallExpression(node)) {
    const callee = resolvedExpression(node.expression, scope, seen);
    if (callee?.family === "module" && callee.api === "createRequire" &&
        node.arguments.length === 1 && isImportMetaUrl(node.arguments[0])) {
      return { kind: "require" };
    }
  }
  const moduleFamily = loadedModule(node, scope);
  if (moduleFamily) return { family: moduleFamily, kind: "namespace" };
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    const member = ts.isPropertyAccessExpression(node)
      ? node.name.text
      : stringValue(node.argumentExpression);
    const object = resolvedExpression(node.expression, scope, seen);
    const apis = object?.family === "execa" ? EXECA_APIS
      : object?.family === "module" ? new Set(["createRequire"]) : SUPPORTED_APIS;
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

function invocationForCall(call, scope) {
  const direct = childProcessApi(call, scope);
  if (direct) return { api: direct, args: [...call.arguments] };
  if (ts.isPropertyAccessExpression(call.expression)) {
    const wrapper = call.expression.name.text;
    const binding = resolvedExpression(call.expression.expression, scope);
    if (binding?.kind === "direct" && (wrapper === "call" || wrapper === "apply")) {
      if (wrapper === "call") return { api: binding.api, args: [...call.arguments].slice(1) };
      const packed = call.arguments[1];
      return ts.isArrayLiteralExpression(packed)
        ? { api: binding.api, args: [...packed.elements] }
        : { api: binding.api, ambiguous: true };
    }
    if (ts.isIdentifier(call.expression.expression)) {
      const raw = bindingInScope(scope, call.expression.expression.text);
      if (raw?.kind === "ambiguous" && raw.wasChildProcess) return { ambiguous: true };
    }
  }
  if (ts.isPropertyAccessExpression(call.expression) && call.expression.expression.getText() === "Reflect" && call.expression.name.text === "apply") {
    const binding = call.arguments[0] && resolvedExpression(call.arguments[0], scope);
    if (binding?.kind === "direct") {
      const packed = call.arguments[2];
      return ts.isArrayLiteralExpression(packed)
        ? { api: binding.api, args: [...packed.elements] }
        : { api: binding.api, ambiguous: true };
    }
  }
  if (ts.isIdentifier(call.expression)) {
    const raw = bindingInScope(scope, call.expression.text);
    if (raw?.kind === "ambiguous" && raw.wasChildProcess) return { ambiguous: true };
  }
  return null;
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
  if (command === "fetch" || command === "pull") {
    if (args.some((token) => token === null)) return "dynamic-git-arguments";
    if (args.some((token) => DEEPEN_OPTIONS.has(token.split("=", 1)[0]))) return command;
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

function resolvedArray(node, scope) {
  if (ts.isIdentifier(node)) {
    const binding = bindingInScope(scope, node.text);
    if (binding?.kind === "expression") return resolvedArray(binding.expression, binding.scope);
  }
  return ts.isArrayLiteralExpression(node) ? [...node.elements] : null;
}

function trustedCall(node, scope, api) {
  if (!ts.isCallExpression(node)) return false;
  const binding = resolvedExpression(node.expression, scope);
  return binding?.family === "trusted-fixture" && binding.api === api;
}

function temporaryRepositoryCwd(node, scope) {
  if (ts.isIdentifier(node)) {
    const binding = bindingInScope(scope, node.text);
    if (binding?.kind !== "expression") return false;
    return temporaryRepositoryCwd(binding.expression, binding.scope);
  }
  if (!trustedCall(node, scope, "join") || node.arguments.length !== 2 ||
      stringValue(node.arguments[1], scope) === null) return false;
  const made = node.arguments[0];
  if (!trustedCall(made, scope, "mkdtempSync") || made.arguments.length !== 1) return false;
  const prefix = made.arguments[0];
  return trustedCall(prefix, scope, "join") && prefix.arguments.length === 2 &&
    trustedCall(prefix.arguments[0], scope, "tmpdir") &&
    stringValue(prefix.arguments[1], scope) !== null;
}

function safeLocalHead(args, api, scope) {
  if (api !== "execFileSync" || args.length < 3 || stringValue(args[0], scope) !== "git") return false;
  const argv = resolvedArray(args[1], scope);
  if (!argv || argv.length !== 2 || stringValue(argv[0], scope) !== "rev-parse" ||
      stringValue(argv[1], scope) !== "HEAD") return false;
  const options = args[2];
  if (!ts.isObjectLiteralExpression(options)) return false;
  const cwd = options.properties.find((property) =>
    ts.isPropertyAssignment(property) && propertyName(property.name, property.getSourceFile()) === "cwd",
  );
  return !!cwd && ts.isPropertyAssignment(cwd) && temporaryRepositoryCwd(cwd.initializer, scope);
}

function commandForCall(args, api, scope) {
  if (api === "exec" || api === "execSync") {
    const first = args[0];
    const literal = first && stringValue(first, scope);
    if (literal === null) {
      return "dynamic-command-string";
    }
    const tokens = tokenizeLiteralCommand(literal);
    if (!tokens) {
      return /(?:^|\s|[;&|()`])git(?:\s|$)/.test(literal) ? "malformed-command-string" : null;
    }
    let index = tokens[0] === "env" ? 1 : 0;
    while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index] ?? "")) index += 1;
    if (tokens[index] !== "git") return null;
    return classifyGitTokens(tokens.slice(index + 1));
  }
  if (safeLocalHead(args, api, scope)) return null;
  if (args.length < 2 || stringValue(args[0], scope) !== "git") return null;
  const argv = resolvedArray(args[1], scope);
  if (!argv) return "dynamic-git-arguments";
  return classifyGitTokens(argv.map((element) => stringValue(element)));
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
 * Find child-process-style Git object/history reads and shallow-deepening
 * operations in one unit-test source. Only explicitly proved working-tree
 * forms and an exact temporary-repository local-HEAD lookup are accepted.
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
      const scope = nodeScopes.get(node) ?? rootScope;
      const invocation = invocationForCall(node, scope);
      const api = invocation?.api ?? "ambiguous";
      const command = invocation?.ambiguous
        ? "dynamic-child-process-invocation"
        : invocation && commandForCall(invocation.args, invocation.api, scope);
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
