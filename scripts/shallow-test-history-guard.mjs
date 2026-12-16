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
]);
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

function executableName(value) {
  return value
    .split(/[\\/]/)
    .at(-1)
    .toLowerCase()
    .replace(/\.exe$/, "");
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

  for (let depth = 0; ["command", "env"].includes(executableName(executable)); depth++) {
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

  const name = executableName(executable);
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
  let tooDeep = false;
  function collect(node, depth = 0) {
    if (depth > NODE_LIMIT) {
      tooDeep = true;
      return;
    }
    nodes.push(node);
    if (ts.isIdentifier(node)) {
      const key = symbol(node);
      if (key) references.set(key, [...(references.get(key) ?? []), node]);
    }
    ts.forEachChild(node, (child) => collect(child, depth + 1));
  }
  collect(sourceFile);
  if (tooDeep) {
    report(sourceFile, "syntax");
    return [...findings.values()];
  }

  const isConstant = (declaration) =>
    ts.isVariableDeclaration(declaration) &&
    (declaration.parent.flags & ts.NodeFlags.Const) !== 0;
  const isGlobal = (node, name) =>
    ts.isIdentifier(node) &&
    node.text === name &&
    !symbol(node)?.declarations?.length;
  const moduleValue = (name) =>
    MODULES.has(name) ? tagged("module", { name }) : UNKNOWN;
  const propertyName = (node, seen) =>
    ts.isPropertyAccessExpression(node)
      ? node.name.text
      : evaluate(node.argumentExpression, seen);

  function member(base, name) {
    if (base?.tag === "module") {
      if (["module", "node:module"].includes(base.name)) {
        return name === "createRequire" ? tagged("factory") : UNKNOWN;
      }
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

  function immutableUse(node, seen = new Set()) {
    if (seen.has(node)) return false;
    seen = new Set(seen).add(node);
    const parent = node.parent;
    if (
      ts.isVariableDeclaration(parent) &&
      parent.initializer === node &&
      isConstant(parent) &&
      ts.isIdentifier(parent.name)
    ) {
      return (references.get(symbol(parent.name)) ?? []).every(
        (reference) => reference === parent.name || immutableUse(reference, seen),
      );
    }
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isArrayLiteralExpression(parent)
    ) {
      return immutableUse(parent, seen);
    }
    if (ts.isPropertyAssignment(parent) && parent.initializer === node) {
      return immutableUse(parent.parent, seen);
    }
    if (ts.isCallExpression(parent) && parent.arguments.includes(node)) {
      const callee = evaluate(parent.expression);
      return ["api", "wrapper", "reflect"].includes(callee?.tag);
    }
    return false;
  }

  function evaluate(expression, seen = new Set()) {
    const node = unwrap(expression);
    if (!node || seen.has(node) || seen.size > 64) return UNKNOWN;
    seen = new Set(seen).add(node);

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
        return member(
          evaluate(declaration.parent.parent.initializer, seen),
          (declaration.propertyName ?? declaration.name).text,
        );
      }
      return UNKNOWN;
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
      if (isGlobal(node.expression, "Reflect") && name === "apply") {
        return tagged("reflect");
      }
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
    const callee = evaluate(node.expression);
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
        typeof evaluate(node.arguments[0]) !== "string"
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
      const values = argumentsOf(node.arguments);
      api = values === UNKNOWN ? UNKNOWN : values[0];
      if (api?.tag !== "api") return;
      args = values.length === 3 &&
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
      if (
        ts.isIdentifier(name) ||
        (ts.isObjectBindingPattern(name) &&
          name.elements.every((element) =>
            ts.isIdentifier(element.name) &&
            !element.dotDotDotToken &&
            !element.initializer &&
            (!element.propertyName ||
              ts.isIdentifier(element.propertyName) ||
              ts.isStringLiteral(element.propertyName))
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

  for (const node of nodes) {
    if (ts.isExportDeclaration(node) && MODULES.has(node.moduleSpecifier?.text)) {
      report(node, "binding");
    }
    if (ts.isCallExpression(node)) inspectCall(node);
    if (ts.isExpressionNode(node)) {
      const value = evaluate(node);
      if (isCapability(value)) inspectUse(node, value);
    }
  }

  return [...findings.values()].sort(
    (left, right) => left.line - right.line || left.category.localeCompare(right.category),
  );
}
