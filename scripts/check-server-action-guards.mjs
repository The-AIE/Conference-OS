#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Server-action guard ratchet (The-AIE/Conference-OS#355).
 *
 * Every `'use server'` file under src/ is a set of public POST endpoints.
 * For each exported async function (and each function whose own body
 * starts with `'use server'`), the first straight-line awaited call must
 * be an allowlisted guard. The script fails closed: a file that cannot
 * be parsed, a guard name that is no longer exported, a wrapper that no
 * longer starts with a gate, or a baseline entry that is no longer a
 * violation is a failure. An empty scan (zero server files) is a failure.
 *
 * Straight-line means the await is not inside if / else / loop / switch /
 * catch / finally / conditional / && / || / ??. A try block is
 * straight-line because it always starts. A guard inside try covers the
 * rest of that try. It covers statements after the try only when the
 * catch returns or throws. A data call in catch or finally is a violation:
 * that path runs when the guard threw.
 *
 * The allowlist is a constant. Reading the auth modules only checks that
 * each listed name is still exported from the file named here. Exports
 * that are not authorization (getCurrentUser, requireAdminApi, URL
 * parsers) are not guards. A name that merely matches is not enough: the
 * callee must resolve to that file through an import, or be the listed
 * function in that file. A local binding with the same name is a failure
 * only when that binding's scope contains the call. A const inside a
 * later if does not hide an earlier straight-line guard.
 *
 * A listed wrapper counts only when its own body passes this same rule.
 * requireOrganizerEventAccess is the wrapper. gatedEvent is not listed:
 * it reads Prisma before requireEventMemberAction.
 *
 * Known limits (each one is a gap, not a pass):
 * - The guard's return value is not checked. await requireEventMemberAction()
 *   then ignoring null still passes. The call is reached; the denial is
 *   not proven to be honored.
 * - await requireAdmin().catch(() => null) counts as invoking the guard.
 *   Statements after it can run when the guard rejected, if the caller
 *   does not return. requireOrganizerEventAccess does return; the checker
 *   does not prove that.
 * - Awaits and calls inside nested functions are not this function's
 *   awaits. A nested function that touches data and is called before the
 *   guard is not inspected.
 * - An un-awaited data call is detected only when the call root is
 *   `prisma` or `db`, or the callee is `fetch`. A local deleteUser()
 *   before the guard is not detected.
 * - return impl() with no await is not a guard. Organizer check-in
 *   wrappers that delegate to src/lib/checkin-staff-actions.ts are
 *   baseline violations even though the implementation guards. Next.js
 *   does not reliably re-export server actions, and a delegation is not
 *   itself a listed guard.
 * - if / else with a guard on every branch is still a violation. The
 *   guard has to be straight-line. That over-reports; it does not
 *   under-report.
 * - Sync exports and class methods are not treated as actions. Next.js
 *   rejects a non-async export from a `'use server'` module at build.
 * - Route handlers under src/app/api are out of scope unless the file
 *   itself has `'use server'`.
 * - require*Api helpers are not guards. They return NextResponse | null.
 *   Counting them would pass a caller that ignores the response.
 * - requireAdminOrDemoEvent and requireCheckinAdminOrDemoSession are
 *   auth gates (anonymous visitors are denied). They do not by themselves
 *   authorize a mutation. They are listed so a real call is not frozen
 *   in the baseline: a baselined function stays green if its guard is
 *   later deleted.
 * - PRE_GUARD_ALLOWED awaits may precede the guard. Each entry is a
 *   request read that cannot touch application data. Anything else,
 *   including await params and await getCurrentUser(), is a violation.
 * - The exact, unaliased assertPublicActionRateLimit import from
 *   src/lib/rate-limit.ts may be the first await only when an existing
 *   recognized authentication guard is the directly following statement.
 *   The limiter is not itself an authentication guard.
 * - A local helper that is not in GUARDS does not count, even when its
 *   body calls a real gate (demoWriteRejection, authorize,
 *   authorizeSiteAdmin). Those actions stay in the baseline. Deleting
 *   the helper does not fail this check until the baseline row is
 *   removed. Follow-up: call the gate as the straight-line first await.
 *
 * Usage:
 *   node scripts/check-server-action-guards.mjs
 *   node scripts/check-server-action-guards.mjs --write-baseline
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { isMainModule } from "./lib/is-main.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = join(HERE, "..");
const BASELINE_RELATIVE = "scripts/server-action-guards.baseline.json";

/**
 * Request reads that may be awaited before the guard. They cannot touch
 * the application database. A local function with the same name does not
 * qualify: the import specifier has to match.
 */
export const PRE_GUARD_ALLOWED = Object.freeze([
  Object.freeze({
    name: "headers",
    module: "next/headers",
    why: "Reads the incoming request headers. No application database.",
  }),
  Object.freeze({
    name: "cookies",
    module: "next/headers",
    why: "Reads the incoming request cookies. No application database.",
  }),
]);

const PRE_AUTH_RATE_LIMIT = Object.freeze({
  name: "assertPublicActionRateLimit",
  file: "src/lib/rate-limit.ts",
});

/**
 * Recognized guards. `gate` means this function IS the authorization
 * check. `wrapper` means the function counts only when its body passes
 * the same straight-line rule against a gate.
 */
export const GUARDS = Object.freeze([
  Object.freeze({ name: "requireAuth", file: "src/lib/auth.ts", kind: "gate" }),
  Object.freeze({ name: "requirePageActor", file: "src/lib/auth.ts", kind: "gate" }),
  Object.freeze({ name: "requireRole", file: "src/lib/auth.ts", kind: "gate" }),
  Object.freeze({ name: "requireAdmin", file: "src/lib/auth.ts", kind: "gate" }),
  Object.freeze({ name: "requireCheckinOrAdmin", file: "src/lib/auth.ts", kind: "gate" }),
  Object.freeze({
    name: "requireCheckinAdminOrDemoSession",
    file: "src/lib/auth.ts",
    kind: "gate",
  }),
  Object.freeze({
    name: "requireAdminOrDemoSessionForOrganizerHome",
    file: "src/lib/auth.ts",
    kind: "gate",
  }),
  Object.freeze({
    name: "requireAuthOrDemoEventSponsor",
    file: "src/lib/auth.ts",
    kind: "gate",
  }),
  Object.freeze({
    name: "requireAdminOrDemoEvent",
    file: "src/lib/auth.ts",
    kind: "gate",
  }),
  Object.freeze({ name: "requireAuthorized", file: "src/lib/authz.ts", kind: "gate" }),
  Object.freeze({
    name: "requireSiteAdmin",
    file: "src/lib/event-permission.ts",
    kind: "gate",
  }),
  Object.freeze({
    name: "requireEventPermission",
    file: "src/lib/event-permission.ts",
    kind: "gate",
  }),
  Object.freeze({
    name: "requireEventMemberAction",
    file: "src/lib/event-member.ts",
    kind: "gate",
  }),
  Object.freeze({
    name: "requireEventWorkspaceAccess",
    file: "src/lib/event-member.ts",
    kind: "gate",
  }),
  Object.freeze({
    name: "requireEventScopedPageAccess",
    file: "src/lib/event-member.ts",
    kind: "gate",
  }),
  Object.freeze({
    name: "requirePublicEventAccess",
    file: "src/lib/public-event-access.ts",
    kind: "gate",
  }),
  Object.freeze({
    name: "requireOrganizerEventAccess",
    file: "src/app/(admin)/organizer/events/[slug]/promotions/actions/_shared.ts",
    kind: "wrapper",
  }),
]);

const REQUIRED_GUARD_NAMES = Object.freeze([
  "requireAdmin",
  "requireSiteAdmin",
  "requireEventPermission",
  "requireAuth",
  "requireAuthorized",
  "requireRole",
  "requireEventMemberAction",
]);

// Route-handler helpers and identity lookups. Present in the auth modules.
// Treating them as guards would pass an unauthenticated data access.
const FORBIDDEN_GUARD_NAMES = Object.freeze([
  "requireAdminApi",
  "requireCheckinOrAdminApi",
  "requireAuthenticatedActorApi",
  "getCurrentUser",
  "resolveCurrentIdentity",
  "eventPermissionRefFromInput",
]);

const PUBLIC_MARKER =
  /^\/\/\s*server-action-guard:\s*public\s+\u2014\s*(\S(?:.*\S)?)\s*$/;

for (const name of REQUIRED_GUARD_NAMES) {
  if (!GUARDS.some((guard) => guard.name === name)) {
    throw new Error(`server-action guard allowlist is missing ${name}`);
  }
}
for (const name of FORBIDDEN_GUARD_NAMES) {
  if (GUARDS.some((guard) => guard.name === name)) {
    throw new Error(`server-action guard allowlist must not include ${name}`);
  }
}

function toPosix(value) {
  return value.split(sep).join("/");
}

function stripExtension(value) {
  return value.replace(/\.(tsx|ts|mjs|js)$/, "");
}

export function resolveSpecifier(specifier, fromFile) {
  if (specifier.startsWith("@/")) {
    return stripExtension(`src/${specifier.slice(2)}`);
  }
  if (specifier.startsWith(".")) {
    const dir = toPosix(dirname(fromFile));
    return stripExtension(toPosix(join(dir, specifier)).replace(/\\/g, "/"));
  }
  return null;
}

function sameModule(specifier, fromFile, guardFile) {
  const resolved = resolveSpecifier(specifier, fromFile);
  if (resolved === null) return false;
  return resolved === stripExtension(guardFile);
}

function isFunctionLike(node) {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

function isFnExpr(node) {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

function unwrapExpr(node) {
  let current = node;
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isNonNullExpression(current))
  ) {
    current = current.expression;
  }
  return current;
}

function isStringLiteralLike(node) {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

function isDirectiveStatement(node) {
  return ts.isExpressionStatement(node) && isStringLiteralLike(node.expression);
}

function leadingDirectiveTexts(statements) {
  const texts = [];
  for (const statement of statements) {
    if (!isDirectiveStatement(statement)) break;
    texts.push(statement.expression.text);
  }
  return texts;
}

function hasModifier(node, kind) {
  return Boolean(node.modifiers?.some((modifier) => modifier.kind === kind));
}

function isAsyncFn(fn) {
  return hasModifier(fn, ts.SyntaxKind.AsyncKeyword);
}

function hasExportModifier(node) {
  return hasModifier(node, ts.SyntaxKind.ExportKeyword);
}

export function parseTypeScript(fileName, text) {
  const kind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    kind
  );
  const diagnostics = sourceFile.parseDiagnostics ?? null;
  if (!Array.isArray(diagnostics)) {
    return {
      sourceFile,
      diagnostics: [
        {
          messageText:
            "TypeScript did not report parse diagnostics; the file cannot be evaluated",
          start: 0,
        },
      ],
    };
  }
  return { sourceFile, diagnostics };
}

function lineOf(sourceFile, node) {
  const start = node.getStart(sourceFile, false);
  return sourceFile.getLineAndCharacterOfPosition(start).line + 1;
}

function previousLine(sourceFile, node) {
  const start = node.getStart(sourceFile, false);
  const { line } = sourceFile.getLineAndCharacterOfPosition(start);
  if (line === 0) return "";
  const prevStart = sourceFile.getPositionOfLineAndCharacter(line - 1, 0);
  const prevEnd = sourceFile.getPositionOfLineAndCharacter(line, 0);
  return sourceFile.text.slice(prevStart, prevEnd).replace(/[\r\n]+$/, "");
}

function publicMarker(sourceFile, statement) {
  const trimmed = previousLine(sourceFile, statement).trim();
  if (!trimmed.startsWith("//") || !trimmed.includes("server-action-guard:")) {
    return { present: false, valid: false, reason: "" };
  }
  const match = trimmed.match(PUBLIC_MARKER);
  if (!match) return { present: true, valid: false, reason: "" };
  const reason = match[1].trim();
  if (reason.length === 0) return { present: true, valid: false, reason: "" };
  return { present: true, valid: true, reason };
}

function bindsName(node, name) {
  if (!node) return false;
  if (ts.isIdentifier(node)) return node.text === name;
  if (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node)) {
    for (const element of node.elements) {
      if (ts.isBindingElement(element) && bindsName(element.name, name)) return true;
      if (ts.isOmittedExpression(element)) continue;
    }
  }
  return false;
}

function positionInside(scope, target) {
  if (!scope || !target) return false;
  const sourceFile = target.getSourceFile();
  const start = scope.getStart(sourceFile, false);
  const end = scope.getEnd();
  const position = target.getStart(sourceFile, false);
  return position >= start && position < end;
}

function bindingScope(declaration, fn) {
  const list = declaration.parent;
  if (!ts.isVariableDeclarationList(list)) {
    return ts.isCatchClause(declaration.parent) ? declaration.parent : fn.body;
  }
  const blockScoped = (list.flags & ts.NodeFlags.BlockScoped) !== 0;
  if (!blockScoped) return fn.body;
  let current = list.parent;
  while (current && current !== fn) {
    if (
      ts.isBlock(current) ||
      ts.isCaseClause(current) ||
      ts.isDefaultClause(current) ||
      ts.isCatchClause(current) ||
      ts.isModuleBlock(current) ||
      ts.isForStatement(current) ||
      ts.isForInStatement(current) ||
      ts.isForOfStatement(current)
    ) {
      return current;
    }
    current = current.parent;
  }
  return fn.body;
}

function functionShadows(fn, name, atNode) {
  if (!fn.body) return false;
  if (ts.isFunctionDeclaration(fn) && fn.name?.text === name) return true;
  if (ts.isFunctionExpression(fn) && fn.name?.text === name) return true;
  for (const parameter of fn.parameters) {
    if (bindsName(parameter.name, name)) return true;
  }
  let found = false;
  function visit(node) {
    if (found || node === undefined) return;
    if (node !== fn && isFunctionLike(node)) {
      if (
        ts.isFunctionDeclaration(node) &&
        node.name?.text === name &&
        positionInside(node.parent, atNode)
      ) {
        found = true;
      }
      return;
    }
    if (
      ts.isVariableDeclaration(node) &&
      bindsName(node.name, name) &&
      positionInside(bindingScope(node, fn), atNode)
    ) {
      found = true;
    }
    ts.forEachChild(node, visit);
  }
  visit(fn.body);
  return found;
}

function collectImports(sourceFile) {
  const named = new Map();
  const namespaces = new Map();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (statement.importClause?.isTypeOnly) continue;
    const specifier = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    if (!clause?.namedBindings) continue;
    if (ts.isNamespaceImport(clause.namedBindings)) {
      namespaces.set(clause.namedBindings.name.text, specifier);
      continue;
    }
    if (!ts.isNamedImports(clause.namedBindings)) continue;
    for (const element of clause.namedBindings.elements) {
      if (element.isTypeOnly) continue;
      const imported = element.propertyName
        ? element.propertyName.text
        : element.name.text;
      named.set(element.name.text, {
        imported,
        local: element.name.text,
        specifier,
      });
    }
  }
  return { named, namespaces };
}

function collectTopLevelFunctions(sourceFile) {
  const locals = new Map();
  for (const statement of sourceFile.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
      locals.set(statement.name.text, statement);
    }
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name)) continue;
      const init = unwrapExpr(declaration.initializer);
      if (init && isFnExpr(init)) locals.set(declaration.name.text, init);
    }
  }
  return locals;
}

function collectReExportedLocalNames(sourceFile) {
  const names = new Set();
  for (const statement of sourceFile.statements) {
    if (!ts.isExportDeclaration(statement) || statement.moduleSpecifier) continue;
    const clause = statement.exportClause;
    if (!clause || !ts.isNamedExports(clause)) continue;
    for (const element of clause.elements) {
      if (element.isTypeOnly) continue;
      names.add(element.propertyName ? element.propertyName.text : element.name.text);
    }
  }
  return names;
}

function makeContext(sourceFile, file, wrapperStatus) {
  const imports = collectImports(sourceFile);
  return {
    sourceFile,
    file,
    named: imports.named,
    namespaces: imports.namespaces,
    locals: collectTopLevelFunctions(sourceFile),
    wrapperStatus: wrapperStatus ?? new Map(),
  };
}

function resolveName(name, fn, ctx, atNode) {
  if (functionShadows(fn, name, atNode)) return { kind: "shadow", name };
  if (ctx.locals.has(name) && ctx.named.has(name)) return { kind: "shadow", name };
  const imported = ctx.named.get(name);
  if (imported) return { kind: "import", ...imported };
  if (ctx.locals.has(name)) return { kind: "local", name };
  return { kind: "unresolved", name };
}

function guardByResolved(resolved, ctx) {
  if (resolved.kind === "import") {
    return (
      GUARDS.find(
        (guard) =>
          guard.name === resolved.imported &&
          sameModule(resolved.specifier, ctx.file, guard.file)
      ) ?? null
    );
  }
  if (resolved.kind === "local") {
    return (
      GUARDS.find((guard) => guard.name === resolved.name && guard.file === ctx.file) ??
      null
    );
  }
  return null;
}

function classifyCall(callNode, fn, ctx) {
  const callee = unwrapExpr(callNode.expression);
  let resolved;
  if (ts.isIdentifier(callee)) {
    resolved = resolveName(callee.text, fn, ctx, callNode);
  } else if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    ts.isIdentifier(callee.name)
  ) {
    const specifier = ctx.namespaces.get(callee.expression.text);
    if (!specifier || functionShadows(fn, callee.expression.text, callNode)) {
      return { kind: "other", text: callee.name.text };
    }
    resolved = {
      kind: "import",
      imported: callee.name.text,
      specifier,
    };
  } else {
    const sourceFile = callNode.getSourceFile();
    const text = sourceFile
      ? callNode.expression.getText(sourceFile).slice(0, 120)
      : "call";
    return { kind: "other", text };
  }

  if (resolved.kind === "shadow") return { kind: "shadow", text: resolved.name };
  if (resolved.kind === "unresolved") {
    return { kind: "unresolved", text: resolved.name };
  }

  if (resolved.kind === "import") {
    if (
      resolved.local === PRE_AUTH_RATE_LIMIT.name &&
      resolved.imported === PRE_AUTH_RATE_LIMIT.name &&
      sameModule(resolved.specifier, ctx.file, PRE_AUTH_RATE_LIMIT.file)
    ) {
      return { kind: "pre-auth-rate-limit", text: resolved.imported };
    }
    const allowed = PRE_GUARD_ALLOWED.find(
      (entry) => entry.name === resolved.imported && entry.module === resolved.specifier
    );
    if (allowed) return { kind: "pre-guard", text: resolved.imported };
  }

  const guard = guardByResolved(resolved, ctx);
  if (!guard) {
    const text = resolved.kind === "import" ? resolved.imported : resolved.name;
    return { kind: "other", text };
  }
  if (guard.kind === "gate") return { kind: "guard", text: guard.name };
  if (ctx.wrapperStatus.get(guard.name) === true) {
    return { kind: "guard", text: guard.name };
  }
  return {
    kind: "other",
    text: guard.name,
  };
}

function directlyFollowingStatement(firstNode, secondNode, fn) {
  function statementLocation(node) {
    let current = node;
    while (current && current !== fn) {
      const parent = current.parent;
      if (parent && ts.isBlock(parent)) {
        const index = parent.statements.indexOf(current);
        if (index !== -1) return { parent, index };
      }
      current = parent;
    }
    return null;
  }

  const first = statementLocation(firstNode);
  const second = statementLocation(secondNode);
  return Boolean(
    first &&
      second &&
      first.parent === second.parent &&
      second.index === first.index + 1
  );
}

function awaitedCallHasCatch(awaitNode) {
  let current = unwrapExpr(awaitNode.expression);
  while (
    current &&
    ts.isCallExpression(current) &&
    ts.isPropertyAccessExpression(current.expression)
  ) {
    if (current.expression.name.text === "catch") return true;
    current = unwrapExpr(current.expression.expression);
  }
  return false;
}

function unwrapAwaitedCall(expression) {
  let current = unwrapExpr(expression);
  while (
    current &&
    ts.isCallExpression(current) &&
    ts.isPropertyAccessExpression(current.expression)
  ) {
    const method = current.expression.name.text;
    if (method !== "then" && method !== "catch" && method !== "finally") break;
    current = unwrapExpr(current.expression.expression);
  }
  return current;
}

function calleeRoot(expression) {
  let current = unwrapExpr(expression);
  while (
    current &&
    (ts.isPropertyAccessExpression(current) ||
      ts.isElementAccessExpression(current) ||
      ts.isCallExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isParenthesizedExpression(current))
  ) {
    current = unwrapExpr(
      ts.isCallExpression(current) || ts.isElementAccessExpression(current)
        ? current.expression
        : current.expression
    );
  }
  return current;
}

function isDataCall(node) {
  if (!ts.isCallExpression(node)) return false;
  const root = calleeRoot(node.expression);
  if (ts.isIdentifier(root) && (root.text === "prisma" || root.text === "db")) return true;
  if (ts.isIdentifier(node.expression) && node.expression.text === "fetch") return true;
  return false;
}

function isDirectlyAwaited(callNode) {
  let current = callNode;
  while (current.parent && ts.isParenthesizedExpression(current.parent)) {
    current = current.parent;
  }
  if (
    current.parent &&
    ts.isAwaitExpression(current.parent) &&
    unwrapExpr(current.parent.expression) === unwrapExpr(current)
  ) {
    return true;
  }
  if (
    current.parent &&
    ts.isPropertyAccessExpression(current.parent) &&
    (current.parent.name.text === "then" ||
      current.parent.name.text === "catch" ||
      current.parent.name.text === "finally") &&
    current.parent.parent &&
    ts.isCallExpression(current.parent.parent)
  ) {
    return isDirectlyAwaited(current.parent.parent);
  }
  return false;
}

function isStraightLine(node, fn) {
  let current = node.parent;
  while (current && current !== fn) {
    if (isFunctionLike(current)) return false;
    if (
      ts.isIfStatement(current) ||
      ts.isForStatement(current) ||
      ts.isForInStatement(current) ||
      ts.isForOfStatement(current) ||
      ts.isWhileStatement(current) ||
      ts.isDoStatement(current) ||
      ts.isSwitchStatement(current) ||
      ts.isConditionalExpression(current) ||
      ts.isCatchClause(current) ||
      ts.isCaseClause(current) ||
      ts.isDefaultClause(current)
    ) {
      return false;
    }
    if (ts.isBinaryExpression(current)) {
      const operator = current.operatorToken.kind;
      if (
        operator === ts.SyntaxKind.AmpersandAmpersandToken ||
        operator === ts.SyntaxKind.BarBarToken ||
        operator === ts.SyntaxKind.QuestionQuestionToken
      ) {
        return false;
      }
    }
    if (
      ts.isBlock(current) &&
      current.parent &&
      ts.isTryStatement(current.parent) &&
      current.parent.finallyBlock === current
    ) {
      return false;
    }
    current = current.parent;
  }
  return true;
}

function onFailurePath(node, fn) {
  let current = node.parent;
  while (current && current !== fn) {
    if (ts.isCatchClause(current)) return true;
    if (
      ts.isBlock(current) &&
      current.parent &&
      ts.isTryStatement(current.parent) &&
      current.parent.finallyBlock === current
    ) {
      return true;
    }
    if (isFunctionLike(current)) return false;
    current = current.parent;
  }
  return false;
}

function tryEnclosingGuard(node, fn) {
  let current = node.parent;
  while (current && current !== fn) {
    if (ts.isTryStatement(current) && current.tryBlock) {
      const start = current.tryBlock.getStart(current.getSourceFile(), false);
      const end = current.tryBlock.getEnd();
      const position = node.getStart(node.getSourceFile(), false);
      if (position >= start && position < end) return current;
    }
    if (isFunctionLike(current)) return null;
    current = current.parent;
  }
  return null;
}

function alwaysExits(node) {
  if (!node) return false;
  if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) return true;
  if (ts.isBlock(node)) {
    if (node.statements.length === 0) return false;
    return alwaysExits(node.statements[node.statements.length - 1]);
  }
  if (ts.isIfStatement(node)) {
    return (
      Boolean(node.elseStatement) &&
      alwaysExits(node.thenStatement) &&
      alwaysExits(node.elseStatement)
    );
  }
  return false;
}

function catchDoesNotTrap(tryStatement) {
  if (!tryStatement.catchClause) return false;
  return !alwaysExits(tryStatement.catchClause.block);
}

function collectEvents(fn) {
  const events = [];
  function visit(node) {
    if (node !== fn && isFunctionLike(node)) return;
    if (ts.isAwaitExpression(node)) {
      visit(node.expression);
      events.push({ type: "await", node });
      return;
    }
    if (isDataCall(node) && !isDirectlyAwaited(node)) {
      ts.forEachChild(node, visit);
      events.push({ type: "data", node });
      return;
    }
    ts.forEachChild(node, visit);
  }
  if (fn.body) visit(fn.body);
  return events;
}

function problem(code, detail) {
  return { code, detail };
}

/**
 * @returns {{ code: string, detail: string } | null}
 * null means the function reaches an allowlisted guard on the straight-line path.
 */
export function guardProblem(fn, ctx) {
  if (!fn.body) {
    return problem("missing-guard", "function has no body");
  }
  const events = collectEvents(fn);
  let sawGuard = false;
  let sawAwaitBeforeGuard = false;
  let guardTry = null;
  let guardEvent = null;
  let pendingRateLimit = null;

  for (const event of events) {
    if (guardTry && catchDoesNotTrap(guardTry) && event.node.getStart() >= guardTry.getEnd()) {
      return problem(
        "guard-swallowed",
        "code after try runs when the catch does not return or throw"
      );
    }

    if (event.type === "data") {
      if (onFailurePath(event.node, fn)) {
        return problem(
          "data-on-failure-path",
          "prisma, db, or fetch runs in catch or finally"
        );
      }
      if (!sawGuard) {
        return problem(
          "data-call-before-guard",
          "prisma, db, or fetch is called before the guard"
        );
      }
      continue;
    }

    const straight = isStraightLine(event.node, fn);
    if (pendingRateLimit) {
      const expression = unwrapAwaitedCall(event.node.expression);
      const classified = ts.isCallExpression(expression)
        ? classifyCall(expression, fn, ctx)
        : { kind: "other", text: "await" };
      if (
        !straight ||
        classified.kind !== "guard" ||
        !directlyFollowingStatement(pendingRateLimit, event.node, fn)
      ) {
        return problem(
          "unguarded-await",
          `${PRE_AUTH_RATE_LIMIT.name} must be followed directly by an imported allowlisted guard`
        );
      }
      sawGuard = true;
      guardTry = tryEnclosingGuard(event.node, fn);
      guardEvent = event.node;
      pendingRateLimit = null;
      continue;
    }
    if (!straight) {
      if (onFailurePath(event.node, fn)) {
        const failureExpression = unwrapAwaitedCall(event.node.expression);
        if (ts.isCallExpression(failureExpression) && isDataCall(failureExpression)) {
          return problem(
            "data-on-failure-path",
            "prisma, db, or fetch is awaited in catch or finally"
          );
        }
      }
      if (!sawGuard) {
        return problem(
          "conditional-await",
          "the first await is inside a branch, loop, catch, or finally"
        );
      }
      continue;
    }

    const expression = unwrapAwaitedCall(event.node.expression);
    if (!ts.isCallExpression(expression)) {
      if (!sawGuard) {
        return problem("unguarded-await", "the first straight-line await is not a call");
      }
      continue;
    }

    const classified = classifyCall(expression, fn, ctx);
    if (classified.kind === "pre-auth-rate-limit") {
      if (sawGuard) {
        if (
          awaitedCallHasCatch(guardEvent) &&
          directlyFollowingStatement(guardEvent, event.node, fn)
        ) {
          return problem(
            "unguarded-await",
            `${PRE_AUTH_RATE_LIMIT.name} must precede its directly adjacent authentication guard`
          );
        }
        continue;
      }
      if (sawAwaitBeforeGuard) {
        return problem(
          "unguarded-await",
          `${PRE_AUTH_RATE_LIMIT.name} must be the first await before authentication`
        );
      }
      pendingRateLimit = event.node;
      sawAwaitBeforeGuard = true;
      continue;
    }
    if (classified.kind === "guard") {
      sawGuard = true;
      guardTry = tryEnclosingGuard(event.node, fn);
      guardEvent = event.node;
      continue;
    }
    if (classified.kind === "pre-guard") {
      sawAwaitBeforeGuard = true;
      continue;
    }
    if (sawGuard) continue;

    if (classified.kind === "shadow") {
      return problem(
        "shadowed-guard",
        `${classified.text} is shadowed by a local binding`
      );
    }
    if (classified.kind === "unresolved") {
      return problem(
        "unguarded-await",
        `${classified.text} is not an imported allowlisted guard`
      );
    }
    return problem(
      "unguarded-await",
      `the first straight-line await is ${classified.text}`
    );
  }

  if (!sawGuard) {
    if (pendingRateLimit) {
      return problem(
        "missing-guard",
        `${PRE_AUTH_RATE_LIMIT.name} is not followed by an imported allowlisted guard`
      );
    }
    return problem("missing-guard", "no straight-line allowlisted guard");
  }
  return null;
}

function exportedFunctionNames(sourceFile) {
  const names = new Set();
  for (const statement of sourceFile.statements) {
    if (
      ts.isFunctionDeclaration(statement) &&
      statement.name &&
      hasExportModifier(statement)
    ) {
      names.add(statement.name.text);
    }
    if (!ts.isVariableStatement(statement) || !hasExportModifier(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name)) continue;
      const init = unwrapExpr(declaration.initializer);
      if (init && isFnExpr(init)) names.add(declaration.name.text);
    }
  }
  return names;
}

function collectCandidateFunctions(sourceFile) {
  const found = [];
  function visit(node) {
    if (ts.isFunctionDeclaration(node)) {
      if (node.body) {
        found.push({
          fn: node,
          name: node.name ? node.name.text : "default",
          statement: node,
        });
      }
      ts.forEachChild(node, visit);
      return;
    }
    if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) continue;
        const init = unwrapExpr(declaration.initializer);
        if (init && isFnExpr(init)) {
          found.push({ fn: init, name: declaration.name.text, statement: node });
        }
      }
    }
    if (ts.isExportAssignment(node) && !node.isExportEquals) {
      const expression = unwrapExpr(node.expression);
      if (expression && isFnExpr(expression)) {
        const name =
          ts.isFunctionExpression(expression) && expression.name
            ? expression.name.text
            : "default";
        found.push({ fn: expression, name, statement: node });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return found;
}

function misplacedUseServer(sourceFile) {
  const filePrologue = new Set();
  for (const statement of sourceFile.statements) {
    if (!isDirectiveStatement(statement)) break;
    filePrologue.add(statement);
  }
  const bad = [];
  function visit(node) {
    if (
      isDirectiveStatement(node) &&
      node.expression.text === "use server" &&
      !filePrologue.has(node)
    ) {
      const parent = node.parent;
      const owner = parent && ts.isBlock(parent) ? parent.parent : null;
      const index = parent && ts.isBlock(parent) ? parent.statements.indexOf(node) : -1;
      const prologueLength =
        parent && ts.isBlock(parent) ? leadingDirectiveTexts(parent.statements).length : 0;
      const isPrologue = index >= 0 && index < prologueLength;
      const inlineDirective =
        owner && isFunctionLike(owner) && owner.body === parent && isPrologue;
      if (!inlineDirective) bad.push(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return bad;
}

function isActionCandidate(entry, moduleServer, reexports) {
  const inline =
    entry.fn.body &&
    ts.isBlock(entry.fn.body) &&
    leadingDirectiveTexts(entry.fn.body.statements).includes("use server");
  const exported =
    ts.isExportAssignment(entry.statement) ||
    hasExportModifier(entry.statement) ||
    hasExportModifier(entry.fn) ||
    reexports.has(entry.name);
  if (inline) return { action: true, inline: true, exported };
  if (exported && moduleServer && isAsyncFn(entry.fn)) {
    return { action: true, inline: false, exported };
  }
  return { action: false, inline: false, exported };
}

export function analyzeSource(fileName, text, options = {}) {
  const parsed = parseTypeScript(fileName, text);
  const fatal = [];
  if (parsed.diagnostics.length > 0) {
    const first = parsed.diagnostics[0];
    fatal.push({
      code: "parse-error",
      file: fileName,
      line: 1,
      detail: ts.flattenDiagnosticMessageText(first.messageText, "\n"),
    });
    return { fatal, violations: [], actions: [], inline: [], serverFile: false };
  }

  const sourceFile = parsed.sourceFile;
  for (const node of misplacedUseServer(sourceFile)) {
    fatal.push({
      code: "misplaced-use-server",
      file: fileName,
      line: lineOf(sourceFile, node),
      detail: "'use server' is not in a directive prologue, so it was not evaluated as an action marker",
    });
  }

  const moduleServer = leadingDirectiveTexts(sourceFile.statements).includes("use server");
  const reexports = collectReExportedLocalNames(sourceFile);
  const ctx = makeContext(sourceFile, fileName, options.wrapperStatus);
  const violations = [];
  const actions = [];
  const inline = [];
  const seen = new Set();

  for (const entry of collectCandidateFunctions(sourceFile)) {
    const decision = isActionCandidate(entry, moduleServer, reexports);
    if (!decision.action) continue;
    if (seen.has(entry.name)) {
      fatal.push({
        code: "duplicate-action",
        file: fileName,
        line: lineOf(sourceFile, entry.statement),
        detail: `more than one action is named ${entry.name}`,
      });
      continue;
    }
    seen.add(entry.name);
    actions.push(entry.name);
    if (decision.inline && !moduleServer) {
      inline.push({ file: fileName, function: entry.name });
    }

    const marker = publicMarker(sourceFile, entry.statement);
    if (marker.present && !marker.valid) {
      fatal.push({
        code: "public-marker-empty",
        file: fileName,
        line: lineOf(sourceFile, entry.statement),
        function: entry.name,
        detail: "public marker requires a non-empty reason after the em dash",
      });
      continue;
    }
    if (marker.valid) continue;

    const found = guardProblem(entry.fn, ctx);
    if (found) {
      violations.push({
        file: fileName,
        function: entry.name,
        line: lineOf(sourceFile, entry.statement),
        code: found.code,
        detail: found.detail,
      });
    }
  }

  return {
    fatal,
    violations,
    actions,
    inline,
    serverFile: moduleServer || inline.length > 0,
  };
}

export function assessFunction(fileName, text, functionName, options = {}) {
  const parsed = parseTypeScript(fileName, text);
  if (parsed.diagnostics.length > 0) {
    return {
      fatal: parsed.diagnostics.map((diagnostic) => ({
        code: "parse-error",
        file: fileName,
        detail: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
      })),
      problem: null,
    };
  }
  const fn = collectTopLevelFunctions(parsed.sourceFile).get(functionName);
  if (!fn) {
    return {
      fatal: [
        {
          code: "guard-not-exported",
          file: fileName,
          detail: `${functionName} is not a top-level function`,
        },
      ],
      problem: null,
    };
  }
  const ctx = makeContext(parsed.sourceFile, fileName, options.wrapperStatus);
  return { fatal: [], problem: guardProblem(fn, ctx) };
}

export function areaKey(file) {
  const slug = "src/app/(admin)/organizer/events/[slug]/";
  if (file.startsWith(slug)) {
    const area = file.slice(slug.length).split("/")[0] || "(root)";
    return `${slug}${area}`;
  }
  const organizer = "src/app/(admin)/organizer/";
  if (file.startsWith(organizer)) {
    const area = file.slice(organizer.length).split("/")[0] || "(root)";
    return `${organizer}${area}`;
  }
  const pub = "src/app/(public)/";
  if (file.startsWith(pub)) {
    const parts = file.slice(pub.length).split("/");
    if (parts[0] === "events" && parts.length > 2 && !parts[2].includes(".")) {
      return `src/app/(public)/events/[eventSlug]/${parts[2]}`;
    }
    if (parts[0] === "events") return "src/app/(public)/events/[eventSlug]";
    return `src/app/(public)/${parts[0] || "(root)"}`;
  }
  if (file.startsWith("src/lib/")) return "src/lib";
  if (file.startsWith("src/app/")) {
    const top = file.slice("src/app/".length).split("/")[0] || "(root)";
    return `src/app/${top}`;
  }
  return file.split("/").slice(0, 2).join("/");
}

export function parseBaseline(text) {
  let json;
  try {
    json = JSON.parse(text);
  } catch (error) {
    return { ok: false, error: `baseline JSON did not parse: ${error.message}` };
  }
  if (!json || typeof json !== "object" || !Array.isArray(json.entries)) {
    return { ok: false, error: "baseline entries is not an array" };
  }
  const seen = new Set();
  const entries = [];
  for (const entry of json.entries) {
    if (
      !entry ||
      typeof entry.file !== "string" ||
      typeof entry.function !== "string" ||
      entry.file === "" ||
      entry.function === ""
    ) {
      return { ok: false, error: "baseline entry is missing file or function" };
    }
    const key = `${entry.file}\0${entry.function}`;
    if (seen.has(key)) {
      return { ok: false, error: `duplicate baseline entry ${entry.file} ${entry.function}` };
    }
    seen.add(key);
    entries.push({ file: entry.file, function: entry.function });
  }
  return { ok: true, entries };
}

function compareKey(item) {
  return `${item.file}\0${item.function}`;
}

export function reconcileBaseline(violations, entries) {
  const current = new Map();
  for (const violation of violations) current.set(compareKey(violation), violation);
  const recorded = new Map();
  for (const entry of entries) recorded.set(compareKey(entry), entry);
  const unexpected = [];
  const stale = [];
  for (const [key, violation] of current) {
    if (!recorded.has(key)) unexpected.push(violation);
  }
  for (const [key, entry] of recorded) {
    if (!current.has(key)) stale.push(entry);
  }
  unexpected.sort((a, b) => compareKey(a).localeCompare(compareKey(b)));
  stale.sort((a, b) => compareKey(a).localeCompare(compareKey(b)));
  return {
    unexpected,
    stale,
    ok: unexpected.length === 0 && stale.length === 0,
  };
}

export function decideExit(state) {
  if (state.fatal.length > 0) return 2;
  if (state.serverFiles === 0) return 2;
  if (state.actionCount === 0) return 2;
  if (state.unexpected.length > 0 || state.stale.length > 0) return 1;
  return 0;
}

function listSourceFiles(root) {
  const src = join(root, "src");
  if (!existsSync(src)) {
    return { files: [], error: "src/ is missing; the scan cannot run" };
  }
  const files = [];
  const errors = [];
  function walk(dir) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      errors.push(`cannot read ${dir}: ${error.message}`);
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === "generated") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!/\.tsx?$/.test(entry.name) || entry.name.endsWith(".d.ts")) continue;
      files.push(full);
    }
  }
  walk(src);
  return { files, error: errors.length > 0 ? errors.join("\n") : null };
}

function verifyGuardDeclarations(root) {
  const fatal = [];
  const byFile = new Map();
  for (const guard of GUARDS) {
    const list = byFile.get(guard.file) ?? [];
    list.push(guard);
    byFile.set(guard.file, list);
  }
  for (const [file, guards] of byFile) {
    const full = join(root, file);
    let text;
    try {
      text = readFileSync(full, "utf8");
    } catch (error) {
      fatal.push({
        code: "unreadable",
        file,
        line: 1,
        detail: `cannot read guard file: ${error.message}`,
      });
      continue;
    }
    const parsed = parseTypeScript(file, text);
    if (parsed.diagnostics.length > 0) {
      fatal.push({
        code: "parse-error",
        file,
        line: 1,
        detail: "guard file did not parse",
      });
      continue;
    }
    const exported = exportedFunctionNames(parsed.sourceFile);
    for (const guard of guards) {
      if (!exported.has(guard.name)) {
        fatal.push({
          code: "guard-not-exported",
          file,
          line: 1,
          detail: `${guard.name} is not exported from ${file}`,
        });
      }
    }
  }
  return fatal;
}

function verifyWrappers(root, fatal) {
  const status = new Map();
  for (const guard of GUARDS) {
    if (guard.kind !== "wrapper") continue;
    const full = join(root, guard.file);
    let text;
    try {
      text = readFileSync(full, "utf8");
    } catch (error) {
      fatal.push({
        code: "unreadable",
        file: guard.file,
        line: 1,
        detail: `cannot read wrapper: ${error.message}`,
      });
      status.set(guard.name, false);
      continue;
    }
    const assessed = assessFunction(guard.file, text, guard.name, {
      wrapperStatus: status,
    });
    if (assessed.fatal.length > 0) {
      fatal.push(...assessed.fatal);
      status.set(guard.name, false);
      continue;
    }
    if (assessed.problem) {
      fatal.push({
        code: "wrapper-unguarded",
        file: guard.file,
        line: 1,
        detail: `${guard.name} does not start with a gate: ${assessed.problem.detail}`,
      });
      status.set(guard.name, false);
      continue;
    }
    status.set(guard.name, true);
  }
  return status;
}

function areaCounts(entries) {
  const counts = new Map();
  for (const entry of entries) {
    const key = areaKey(entry.file);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function formatReport(state) {
  const lines = [];
  lines.push(
    state.exitCode === 0
      ? "server-action-guards: OK"
      : `server-action-guards: FAIL exit ${state.exitCode}`
  );
  lines.push(`server files: ${state.serverFiles}`);
  lines.push(`actions: ${state.actionCount}`);
  lines.push(`baseline: ${state.baselineCount}`);
  lines.push(`inline use server (not a module directive): ${state.inline.length}`);
  for (const item of state.inline) {
    lines.push(`  inline ${item.file} ${item.function}`);
  }
  lines.push("baseline by area:");
  if (state.areas.length === 0) lines.push("  (none)");
  for (const [area, count] of state.areas) {
    lines.push(`  ${count}\t${area}`);
  }
  lines.push("baseline by code:");
  const codes = new Map();
  for (const violation of state.violations) {
    codes.set(violation.code, (codes.get(violation.code) ?? 0) + 1);
  }
  const codeRows = [...codes.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  if (codeRows.length === 0) lines.push("  (none)");
  for (const [code, count] of codeRows) {
    lines.push(`  ${count}\t${code}`);
  }
  if (state.fatal.length > 0) {
    lines.push(`fatal (${state.fatal.length}):`);
    for (const item of state.fatal) {
      lines.push(`  ${item.file ?? "-"}:${item.line ?? 1} [${item.code}] ${item.detail}`);
    }
  }
  if (state.unexpected.length > 0) {
    lines.push(`new violations (${state.unexpected.length}):`);
    for (const item of state.unexpected) {
      lines.push(
        `  ${item.file}:${item.line} ${item.function} [${item.code}] ${item.detail}`
      );
    }
  }
  if (state.stale.length > 0) {
    lines.push(`stale baseline entries (${state.stale.length}):`);
    for (const item of state.stale) {
      lines.push(`  ${item.file} ${item.function}`);
    }
  }
  return lines.join("\n");
}

export function checkRepository(root, options = {}) {
  const fatal = [];
  fatal.push(...verifyGuardDeclarations(root));
  const wrapperStatus = fatal.length === 0 ? verifyWrappers(root, fatal) : new Map();

  const listed = listSourceFiles(root);
  if (listed.error) {
    fatal.push({ code: "unreadable", file: "src", line: 1, detail: listed.error });
  }

  const violations = [];
  const inline = [];
  let actionCount = 0;
  let serverFiles = 0;

  for (const full of listed.files) {
    let text;
    try {
      text = readFileSync(full, "utf8");
    } catch (error) {
      fatal.push({
        code: "unreadable",
        file: toPosix(relative(root, full)),
        line: 1,
        detail: error.message,
      });
      continue;
    }
    if (!text.includes("use server")) continue;
    const file = toPosix(relative(root, full));
    const result = analyzeSource(file, text, { wrapperStatus });
    if (result.serverFile) serverFiles += 1;
    actionCount += result.actions.length;
    inline.push(...result.inline);
    violations.push(...result.violations);
    fatal.push(...result.fatal);
  }

  violations.sort((a, b) => compareKey(a).localeCompare(compareKey(b)));

  let baselineEntries = [];
  if (options.writeBaseline) {
    if (fatal.length > 0 || serverFiles === 0 || actionCount === 0) {
      fatal.push({
        code: "baseline-not-written",
        file: BASELINE_RELATIVE,
        line: 1,
        detail: "refusing to write a baseline from a scan that did not evaluate",
      });
    } else {
      baselineEntries = violations.map((violation) => ({
        file: violation.file,
        function: violation.function,
      }));
      const body = {
        description:
          "Known server-action guard violations for The-AIE/Conference-OS#355. The check fails when a violation is missing from this list and when an entry is no longer a violation. Shrink the list by fixing the action. Do not add an entry to silence a new violation.",
        entries: baselineEntries,
      };
      writeFileSync(join(root, BASELINE_RELATIVE), `${JSON.stringify(body, null, 2)}\n`);
    }
  } else {
    const baselinePath = join(root, BASELINE_RELATIVE);
    if (!existsSync(baselinePath)) {
      fatal.push({
        code: "unreadable",
        file: BASELINE_RELATIVE,
        line: 1,
        detail: "baseline file is missing",
      });
    } else {
      let text;
      try {
        text = readFileSync(baselinePath, "utf8");
      } catch (error) {
        fatal.push({
          code: "unreadable",
          file: BASELINE_RELATIVE,
          line: 1,
          detail: error.message,
        });
        text = null;
      }
      if (text !== null) {
        const parsed = parseBaseline(text);
        if (!parsed.ok) {
          fatal.push({
            code: "unreadable",
            file: BASELINE_RELATIVE,
            line: 1,
            detail: parsed.error,
          });
        } else {
          baselineEntries = parsed.entries;
        }
      }
    }
  }

  const reconciled =
    fatal.length > 0
      ? { unexpected: [], stale: [], ok: false }
      : reconcileBaseline(violations, baselineEntries);

  const state = {
    fatal,
    unexpected: reconciled.unexpected,
    stale: reconciled.stale,
    serverFiles,
    actionCount,
    inline,
    baselineCount: baselineEntries.length,
    areas: areaCounts(baselineEntries),
    violations,
  };
  state.exitCode = decideExit(state);
  state.report = formatReport(state);
  return state;
}

function main() {
  const args = process.argv.slice(2);
  let writeBaseline = false;
  for (const arg of args) {
    if (arg === "--write-baseline") {
      writeBaseline = true;
      continue;
    }
    console.error(`Unknown argument: ${arg}`);
    console.error(
      "Usage: node scripts/check-server-action-guards.mjs [--write-baseline]"
    );
    process.exit(2);
  }
  const result = checkRepository(DEFAULT_ROOT, { writeBaseline });
  if (result.exitCode === 0) console.log(result.report);
  else console.error(result.report);
  process.exit(result.exitCode);
}

if (isMainModule(import.meta.url)) main();
