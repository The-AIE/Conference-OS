/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Regression guard: a "use server" file may export only async functions.
 *
 * Next 16 validates a "use server" module's exports when it loads
 * (ensureServerEntryExports) and throws
 *   A "use server" file can only export async functions, found object.
 * for any exported value that is not a function. `next build` does not catch
 * an exported constant whose value it cannot see statically (for example
 * `export const EDITABLE_FIELDS = ORGANIZATION_TEXT_FIELDS`), so the build
 * passes and the page fails in production: every Site settings save returned
 * 500 until the export was removed (#2013).
 *
 * The guard is deliberately stricter than Next. Earlier versions mirrored which
 * files Next's bundlers treat as "use server" modules (webpack's SWC loader
 * strips TypeScript before it looks for the directive; Turbopack does not), and
 * each mirror left a gap where Next saw the directive and the guard did not. A
 * false red costs a rewrite; a false green costs a production outage. So:
 *
 *   1. Detection is a superset. A file is checked when ANY top-level expression
 *      statement is the string 'use server' (either quote style; parentheses and
 *      type assertions around it are ignored). Function-level directives inside
 *      an action are not top-level and do not count.
 *   2. Position. A top-level 'use server' must be in the leading directive
 *      prologue: only other string directives such as 'use strict' may come
 *      before it. Anything else first — an import, `import type`, `type`,
 *      `interface`, `const enum`, even an empty statement `;` — is reported.
 *      Turbopack (plain `next build`, which this repo uses) already refuses to
 *      compile such a file; webpack may still compile it as a "use server"
 *      module.
 *   3. Exports are an allowlist. Every export must be one of the allowed forms
 *      below; anything else, including a form this file does not recognise, is
 *      reported.
 *   4. A top-level async function binding must not be written or redeclared
 *      anywhere in the file (`save = …`, `save++`, `[save] = …`,
 *      `for (save of …)`, `var save = …`, a second `function save`, or a class,
 *      import or parameter named `save`): exports are live bindings, and Next
 *      reads the value after the module has run. In a CommonJS (.cjs) compile a
 *      redeclaring `var` silently replaces the function (review round 5).
 *      Shadowing is not resolved, so a nested local or parameter with the same
 *      name is also reported.
 *   5. No CommonJS or bundler escape hatches. Any reference to `module`,
 *      `exports`, `require`, `eval`, an identifier starting `__webpack_` or
 *      `__non_webpack_`, or `arguments` or `this` outside a non-arrow function
 *      (`this` is module.exports in CommonJS) is reported. A class is not a
 *      boundary, since its `extends` clause runs in the enclosing scope (review
 *      round 6), and computed member names and decorators count as outside the
 *      function they are attached to. Webpack still honours `module.exports = { save: [] }` in a
 *      file that also has ESM exports: Next registers `save` as an action from
 *      the ESM export while the module ships an array (review round 4).
 *      Property names such as `config.module` do not count; a local variable
 *      named `require` does.
 *
 *   allowed   export async function f() {}
 *             export default async function () {}
 *             export const f = async () => {}   (or an async function expression; f a plain identifier)
 *             export { f, f as g } / export default f   (f a top-level async function or const as above)
 *             export { type T, f }             (type-marked elements are erased)
 *             export type / export interface / export declare
 *             export type { T } from '…'       (type-only re-export, erased)
 *             export { type T, type U as V } from '…'  (every element type-marked, erased)
 *   rejected  export const { a } = … / export const [a] = …   (destructured binding)
 *             export let / export var          (reassignable, whatever the initializer)
 *             export const with any other initializer
 *             export function f() {}           (not async)
 *             export class / enum / const enum / namespace / import A = …
 *             export default <anything not an async function>
 *             export { x }                     (x is not a top-level async function)
 *             export { x } from '…'            (cannot be verified here)
 *             export { type T, x } from '…'    (mixed clause: x cannot be verified here)
 *             export * from '…' / export * as ns from '…'
 *             export =
 *             any other export
 *             module / exports / require / eval / __webpack_* / top-level arguments or this, anywhere
 *             assigning to or redeclaring an async function binding, anywhere
 *
 * Only an async function is accepted, not merely a function: Next's SWC
 * transform and its TypeScript plugin both reject a non-async function export
 * in a "use server" file.
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = path.resolve(__dirname, '../../src');
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts']);
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'generated']);

function listSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) files.push(...listSourceFiles(full));
    } else if (SOURCE_EXTENSIONS.has(path.extname(entry.name)) && !entry.name.endsWith('.d.ts')) {
      files.push(full);
    }
  }
  return files;
}

function scriptKindFor(fileName: string): ts.ScriptKind {
  const ext = path.extname(fileName);
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  if (ext === '.jsx') return ts.ScriptKind.JSX;
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function parse(fileName: string, text: string): ts.SourceFile {
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKindFor(fileName));
}

/** Strips parentheses, `as`, `satisfies`, `<T>x` and `x!` from around an expression. */
function unwrapExpression(node: ts.Expression): ts.Expression {
  let expression = node;
  while (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isTypeAssertionExpression(expression) ||
    ts.isNonNullExpression(expression)
  ) {
    expression = expression.expression;
  }
  return expression;
}

/** A top-level statement that is the string 'use server', however it is wrapped. */
function isUseServerStatement(statement: ts.Statement): boolean {
  if (!ts.isExpressionStatement(statement)) return false;
  const expression = unwrapExpression(statement.expression);
  return ts.isStringLiteral(expression) && expression.text === 'use server';
}

/** A bare string expression statement: the only kind allowed in a directive prologue. */
function isPrologueDirective(statement: ts.Statement): boolean {
  return ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression);
}

/**
 * True when any top-level statement of the file is 'use server'. This is a
 * superset of the files Next compiles as "use server" modules.
 */
export function hasTopLevelUseServer(fileName: string, text: string): boolean {
  return parse(fileName, text).statements.some(isUseServerStatement);
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node)
    ? (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === kind)
    : false;
}

function isAsyncFunctionExpression(node: ts.Expression | undefined): boolean {
  if (!node) return false;
  const expression = unwrapExpression(node);
  return (
    (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) &&
    hasModifier(expression, ts.SyntaxKind.AsyncKeyword)
  );
}

/** `const`, as opposed to `let`, `var`, `using` or `await using`. */
function isConstDeclarationList(list: ts.VariableDeclarationList): boolean {
  return (list.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
}

function lineOf(sourceFile: ts.SourceFile, node: ts.Node): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

/**
 * The name nodes that bind a top-level async function: async function
 * declarations with a body and identifier-bound `const` declarations
 * initialised with an async arrow or function expression. Used to resolve
 * `export { name }` and `export default name`.
 */
function collectAsyncFunctionBindings(sourceFile: ts.SourceFile): ts.Identifier[] {
  const bindings: ts.Identifier[] = [];
  for (const statement of sourceFile.statements) {
    if (
      ts.isFunctionDeclaration(statement) &&
      statement.name &&
      statement.body &&
      hasModifier(statement, ts.SyntaxKind.AsyncKeyword)
    ) {
      bindings.push(statement.name);
    } else if (ts.isVariableStatement(statement) && isConstDeclarationList(statement.declarationList)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && isAsyncFunctionExpression(declaration.initializer)) {
          bindings.push(declaration.name);
        }
      }
    }
  }
  return bindings;
}

/** Every identifier a binding name introduces, through destructuring patterns. */
function bindingIdentifiers(name: ts.BindingName): ts.Identifier[] {
  if (ts.isIdentifier(name)) return [name];
  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : bindingIdentifiers(element.name),
  );
}

/**
 * Every runtime declaration name anywhere in the file: variables (including
 * `for (var …)` and catch bindings), parameters, function declarations with a
 * body, classes, enums, namespaces and imports. Overload signatures, named
 * function and class expressions (their names bind only inside the
 * expression), and type-only declarations are skipped. Scopes are not resolved.
 */
function collectDeclaredIdentifiers(sourceFile: ts.SourceFile): ts.Identifier[] {
  const declared: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) || ts.isParameter(node)) {
      declared.push(...bindingIdentifiers(node.name));
    } else if (ts.isFunctionDeclaration(node)) {
      if (node.name && node.body) declared.push(node.name);
    } else if (
      ts.isClassDeclaration(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isImportEqualsDeclaration(node) ||
      ts.isImportClause(node) ||
      ts.isNamespaceImport(node) ||
      ts.isImportSpecifier(node) ||
      ts.isModuleDeclaration(node)
    ) {
      if (node.name && ts.isIdentifier(node.name)) declared.push(node.name);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return declared;
}

function isAssignmentOperator(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

/**
 * Every identifier written anywhere in the file, with its first write:
 * assignment targets (destructuring included), `++`/`--` operands, and
 * expression heads of `for…in` / `for…of`. Scopes are not resolved.
 */
function collectWrittenIdentifiers(sourceFile: ts.SourceFile): Map<string, ts.Node> {
  const written = new Map<string, ts.Node>();
  const addTargets = (target: ts.Node): void => {
    if (ts.isIdentifier(target)) {
      if (!written.has(target.text)) written.set(target.text, target);
    } else if (
      ts.isParenthesizedExpression(target) ||
      ts.isAsExpression(target) ||
      ts.isSatisfiesExpression(target) ||
      ts.isTypeAssertionExpression(target) ||
      ts.isNonNullExpression(target) ||
      ts.isSpreadElement(target)
    ) {
      addTargets(target.expression);
    } else if (ts.isArrayLiteralExpression(target)) {
      target.elements.forEach(addTargets);
    } else if (ts.isObjectLiteralExpression(target)) {
      for (const property of target.properties) {
        if (ts.isShorthandPropertyAssignment(property)) addTargets(property.name);
        else if (ts.isPropertyAssignment(property)) addTargets(property.initializer);
        else if (ts.isSpreadAssignment(property)) addTargets(property.expression);
      }
    } else if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      addTargets(target.left); // destructuring default: `[save = other] = list`
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) {
      addTargets(node.left);
    } else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      addTargets(node.operand);
    } else if (
      (ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
      !ts.isVariableDeclarationList(node.initializer)
    ) {
      addTargets(node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return written;
}

/** Names that reach the module system or bundler runtime without ESM export syntax. */
function isModuleSystemName(name: string): boolean {
  return (
    name === 'module' ||
    name === 'exports' ||
    name === 'require' ||
    name === 'eval' ||
    name.startsWith('__webpack_') ||
    name.startsWith('__non_webpack_')
  );
}

/** True when `identifier` is a property or member name (`x.module`, `{ module: 1 }`), never a binding. */
function isPropertyName(identifier: ts.Identifier): boolean {
  const parent = identifier.parent;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === identifier;
  if (ts.isQualifiedName(parent)) return parent.right === identifier;
  if (ts.isBindingElement(parent)) return parent.propertyName === identifier;
  return (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isEnumMember(parent) ||
      ts.isJsxAttribute(parent)) &&
    parent.name === identifier
  );
}

/**
 * First occurrence of each module-system name anywhere in the file, plus
 * `arguments` and `this` outside a non-arrow function (a function-wrapped
 * module would see the bundler's module, exports and require as arguments,
 * and `this` at the top of a CommonJS module is module.exports). A class is
 * not a boundary: its `extends` clause runs in the enclosing scope. Computed
 * member names and decorators run outside the function they are attached to,
 * so they reset to "outside". Scopes are not resolved, so declarations and
 * shadowing locals count too.
 */
function collectModuleSystemReferences(sourceFile: ts.SourceFile): Map<string, ts.Node> {
  const found = new Map<string, ts.Node>();
  const visit = (node: ts.Node, insideFunction: boolean): void => {
    if (ts.isIdentifier(node) && !found.has(node.text) && !isPropertyName(node)) {
      if (isModuleSystemName(node.text) || (node.text === 'arguments' && !insideFunction)) {
        found.set(node.text, node);
      }
    } else if (node.kind === ts.SyntaxKind.ThisKeyword && !insideFunction && !found.has('this')) {
      found.set('this', node);
    }
    const childrenInsideFunction =
      !ts.isDecorator(node) &&
      !ts.isComputedPropertyName(node) &&
      (insideFunction || (ts.isFunctionLike(node) && !ts.isArrowFunction(node)));
    ts.forEachChild(node, (child) => visit(child, childrenInsideFunction));
  };
  visit(sourceFile, false);
  return found;
}

/** Returns one human-readable violation per problem in a file with a top-level 'use server'. */
export function findInvalidUseServerExports(fileName: string, text: string): string[] {
  const sourceFile = parse(fileName, text);
  if (!sourceFile.statements.some(isUseServerStatement)) return [];

  const violations: string[] = [];
  const report = (node: ts.Node, detail: string) =>
    violations.push(`${fileName}:${lineOf(sourceFile, node)} ${detail}`);

  // Rule 2: every top-level 'use server' must be inside the leading prologue.
  let inPrologue = true;
  for (const statement of sourceFile.statements) {
    inPrologue &&= isPrologueDirective(statement);
    if (!inPrologue && isUseServerStatement(statement)) {
      report(statement, "has 'use server' after other statements; it must be the first statement");
    }
  }

  // Rule 3: exports are an allowlist.
  const asyncBindings = collectAsyncFunctionBindings(sourceFile);
  const localAsyncFunctions = new Set(asyncBindings.map((binding) => binding.text));
  for (const statement of sourceFile.statements) {
    if (ts.isExportAssignment(statement)) {
      if (statement.isExportEquals) {
        report(statement, 'uses "export =", which is not an async function');
      } else if (
        !isAsyncFunctionExpression(statement.expression) &&
        !(ts.isIdentifier(statement.expression) && localAsyncFunctions.has(statement.expression.text))
      ) {
        report(statement, 'has a default export that is not an async function');
      }
      continue;
    }

    if (ts.isExportDeclaration(statement)) {
      // `export type { … }` and `export type { … } from '…'` emit nothing at runtime.
      if (statement.isTypeOnly) continue;
      // Neither does a clause whose every element is `type`-marked, with or
      // without `from`: `export { type A, type B as C } from '…'`. TypeScript
      // leaves `statement.isTypeOnly` false here; only the elements carry it.
      const clause = statement.exportClause;
      if (
        clause &&
        ts.isNamedExports(clause) &&
        clause.elements.length > 0 &&
        clause.elements.every((element) => element.isTypeOnly)
      ) {
        continue;
      }
      if (statement.moduleSpecifier) {
        report(statement, 're-exports from another module; export local async functions instead');
        continue;
      }
      if (!clause || !ts.isNamedExports(clause)) {
        report(statement, 'has an export declaration that is not a list of local async functions');
        continue;
      }
      for (const element of clause.elements) {
        if (element.isTypeOnly) continue;
        const localName = element.propertyName ?? element.name;
        if (!ts.isIdentifier(localName) || !localAsyncFunctions.has(localName.text)) {
          report(element, `exports "${element.name.getText(sourceFile)}", which is not a local async function`);
        }
      }
      continue;
    }

    if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) continue;
    if (hasModifier(statement, ts.SyntaxKind.DeclareKeyword)) continue; // emits no runtime value

    if (ts.isFunctionDeclaration(statement)) {
      if (!statement.body) continue; // overload signature
      if (!hasModifier(statement, ts.SyntaxKind.AsyncKeyword)) {
        report(statement, `exports non-async function "${statement.name?.text ?? 'default'}"`);
      }
      continue;
    }

    if (ts.isVariableStatement(statement)) {
      const isConst = isConstDeclarationList(statement.declarationList);
      for (const declaration of statement.declarationList.declarations) {
        const binding = declaration.name.getText(sourceFile);
        if (!ts.isIdentifier(declaration.name)) {
          report(declaration, `exports destructured binding "${binding}"; export each action as its own const`);
        } else if (!isConst) {
          report(declaration, `exports "${binding}" with let/var/using; export actions as const`);
        } else if (!isAsyncFunctionExpression(declaration.initializer)) {
          report(declaration, `exports "${binding}", which is not an async function`);
        }
      }
      continue;
    }

    if (ts.isClassDeclaration(statement)) {
      report(statement, `exports class "${statement.name?.text ?? 'default'}"`);
    } else if (ts.isEnumDeclaration(statement)) {
      report(statement, `exports enum "${statement.name.text}"`);
    } else if (ts.isModuleDeclaration(statement)) {
      report(statement, `exports namespace "${statement.name.getText(sourceFile)}"`);
    } else if (ts.isImportEqualsDeclaration(statement)) {
      if (!statement.isTypeOnly) {
        report(statement, `exports import alias "${statement.name.text}", which is not an async function`);
      }
    } else {
      report(statement, `has an export (${ts.SyntaxKind[statement.kind]}) that is not an async function`);
    }
  }

  // Rule 4: an async function binding must stay an async function.
  for (const [name, node] of collectWrittenIdentifiers(sourceFile)) {
    if (localAsyncFunctions.has(name)) {
      report(node, `assigns to "${name}", which is bound to an async function; exports are live bindings`);
    }
  }
  const asyncBindingNodes = new Set<ts.Node>(asyncBindings);
  for (const identifier of collectDeclaredIdentifiers(sourceFile)) {
    if (localAsyncFunctions.has(identifier.text) && !asyncBindingNodes.has(identifier)) {
      report(identifier, `redeclares "${identifier.text}", which is bound to an async function; exports are live bindings`);
    }
  }

  // Rule 5: no CommonJS or bundler escape hatches.
  for (const [name, node] of collectModuleSystemReferences(sourceFile)) {
    report(node, `uses "${name}", which can replace exports outside ESM export syntax`);
  }

  return violations;
}

const POSITION_DETAIL = "has 'use server' after other statements; it must be the first statement";

describe('findInvalidUseServerExports (classifier self-test)', () => {
  const check = (body: string, directive = "'use server';") =>
    findInvalidUseServerExports('fixture.ts', `${directive}\n${body}\n`);

  it.each([
    ['async function declaration', 'export async function save() {}'],
    ['async default function', 'export default async function save() {}'],
    ['async arrow const', 'export const save = async (input: string) => input;'],
    ['async function expression const', 'export const save = async function () {};'],
    ['type and interface exports', 'export type T = string;\nexport interface I { a: string }'],
    ['type-only export clause', "import type { X } from './x';\nexport type { X };"],
    ['local async function by name', 'async function save() {}\nexport { save, save as persist };'],
    ['local async const by name and as default', 'const save = async () => {};\nexport { save };\nexport default save;'],
    ['mixed type and local async function clause', 'type T = string;\nasync function save() {}\nexport { type T, save };'],
    ['async function overloads', 'export async function f(a: string): Promise<void>;\nexport async function f(a: unknown) {}'],
    ['declare export', 'export declare const ambient: string;'],
    ['type-marked re-export', "export { type A } from 'x';"],
    ['all type-marked re-export clause', "export { type A, type B as C } from 'x';"],
    ['export type re-export', "export type { A } from 'x';"],
    ['a local variable that only shadows an action name for reads', 'export async function save() {}\nexport async function other() { return save; }'],
    [
      'property and member names that match module-system names',
      'export async function save(input: { module: string; exports: string }) {\n  const config = { require: input.module, eval: input.exports };\n  return config.require + config.eval;\n}',
    ],
    ['arguments inside a non-arrow function', 'export async function save() {\n  return arguments.length;\n}'],
    ['a named async function expression bound to a const of the same name', 'export const save = async function save() {};'],
    [
      'this inside a function or class method',
      'class Store { value = 1; read() { return this.value; } }\nfunction helper(this: { a: number }) { return this.a; }\nexport async function save() { return helper.call({ a: new Store().read() }); }',
    ],
  ])('accepts %s', (_label, body) => {
    expect(check(body)).toEqual([]);
  });

  it.each([
    ['exported constant (the Site settings 500)', 'const FIELDS = ["a"];\nexport const EDITABLE_FIELDS = FIELDS;'],
    ['exported literal', 'export const LIMIT = 5;'],
    ['exported let/var', 'export let a = 1;\nexport var b = 2;'],
    ['exported let with an async arrow', 'export let save = async () => {};'],
    ['exported var with an async function expression', 'export var save = async function () {};'],
    ['object destructuring export', 'export const { save } = { save: async () => {} };'],
    ['array destructuring export', 'export const [save] = [async () => {}];'],
    ['non-async function', 'export function save() {}'],
    ['non-async arrow', 'export const save = () => {};'],
    ['call result', 'export const save = makeAction();'],
    ['class', 'export class Store {}'],
    ['enum', 'export enum Kind { A }'],
    ['const enum', "export const enum Field { Name = 'name' }"],
    ['namespace', 'export namespace N { export const a = 1 }'],
    ['exported import alias', 'namespace N { export const v = 1 }\nexport import V = N.v;'],
    ['non-function default export', 'export default { save: 1 };'],
    ['default export of a non-async local', 'const save = () => {};\nexport default save;'],
    ['named export of a constant', 'const LIMIT = 5;\nexport { LIMIT };'],
    ['named export of a non-async function', 'function save() {}\nexport { save };'],
    ['named export of a let bound to an async arrow', 'let save = async () => {};\nexport { save };'],
    ['named re-export', "export { save } from './other';"],
    ['star re-export', "export * from './other';"],
    ['namespace star re-export', "export * as ns from './other';"],
    ['mixed type and value re-export clause', "export { type A, b } from 'x';"],
    ['value re-export from x', "export { b } from 'x';"],
    ['re-export of a name that is also a local async function', "async function save() {}\nexport { save } from './other';"],
    ['export = of an object', 'export = { save: 1 };'],
    ['export = of a local async function (isolates the export = rule)', 'async function save() {}\nexport = save;'],
    ['reassigned exported action', 'export async function save() {}\nsave = 5 as never;'],
    ['compound-assigned exported action', 'export async function save() {}\nsave ||= (() => {}) as never;'],
    ['exported action destructuring-assigned', 'async function save() {}\n[save] = [1 as never];\nexport { save };'],
    ['exported action written inside another function', 'export async function save() {}\nexport async function reset() { ({ save } = { save: 1 as never }); }'],
    ['exported action as a for-of head', 'export async function save() {}\nfor (save of [] as never[]) {}'],
    ['exported action incremented', 'export async function save() {}\n(save as never as number)++;'],
    ['module.exports replacement', "export async function save() {}\nmodule.exports = { save: ['name'] };"],
    ['exports property write', 'export async function save() {}\nexports.save = [1];'],
    ['module exports by element access', "export async function save() {}\nmodule['exports'] = {};"],
    ['Object.assign onto module.exports', 'export async function save() {}\nObject.assign(module.exports, { save: 1 });'],
    ['require cache write', "export async function save() {}\nrequire.cache[require.resolve('./self')].exports = {};"],
    ['webpack exports object', 'export async function save() {}\n__webpack_exports__.save = 1;'],
    ['webpack module cache', 'export async function save() {}\n__webpack_require__.c = {};'],
    ['direct eval', "export async function save() {}\neval('module.exports = {}');"],
    ['top-level arguments', 'export async function save() {}\narguments[0].exports = {};'],
    ['arguments inside a top-level arrow', 'export async function save() {}\nconst patch = () => arguments[0];'],
    ['top-level this', 'export async function save() {}\nthis.save = [1];'],
    ['this inside a top-level arrow', 'export async function save() {}\nconst patch = () => { this.save = [1]; };'],
    ['var redeclaring an exported action', "export async function save() {}\nvar save = ['name'];"],
    ['var redeclaration inside a top-level block', 'export async function save() {}\nif (Date.now()) { var save = 1 as never; }'],
    ['for-var redeclaration', 'export async function save() {}\nfor (var save of [] as never[]) {}'],
    ['destructured var redeclaration', 'export async function save() {}\nvar { save } = { save: 1 };'],
    ['non-async function redeclaring an action', 'export async function save() {}\nfunction save() {}'],
    ['block function redeclaring a named-export action', 'async function save() {}\n{ function save() {} }\nexport { save };'],
    ['class redeclaring an action', 'export async function save() {}\nclass save {}'],
    ['import redeclaring an action', "import save from './other';\nexport async function save() {}"],
    ['parameter shadowing an action name', 'export async function save() {}\nexport async function other(save: string) { return save; }'],
    ['arguments in a class extends clause', 'export async function save() {}\nclass Patch extends (arguments[0].exports = {}, Object) {}'],
    ['this in a class extends clause', 'export async function save() {}\nclass Patch extends (this.save = [1], Object) {}'],
    ['arguments in a computed class member name', 'export async function save() {}\nclass Patch { [arguments[0].exports = {}]() {} }'],
    ['arguments in a computed object accessor name', 'export async function save() {}\nconst patch = { get [arguments[0].exports = {}]() { return 1; } };'],
    ['arguments in a method decorator', 'export async function save() {}\nclass Patch { @Reflect.apply(arguments[0]) run() {} }'],
    ['arguments in a parameter decorator', 'export async function save() {}\nclass Patch { run(@Reflect.apply(arguments[0]) input: string) { return input; } }'],
    ['a __non_webpack_ identifier', 'export async function save() {}\n__non_webpack_require__.cache = {};'],
    ['a non-null assertion as assignment target', 'export async function save() {}\nsave! = 5 as never;'],
    ['a type assertion as assignment target', 'export async function save() {}\n(<never>save) = 5;'],
    ['a satisfies expression as assignment target', 'export async function save() {}\n(save satisfies unknown) = 5 as never;'],
    ['an array rest assignment target', 'export async function save() {}\n[...save] = [];'],
    ['an object rest assignment target', 'export async function save() {}\n({ ...save } = {});'],
    ['a renamed object property assignment target', 'export async function save() {}\n({ a: save } = { a: 1 as never });'],
    ['an exported action as a for-in head', 'export async function save() {}\nfor (save in {} as never) {}'],
    ['an exported action decremented with a prefix operator', 'export async function save() {}\n--(save as never as number);'],
    ['an enum redeclaring an action', 'export async function save() {}\nenum save { A }'],
    ['a namespace redeclaring an action', 'export async function save() {}\nnamespace save { export const a = 1; }'],
    ['a renamed import specifier redeclaring an action', "import { other as save } from './other';\nexport async function save() {}"],
    ['a namespace import redeclaring an action', "import * as save from './other';\nexport async function save() {}"],
    ['an import alias redeclaring an action', 'namespace Other { export const value = 1; }\nimport save = Other.value;\nexport async function save() {}'],
    ['an array pattern with a hole redeclaring an action', 'export async function save() {}\nvar [, save] = [0, 1];'],
  ])('rejects %s', (_label, body) => {
    expect(check(body).length).toBeGreaterThan(0);
  });

  it('recognises double-quoted directives and directives after other prologue strings', () => {
    expect(check('export const LIMIT = 5;', '"use server";')).toHaveLength(1);
    expect(check('export const LIMIT = 5;', "'use strict';\n'use server';")).toHaveLength(1);
  });

  it('ignores files without a top-level directive, including inline action directives', () => {
    expect(check('export const LIMIT = 5;', '')).toEqual([]);
    expect(check("export const LABEL = 'use server';", '')).toEqual([]);
    expect(
      check("export const LIMIT = 5;\nexport async function a() { 'use server'; }", "import x from 'y';"),
    ).toEqual([]);
  });

  it('rejects a destructured export whose initializer is an async function (review round 3)', () => {
    expect(check('export const { name: ACTION_NAME } = async function save() {};')).toEqual([
      'fixture.ts:2 exports destructured binding "{ name: ACTION_NAME }"; export each action as its own const',
    ]);
  });

  it('rejects the review round 4 snippets: CommonJS exports beside ESM exports in a .cjs file', () => {
    for (const source of [
      "'use server'; export async function save() {} module.exports = { save: ['name'] };",
      "'use server'; export async function save() {} module.exports = { save, EDITABLE_FIELDS: ['name'] };",
    ]) {
      expect(findInvalidUseServerExports('src/actions.cjs', source)).toEqual([
        'src/actions.cjs:1 uses "module", which can replace exports outside ESM export syntax',
      ]);
    }
  });

  it('rejects the review round 5 snippet: var redeclaring an exported action in a .cjs file', () => {
    const source = "'use server';\nexport async function save() {}\nvar save = ['name'];\n";
    expect(findInvalidUseServerExports('src/actions.cjs', source)).toEqual([
      'src/actions.cjs:3 redeclares "save", which is bound to an async function; exports are live bindings',
    ]);
  });

  it('rejects the review round 6 snippet: arguments in a class extends clause in a .cjs file', () => {
    const source =
      "'use server';\nexport async function save() {}\nclass Patch extends (\n  arguments[0].exports = { save: ['name'] },\n  Object\n) {}\n";
    expect(findInvalidUseServerExports('src/actions.cjs', source)).toEqual([
      'src/actions.cjs:4 uses "arguments", which can replace exports outside ESM export syntax',
    ]);
  });
});

describe('hasTopLevelUseServer (a superset of what Next 16.3.4 compiles as "use server")', () => {
  const detect = (before: string) =>
    hasTopLevelUseServer('fixture.ts', `${before}\n'use server';\nexport async function save() {}\n`);

  // Every one of these is detected: the position rule, not detection, decides
  // whether the directive is in the right place.
  it.each([
    ['nothing', ''],
    ["'use strict'", "'use strict';"],
    ['import type', "import type { FormState } from './types';"],
    ['an import whose specifiers are all type-marked', "import { type A, type B } from './types';"],
    ['a value import', "import { a } from './types';"],
    ['a side-effect import', "import './types';"],
    ['a type alias', 'type X = string;'],
    ['an interface', 'interface I { a: string }'],
    ['a const enum', "const enum Field { Name = 'name' }"],
    ['an empty statement', ';'],
    ['declare module', "declare module 'x' { export const y: string; }"],
    ['a namespace holding a value', 'namespace N { export const v = 1 }'],
    ['other runtime code', 'const x = 1;'],
  ])('detects the directive after %s', (_label, before) => {
    expect(detect(before)).toBe(true);
  });

  it('detects a wrapped directive string', () => {
    expect(hasTopLevelUseServer('fixture.ts', "('use server');\n")).toBe(true);
    expect(hasTopLevelUseServer('fixture.ts', "('use server' as string);\n")).toBe(true);
    expect(hasTopLevelUseServer('fixture.ts', "('use server' satisfies string);\n")).toBe(true);
    expect(hasTopLevelUseServer('fixture.ts', "<string>'use server';\n")).toBe(true);
    expect(hasTopLevelUseServer('fixture.ts', "'use server'!;\n")).toBe(true);
    expect(hasTopLevelUseServer('fixture.js', '"use server"\nexport const LIMIT = 5\n')).toBe(true);
  });

  it('does not detect a nested or non-statement "use server" string', () => {
    expect(hasTopLevelUseServer('fixture.ts', "export async function a() { 'use server'; }\n")).toBe(false);
    expect(hasTopLevelUseServer('fixture.ts', "const label = 'use server';\n")).toBe(false);
    expect(hasTopLevelUseServer('fixture.ts', "// 'use server';\nexport const LIMIT = 5;\n")).toBe(false);
  });
});

describe("'use server' position rule", () => {
  const positioned = (before: string) =>
    findInvalidUseServerExports('fixture.ts', `${before}\n'use server';\nexport async function save() {}\n`);

  it.each([
    ['import type', "import type { FormState } from './types';"],
    ['a const enum (review round 3)', "const enum Field { Name = 'name' }"],
    ['an empty statement (review round 3)', ';'],
    ['a value import', "import { a } from './types';"],
    ['a type alias', 'type X = string;'],
    ['an interface', 'interface I { a: string }'],
  ])('reports the directive after %s', (_label, before) => {
    expect(positioned(before)).toEqual([`fixture.ts:2 ${POSITION_DETAIL}`]);
  });

  it.each([
    ['nothing', ''],
    ["'use strict'", "'use strict';"],
    ['a comment', '// Site settings actions.'],
  ])('accepts the directive after %s', (_label, before) => {
    expect(positioned(before)).toEqual([]);
  });

  it('reports a wrapped directive, which is never a prologue directive', () => {
    expect(findInvalidUseServerExports('fixture.ts', "('use server');\nexport async function save() {}\n")).toEqual([
      `fixture.ts:1 ${POSITION_DETAIL}`,
    ]);
  });

  it('reports a second directive further down the file', () => {
    const source = "'use server';\nexport async function save() {}\n'use server';\n";
    expect(findInvalidUseServerExports('fixture.ts', source)).toEqual([`fixture.ts:3 ${POSITION_DETAIL}`]);
  });

  it('rejects the review round 2 snippet: an exported constant after import type', () => {
    const source = [
      "import type { FormState } from './types';",
      "'use server';",
      "const FIELDS = ['a'];",
      'export const EDITABLE_FIELDS = FIELDS;',
      '',
    ].join('\n');
    expect(findInvalidUseServerExports('actions.ts', source)).toEqual([
      `actions.ts:2 ${POSITION_DETAIL}`,
      'actions.ts:4 exports "EDITABLE_FIELDS", which is not an async function',
    ]);
  });

  it('rejects the review round 3 snippets: const enum or ; before the directive, with a bad export', () => {
    for (const before of ["const enum Field { Name = 'name' }", ';']) {
      const source = `${before}\n'use server';\nexport const EDITABLE_FIELDS = ['name'];\n`;
      expect(findInvalidUseServerExports('actions.ts', source)).toEqual([
        `actions.ts:2 ${POSITION_DETAIL}`,
        'actions.ts:3 exports "EDITABLE_FIELDS", which is not an async function',
      ]);
    }
  });
});

describe('"use server" files export only async functions', () => {
  const useServerFiles = listSourceFiles(SRC_ROOT).filter((file) =>
    hasTopLevelUseServer(file, readFileSync(file, 'utf8')),
  );

  it('scans every JavaScript and TypeScript module extension', () => {
    expect([...SOURCE_EXTENSIONS].sort()).toEqual(['.cjs', '.cts', '.js', '.jsx', '.mjs', '.mts', '.ts', '.tsx']);
  });

  it('finds the "use server" files under src/ (guards against a vacuous scan)', () => {
    // 110+ at the time this guard was added; a large drop means the scan broke.
    expect(useServerFiles.length).toBeGreaterThan(50);
    expect(useServerFiles).toContain(
      path.join(SRC_ROOT, 'app/(admin)/organizer/organization/actions.ts'),
    );
  });

  it('has no "use server" file exporting anything other than an async function', () => {
    const violations = useServerFiles.flatMap((file) =>
      findInvalidUseServerExports(path.relative(path.resolve(SRC_ROOT, '..'), file), readFileSync(file, 'utf8')),
    );
    expect(violations).toEqual([]);
  });
});
