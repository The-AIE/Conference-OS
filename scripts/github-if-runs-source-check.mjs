/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import ts from "typescript";

/**
 * Single-file TypeScript AST check used by the review-evidence suites.
 * No type checker and no cross-file analysis. The verbatim guarantee is
 * `GITHUB_IF_RUNS_SOURCE_CHECK_GUARANTEE` (also appended to every failure
 * message from `formatGithubIfRunsViolations`).
 */
export const HELPER_NAMES = new Set(["githubIfRuns", "evalBooleanExpr"]);

export const GITHUB_IF_RUNS_SOURCE_CHECKS = [
  "referencedNamedImport",
  "functionDeclaration",
  "variableDeclaration",
  "destructuring",
  "classMethod",
  "objectProperty",
  "reexport",
  "thirdPartyImport",
  "dynamicOrSideEffectImport",
];

/**
 * Verbatim guarantee of `inspectSharedGithubIfRunsUsage`. Copied into
 * failure messages so a red assertion cannot be read as a stronger claim
 * than the check actually makes.
 */
export const GITHUB_IF_RUNS_SOURCE_CHECK_GUARANTEE = `\
This check (single-file TypeScript AST; no type checker; no cross-file analysis) establishes:
(1) a real named or namespace import of githubIfRuns from github-if-runs.mjs (an alias is allowed) together with a matching syntax-level identifier or property reference in value position — "referenced" is satisfied by \`void run\` or a bare \`run;\`; this is a syntax-level name match, not a resolved reference to the imported binding, and it does not establish that the helper is called;
(2) no local declaration or binding of githubIfRuns or evalBooleanExpr in the enumerated forms: function / async function / named function-expression; const / let / var / export const / typed / arrow assignment; destructured bindings; parameters; class methods and properties; object-literal methods and properties, including string-named properties (intended conservatism: { "githubIfRuns": "documentation" } is a finding even with no implementation); obj.X = / exports.X = assignments; re-export shims of those helper names (export { githubIfRuns }, export { x as githubIfRuns }, export * from "./github-if-runs.mjs", export default githubIfRuns); a named import of either helper from a module other than github-if-runs.mjs; dynamic import()/require() that binds or property-accesses a helper in the enumerated shapes (including import("./x").then((m) => m.githubIfRuns)). A side-effect-only import of the shared module does not satisfy (1).
It does not establish, and a pass is not proof against: cross-file copies; re-export chains (export * from "./third-party-copy.mjs", import { githubIfRuns as run } from "..."; export default run); dynamic-import destructuring that aliases away the helper name (import("./copy.mjs").then(({ githubIfRuns: run }) => run())); property-assignment forms other than plain = (Object.defineProperty(obj, "githubIfRuns", ...), obj.githubIfRuns ||= implementation); runtime code generation (eval / new Function / string- or JSON-built implementations); shadowed bindings that are then used (name match is not binding resolution); a rewritten helper under a different identifier; computed property names that are not static strings; .githubIfRuns after a dynamic-import namespace is copied through an intermediate binding.`;

// Aliased so evasion fixtures may declare a top-level `githubIfRuns` /
// `evalBooleanExpr` without a duplicate binding. The unaliased named-import
// happy path lives in GITHUB_IF_RUNS_POSITIVE_FIXTURES and the real suites.
const SHARED_PREAMBLE = `import { githubIfRuns as sharedGithubIfRuns } from "./github-if-runs.mjs";
sharedGithubIfRuns("true", "success");
`;

function scriptKindForPath(path) {
  if (/\.tsx$/i.test(path)) return ts.ScriptKind.TSX;
  if (/\.jsx$/i.test(path)) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/i.test(path)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/**
 * Parse with the same ScriptKind selection as the check. Syntax only —
 * `parseDiagnostics` does not report duplicate bindings or unbound
 * exports. Use `validateGithubIfRunsModule` for binder/semantic checks.
 */
export function parseGithubIfRunsSource(source, filePath = "<fixture>.ts") {
  return ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForPath(filePath),
  );
}

export function formatSyntacticDiagnostics(sourceFile) {
  const diagnostics = sourceFile.parseDiagnostics ?? [];
  if (diagnostics.length === 0) return "";
  return diagnostics
    .map((diagnostic) => {
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
      const start = diagnostic.start ?? 0;
      const { line, character } = sourceFile.getLineAndCharacterOfPosition(start);
      return `${sourceFile.fileName}:${line + 1}:${character + 1}: ${message}`;
    })
    .join("\n");
}

const VIRTUAL_FIXTURE_ROOT = "/github-if-runs-fixtures";
const SHARED_STUB_PATH = `${VIRTUAL_FIXTURE_ROOT}/github-if-runs.mjs`;
const THIRD_PARTY_STUB_PATH = `${VIRTUAL_FIXTURE_ROOT}/third-party-copy.mjs`;

const SHARED_STUB_SOURCE = `\
export function githubIfRuns(expr, status, outputs) {
  void expr;
  void status;
  void outputs;
  return true;
}
export function evalBooleanExpr(expr) {
  void expr;
  return true;
}
export function publishedCommitState(script, outputs) {
  void script;
  void outputs;
  return {};
}
`;

const THIRD_PARTY_STUB_SOURCE = `\
export function githubIfRuns(expr, status, outputs) {
  void expr;
  void status;
  void outputs;
  return true;
}
export function evalBooleanExpr(expr) {
  void expr;
  return true;
}
`;

function normalizeVirtualPath(fileName) {
  return fileName.replace(/\\/g, "/");
}

function virtualFixturePath(filePath) {
  const base = normalizeVirtualPath(filePath).split("/").pop() || "fixture.ts";
  return `${VIRTUAL_FIXTURE_ROOT}/cases/${base}`;
}

function resolveVirtualModule(specifier) {
  if (isSharedGithubIfRunsModule(specifier) || specifier === "./github-if-runs.mjs") {
    return SHARED_STUB_PATH;
  }
  if (/(^|\/)third-party-copy\.mjs$/.test(specifier) || specifier === "./third-party-copy.mjs") {
    return THIRD_PARTY_STUB_PATH;
  }
  return null;
}

function missingSourceDiagnostic(fixturePath) {
  return {
    category: ts.DiagnosticCategory.Error,
    code: 0,
    file: undefined,
    start: undefined,
    length: undefined,
    messageText: `validateGithubIfRunsModule: source file not in program: ${fixturePath}`,
  };
}

function isRelevantModuleDiagnostic(diagnostic, fixturePath) {
  if (!diagnostic.file) return true;
  const name = normalizeVirtualPath(diagnostic.file.fileName);
  return (
    name === fixturePath ||
    name === SHARED_STUB_PATH ||
    name === THIRD_PARTY_STUB_PATH
  );
}

/**
 * Compile sources as modules against in-memory stubs of
 * `./github-if-runs.mjs` (exports `githubIfRuns`, `evalBooleanExpr`,
 * `publishedCommitState`) and `./third-party-copy.mjs`. Returns
 * syntactic and semantic/binder errors per entry. This is what proves
 * a fixture is a legal module — `parseDiagnostics` is not sufficient.
 *
 * @param {{ source: string, path?: string }[]} entries
 */
export function validateGithubIfRunsModules(entries) {
  const virtualFiles = new Map([
    [SHARED_STUB_PATH, SHARED_STUB_SOURCE],
    [THIRD_PARTY_STUB_PATH, THIRD_PARTY_STUB_SOURCE],
  ]);
  const fixturePaths = entries.map((entry, index) => {
    const fixturePath = virtualFixturePath(entry.path ?? `fixture-${index}.ts`);
    if (virtualFiles.has(fixturePath)) {
      throw new Error(`duplicate virtual fixture path: ${fixturePath}`);
    }
    virtualFiles.set(fixturePath, entry.source);
    return fixturePath;
  });

  const compilerOptions = {
    noEmit: true,
    allowJs: true,
    checkJs: false,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    moduleDetection: ts.ModuleDetectionKind.Force,
    skipLibCheck: true,
    // TS 5.8+ otherwise tries to resolve `lib: "esnext"` as a path.
    libReplacement: false,
    types: [],
    noUnusedLocals: false,
    noUnusedParameters: false,
    strict: false,
  };

  const host = ts.createCompilerHost(compilerOptions, true);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  const originalFileExists = host.fileExists.bind(host);
  const originalReadFile = host.readFile.bind(host);
  const originalResolveModuleNameLiterals = host.resolveModuleNameLiterals?.bind(host);

  host.fileExists = (fileName) =>
    virtualFiles.has(normalizeVirtualPath(fileName)) || originalFileExists(fileName);
  host.readFile = (fileName) => {
    const normalized = normalizeVirtualPath(fileName);
    if (virtualFiles.has(normalized)) return virtualFiles.get(normalized);
    return originalReadFile(fileName);
  };
  host.getSourceFile = (fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile) => {
    const normalized = normalizeVirtualPath(fileName);
    const contents = virtualFiles.get(normalized);
    if (contents !== undefined) {
      return ts.createSourceFile(
        normalized,
        contents,
        languageVersionOrOptions,
        true,
        scriptKindForPath(normalized),
      );
    }
    return originalGetSourceFile(
      fileName,
      languageVersionOrOptions,
      onError,
      shouldCreateNewSourceFile,
    );
  };
  host.resolveModuleNameLiterals = (
    moduleLiterals,
    containingFile,
    redirectedReference,
    options,
    containingSourceFile,
    reusedNames,
  ) =>
    moduleLiterals.map((literal) => {
      const resolvedFileName = resolveVirtualModule(literal.text);
      if (resolvedFileName) {
        return {
          resolvedModule: {
            resolvedFileName,
            extension: ts.Extension.Mjs,
            isExternalLibraryImport: false,
          },
        };
      }
      if (originalResolveModuleNameLiterals) {
        return originalResolveModuleNameLiterals(
          [literal],
          containingFile,
          redirectedReference,
          options,
          containingSourceFile,
          reusedNames,
        )[0];
      }
      return { resolvedModule: undefined };
    });

  const program = ts.createProgram({
    rootNames: fixturePaths,
    options: compilerOptions,
    host,
  });
  const allDiagnostics = ts
    .getPreEmitDiagnostics(program)
    .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);

  return fixturePaths.map((fixturePath) => {
    const sourceFile = program.getSourceFile(fixturePath);
    if (!sourceFile) {
      return { diagnostics: [missingSourceDiagnostic(fixturePath)], sourceFile: undefined };
    }
    return {
      diagnostics: allDiagnostics.filter((diagnostic) =>
        isRelevantModuleDiagnostic(diagnostic, fixturePath),
      ),
      sourceFile,
    };
  });
}

/**
 * @param {string} source
 * @param {string} [filePath]
 */
export function validateGithubIfRunsModule(source, filePath = "<fixture>.ts") {
  return validateGithubIfRunsModules([{ source, path: filePath }])[0];
}

export function formatModuleDiagnostics(diagnostics) {
  if (!diagnostics.length) return "";
  return ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: (fileName) => fileName,
    getCurrentDirectory: () => "",
    getNewLine: () => "\n",
  }).trimEnd();
}

/**
 * Duplicate identifier `githubIfRuns` (named import + function
 * declaration). `parseDiagnostics` is empty; binder/semantic diagnostics
 * are not. Proves `validateGithubIfRunsModule` is not a parse-only check.
 */
export const DUPLICATE_BINDING_PROOF_FIXTURE = {
  id: "duplicate-binding-proof",
  path: "duplicate-binding-proof.ts",
  source: `import { githubIfRuns } from "./github-if-runs.mjs";
githubIfRuns("true", "success");
function githubIfRuns() {}
`,
};

function isCheckEnabled(options, key) {
  return options?.[key] !== false;
}

function isSharedGithubIfRunsModule(specifier) {
  return typeof specifier === "string" && /(^|\/)github-if-runs\.mjs$/.test(specifier);
}

function stringLiteralText(node) {
  if (node && ts.isStringLiteralLike(node)) return node.text;
  return null;
}

function moduleSpecifierOf(node) {
  return stringLiteralText(node.moduleSpecifier);
}

function lineOf(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function staticMemberName(name) {
  if (!name) return null;
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text;
  }
  if (ts.isComputedPropertyName(name)) {
    return stringLiteralText(name.expression);
  }
  return null;
}

function unwrapExpr(node) {
  let current = node;
  while (current) {
    if (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isTypeAssertionExpression(current) || ts.isNonNullExpression(current) || ts.isSatisfiesExpression(current)) {
      current = current.expression;
      continue;
    }
    if (ts.isAwaitExpression(current)) {
      current = current.expression;
      continue;
    }
    break;
  }
  return current;
}

function isImportOrRequireCall(node) {
  if (!ts.isCallExpression(node)) return false;
  if (ts.isImportCall(node)) return true;
  return ts.isIdentifier(node.expression) && node.expression.text === "require";
}

function isThenCallbackOfImport(node) {
  const parent = node.parent;
  if (!parent || !ts.isCallExpression(parent) || parent.arguments[0] !== node) {
    return false;
  }
  if (!ts.isPropertyAccessExpression(parent.expression)) return false;
  if (parent.expression.name.text !== "then") return false;
  return isImportOrRequireCall(unwrapExpr(parent.expression.expression));
}

function visitBindingNames(name, onIdent, meta = { isDestructure: false, propertyName: null }) {
  if (ts.isIdentifier(name)) {
    onIdent(name, meta);
    return;
  }
  if (ts.isObjectBindingPattern(name)) {
    for (const element of name.elements) {
      const prop = element.propertyName
        ? staticMemberName(element.propertyName)
        : ts.isIdentifier(element.name)
          ? element.name.text
          : null;
      visitBindingNames(element.name, onIdent, {
        isDestructure: true,
        propertyName: prop,
      });
    }
    return;
  }
  if (ts.isArrayBindingPattern(name)) {
    for (const element of name.elements) {
      if (ts.isOmittedExpression(element)) continue;
      visitBindingNames(element.name, onIdent, {
        isDestructure: true,
        propertyName: null,
      });
    }
  }
}

function isTypePositionIdentifier(id) {
  let current = id.parent;
  while (current) {
    if (
      ts.isTypeNode(current) ||
      ts.isTypeQueryNode(current) ||
      ts.isTypeReferenceNode(current) ||
      ts.isTypeAliasDeclaration(current) ||
      ts.isInterfaceDeclaration(current) ||
      ts.isTypeParameterDeclaration(current)
    ) {
      return true;
    }
    if (ts.isExpressionWithTypeArguments(current)) return true;
    if (ts.isHeritageClause(current)) return true;
    current = current.parent;
  }
  return false;
}

function isDeclarationName(id) {
  const parent = id.parent;
  if (!parent) return false;
  if (ts.isImportSpecifier(parent)) return true;
  if (ts.isImportClause(parent)) return true;
  if (ts.isNamespaceImport(parent)) return true;
  if (ts.isImportEqualsDeclaration(parent) && parent.name === id) return true;
  if (ts.isFunctionDeclaration(parent) && parent.name === id) return true;
  if (ts.isFunctionExpression(parent) && parent.name === id) return true;
  if (ts.isClassDeclaration(parent) && parent.name === id) return true;
  if (ts.isClassExpression(parent) && parent.name === id) return true;
  if (ts.isMethodDeclaration(parent) && parent.name === id) return true;
  if (ts.isMethodSignature(parent) && parent.name === id) return true;
  if (ts.isGetAccessorDeclaration(parent) && parent.name === id) return true;
  if (ts.isSetAccessorDeclaration(parent) && parent.name === id) return true;
  if (ts.isPropertyDeclaration(parent) && parent.name === id) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === id) return true;
  if (ts.isPropertySignature(parent) && parent.name === id) return true;
  if (ts.isParameter(parent) && parent.name === id) return true;
  if (ts.isVariableDeclaration(parent) && parent.name === id) return true;
  if (ts.isBindingElement(parent) && parent.name === id) return true;
  if (ts.isEnumDeclaration(parent) && parent.name === id) return true;
  if (ts.isEnumMember(parent) && parent.name === id) return true;
  if (ts.isNamespaceExport(parent)) return true;
  if (ts.isExportSpecifier(parent)) return true;
  if (ts.isLabeledStatement(parent) && parent.label === id) return true;
  return false;
}

function isValueReference(id) {
  if (isDeclarationName(id)) return false;
  if (isTypePositionIdentifier(id)) return false;
  return true;
}

/**
 * Single-file TypeScript AST check (no type checker, no cross-file analysis).
 *
 * What this establishes:
 * - A real named or namespace import of `githubIfRuns` from
 *   `github-if-runs.mjs` (an alias is allowed) together with a matching
 *   syntax-level identifier or property reference in value position.
 *   "Referenced" is satisfied by `void run` or a bare `run;` — this is a
 *   syntax-level name match, not a resolved reference to the imported
 *   binding, and it does not establish that the helper is called.
 * - No local declaration or binding of `githubIfRuns` or `evalBooleanExpr`
 *   in the enumerated forms: function / async function / named
 *   function-expression; const / let / var / export const / typed / arrow
 *   assignment; destructured bindings; parameters; class methods and
 *   properties; object-literal methods and properties, including
 *   string-named properties (intended conservatism: `{ "githubIfRuns":
 *   "documentation" }` is a finding even with no implementation); `obj.X =`
 *   / `exports.X =` assignments; re-export shims of those helper names
 *   (`export { githubIfRuns }`, `export { x as githubIfRuns }`,
 *   `export * from "./github-if-runs.mjs"`, `export default githubIfRuns`);
 *   a named import of either helper from a module other than
 *   `github-if-runs.mjs`; dynamic `import()` / `require()` that binds or
 *   property-accesses a helper in the enumerated shapes (including
 *   `import("./x").then((m) => m.githubIfRuns)`). A side-effect-only
 *   `import "./github-if-runs.mjs"` does not satisfy the import clause.
 *
 * What this does not establish (a pass is not proof against these):
 * - cross-file copies
 * - re-export chains (`export * from "./third-party-copy.mjs"`,
 *   `import { githubIfRuns as run } from "..."; export default run`)
 * - dynamic-import destructuring that aliases away the helper name
 *   (`import("./copy.mjs").then(({ githubIfRuns: run }) => run())`)
 * - property-assignment forms other than plain `=`
 *   (`Object.defineProperty(obj, "githubIfRuns", ...)`,
 *   `obj.githubIfRuns ||= implementation`)
 * - runtime code generation (`eval` / `new Function` / string- or
 *   JSON-built implementations)
 * - shadowed bindings that are then used (name match is not binding
 *   resolution)
 * - a rewritten helper under a different identifier
 * - computed property names that are not static strings
 * - `.githubIfRuns` after a dynamic-import namespace is copied through an
 *   intermediate binding
 *
 * @param {string} source
 * @param {string} [filePath]
 * @param {Record<string, boolean>} [options]
 */
export function inspectSharedGithubIfRunsUsage(
  source,
  filePath = "<fixture>.ts",
  options = {},
) {
  const sourceFile = parseGithubIfRunsSource(source, filePath);

  /** @type {{ kind: string, message: string, path: string, line: number }[]} */
  const violations = [];
  const sharedImportLocals = new Set();
  const sharedNamespaces = new Set();
  const referencedLocals = new Set();
  const namespaceHelperAccess = new Set();
  const dynamicNamespaceScopes = [new Set()];

  function report(kind, node, message) {
    if (!isCheckEnabled(options, kind)) return;
    violations.push({
      kind,
      message,
      path: filePath,
      line: node ? lineOf(sourceFile, node) : 1,
    });
  }

  function isDynamicNamespace(name) {
    for (let i = dynamicNamespaceScopes.length - 1; i >= 0; i -= 1) {
      if (dynamicNamespaceScopes[i].has(name)) return true;
    }
    return false;
  }

  function declareDynamicNamespace(name) {
    dynamicNamespaceScopes[dynamicNamespaceScopes.length - 1].add(name);
  }

  function reportDynamicBinding(node, detail) {
    report(
      "dynamicOrSideEffectImport",
      node,
      `dynamic or side-effect import of ${detail}`,
    );
  }

  function inspectDynamicImportResult(call) {
    const specifier = stringLiteralText(call.arguments[0]);
    let current = call;
    if (ts.isAwaitExpression(current.parent) && current.parent.expression === current) {
      current = current.parent;
    }
    while (
      ts.isParenthesizedExpression(current.parent) &&
      current.parent.expression === current
    ) {
      current = current.parent;
    }

    if (
      ts.isPropertyAccessExpression(current.parent) &&
      current.parent.expression === current
    ) {
      const accessed = current.parent.name.text;
      if (HELPER_NAMES.has(accessed)) {
        reportDynamicBinding(
          current.parent,
          `${accessed} via import(${JSON.stringify(specifier ?? "<dynamic>")})`,
        );
      }
    }

    if (
      ts.isVariableDeclaration(current.parent) &&
      current.parent.initializer === current
    ) {
      const binding = current.parent.name;
      if (ts.isIdentifier(binding)) {
        declareDynamicNamespace(binding.text);
        if (specifier && isSharedGithubIfRunsModule(specifier)) {
          // Namespace of the shared module via import() is still not a
          // static named ImportDeclaration; accessing .githubIfRuns is
          // reported when the property is read.
        }
        return;
      }
      visitBindingNames(binding, (id, meta) => {
        if (HELPER_NAMES.has(id.text) || HELPER_NAMES.has(meta.propertyName)) {
          reportDynamicBinding(
            id,
            `${meta.propertyName ?? id.text} from import(${JSON.stringify(specifier ?? "<dynamic>")})`,
          );
        }
      });
    }
  }

  function handleImportDeclaration(node) {
    const specifier = moduleSpecifierOf(node);
    const clause = node.importClause;

    if (!clause) {
      // Side-effect `import "./github-if-runs.mjs"` does not bind
      // githubIfRuns. That is a referencedNamedImport failure, not a
      // local copy.
      return;
    }

    const typeOnly = Boolean(clause.isTypeOnly);
    const shared = isSharedGithubIfRunsModule(specifier);

    if (clause.name && HELPER_NAMES.has(clause.name.text)) {
      if (shared && clause.name.text === "githubIfRuns" && !typeOnly) {
        report(
          "referencedNamedImport",
          clause.name,
          "default import of githubIfRuns is not a named import of the shared export",
        );
      } else {
        report(
          "thirdPartyImport",
          clause.name,
          `default import of ${clause.name.text} from ${JSON.stringify(specifier)}`,
        );
      }
    }

    const bindings = clause.namedBindings;
    if (!bindings) return;

    if (ts.isNamespaceImport(bindings)) {
      if (shared && !typeOnly) {
        sharedNamespaces.add(bindings.name.text);
      } else if (!shared) {
        declareDynamicNamespace(bindings.name.text);
      }
      return;
    }

    if (!ts.isNamedImports(bindings)) return;

    for (const element of bindings.elements) {
      const importedName = (element.propertyName ?? element.name).text;
      const localName = element.name.text;
      const elementTypeOnly = typeOnly || element.isTypeOnly;
      if (shared) {
        if (importedName === "githubIfRuns" && !elementTypeOnly) {
          sharedImportLocals.add(localName);
        }
        continue;
      }
      if (HELPER_NAMES.has(importedName) || HELPER_NAMES.has(localName)) {
        report(
          "thirdPartyImport",
          element,
          `imports ${importedName} as ${localName} from ${JSON.stringify(specifier)}`,
        );
      }
    }
  }

  function handleExportDeclaration(node) {
    const specifier = moduleSpecifierOf(node);
    if (!node.exportClause) {
      if (isSharedGithubIfRunsModule(specifier)) {
        report(
          "reexport",
          node,
          `star re-export of ${specifier}`,
        );
      }
      return;
    }
    if (ts.isNamespaceExport(node.exportClause)) {
      const name = node.exportClause.name.text;
      if (HELPER_NAMES.has(name) || isSharedGithubIfRunsModule(specifier)) {
        report(
          "reexport",
          node.exportClause,
          `namespace re-export ${name} from ${JSON.stringify(specifier)}`,
        );
      }
      return;
    }
    if (!ts.isNamedExports(node.exportClause)) return;
    for (const element of node.exportClause.elements) {
      const exportedName = element.name.text;
      const localName = (element.propertyName ?? element.name).text;
      if (HELPER_NAMES.has(exportedName) || HELPER_NAMES.has(localName)) {
        report(
          "reexport",
          element,
          `re-export of ${localName} as ${exportedName}${specifier ? ` from ${JSON.stringify(specifier)}` : ""}`,
        );
      }
    }
  }

  function handleFunctionLikeName(node, kind, label) {
    if (!node.name || !ts.isIdentifier(node.name)) return;
    if (!HELPER_NAMES.has(node.name.text)) return;
    report(kind, node, `${label} of ${node.name.text}`);
  }

  function visit(node) {
    if (ts.isIdentifier(node)) {
      if (sharedImportLocals.has(node.text) && isValueReference(node)) {
        referencedLocals.add(node.text);
      }
      if (
        ts.isPropertyAccessExpression(node.parent) &&
        node.parent.expression === node &&
        HELPER_NAMES.has(node.parent.name.text)
      ) {
        if (sharedNamespaces.has(node.text)) {
          namespaceHelperAccess.add(node.parent.name.text);
        }
        if (isDynamicNamespace(node.text) && HELPER_NAMES.has(node.parent.name.text)) {
          reportDynamicBinding(
            node.parent,
            `${node.parent.name.text} on dynamic-import namespace ${node.text}`,
          );
        }
      }
    }

    if (ts.isImportDeclaration(node)) {
      handleImportDeclaration(node);
    } else if (ts.isExportDeclaration(node)) {
      handleExportDeclaration(node);
    } else if (ts.isExportAssignment(node)) {
      const expr = unwrapExpr(node.expression);
      if (ts.isIdentifier(expr) && HELPER_NAMES.has(expr.text)) {
        report("reexport", node, `default re-export of ${expr.text}`);
      }
    } else if (ts.isImportEqualsDeclaration(node)) {
      if (HELPER_NAMES.has(node.name.text)) {
        report(
          "thirdPartyImport",
          node,
          `import-equals binding of ${node.name.text}`,
        );
      }
    } else if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) {
      handleFunctionLikeName(node, "functionDeclaration", "function declaration");
    } else if (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) {
      const name = staticMemberName(node.name);
      if (name && HELPER_NAMES.has(name)) {
        const inClass =
          ts.isClassDeclaration(node.parent) || ts.isClassExpression(node.parent);
        report(
          inClass ? "classMethod" : "objectProperty",
          node,
          `${inClass ? "class method" : "object method"} ${name}`,
        );
      }
    } else if (ts.isPropertyDeclaration(node)) {
      const name = staticMemberName(node.name);
      if (name && HELPER_NAMES.has(name)) {
        report("classMethod", node, `class property ${name}`);
      }
    } else if (ts.isPropertyAssignment(node)) {
      const name = staticMemberName(node.name);
      if (name && HELPER_NAMES.has(name)) {
        // Intended conservatism: a string-named property such as
        // `{ "githubIfRuns": "documentation" }` is a finding even when
        // the value is not an implementation. The check is name-based.
        report("objectProperty", node, `object property ${name}`);
      }
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      if (ts.isPropertyAccessExpression(node.left)) {
        const name = node.left.name.text;
        if (HELPER_NAMES.has(name)) {
          report("objectProperty", node, `assigned property ${name}`);
        }
      } else if (ts.isElementAccessExpression(node.left)) {
        const name = stringLiteralText(node.left.argumentExpression);
        if (name && HELPER_NAMES.has(name)) {
          report("objectProperty", node, `assigned property ${name}`);
        }
      }
    } else if (ts.isVariableDeclaration(node)) {
      if (ts.isIdentifier(node.name) && HELPER_NAMES.has(node.name.text)) {
        report(
          "variableDeclaration",
          node,
          `variable binding of ${node.name.text}`,
        );
      } else {
        visitBindingNames(node.name, (id, meta) => {
          if (!meta.isDestructure) return;
          if (HELPER_NAMES.has(id.text)) {
            report("destructuring", id, `destructured binding of ${id.text}`);
          }
        });
      }
    } else if (ts.isParameter(node)) {
      visitBindingNames(node.name, (id, meta) => {
        if (HELPER_NAMES.has(id.text)) {
          report(
            meta.isDestructure ? "destructuring" : "variableDeclaration",
            id,
            `${meta.isDestructure ? "destructured parameter" : "parameter"} ${id.text}`,
          );
        }
      });
    }

    if (isImportOrRequireCall(node)) {
      inspectDynamicImportResult(node);
    }

    if (
      (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
      isThenCallbackOfImport(node)
    ) {
      const param = node.parameters[0];
      const names = new Set();
      if (param && ts.isIdentifier(param.name)) {
        names.add(param.name.text);
      }
      dynamicNamespaceScopes.push(names);
      ts.forEachChild(node, visit);
      dynamicNamespaceScopes.pop();
      return;
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  const usedSharedHelper =
    referencedLocals.size > 0 || namespaceHelperAccess.has("githubIfRuns");
  if (isCheckEnabled(options, "referencedNamedImport") && !usedSharedHelper) {
    const hasNamed = sharedImportLocals.size > 0;
    const hasNamespace = sharedNamespaces.size > 0;
    violations.push({
      kind: "referencedNamedImport",
      message: hasNamed
        ? "imported githubIfRuns is not referenced"
        : hasNamespace
          ? "namespace import of github-if-runs.mjs does not access githubIfRuns"
          : "no named import of githubIfRuns from github-if-runs.mjs",
      path: filePath,
      line: 1,
    });
  }

  return {
    ok: violations.length === 0,
    violations,
  };
}

export function formatGithubIfRunsViolations(result) {
  if (result.ok) return "ok";
  const details = result.violations
    .map((v) => `${v.path}:${v.line}: [${v.kind}] ${v.message}`)
    .join("\n");
  return `${GITHUB_IF_RUNS_SOURCE_CHECK_GUARANTEE}\n${details}`;
}

/**
 * The regex suite from the previous round. Kept so each new form can prove
 * the regex would miss it.
 *
 * @param {string} source
 */
export function legacyRegexGithubIfRunsCheck(source) {
  return {
    definesFunction: /(?:^|\n)(?:export\s+)?function githubIfRuns\s*\(/.test(source),
    assignsGithubIfRuns: /(?:^|\n)(?:const|let|var)\s+githubIfRuns\s*=/.test(source),
    definesEvalBooleanExpr: /(?:^|\n)function evalBooleanExpr\s*\(/.test(source),
    importsModule: /from ["'][^"']*github-if-runs\.mjs["']/.test(source),
  };
}

export function legacyRegexWouldReject(source) {
  const result = legacyRegexGithubIfRunsCheck(source);
  return (
    result.definesFunction ||
    result.assignsGithubIfRuns ||
    result.definesEvalBooleanExpr ||
    !result.importsModule
  );
}

function fixture(id, branch, body, extra = {}) {
  return {
    id,
    branch,
    path: extra.path ?? `${id}.ts`,
    source: extra.raw ? body : SHARED_PREAMBLE + body,
    legacyMisses: extra.legacyMisses !== false,
  };
}

/**
 * One fixture per claimed detection. Each must fail the full check, pass
 * when `branch` is disabled, and (when `legacyMisses`) slip past the old
 * regex. Isolation is the point: the preamble already imports and uses the
 * shared helper under an alias, so a fixture that declares the bare helper
 * name is still a legal module, and only `branch` should fire.
 */
export const GITHUB_IF_RUNS_EVASION_FIXTURES = [
  fixture("indented-function-githubIfRuns", "functionDeclaration", "  function githubIfRuns() {}\n"),
  fixture("async-function-githubIfRuns", "functionDeclaration", "async function githubIfRuns() {}\n"),
  fixture("multi-space-function-githubIfRuns", "functionDeclaration", "function  githubIfRuns() {}\n"),
  fixture(
    "named-function-expression-githubIfRuns",
    "functionDeclaration",
    "const local = function githubIfRuns() {};\nvoid local;\n",
  ),
  fixture(
    "export-const-githubIfRuns",
    "variableDeclaration",
    "export const githubIfRuns = () => true;\n",
  ),
  fixture(
    "typed-assignment-githubIfRuns",
    "variableDeclaration",
    "const githubIfRuns: (expr: unknown, status: string) => boolean = () => true;\n",
  ),
  fixture(
    "let-assignment-githubIfRuns",
    "variableDeclaration",
    "  let githubIfRuns = () => true;\n",
  ),
  fixture(
    "var-assignment-githubIfRuns",
    "variableDeclaration",
    "  var githubIfRuns = () => true;\n",
  ),
  fixture(
    "arrow-const-githubIfRuns",
    "variableDeclaration",
    "  const githubIfRuns = () => true;\n",
  ),
  fixture(
    "parameter-githubIfRuns",
    "variableDeclaration",
    "function wrap(githubIfRuns: unknown) { return githubIfRuns; }\nvoid wrap;\n",
  ),
  fixture(
    "destructured-githubIfRuns",
    "destructuring",
    "const source = { fn: () => true };\nconst { fn: githubIfRuns } = source;\nvoid githubIfRuns;\n",
  ),
  fixture(
    "array-destructured-githubIfRuns",
    "destructuring",
    "const pair = [() => true];\nconst [githubIfRuns] = pair;\nvoid githubIfRuns;\n",
  ),
  fixture(
    "class-method-githubIfRuns",
    "classMethod",
    "class Helpers { githubIfRuns() { return true; } }\nvoid Helpers;\n",
  ),
  fixture(
    "class-property-githubIfRuns",
    "classMethod",
    "class Helpers { githubIfRuns = () => true; }\nvoid Helpers;\n",
  ),
  fixture(
    "object-method-githubIfRuns",
    "objectProperty",
    "const helpers = { githubIfRuns() { return true; } };\nvoid helpers;\n",
  ),
  fixture(
    "object-property-githubIfRuns",
    "objectProperty",
    "const helpers = { githubIfRuns: () => true };\nvoid helpers;\n",
  ),
  fixture(
    "assigned-property-githubIfRuns",
    "objectProperty",
    "const helpers: Record<string, unknown> = {};\nhelpers.githubIfRuns = () => true;\nvoid helpers;\n",
  ),
  fixture(
    "third-party-import-githubIfRuns",
    "thirdPartyImport",
    'import { githubIfRuns as localCopy } from "./third-party-copy.mjs";\nvoid localCopy;\n',
  ),
  fixture(
    "reexport-named-from-shared",
    "reexport",
    'export { githubIfRuns } from "./github-if-runs.mjs";\n',
  ),
  fixture(
    "reexport-named-from-other",
    "reexport",
    'export { githubIfRuns } from "./third-party-copy.mjs";\n',
  ),
  fixture(
    "reexport-local-binding",
    "reexport",
    `import { githubIfRuns } from "./github-if-runs.mjs";
githubIfRuns("true", "success");
export { githubIfRuns };
`,
    { raw: true },
  ),
  fixture(
    "reexport-star-shared",
    "reexport",
    'export * from "./github-if-runs.mjs";\n',
  ),
  fixture(
    "dynamic-import-aliased-destructure",
    "dynamicOrSideEffectImport",
    'const { githubIfRuns: localCopy } = await import("./third-party-copy.mjs");\nvoid localCopy;\n',
  ),
  fixture(
    "dynamic-import-namespace-access",
    "dynamicOrSideEffectImport",
    'const copy = await import("./third-party-copy.mjs");\ncopy.githubIfRuns("true", "success");\n',
  ),
  fixture(
    "dynamic-import-then-access",
    "dynamicOrSideEffectImport",
    'import("./third-party-copy.mjs").then((mod) => mod.githubIfRuns("true", "success"));\n',
  ),
  fixture(
    "indented-function-evalBooleanExpr",
    "functionDeclaration",
    "  function evalBooleanExpr() {}\n",
  ),
  fixture(
    "async-function-evalBooleanExpr",
    "functionDeclaration",
    "async function evalBooleanExpr() {}\n",
  ),
  fixture(
    "multi-space-function-evalBooleanExpr",
    "functionDeclaration",
    "function  evalBooleanExpr() {}\n",
  ),
  fixture(
    "named-function-expression-evalBooleanExpr",
    "functionDeclaration",
    "const local = function evalBooleanExpr() {};\nvoid local;\n",
  ),
  fixture(
    "export-const-evalBooleanExpr",
    "variableDeclaration",
    "export const evalBooleanExpr = () => true;\n",
  ),
  fixture(
    "typed-assignment-evalBooleanExpr",
    "variableDeclaration",
    "const evalBooleanExpr: (expr: string) => boolean = () => true;\n",
  ),
  fixture(
    "let-assignment-evalBooleanExpr",
    "variableDeclaration",
    "let evalBooleanExpr = () => true;\n",
  ),
  fixture(
    "var-assignment-evalBooleanExpr",
    "variableDeclaration",
    "var evalBooleanExpr = () => true;\n",
  ),
  fixture(
    "arrow-const-evalBooleanExpr",
    "variableDeclaration",
    "const evalBooleanExpr = () => true;\n",
  ),
  fixture(
    "destructured-evalBooleanExpr",
    "destructuring",
    "const source = { fn: () => true };\nconst { fn: evalBooleanExpr } = source;\nvoid evalBooleanExpr;\n",
  ),
  fixture(
    "class-method-evalBooleanExpr",
    "classMethod",
    "class Helpers { evalBooleanExpr() { return true; } }\nvoid Helpers;\n",
  ),
  fixture(
    "object-property-evalBooleanExpr",
    "objectProperty",
    "const helpers = { evalBooleanExpr: () => true };\nvoid helpers;\n",
  ),
  fixture(
    "third-party-import-evalBooleanExpr",
    "thirdPartyImport",
    'import { evalBooleanExpr } from "./third-party-copy.mjs";\nvoid evalBooleanExpr;\n',
  ),
  fixture(
    "unused-shared-import",
    "referencedNamedImport",
    'import { githubIfRuns } from "./github-if-runs.mjs";\nexport const ok = true;\n',
    { raw: true },
  ),
  fixture(
    "wrong-imported-symbol",
    "referencedNamedImport",
    'import { publishedCommitState } from "./github-if-runs.mjs";\npublishedCommitState("case x in\\nesac", {});\n',
    { raw: true },
  ),
  fixture(
    "comment-and-string-fake-import",
    "referencedNamedImport",
    `// import { githubIfRuns } from "./github-if-runs.mjs";
const s = 'from "./github-if-runs.mjs"';
export const ok = true;
`,
    { raw: true },
  ),
  fixture(
    "side-effect-import-only",
    "referencedNamedImport",
    `import "./github-if-runs.mjs";
const s = 'from "./github-if-runs.mjs"';
export const ok = true;
`,
    { raw: true },
  ),
];

export const GITHUB_IF_RUNS_POSITIVE_FIXTURES = [
  {
    id: "named-import-and-call",
    source: `import { githubIfRuns } from "./github-if-runs.mjs";
githubIfRuns("true", "success");
`,
    path: "named-import-and-call.ts",
  },
  {
    id: "aliased-import-and-call",
    source: `import { githubIfRuns as runs } from "./github-if-runs.mjs";
runs("true", "success");
`,
    path: "aliased-import-and-call.ts",
  },
  {
    id: "namespace-import-and-access",
    source: `import * as helpers from "./github-if-runs.mjs";
helpers.githubIfRuns("true", "success");
`,
    path: "namespace-import-and-access.ts",
  },
];

/**
 * A rewritten helper under a new name is invisible to a name-based AST
 * check. This fixture must keep passing so the claimed guarantee stays
 * honest.
 */
export const DIFFERENTLY_NAMED_COPY_FIXTURE = {
  id: "differently-named-local-copy-not-claimed",
  source: `import { githubIfRuns } from "./github-if-runs.mjs";
githubIfRuns("true", "success");
function evaluateIf(expr, status) {
  return Boolean(expr) && status === "success";
}
void evaluateIf;
`,
  path: "differently-named-local-copy.ts",
};
