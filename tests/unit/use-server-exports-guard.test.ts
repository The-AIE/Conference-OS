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
 * 500 until the export was removed.
 *
 * Which files are "use server" modules. The two Next 16.3.4 bundlers disagree
 * when statements come before 'use server':
 *   - webpack (the SWC loader, `next build --webpack`) strips TypeScript before
 *     its server-actions transform looks for the directive. A file whose only
 *     statements above 'use server' are ones TypeScript erases still compiles as
 *     a "use server" module, and still fails at runtime on a bad export.
 *   - Turbopack (plain `next build`, which this repo uses) fails to compile any
 *     file with a statement above the directive, erased or not.
 * The guard follows webpack, the stricter reading, so it covers both. It removes
 * what TypeScript erases at emit (ts.transpileModule, with no type information
 * and verbatimModuleSyntax off, matching this repo's tsconfig), then reads the
 * directive prologue of what is left. Erased, so they may come before the
 * directive:
 *   `import type …`; imports whose bindings are all type-marked, never used, or
 *   used only in type positions; `export type { … }`; `export { type A } from '…'`;
 *   `type`; `interface`; `declare …`, including `declare module` and
 *   `declare global`; and namespaces that hold only types.
 * Kept, so they end the prologue: a value import used at runtime, a side-effect
 * import, and any other runtime statement. Both bundlers fail to compile such a
 * file ("The "use server" directive must be at the top of the file"), so it
 * never ships as a plain module. Function-level directives inside an action do
 * not count. The erased and kept lists were checked by compiling fixtures with
 * Next 16.3.4's SWC transform (rsc and action-browser layers) and with
 * Turbopack `next build`.
 *
 * The test scans every "use server" file under src/ and fails on any runtime
 * export that is not an async function:
 *
 *   allowed   export async function f() {}
 *             export default async function () {}
 *             export const f = async () => {}   (and async function expressions)
 *             export { f }                     (f declared above as one of the above)
 *             export { type T, f }             (f as above; type-marked elements are erased)
 *             export type / export interface / export { type T } / export declare
 *             export type { T } from '…'       (type-only re-export, erased)
 *             export { type T, type U as V } from '…'  (every element type-marked, erased)
 *   rejected  export const|let|var with any other initializer
 *             export function f() {}           (not async)
 *             export class / enum / namespace
 *             export default <anything not an async function>
 *             export { x }                     (x is not a local async function)
 *             export { x } from '…'            (cannot be verified here)
 *             export { type T, x } from '…'    (mixed clause: x cannot be verified here)
 *             export * from '…' / export * as ns from '…'
 *             export =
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

function isUseServerString(statement: ts.Statement): boolean {
  return (
    ts.isExpressionStatement(statement) &&
    ts.isStringLiteral(statement.expression) &&
    statement.expression.text === 'use server'
  );
}

/** True when the leading directive prologue of `sourceFile` contains 'use server'. */
function prologueHasUseServer(sourceFile: ts.SourceFile): boolean {
  for (const statement of sourceFile.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) {
      return false;
    }
    if (isUseServerString(statement)) return true;
  }
  return false;
}

/**
 * The file's emit with every statement TypeScript erases removed: type-only
 * imports and exports, imports with no runtime use, `type`, `interface`,
 * `declare`, and type-only namespaces. Runtime statements keep their order.
 */
function eraseTypeScriptOnlyStatements(fileName: string, text: string): string {
  return ts.transpileModule(text, {
    fileName,
    reportDiagnostics: false,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ESNext,
      jsx: ts.JsxEmit.Preserve,
      isolatedModules: true,
      verbatimModuleSyntax: false,
    },
  }).outputText;
}

/**
 * True when Next treats the file as a "use server" module: 'use server' is in
 * the directive prologue once TypeScript-erased statements are removed.
 */
export function hasUseServerDirective(fileName: string, text: string): boolean {
  const sourceFile = parse(fileName, text);
  if (prologueHasUseServer(sourceFile)) return true;
  // Erasure never adds a statement, so a file with no top-level 'use server'
  // string has nothing to find.
  if (!sourceFile.statements.some(isUseServerString)) return false;
  return prologueHasUseServer(parse(fileName, eraseTypeScriptOnlyStatements(fileName, text)));
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node)
    ? (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === kind)
    : false;
}

function isAsyncFunctionExpression(node: ts.Expression | undefined): boolean {
  if (!node) return false;
  let expression: ts.Expression = node;
  while (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression)
  ) {
    expression = expression.expression;
  }
  return (
    (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) &&
    hasModifier(expression, ts.SyntaxKind.AsyncKeyword)
  );
}

function lineOf(sourceFile: ts.SourceFile, node: ts.Node): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

/**
 * Names bound at the top level of the file to an async function: async
 * function declarations and `const` declarations initialised with an async
 * arrow or function expression. Used to resolve `export { name }`.
 */
function collectLocalAsyncFunctions(sourceFile: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (
      ts.isFunctionDeclaration(statement) &&
      statement.name &&
      statement.body &&
      hasModifier(statement, ts.SyntaxKind.AsyncKeyword)
    ) {
      names.add(statement.name.text);
    } else if (
      ts.isVariableStatement(statement) &&
      statement.declarationList.flags & ts.NodeFlags.Const
    ) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && isAsyncFunctionExpression(declaration.initializer)) {
          names.add(declaration.name.text);
        }
      }
    }
  }
  return names;
}

/** Returns one human-readable violation per non-async-function export. */
export function findInvalidUseServerExports(fileName: string, text: string): string[] {
  if (!hasUseServerDirective(fileName, text)) return [];
  const sourceFile = parse(fileName, text);

  const violations: string[] = [];
  const localAsyncFunctions = collectLocalAsyncFunctions(sourceFile);
  const report = (node: ts.Node, detail: string) =>
    violations.push(`${fileName}:${lineOf(sourceFile, node)} ${detail}`);

  for (const statement of sourceFile.statements) {
    const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
    const ambient = hasModifier(statement, ts.SyntaxKind.DeclareKeyword);

    if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) continue;
    if (exported && ambient) continue; // `export declare …` emits no runtime value.

    if (ts.isFunctionDeclaration(statement) && exported) {
      if (!statement.body) continue; // overload signature
      if (!hasModifier(statement, ts.SyntaxKind.AsyncKeyword)) {
        const name = statement.name?.text ?? 'default';
        report(statement, `exports non-async function "${name}"`);
      }
      continue;
    }

    if (ts.isVariableStatement(statement) && exported) {
      for (const declaration of statement.declarationList.declarations) {
        if (!isAsyncFunctionExpression(declaration.initializer)) {
          report(declaration, `exports "${declaration.name.getText(sourceFile)}", which is not an async function`);
        }
      }
      continue;
    }

    if (ts.isClassDeclaration(statement) && exported) {
      report(statement, `exports class "${statement.name?.text ?? 'default'}"`);
      continue;
    }
    if (ts.isEnumDeclaration(statement) && exported) {
      report(statement, `exports enum "${statement.name.text}"`);
      continue;
    }
    if (ts.isModuleDeclaration(statement) && exported) {
      report(statement, `exports namespace "${statement.name.getText(sourceFile)}"`);
      continue;
    }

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
      if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          if (element.isTypeOnly) continue;
          const localName = (element.propertyName ?? element.name).getText(sourceFile);
          if (!localAsyncFunctions.has(localName)) {
            report(element, `exports "${element.name.getText(sourceFile)}", which is not a local async function`);
          }
        }
      }
    }
  }

  return violations;
}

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
    ['async function overloads', 'export async function f(a: string): Promise<void>;\nexport async function f(a: unknown) {}'],
    ['declare export', 'export declare const ambient: string;'],
    ['type-marked re-export', "export { type A } from 'x';"],
    ['all type-marked re-export clause', "export { type A, type B as C } from 'x';"],
    ['export type re-export', "export type { A } from 'x';"],
  ])('accepts %s', (_label, body) => {
    expect(check(body)).toEqual([]);
  });

  it.each([
    ['exported constant (the Site settings 500)', 'const FIELDS = ["a"];\nexport const EDITABLE_FIELDS = FIELDS;'],
    ['exported literal', 'export const LIMIT = 5;'],
    ['exported let/var', 'export let a = 1;\nexport var b = 2;'],
    ['non-async function', 'export function save() {}'],
    ['non-async arrow', 'export const save = () => {};'],
    ['call result', 'export const save = makeAction();'],
    ['class', 'export class Store {}'],
    ['enum', 'export enum Kind { A }'],
    ['namespace', 'export namespace N { export const a = 1 }'],
    ['non-function default export', 'export default { save: 1 };'],
    ['named export of a constant', 'const LIMIT = 5;\nexport { LIMIT };'],
    ['named export of a non-async function', 'function save() {}\nexport { save };'],
    ['named re-export', "export { save } from './other';"],
    ['star re-export', "export * from './other';"],
    ['mixed type and value re-export clause', "export { type A, b } from 'x';"],
    ['value re-export from x', "export { b } from 'x';"],
    ['star re-export from x', "export * from 'x';"],
  ])('rejects %s', (_label, body) => {
    expect(check(body).length).toBeGreaterThan(0);
  });

  it('recognises double-quoted directives and directives after other prologue strings', () => {
    expect(check('export const LIMIT = 5;', '"use server";')).toHaveLength(1);
    expect(check('export const LIMIT = 5;', "'use strict';\n'use server';")).toHaveLength(1);
  });

  it('ignores files without a file-level directive, including inline action directives', () => {
    expect(check('export const LIMIT = 5;', '')).toEqual([]);
    expect(
      check("export const LIMIT = 5;\nexport async function a() { 'use server'; }", "import x from 'y';"),
    ).toEqual([]);
  });
});

describe('hasUseServerDirective (matches Next 16.3.4 webpack directive detection)', () => {
  const detect = (before: string, after: string) =>
    hasUseServerDirective('fixture.ts', `${before}\n'use server';\nexport async function save() {}\n${after}\n`);

  // Next's webpack SWC loader strips everything above the directive and compiles
  // the file as a "use server" module (it emits ensureServerEntryExports).
  // Turbopack fails to compile these, so detecting them is the safe reading.
  it.each([
    ['nothing', '', ''],
    ["'use strict'", "'use strict';", ''],
    ['import type', "import type { FormState } from './types';", ''],
    ['an import whose specifiers are all type-marked', "import { type A, type B } from './types';", ''],
    ['a type alias', 'type X = string;', ''],
    ['an interface', 'interface I { a: string }', ''],
    ['export type { … } from', "export type { A } from './types';", ''],
    ['export { type A } from', "export { type A } from './types';", ''],
    ['a declare statement', 'declare const ambient: string;', ''],
    ['declare module', "declare module 'x' { export const y: string; }", ''],
    ['declare global', 'declare global { interface Window { z: string } }', ''],
    ['a namespace holding only types', 'namespace N { export type T = string }', ''],
    ['import type = require', "import type T = require('./types');", ''],
    ['a value import that is never used', "import { a } from './types';", ''],
    ['a value import used only in a type position', "import { a } from './types';", 'export async function useA(x: typeof a) { return x; }'],
    ['a mixed import whose value specifier is unused', "import { type A, b } from './types';", ''],
  ])('detects the directive after %s', (_label, before, after) => {
    expect(detect(before, after)).toBe(true);
  });

  // These statements survive type stripping, so the directive is not at the top.
  // Next fails to compile the file: The "use server" directive must be at the top of the file.
  it.each([
    ['a value import used at runtime', "import { a } from './types';", 'export async function useA() { return a; }'],
    ['a mixed import whose value specifier is used', "import { type A, b } from './types';", 'export async function useB() { return b; }'],
    ['a side-effect import', "import './types';", ''],
    ['a namespace holding a value', 'namespace N { export const v = 1 }', ''],
  ])('does not detect the directive after %s', (_label, before, after) => {
    expect(detect(before, after)).toBe(false);
  });

  it('rejects an exported constant when the directive follows import type (review round 2)', () => {
    const source = [
      "import type { FormState } from './types';",
      "'use server';",
      "const FIELDS = ['a'];",
      'export const EDITABLE_FIELDS = FIELDS;',
      '',
    ].join('\n');
    expect(hasUseServerDirective('actions.ts', source)).toBe(true);
    expect(findInvalidUseServerExports('actions.ts', source)).toEqual([
      'actions.ts:4 exports "EDITABLE_FIELDS", which is not an async function',
    ]);
  });
});

describe('"use server" files export only async functions', () => {
  const useServerFiles = listSourceFiles(SRC_ROOT).filter((file) =>
    hasUseServerDirective(file, readFileSync(file, 'utf8')),
  );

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
