/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import ts from "typescript";

const UNKNOWN = Symbol("unproved");
const NODE_LIMIT = 256;
const SOURCE_LIMIT = 512_000;
const MODULES = new Set([
  "child_process",
  "node:child_process",
  "execa",
  "module",
  "node:module",
  "vm",
  "node:vm",
  "process",
  "node:process",
]);
// Only these non-capability modules are supported; other code is not inspected.
const SAFE_MODULES = new Set(["fs", "node:fs"]);
const PROCESS_MODULES = new Set([
  "child_process",
  "node:child_process",
  "execa",
]);
const ARGV_APIS = new Set([
  "execFile",
  "execFileSync",
  "spawn",
  "spawnSync",
  "execa",
  "execaSync",
]);
const SHELL_APIS = new Set([
  "exec",
  "execSync",
  "execaCommand",
  "execaCommandSync",
]);
const MESSAGES = Object.freeze({
  syntax: "Source is outside the bounded parseable grammar.",
  loader: "Module loader provenance or module name is unproved.",
  binding: "Process capability escapes or has an ambiguous binding.",
  invocation: "Process invocation cannot be reduced to one static call.",
  options: "Process options are outside the proved non-shell grammar.",
  shell: "Shell command is outside the single static-command grammar.",
  executable: "Executable or forwarding prefix is unproved.",
  git: "Git invocation is outside the working-tree-only grammar.",
});

const tagged = (tag, fields = {}) => ({ tag, ...fields });
const isTagged = (value) =>
  value && typeof value === "object" && !Array.isArray(value) && "tag" in value;
const isCapability = (value) => isTagged(value) && value.tag !== "record";

function unwrap(node) {
  while (
    node &&
    (ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSatisfiesExpression(node))
  ) {
    node = node.expression;
  }
  return node;
}

function workingTreeGit(args) {
  while (args[0] === "-c") {
    const assignment = args[1];
    if (
      typeof assignment !== "string" ||
      !/^alias\.[A-Za-z0-9-]+=/i.test(assignment)
    ) {
      return false;
    }
    args = args.slice(2);
  }
  const [subcommand, ...options] = args;
  if (subcommand === "diff") {
    return options.length === 1 && options[0] === "--check";
  }
  const allowed = {
    status: new Set([
      "--short",
      "--porcelain",
      "--porcelain=v1",
      "-z",
      "--untracked-files=no",
    ]),
    "ls-files": new Set(["-z", "--cached", "--others", "--exclude-standard"]),
  };
  return Object.hasOwn(allowed, subcommand) &&
    options.every((option) => allowed[subcommand].has(option));
}

function commandCategory(executable, args) {
  if (
    typeof executable !== "string" ||
    !/^[A-Za-z0-9_./:\\-]+$/.test(executable)
  ) {
    return "executable";
  }
  if (
    !Array.isArray(args) ||
    args.length > NODE_LIMIT ||
    !args.every((argument) =>
      typeof argument === "string" && !argument.includes("\0")
    )
  ) {
    return "invocation";
  }

  for (let depth = 0; ["command", "env"].includes(executable); depth++) {
    if (depth >= 8) return "executable";
    if (args[0] === "--") args = args.slice(1);
    [executable, ...args] = args;
    if (
      typeof executable !== "string" ||
      !/^[A-Za-z0-9_./:\\-]+$/.test(executable) ||
      executable.startsWith("-")
    ) {
      return "executable";
    }
  }

  const name = executable;
  if (name === "git") return workingTreeGit(args) ? null : "git";
  if (["echo", "printf"].includes(name)) return null;
  if (name === "node" && args.length === 1 && ["--version", "-v"].includes(args[0])) {
    return null;
  }
  return "executable";
}

function optionsProved(value) {
  if (value === undefined) return true;
  if (value?.tag !== "record") return false;
  return [...value.fields].every(([key, option]) => {
    if (key === "shell") return option === false;
    if (key === "encoding") return ["utf8", "utf-8", "buffer"].includes(option);
    if (key === "stdio") return ["pipe", "inherit", "ignore"].includes(option);
    if (["timeout", "maxBuffer"].includes(key)) {
      return typeof option === "number" && Number.isFinite(option) && option >= 0;
    }
    if (["windowsHide", "windowsVerbatimArguments"].includes(key)) {
      return option === false;
    }
    return false;
  });
}

function invocationCategory(api, values) {
  if (values === UNKNOWN || values.length > 3 || values.some(isCapability)) {
    return "invocation";
  }
  if (api.mode === "shell") {
    if (values.length > 2) return "invocation";
    if (!optionsProved(values[1])) return "options";
    const command = values[0];
    if (
      typeof command !== "string" ||
      command.length > 8192 ||
      !/^[A-Za-z0-9_./:-]+(?: +[A-Za-z0-9_./:-]+)*$/.test(command)
    ) {
      return "shell";
    }
    const [executable, ...args] = command.split(/ +/);
    return commandCategory(executable, args);
  }

  const options = values[2];
  if (options?.tag === "record" && options.fields.has("env")) return "options";
  const commandResult = commandCategory(values[0], values[1] ?? []);
  if (commandResult === "git") return commandResult;
  if (!optionsProved(options)) return "options";
  return commandResult;
}

/**
 * Parse command source without executing it or resolving its imports.
 * Unsupported process capability use is a finding, never an exemption.
 */
export function analyzeShallowCommands(source, file = "source.mjs") {
  const invalidSource = () => [{
    file,
    line: 1,
    category: "syntax",
    message: MESSAGES.syntax,
  }];
  if (typeof source !== "string" || source.length > SOURCE_LIMIT) {
    return invalidSource();
  }

  let sourceFile;
  try {
    sourceFile = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
      /\.tsx$/.test(file)
        ? ts.ScriptKind.TSX
        : /\.[cm]?ts$/.test(file)
          ? ts.ScriptKind.TS
          : ts.ScriptKind.JS,
    );
  } catch (error) {
    if (error instanceof RangeError) return invalidSource();
    throw error;
  }

  const findings = new Map();
  const report = (node, category) => {
    const line = sourceFile.getLineAndCharacterOfPosition(
      node.getStart(sourceFile),
    ).line + 1;
    findings.set(`${line}:${category}`, {
      file,
      line,
      category,
      message: MESSAGES[category],
    });
  };
  if (sourceFile.parseDiagnostics.length) {
    report(sourceFile, "syntax");
    return [...findings.values()];
  }

  const host = {
    getSourceFile: (name) => name === file ? sourceFile : undefined,
    getDefaultLibFileName: () => "",
    writeFile: () => {},
    getCurrentDirectory: () => "",
    getDirectories: () => [],
    fileExists: (name) => name === file,
    readFile: () => undefined,
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
  const checker = ts.createProgram(
    [file],
    { allowJs: true, noLib: true, noResolve: true },
    host,
  ).getTypeChecker();
  const symbol = (node) => {
    if (ts.isShorthandPropertyAssignment(node.parent)) {
      return checker.getShorthandAssignmentValueSymbol(node.parent);
    }
    if (ts.isExportSpecifier(node.parent)) {
      return checker.getExportSpecifierLocalTargetSymbol(node.parent);
    }
    return checker.getSymbolAtLocation(node);
  };

  const nodes = [];
  const references = new Map();
  const erasedNodes = new Set();
  const dynamicScope = new Set();
  const dynamicNames = new Set();
  let tooDeep = false;
  function collect(node, depth = 0, erased = sourceFile.isDeclarationFile, dynamic = false) {
    if (depth > NODE_LIMIT) {
      tooDeep = true;
      return;
    }
    nodes.push(node);
    erased ||= ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) ||
      node.isTypeOnly === true ||
      node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword);
    if (erased) erasedNodes.add(node);
    if (dynamic) dynamicScope.add(node);
    if (ts.isIdentifier(node)) {
      // The checker may omit symbols in with bodies; names can still escape.
      if (dynamic) dynamicNames.add(node.text);
      const key = symbol(node);
      if (key) {
        if (!references.has(key)) references.set(key, []);
        references.get(key).push(node);
      }
    }
    ts.forEachChild(node, (child) => collect(child, depth + 1, erased,
      dynamic || (ts.isWithStatement(node) && child === node.statement)));
  }
  collect(sourceFile);
  if (tooDeep) {
    report(sourceFile, "syntax");
    return [...findings.values()];
  }

  const isConstant = (declaration) =>
    ts.isVariableDeclaration(declaration) &&
    (declaration.parent.flags & ts.NodeFlags.Const) !== 0;
  const globalShadows = new Map();
  const moduleStates = new Map();
  const isRuntimeBinding = (declaration) => !erasedNodes.has(declaration) && (
    ts.isVariableDeclaration(declaration) || ts.isBindingElement(declaration) ||
    ts.isParameter(declaration) || ts.isClassDeclaration(declaration) ||
    ts.isClassExpression(declaration) || ts.isFunctionExpression(declaration) ||
    (ts.isFunctionDeclaration(declaration) && !!declaration.body) ||
    (ts.isEnumDeclaration(declaration) && !declaration.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ConstKeyword)) ||
    (ts.isModuleDeclaration(declaration) &&
      ts.getModuleInstanceState(declaration, moduleStates) === ts.ModuleInstanceState.Instantiated) ||
    ts.isImportSpecifier(declaration) || ts.isNamespaceImport(declaration) ||
    ts.isImportClause(declaration) || ts.isImportEqualsDeclaration(declaration)
  );
  const isGlobal = (node, name) => {
    if (!ts.isIdentifier(node) || node.text !== name) return false;
    const key = symbol(node);
    if (!key) return true;
    // JS assignment/expando declarations are mutations, not lexical shadows.
    // Cache per symbol so repeated global writes cannot rescan all declarations.
    if (!globalShadows.has(key)) {
      globalShadows.set(key, (key.declarations ?? []).some(isRuntimeBinding));
    }
    return !globalShadows.get(key);
  };
  const moduleValue = (name) => {
    if (["process", "node:process"].includes(name)) return tagged("process-object");
    if (MODULES.has(name)) return tagged("module", { name });
    return SAFE_MODULES.has(name) ? UNKNOWN : tagged("unproved-loader");
  };
  const propertyName = (node, seen) =>
    ts.isPropertyAccessExpression(node)
      ? node.name.text
      : evaluate(node.argumentExpression, seen);

  function member(base, name) {
    // Classify provenance before call syntax, so aliases and projections agree.
    if (base?.tag === "global-object") {
      if (["globalThis", "global"].includes(name)) return base;
      if (["Function", "eval"].includes(name)) return tagged("code");
      if (name === "Reflect") return tagged("reflection");
      if (name === "process") return tagged("process-object");
      if (name === "module") return tagged("module-object");
      if (name === "require") return tagged("loader");
      if (name === UNKNOWN) return tagged("unproved-loader");
    }
    if (base?.tag === "process-object") {
      if (name === "getBuiltinModule") return tagged("loader");
      if (name === "mainModule") return tagged("module-object");
      return tagged("unproved-loader");
    }
    if (base?.tag === "module-object") {
      return tagged(name === "require" ? "loader" : "unproved-loader");
    }
    if (base?.tag === "reflection") {
      return tagged(name === "apply" ? "reflect" : "code");
    }
    if (base?.tag === "module") {
      if (["module", "node:module"].includes(base.name)) {
        return name === "createRequire" ? tagged("factory") : tagged("unproved-loader");
      }
      if (["vm", "node:vm"].includes(base.name)) return tagged("code");
      if (!PROCESS_MODULES.has(base.name)) return UNKNOWN;
      const mode = ARGV_APIS.has(name)
        ? "argv"
        : SHELL_APIS.has(name)
          ? "shell"
          : "unsupported";
      return tagged("api", { name, mode, bound: [] });
    }
    if (base?.tag === "api" && ["bind", "call", "apply"].includes(name)) {
      return tagged("wrapper", { name, api: base });
    }
    // Existing capabilities already refuse unsupported projections at the use.
    // For other values, a constructor might be Function (or lead to Function).
    if (!isCapability(base) && name === "constructor") return tagged("code");
    if (!isCapability(base) && (
      name === UNKNOWN || ["require", "getBuiltinModule"].includes(name) ||
      ARGV_APIS.has(name) || SHELL_APIS.has(name)
    )) return tagged("unproved-loader");
    return UNKNOWN;
  }

  function argumentsOf(args, seen = new Set()) {
    if (args.length > NODE_LIMIT || args.some(ts.isSpreadElement)) return UNKNOWN;
    return args.map((argument) => evaluate(argument, seen));
  }

  function wrapperArguments(wrapper, args) {
    if (args === UNKNOWN || ![null, undefined].includes(args[0])) return UNKNOWN;
    if (wrapper.name === "apply") {
      return args.length === 2 && Array.isArray(args[1]) ? args[1] : UNKNOWN;
    }
    return args.slice(1);
  }

  // Direct eval can mutate lexical values without an AST identifier reference.
  const hasDirectEval = nodes.some((node) =>
    ts.isCallExpression(node) && isGlobal(unwrap(node.expression), "eval")
  );

  // Shared across evaluation and immutability re-entry, including wrapper proofs.
  const inProgress = { evaluation: new Set(), immutability: new Set() };
  const exhausted = Symbol("analysis work exhausted");
  let workRemaining = 50_000;
  function spendWork() {
    if (--workRemaining < 0) throw exhausted;
  }

  function reflectiveTarget(node, callee, seen) {
    if (callee?.tag !== "reflect" || node.arguments.length !== 3) return UNKNOWN;
    if (![null, undefined].includes(evaluate(node.arguments[1], seen))) return UNKNOWN;
    const target = evaluate(node.arguments[0], seen);
    return target?.tag === "api" && target.mode !== "unsupported" ? target : UNKNOWN;
  }

  function immutableUse(node) {
    spendWork();
    if (hasDirectEval || dynamicScope.has(node)) return false;
    if (inProgress.immutability.has(node) || inProgress.immutability.size > 64) {
      report(node, "invocation");
      return false;
    }
    inProgress.immutability.add(node);
    try {
      return proveImmutableUse(node);
    } finally {
      inProgress.immutability.delete(node);
    }
  }

  function proveImmutableUse(node) {
    const parent = node.parent;
    if (
      ts.isVariableDeclaration(parent) &&
      parent.initializer === node &&
      isConstant(parent) &&
      ts.isIdentifier(parent.name)
    ) {
      if (dynamicNames.has(parent.name.text)) return false;
      return (references.get(symbol(parent.name)) ?? []).every(
        (reference) => reference === parent.name || immutableUse(reference),
      );
    }
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isArrayLiteralExpression(parent)
    ) {
      return immutableUse(parent);
    }
    if (ts.isPropertyAssignment(parent) && parent.initializer === node) {
      return immutableUse(parent.parent);
    }
    if (ts.isCallExpression(parent) && parent.arguments.includes(node)) {
      const callee = evaluate(parent.expression);
      return ["api", "wrapper"].includes(callee?.tag) ||
        reflectiveTarget(parent, callee) !== UNKNOWN;
    }
    return false;
  }

  function evaluate(expression, seen = new Set()) {
    spendWork();
    const node = unwrap(expression);
    if (!node || erasedNodes.has(node)) return UNKNOWN;
    if (dynamicScope.has(node)) {
      return ts.isIdentifier(node) ? tagged("unproved-invocation") : UNKNOWN;
    }
    if (seen.has(node) || seen.size > 64) {
      // Exhaustion cannot turn an opaque callee into a harmless non-capability.
      return tagged("unproved-invocation");
    }
    if (inProgress.evaluation.has(node) || inProgress.evaluation.size > 64) {
      report(node, "invocation");
      return UNKNOWN;
    }
    inProgress.evaluation.add(node);
    try {
      return evaluateValue(node, new Set(seen).add(node));
    } finally {
      inProgress.evaluation.delete(node);
    }
  }

  function evaluateValue(node, seen) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      return node.text;
    }
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isIdentifier(node)) {
      if (isGlobal(node, "undefined")) return undefined;
      if (isGlobal(node, "require")) return tagged("loader");
      if (isGlobal(node, "eval") || isGlobal(node, "Function")) return tagged("code");
      if (isGlobal(node, "globalThis") || isGlobal(node, "global")) return tagged("global-object");
      if (isGlobal(node, "process")) return tagged("process-object");
      if (isGlobal(node, "module")) return tagged("module-object");
      if (isGlobal(node, "Reflect")) return tagged("reflection");
      const declarations = symbol(node)?.declarations ?? [];
      if (declarations.length !== 1) return UNKNOWN;
      const declaration = declarations[0];
      if (
        ts.isImportSpecifier(declaration) ||
        ts.isNamespaceImport(declaration) ||
        ts.isImportClause(declaration)
      ) {
        let imported = declaration;
        while (imported && !ts.isImportDeclaration(imported)) imported = imported.parent;
        if (!imported) return UNKNOWN;
        const moduleRecord = moduleValue(imported.moduleSpecifier.text);
        if (ts.isImportSpecifier(declaration)) {
          return member(
            moduleRecord,
            (declaration.propertyName ?? declaration.name).text,
          );
        }
        return moduleRecord;
      }
      if (ts.isVariableDeclaration(declaration) && isConstant(declaration)) {
        const value = evaluate(declaration.initializer, seen);
        if (
          (Array.isArray(value) || value?.tag === "record") &&
          !immutableUse(declaration.initializer)
        ) {
          return UNKNOWN;
        }
        return value;
      }
      if (
        ts.isBindingElement(declaration) &&
        ts.isObjectBindingPattern(declaration.parent) &&
        isConstant(declaration.parent.parent) &&
        !declaration.dotDotDotToken &&
        !declaration.initializer
      ) {
        const name = declaration.propertyName ?? declaration.name;
        return member(
          evaluate(declaration.parent.parent.initializer, seen),
          ts.isComputedPropertyName(name) ? evaluate(name.expression, seen) : name.text,
        );
      }
      return UNKNOWN;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      return evaluate(node.right, seen);
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken
    ) {
      const left = evaluate(node.left, seen);
      const right = evaluate(node.right, seen);
      return typeof left === "string" &&
        typeof right === "string" &&
        left.length + right.length <= 8192
        ? left + right
        : UNKNOWN;
    }
    if (ts.isTemplateExpression(node)) {
      let result = node.head.text;
      for (const span of node.templateSpans) {
        const part = evaluate(span.expression, seen);
        if (typeof part !== "string") return UNKNOWN;
        result += part + span.literal.text;
        if (result.length > 8192) return UNKNOWN;
      }
      return result;
    }
    if (ts.isArrayLiteralExpression(node)) {
      return argumentsOf(node.elements, seen);
    }
    if (ts.isObjectLiteralExpression(node)) {
      const fields = new Map();
      for (const property of node.properties) {
        if (
          !ts.isPropertyAssignment(property) ||
          ts.isComputedPropertyName(property.name)
        ) {
          return UNKNOWN;
        }
        const name = property.name.text;
        if (fields.has(name)) return UNKNOWN;
        fields.set(name, evaluate(property.initializer, seen));
      }
      return tagged("record", { fields });
    }
    if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    ) {
      const name = propertyName(node, seen);
      return member(evaluate(node.expression, seen), name);
    }
    if (ts.isCallExpression(node)) {
      const callee = evaluate(node.expression, seen);
      if (callee?.tag === "loader") {
        return node.arguments.length === 1
          ? moduleValue(evaluate(node.arguments[0], seen))
          : UNKNOWN;
      }
      if (callee?.tag === "factory") {
        const argument = unwrap(node.arguments[0]);
        return node.arguments.length === 1 &&
          argument &&
          ts.isPropertyAccessExpression(argument) &&
          argument.name.text === "url" &&
          ts.isMetaProperty(argument.expression) &&
          argument.expression.keywordToken === ts.SyntaxKind.ImportKeyword
          ? tagged("loader")
          : UNKNOWN;
      }
      if (callee?.tag === "wrapper" && callee.name === "bind") {
        const bound = wrapperArguments(callee, argumentsOf(node.arguments, seen));
        return bound === UNKNOWN
          ? UNKNOWN
          : tagged("api", {
              ...callee.api,
              bound: [...callee.api.bound, ...bound],
            });
      }
    }
    return UNKNOWN;
  }

  function inspectCall(node) {
    // A with object can replace any apparent lexical capability or argument.
    if (dynamicScope.has(node)) {
      report(node, "invocation");
      return;
    }
    if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      // Imported code is not inspected; even a literal URL may execute code.
      report(node, "loader");
      return;
    }
    const callee = evaluate(node.expression);
    if (["code", "unproved-invocation", "unproved-loader"].includes(callee?.tag)) {
      report(node, callee.tag === "unproved-loader" ? "loader" : "invocation");
      return;
    }
    if (callee?.tag === "module") {
      report(node, "invocation");
      return;
    }
    if (node.questionDotToken && isCapability(callee)) {
      report(node, "invocation");
      return;
    }
    if (callee?.tag === "factory") {
      if (evaluate(node) === UNKNOWN) report(node, "loader");
      return;
    }
    if (callee?.tag === "loader") {
      if (
        node.arguments.length !== 1 ||
        typeof evaluate(node.arguments[0]) !== "string" ||
        evaluate(node)?.tag === "unproved-loader"
      ) {
        report(node, "loader");
      }
      return;
    }
    if (
      node.arguments.some((argument) => MODULES.has(evaluate(argument))) &&
      !isCapability(callee)
    ) {
      report(node, "loader");
      return;
    }

    let api = callee;
    let args;
    if (callee?.tag === "wrapper") {
      api = callee.api;
      args = wrapperArguments(callee, argumentsOf(node.arguments));
      if (callee.name === "bind") {
        if (args === UNKNOWN) report(node, "invocation");
        return;
      }
    } else if (callee?.tag === "reflect") {
      api = reflectiveTarget(node, callee);
      if (api === UNKNOWN) {
        report(node, "invocation");
        return;
      }
      const values = argumentsOf(node.arguments);
      args = values !== UNKNOWN && values.length === 3 &&
        [null, undefined].includes(values[1]) &&
        Array.isArray(values[2])
        ? values[2]
        : UNKNOWN;
    } else if (callee?.tag === "api") {
      args = argumentsOf(node.arguments);
    } else {
      return;
    }

    const category = api.mode === "unsupported"
      ? "invocation"
      : invocationCategory(
          api,
          args === UNKNOWN ? UNKNOWN : [...api.bound, ...args],
        );
    if (category) report(node, category);
  }

  function inspectUse(node, value) {
    const parent = node.parent;
    if (!parent) return;
    if (
      (ts.isVariableDeclaration(parent) ||
        ts.isImportSpecifier(parent) ||
        ts.isNamespaceImport(parent) ||
        ts.isImportClause(parent) ||
        ts.isBindingElement(parent)) &&
      parent.name === node
    ) {
      return;
    }
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) return;
    if (ts.isImportDeclaration(parent) || ts.isImportSpecifier(parent)) return;
    if (ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.CommaToken && parent.right === node) return;
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isSatisfiesExpression(parent)
    ) {
      return;
    }
    if (
      (ts.isPropertyAccessExpression(parent) ||
        ts.isElementAccessExpression(parent)) &&
      parent.expression === node
    ) {
      // Ordinary named global properties (e.g. console) are not capabilities.
      if (value.tag === "global-object" && evaluate(parent) === UNKNOWN &&
        typeof propertyName(parent) === "string") return;
      if (parent.questionDotToken || !isCapability(evaluate(parent))) {
        report(parent, "invocation");
      }
      return;
    }
    if (
      ts.isVariableDeclaration(parent) &&
      parent.initializer === node &&
      isConstant(parent)
    ) {
      if (
        parent.parent.parent.modifiers?.some(
          (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
        )
      ) {
        report(node, "binding");
        return;
      }
      const name = parent.name;
      if (ts.isIdentifier(name) && symbol(name)?.declarations?.length !== 1) {
        report(node, "binding");
        return;
      }
      if (
        ts.isIdentifier(name) ||
        (ts.isObjectBindingPattern(name) &&
          name.elements.every((element) =>
            ts.isIdentifier(element.name) &&
            !element.dotDotDotToken &&
            !element.initializer &&
            (!element.propertyName ||
              ts.isIdentifier(element.propertyName) ||
              ts.isStringLiteral(element.propertyName)) &&
            isCapability(member(value, (element.propertyName ?? element.name).text))
          ))
      ) {
        return;
      }
    }
    if (ts.isCallExpression(parent)) {
      if (parent.expression === node) return;
      const callee = evaluate(parent.expression);
      if (
        callee?.tag === "reflect" &&
        parent.arguments[0] === node &&
        value.tag === "api"
      ) {
        return;
      }
    }
    report(
      node,
      ts.isNewExpression(parent) || ts.isTaggedTemplateExpression(parent)
        ? "invocation"
        : "binding",
    );
  }

  try {
    for (const node of nodes) {
      if (erasedNodes.has(node)) continue;
      if ((ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node)) &&
        dynamicScope.has(node)) report(node, "invocation");
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const clause = node.importClause ?? node.exportClause;
        const bindings = clause?.namedBindings ?? clause;
        const typeOnly = clause?.isTypeOnly || (bindings && ts.isNamedImports(bindings) &&
          !clause.name && bindings.elements.length > 0 && bindings.elements.every((item) => item.isTypeOnly));
        if (!typeOnly && node.moduleSpecifier &&
          moduleValue(node.moduleSpecifier.text)?.tag === "unproved-loader") report(node, "loader");
      }
      // These declaration children are not all TypeScript expression nodes.
      if (ts.isImportEqualsDeclaration(node)) report(node, "loader");
      if (ts.isExportSpecifier(node) || ts.isExportAssignment(node)) {
        const local = ts.isExportSpecifier(node) ? node.propertyName ?? node.name : node.expression;
        const value = evaluate(local);
        if (isCapability(value)) inspectUse(local, value);
      }
      if (ts.isExportDeclaration(node) && MODULES.has(node.moduleSpecifier?.text)) {
        report(node, "binding");
      }
      if (ts.isCallExpression(node)) inspectCall(node);
      if (ts.isExpressionNode(node)) {
        const value = evaluate(node);
        if (isCapability(value)) inspectUse(node, value);
      }
    }
  } catch (error) {
    if (error === exhausted) return invalidSource();
    throw error;
  }
  return [...findings.values()].sort(
    (left, right) => left.line - right.line || left.category.localeCompare(right.category),
  );
}
