#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * CE license-ID seal guard (issue #1120).
 *
 * CeParticipantProfile.licenseIdsJson exists in the Prisma schema with no
 * current write path. When a write path lands, that same PR must satisfy
 * #1120's four obligations (copied verbatim so the rule survives even if
 * the GitHub issue is deleted):
 *
 * 1. seal `licenseIdsJson` with `FIELD_AAD.CE_LICENSE_IDS_JSON` before persistence;
 * 2. open it only in the minimum authorized server-side read path;
 * 3. keep the field out of logs, client payloads, broad selects, exports, and analytics;
 * 4. verify whether any plaintext rows exist before adding a backfill; if none exist, do not invent a migration/backfill job;
 *
 * This sensor fails any src/ file that writes licenseIdsJson without an
 * AST property-access `FIELD_AAD.CE_LICENSE_IDS_JSON` used as a call
 * argument in the same enclosing function (or, for module top-level
 * writes, the nearest containing block) as the write. Detection is
 * conservative: a read-only false positive is preferred over missing a
 * real write. Pure select/where references, schema/docs files, and
 * src/generated/ (auth-matrix scanner skip in
 * tests/spec/auth-matrix.spec.ts) are not writes. A comment or string
 * containing the AAD name does not suppress.
 *
 * AAD suppression is scoped, not file-wide: walking up from the write
 * node, the search is the enclosing function declaration / expression /
 * arrow / method, and nested function-likes inside that scope are not
 * searched. Module-level writes with no enclosing function use the
 * nearest containing block (often the SourceFile). That is a
 * meaningfully more precise boundary than a file-wide scan, and still
 * not perfect — an AAD call-argument in a dead branch or after the
 * write in the same function still suppresses; two sibling top-level
 * statements share the SourceFile block.
 *
 * Raw-SQL first-argument Identifiers resolve to a same-file const/let
 * initializer; imported / reassigned / parameter / missing bindings
 * flag conservatively. Not resolved (and not chased further): a
 * property-access SQL string (`queries.updateSql`), a helper return
 * (`const sql = buildSql()`), or a second hop (`const sql = inner`).
 * Nested relation writes match a case-insensitive "ceparticipantprofile"
 * substring on the enclosing key plus a create/update/upsert/createMany/
 * updateMany verb; `connectOrCreate` and a relation payload passed by
 * identifier (`ceParticipantProfiles: nested`) are residual.
 *
 * Usage: node scripts/ce-license-seal-guard.mjs
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { isMainModule } from "./lib/is-main.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(HERE, "..");
const DEFAULT_SRC_DIR = join(DEFAULT_REPO_ROOT, "src");

const LICENSE_FIELD = "licenseIdsJson";
const SEAL_AAD_REF = "FIELD_AAD.CE_LICENSE_IDS_JSON";
const FIELD_ENCRYPTION_PATH = "src/lib/field-encryption.ts";

/**
 * Prisma column tokens that count as a raw-SQL write of this field.
 * CeParticipantProfile.licenseIdsJson has no @map, so the Postgres
 * column is `licenseIdsJson`; `license_ids_json` is matched too in
 * case a later mapping or handwritten SQL uses snake_case.
 */
const LICENSE_SQL_TOKENS = Object.freeze([
  "licenseIdsJson",
  "license_ids_json",
]);

/** Prisma mutation methods that persist a row (issue #1120 write path). */
const MUTATION_METHODS = new Set([
  "create",
  "createMany",
  "createManyAndReturn",
  "update",
  "updateMany",
  "updateManyAndReturn",
  "upsert",
]);

/** Prisma tagged-template / call methods that run SQL. */
const RAW_SQL_METHODS = new Set([
  "$executeRaw",
  "$executeRawUnsafe",
  "$queryRaw",
  "$queryRawUnsafe",
]);

/**
 * Nested relation-write verbs on a Prisma `data` payload
 * (`event.update({ data: { ceParticipantProfiles: { update: { data } } } })`).
 * Client methods like createManyAndReturn are not valid nested verbs.
 */
const NESTED_RELATION_VERBS = new Set([
  "create",
  "update",
  "upsert",
  "createMany",
  "updateMany",
]);

/** Argument keys on those calls that carry values to persist. */
const WRITE_ARG_KEYS = new Set(["data", "create", "update"]);

/** Prisma keys that only read / filter; never persist licenseIdsJson. */
const READ_ARG_KEYS = new Set([
  "select",
  "where",
  "include",
  "orderBy",
  "distinct",
  "omit",
]);

const CE_PROFILE_ACCESSOR = /^ceparticipantprofile$/i;
/** Relation-key match: `ceParticipantProfile` / `ceParticipantProfiles`. */
const CE_PROFILE_RELATION_KEY = /ceparticipantprofile/i;

/**
 * #1120 remaining-scope obligations 1–4, verbatim.
 * @type {readonly string[]}
 */
export const CE_LICENSE_SEAL_OBLIGATIONS = Object.freeze([
  "seal `licenseIdsJson` with `FIELD_AAD.CE_LICENSE_IDS_JSON` before persistence",
  "open it only in the minimum authorized server-side read path",
  "keep the field out of logs, client payloads, broad selects, exports, and analytics",
  "verify whether any plaintext rows exist before adding a backfill; if none exist, do not invent a migration/backfill job",
]);

export const FIELD_ENCRYPTION_HINT_PATH = FIELD_ENCRYPTION_PATH;
export const CE_LICENSE_SEAL_AAD_REF = SEAL_AAD_REF;

/**
 * @param {string} filePath
 * @returns {string}
 */
export function toPosixPath(filePath) {
  return String(filePath ?? "").split("\\").join("/");
}

/**
 * Skip only `src/generated/` — same rule as the auth-matrix AuditLog walker
 * (`tests/spec/auth-matrix.spec.ts`): prisma-client JSDoc examples live there.
 * Other `generated/` folders (e.g. `src/lib/reports/generated/`) are scanned.
 *
 * @param {string} filePath
 * @returns {boolean}
 */
export function isGeneratedSrcPath(filePath) {
  const posix = toPosixPath(filePath);
  return /(?:^|\/)src\/generated(?:\/|$)/.test(posix);
}

/**
 * Schema and docs are not executable write paths.
 * @param {string} filePath
 * @returns {boolean}
 */
export function isSchemaOrDocsPath(filePath) {
  const posix = toPosixPath(filePath);
  if (/\.(?:md|mdx|prisma)$/i.test(posix)) return true;
  if (/(?:^|\/)docs\//.test(posix)) return true;
  return false;
}

/**
 * @param {string} filePath
 * @returns {string}
 */
export function formatUnsealedLicenseWriteMessage(filePath) {
  const posix = toPosixPath(filePath);
  const [o1, o2, o3, o4] = CE_LICENSE_SEAL_OBLIGATIONS;
  return (
    `Unsealed CeParticipantProfile.licenseIdsJson write in ${posix} ` +
    `(issue #1120). When a write path lands, that same PR must: ` +
    `(1) ${o1}; ` +
    `(2) ${o2}; ` +
    `(3) ${o3}; ` +
    `(4) ${o4}. ` +
    `See ${FIELD_ENCRYPTION_PATH} (sealJsonField / ${SEAL_AAD_REF}).`
  );
}

function scriptKindForPath(filePath) {
  if (/\.tsx$/i.test(filePath)) return ts.ScriptKind.TSX;
  if (/\.jsx$/i.test(filePath)) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/i.test(filePath)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function staticName(name) {
  if (!name) return null;
  if (ts.isIdentifier(name)) return name.text;
  if (
    ts.isStringLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text;
  }
  if (ts.isComputedPropertyName(name)) {
    const expr = name.expression;
    if (
      ts.isStringLiteral(expr) ||
      ts.isNoSubstitutionTemplateLiteral(expr)
    ) {
      return expr.text;
    }
  }
  return null;
}

/**
 * Property / element-access / call-unwrap chain. Conservative: walking
 * through CallExpression / parentheses / non-null / as-expression lets
 * `getClient().ceParticipantProfile.create` still resolve the accessor.
 *
 * @param {import("typescript").Expression} expression
 * @returns {string[] | null}
 */
function propertyChain(expression) {
  if (ts.isIdentifier(expression)) return [expression.text];
  if (ts.isPropertyAccessExpression(expression)) {
    const prefix = propertyChain(expression.expression);
    return prefix ? [...prefix, expression.name.text] : null;
  }
  if (ts.isElementAccessExpression(expression)) {
    const prefix = propertyChain(expression.expression);
    const arg = expression.argumentExpression;
    let name = null;
    if (
      arg &&
      (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))
    ) {
      name = arg.text;
    }
    if (!prefix || !name) return prefix;
    return [...prefix, name];
  }
  if (
    ts.isCallExpression(expression) ||
    ts.isParenthesizedExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isTypeAssertionExpression(expression)
  ) {
    return propertyChain(expression.expression);
  }
  return null;
}

function isCeProfileAccessor(name) {
  return typeof name === "string" && CE_PROFILE_ACCESSOR.test(name);
}

function isCeProfileRelationKey(name) {
  return typeof name === "string" && CE_PROFILE_RELATION_KEY.test(name);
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

function isAssignmentOperator(kind) {
  return (
    kind === ts.SyntaxKind.EqualsToken ||
    kind === ts.SyntaxKind.PlusEqualsToken ||
    kind === ts.SyntaxKind.MinusEqualsToken ||
    kind === ts.SyntaxKind.AsteriskEqualsToken ||
    kind === ts.SyntaxKind.SlashEqualsToken ||
    kind === ts.SyntaxKind.PercentEqualsToken ||
    kind === ts.SyntaxKind.AmpersandEqualsToken ||
    kind === ts.SyntaxKind.BarEqualsToken ||
    kind === ts.SyntaxKind.CaretEqualsToken ||
    kind === ts.SyntaxKind.LessThanLessThanEqualsToken ||
    kind === ts.SyntaxKind.GreaterThanGreaterThanEqualsToken ||
    kind === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken ||
    kind === ts.SyntaxKind.AsteriskAsteriskEqualsToken ||
    kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
    kind === ts.SyntaxKind.BarBarEqualsToken ||
    kind === ts.SyntaxKind.QuestionQuestionEqualsToken
  );
}

/**
 * Enclosing function, or (for module top-level writes) the nearest
 * containing block / SourceFile. Nested inner functions are a different
 * scope; this walks out to the first function-like, not the innermost
 * statement.
 *
 * @param {import("typescript").Node} node
 * @returns {import("typescript").Node | null}
 */
function enclosingSuppressScope(node) {
  let current = node.parent;
  let nearestBlock = null;
  while (current) {
    if (isFunctionLike(current)) return current;
    if (
      ts.isBlock(current) ||
      ts.isModuleBlock(current) ||
      ts.isSourceFile(current)
    ) {
      if (!nearestBlock) nearestBlock = current;
    }
    current = current.parent;
  }
  return nearestBlock;
}

/**
 * True when `FIELD_AAD.CE_LICENSE_IDS_JSON` is used as a call argument
 * inside `scope`, not including nested function-likes.
 *
 * @param {import("typescript").Node | null} scope
 */
function scopeContainsSealAad(scope) {
  if (!scope) return false;
  let found = false;
  function visit(n) {
    if (found) return;
    if (n !== scope && isFunctionLike(n)) return;
    if (isFieldAadLicenseAccess(n) && isInsideCallArgument(n)) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  }
  visit(scope);
  return found;
}

function isImportedBinding(sourceFile, name) {
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause) continue;
    const clause = stmt.importClause;
    if (clause.name && clause.name.text === name) return true;
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings) && bindings.name.text === name) {
      return true;
    }
    if (bindings && ts.isNamedImports(bindings)) {
      for (const spec of bindings.elements) {
        if (spec.name.text === name) return true;
      }
    }
  }
  return false;
}

function blockStatements(node) {
  if (
    ts.isSourceFile(node) ||
    ts.isModuleBlock(node) ||
    ts.isBlock(node) ||
    ts.isCaseClause(node) ||
    ts.isDefaultClause(node)
  ) {
    return node.statements;
  }
  if (isFunctionLike(node) && node.body && ts.isBlock(node.body)) {
    return node.body.statements;
  }
  return null;
}

/**
 * True when `name` is assigned to (not merely declared) inside `scope`,
 * skipping nested function-likes.
 *
 * @param {string} name
 * @param {import("typescript").Node} scope
 */
function isIdentifierReassignedInScope(name, scope) {
  let reassigned = false;
  function visit(n) {
    if (reassigned) return;
    if (n !== scope && isFunctionLike(n)) return;
    if (
      ts.isBinaryExpression(n) &&
      isAssignmentOperator(n.operatorToken.kind) &&
      ts.isIdentifier(n.left) &&
      n.left.text === name
    ) {
      reassigned = true;
      return;
    }
    ts.forEachChild(n, visit);
  }
  visit(scope);
  return reassigned;
}

function enclosingFunctionOrFile(node) {
  let current = node.parent;
  while (current) {
    if (isFunctionLike(current) || ts.isSourceFile(current)) return current;
    current = current.parent;
  }
  return null;
}

/**
 * Resolve a raw-SQL first-argument Identifier to a same-file const/let
 * initializer. Imported, parameter, reassigned, missing, or
 * initializer-less bindings are `unresolved` (flag conservatively).
 *
 * Residual: does not follow a second hop (`const sql = inner`),
 * property access (`queries.updateSql`), or helper return
 * (`const sql = buildSql()`) — those scan as the initializer's own
 * source text, which typically lacks the column token and will not
 * flag unless the binding itself is unresolved.
 *
 * @param {import("typescript").Identifier} ident
 * @param {import("typescript").SourceFile} sourceFile
 * @returns {{ status: "resolved", initializer: import("typescript").Expression } | { status: "unresolved" }}
 */
function resolveRawSqlIdentifier(ident, sourceFile) {
  const name = ident.text;
  if (isImportedBinding(sourceFile, name)) {
    return { status: "unresolved" };
  }

  let current = ident.parent;
  while (current) {
    if (isFunctionLike(current) && current.parameters) {
      for (const param of current.parameters) {
        if (ts.isIdentifier(param.name) && param.name.text === name) {
          return { status: "unresolved" };
        }
      }
    }
    const statements = blockStatements(current);
    if (statements) {
      /** @type {import("typescript").VariableDeclaration[]} */
      const decls = [];
      for (const stmt of statements) {
        if (!ts.isVariableStatement(stmt)) continue;
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.name.text === name) {
            decls.push(decl);
          }
        }
      }
      if (decls.length > 0) {
        const identStart = ident.getStart(sourceFile);
        const before = decls.filter((d) => d.getStart(sourceFile) < identStart);
        const chosen = before.length > 0 ? before[before.length - 1] : null;
        if (!chosen || !chosen.initializer) {
          return { status: "unresolved" };
        }
        const reassignScope = enclosingFunctionOrFile(ident) ?? current;
        if (isIdentifierReassignedInScope(name, reassignScope)) {
          return { status: "unresolved" };
        }
        return { status: "resolved", initializer: chosen.initializer };
      }
    }
    current = current.parent;
  }
  return { status: "unresolved" };
}

/**
 * Nested Prisma relation write of licenseIdsJson under a
 * ceParticipantProfile(s) key, regardless of the mutation accessor
 * (`event.update` vs `ceParticipantProfile.update`).
 *
 * Residual: `connectOrCreate` is not a nested verb here; a relation
 * payload passed by identifier (`ceParticipantProfiles: nested`) is
 * not expanded.
 *
 * @param {import("typescript").Node} root
 */
function hasNestedCeProfileLicenseWrite(root) {
  let found = false;
  function visit(n) {
    if (found) return;
    if (
      ts.isPropertyAssignment(n) ||
      ts.isShorthandPropertyAssignment(n)
    ) {
      if (staticName(n.name) === LICENSE_FIELD) {
        const ancestors = ancestorPropertyNames(n);
        const underRelation = ancestors.some((name) =>
          isCeProfileRelationKey(name)
        );
        const underVerb = ancestors.some((name) =>
          NESTED_RELATION_VERBS.has(name)
        );
        if (underRelation && underVerb) {
          let nearest = null;
          for (const name of ancestors) {
            if (WRITE_ARG_KEYS.has(name) || READ_ARG_KEYS.has(name)) {
              nearest = WRITE_ARG_KEYS.has(name) ? "write" : "read";
              break;
            }
          }
          if (nearest !== "read") {
            found = true;
            return;
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  }
  visit(root);
  return found;
}

function ancestorPropertyNames(node) {
  const names = [];
  let current = node.parent;
  while (current) {
    if (
      ts.isPropertyAssignment(current) ||
      ts.isShorthandPropertyAssignment(current)
    ) {
      const name = staticName(current.name);
      if (name) names.push(name);
    }
    current = current.parent;
  }
  return names;
}

function nodeContainsLicenseFieldKey(node) {
  let found = false;
  function visit(n) {
    if (found) return;
    if (
      ts.isPropertyAssignment(n) ||
      ts.isShorthandPropertyAssignment(n)
    ) {
      if (staticName(n.name) === LICENSE_FIELD) {
        found = true;
        return;
      }
    }
    ts.forEachChild(n, visit);
  }
  visit(node);
  return found;
}

function classifyLicenseFieldUse(node) {
  const ancestors = ancestorPropertyNames(node);
  const inWriteClause = ancestors.some((name) => WRITE_ARG_KEYS.has(name));
  const inReadClause = ancestors.some((name) => READ_ARG_KEYS.has(name));
  if (inWriteClause) return "write";
  if (inReadClause) return "read";
  // Object-key / assignment outside select/where — treat as a payload
  // builder (spread into a mutation later). Prefer false positive.
  return "write";
}

function isFieldAadLicenseAccess(node) {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "FIELD_AAD" &&
    node.name.text === "CE_LICENSE_IDS_JSON"
  );
}

/**
 * True when `node` sits in some CallExpression's arguments subtree
 * (any call — not just sealJsonField).
 * @param {import("typescript").Node} node
 */
function isInsideCallArgument(node) {
  let current = node;
  while (current.parent) {
    const parent = current.parent;
    if (ts.isCallExpression(parent)) {
      for (const arg of parent.arguments) {
        if (arg === current) return true;
      }
    }
    current = parent;
  }
  return false;
}

function rawSqlMethodName(expression) {
  const chain = propertyChain(expression);
  if (!chain || chain.length === 0) return null;
  const method = chain[chain.length - 1];
  return RAW_SQL_METHODS.has(method) ? method : null;
}

function sourceMentionsLicenseSqlColumn(node, sourceFile) {
  const text = node.getText(sourceFile);
  return LICENSE_SQL_TOKENS.some((token) => text.includes(token));
}

/**
 * Inspect one file's source. Pure: no I/O.
 *
 * A write is:
 *   - `licenseIdsJson` inside `data` / `create` / `update` of a Prisma
 *     write-verb call on ceParticipantProfile (create / createMany /
 *     createManyAndReturn / update / updateMany / updateManyAndReturn /
 *     upsert; any accessor casing), OR
 *   - a nested relation write of `licenseIdsJson` under a
 *     ceParticipantProfile(s) key inside ANY Prisma mutation's `data`
 *     (e.g. `event.update({ data: { ceParticipantProfiles: { update:
 *     { data: { licenseIdsJson } } } } })`), OR
 *   - an object-key `licenseIdsJson` anywhere outside a pure
 *     select/where/include context in a file that also contains a
 *     ceParticipantProfile mutation (detached payload /
 *     spread/assignment form — false-positive-preferred), OR
 *   - a `$executeRaw` / `$executeRawUnsafe` / `$queryRaw` /
 *     `$queryRawUnsafe` template or string containing `licenseIdsJson`
 *     or `license_ids_json`. When the first argument is an Identifier,
 *     the same-file const/let initializer is resolved and scanned;
 *     imported, reassigned, parameter, or otherwise unresolvable
 *     bindings are flagged conservatively.
 *
 * Suppression requires an AST `FIELD_AAD.CE_LICENSE_IDS_JSON`
 * property-access used as a call argument in the write's enclosing
 * function (or nearest containing block for top-level writes) — not
 * file-wide. Comments and string literals do not suppress. Pure
 * select/where uses are not writes. Prefer flagging an ambiguous
 * payload over missing a real write.
 *
 * @param {string} filePath
 * @param {string} source
 * @returns {{
 *   path: string,
 *   skipped: boolean,
 *   skippedReason: "generated" | "schema-docs" | null,
 *   hasSealAad: boolean,
 *   isWrite: boolean,
 *   flagged: boolean,
 *   message: string | null,
 * }}
 */
export function analyzeCeLicenseSealFile(filePath, source) {
  const posix = toPosixPath(filePath);
  if (isGeneratedSrcPath(posix)) {
    return {
      path: posix,
      skipped: true,
      skippedReason: "generated",
      hasSealAad: false,
      isWrite: false,
      flagged: false,
      message: null,
    };
  }
  if (isSchemaOrDocsPath(posix)) {
    return {
      path: posix,
      skipped: true,
      skippedReason: "schema-docs",
      hasSealAad: false,
      isWrite: false,
      flagged: false,
      message: null,
    };
  }

  const text = String(source ?? "");

  const sourceFile = ts.createSourceFile(
    posix,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForPath(posix)
  );

  let hasCeProfileMutationCall = false;
  let hasCeProfileToken = false;
  let hasMutationMethodCall = false;
  let hasPreciseMutationDataWrite = false;
  let hasLicenseWriteShape = false;
  let hasRawSqlLicenseWrite = false;
  let hasNestedCeProfileRelationWrite = false;
  /** @type {import("typescript").Node[]} */
  const writeSites = [];
  /** @type {import("typescript").Node[]} */
  const licenseWriteNodes = [];

  function visit(node) {
    if (ts.isIdentifier(node) && isCeProfileAccessor(node.text)) {
      hasCeProfileToken = true;
    }
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      isCeProfileAccessor(node.text)
    ) {
      hasCeProfileToken = true;
    }

    if (
      ts.isPropertyAssignment(node) ||
      ts.isShorthandPropertyAssignment(node)
    ) {
      if (staticName(node.name) === LICENSE_FIELD) {
        if (classifyLicenseFieldUse(node) === "write") {
          hasLicenseWriteShape = true;
          licenseWriteNodes.push(node);
        }
      }
    }

    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const left = node.left;
      if (
        ts.isPropertyAccessExpression(left) &&
        left.name.text === LICENSE_FIELD
      ) {
        hasLicenseWriteShape = true;
        licenseWriteNodes.push(node);
      }
      if (
        ts.isElementAccessExpression(left) &&
        left.argumentExpression &&
        (ts.isStringLiteral(left.argumentExpression) ||
          ts.isNoSubstitutionTemplateLiteral(left.argumentExpression)) &&
        left.argumentExpression.text === LICENSE_FIELD
      ) {
        hasLicenseWriteShape = true;
        licenseWriteNodes.push(node);
      }
    }

    if (ts.isTaggedTemplateExpression(node) && rawSqlMethodName(node.tag)) {
      if (sourceMentionsLicenseSqlColumn(node.template, sourceFile)) {
        hasRawSqlLicenseWrite = true;
        writeSites.push(node);
      }
    }

    if (ts.isCallExpression(node)) {
      if (rawSqlMethodName(node.expression)) {
        const args = node.arguments;
        if (args.length > 0 && ts.isIdentifier(args[0])) {
          const binding = resolveRawSqlIdentifier(args[0], sourceFile);
          if (binding.status === "unresolved") {
            hasRawSqlLicenseWrite = true;
            writeSites.push(node);
          } else if (
            sourceMentionsLicenseSqlColumn(binding.initializer, sourceFile)
          ) {
            hasRawSqlLicenseWrite = true;
            writeSites.push(node);
          }
        }
        for (const arg of args) {
          if (sourceMentionsLicenseSqlColumn(arg, sourceFile)) {
            hasRawSqlLicenseWrite = true;
            writeSites.push(node);
          }
        }
      }
      const chain = propertyChain(node.expression);
      if (chain && chain.length > 0) {
        const method = chain[chain.length - 1];
        if (MUTATION_METHODS.has(method)) {
          hasMutationMethodCall = true;
          const accessor = chain.length >= 2 ? chain[chain.length - 2] : null;
          const isCeMutation =
            isCeProfileAccessor(accessor) ||
            chain.some((segment) => isCeProfileAccessor(segment));
          const arg0 = node.arguments[0];
          if (arg0 && hasNestedCeProfileLicenseWrite(arg0)) {
            hasNestedCeProfileRelationWrite = true;
            writeSites.push(node);
          }
          if (isCeMutation) {
            hasCeProfileMutationCall = true;
            if (arg0 && nodeContainsLicenseFieldKey(arg0)) {
              // Conservative: any licenseIdsJson key in the mutation
              // argument (data / create / update, or a nested payload)
              // is a write. select/where inside the same arg still
              // flags — prefer false positive over a missed persist.
              hasPreciseMutationDataWrite = true;
              writeSites.push(node);
            }
            if (arg0 && ts.isObjectLiteralExpression(arg0)) {
              for (const prop of arg0.properties) {
                if (
                  !ts.isPropertyAssignment(prop) &&
                  !ts.isShorthandPropertyAssignment(prop)
                ) {
                  continue;
                }
                const key = staticName(prop.name);
                if (key && WRITE_ARG_KEYS.has(key)) {
                  const init = ts.isPropertyAssignment(prop)
                    ? prop.initializer
                    : prop;
                  if (nodeContainsLicenseFieldKey(init)) {
                    hasPreciseMutationDataWrite = true;
                    writeSites.push(node);
                  }
                }
              }
            }
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  // File-level fallback: a licenseIdsJson object-key outside a pure
  // select/where/include context plus any ceParticipantProfile mutation
  // in the same file. Catches
  // `const data = { licenseIdsJson: x }; prisma.ceParticipantProfile.update({ data })`
  // and `prisma[model].create(...)` when `model` is the accessor token.
  // Detached `{ licenseIdsJson }` that is not decidably a read context
  // is treated as a write payload (false-positive-preferred).
  const hasFileLevelMutationWrite =
    hasLicenseWriteShape &&
    (hasCeProfileMutationCall ||
      (hasCeProfileToken && hasMutationMethodCall));

  if (hasFileLevelMutationWrite) {
    for (const n of licenseWriteNodes) writeSites.push(n);
  }

  const isWrite =
    hasPreciseMutationDataWrite ||
    hasFileLevelMutationWrite ||
    hasRawSqlLicenseWrite ||
    hasNestedCeProfileRelationWrite;

  const sites = writeSites.length > 0 ? writeSites : licenseWriteNodes;
  const hasSealAad =
    isWrite &&
    sites.length > 0 &&
    sites.every((site) => scopeContainsSealAad(enclosingSuppressScope(site)));

  const flagged = isWrite && !hasSealAad;
  return {
    path: posix,
    skipped: false,
    skippedReason: null,
    hasSealAad,
    isWrite,
    flagged,
    message: flagged ? formatUnsealedLicenseWriteMessage(posix) : null,
  };
}

/**
 * @param {Record<string, string> | Array<{ path: string, source: string }>} files
 * @returns {Array<[string, string]>}
 */
function normalizeFiles(files) {
  if (Array.isArray(files)) {
    return files.map((entry) => [entry.path, entry.source]);
  }
  return Object.entries(files ?? {});
}

/**
 * Pure analyzer over in-memory path → source (or `{ path, source }[]`).
 *
 * @param {Record<string, string> | Array<{ path: string, source: string }>} files
 * @returns {{
 *   passed: boolean,
 *   findings: Array<{ path: string, message: string }>,
 *   analyses: ReturnType<typeof analyzeCeLicenseSealFile>[],
 * }}
 */
export function analyzeCeLicenseSeal(files) {
  const analyses = [];
  for (const [filePath, source] of normalizeFiles(files).sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    analyses.push(analyzeCeLicenseSealFile(filePath, source));
  }
  const findings = analyses
    .filter((row) => row.flagged)
    .map((row) => ({ path: row.path, message: row.message }));
  return {
    passed: findings.length === 0,
    findings,
    analyses,
  };
}

/**
 * Recursively list `src/** /*.{ts,tsx}`, skipping `src/generated/`.
 *
 * @param {string} srcDir
 * @returns {string[]}
 */
export function listSrcSourceFiles(srcDir) {
  const root = resolve(srcDir);
  const out = [];

  function walk(dir) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return;
      throw err;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "generated" && resolve(dir) === root) continue;
        walk(full);
        continue;
      }
      const ext = extname(entry.name);
      if (ext === ".ts" || ext === ".tsx") out.push(full);
    }
  }

  walk(root);
  return out.sort();
}

/**
 * Live-tree scan of `src/`. Paths in findings are repo-relative posix.
 *
 * @param {string} [srcDir]
 * @param {{ repoRoot?: string }} [options]
 * @returns {ReturnType<typeof analyzeCeLicenseSeal>}
 */
export function scanSrcDirectory(
  srcDir = DEFAULT_SRC_DIR,
  options = {}
) {
  const root = resolve(srcDir);
  const repoRoot = resolve(options.repoRoot ?? join(root, ".."));
  const files = {};
  for (const absolute of listSrcSourceFiles(root)) {
    const rel = toPosixPath(relative(repoRoot, absolute));
    files[rel] = readFileSync(absolute, "utf8");
  }
  return analyzeCeLicenseSeal(files);
}

/**
 * @param {{ log?: (s: string) => void, error?: (s: string) => void, srcDir?: string }} [io]
 * @returns {number}
 */
export function main(io = {}) {
  const log = io.log ?? console.log;
  const error = io.error ?? console.error;
  const result = scanSrcDirectory(io.srcDir);
  if (result.passed) {
    log(
      "ce-license-seal-guard: PASS (0 unsealed CeParticipantProfile.licenseIdsJson writes)"
    );
    return 0;
  }
  for (const finding of result.findings) {
    error(`::error::${finding.message}`);
  }
  error(
    `ce-license-seal-guard: FAIL (${result.findings.length} unsealed licenseIdsJson write(s); issue #1120)`
  );
  return 1;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main();
}
