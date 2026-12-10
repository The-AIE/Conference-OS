/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { existsSync, readFileSync, realpathSync, statSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// ESLint may supply a not-yet-saved file through a symlink. Resolve the nearest
// existing ancestor so both those files and missing import targets normalize.
export function canonicalPath(filename) {
  const absolute = path.resolve(filename);
  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = path.dirname(absolute);
  return parent === absolute ? absolute : path.join(canonicalPath(parent), path.basename(absolute));
}
export const repositoryRoot = canonicalPath(fileURLToPath(new URL('../', import.meta.url)));
export const appRoot = canonicalPath(path.join(repositoryRoot, 'src/app'));
export function within(filename, root) {
  return filename === root || filename.startsWith(root + path.sep);
}
export function resolveImport(value, filename) {
  const target = value.startsWith('@/')
    ? path.resolve(repositoryRoot, 'src', value.slice(2).replace(/^[\\/]+/, ''))
    : value.startsWith('.') ? path.resolve(path.dirname(canonicalPath(filename)), value)
      : path.isAbsolute(value) ? value : null;
  return target && canonicalPath(target);
}
function prefix(node) {
  if (ts.isStringLiteralLike(node)) return { value: node.text, dynamic: false };
  if (ts.isTemplateExpression(node)) return { value: node.head.text, dynamic: true };
  if (ts.isParenthesizedExpression(node)) return prefix(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = prefix(node.left), right = prefix(node.right);
    return left && { value: left.value + (!left.dynamic && right ? right.value : ''), dynamic: left.dynamic || !right || right.dynamic };
  }
  return null;
}
function named(node, name) { return ts.isIdentifier(node) && node.text === name; }
function requireCall(node) {
  return named(node, 'require') ||
    (ts.isPropertyAccessExpression(node) && named(node.expression, 'require') && node.name.text === 'resolve') ||
    (ts.isCallExpression(node) && (named(node.expression, 'createRequire') ||
      (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'createRequire')));
}
/**
 * @typedef {{ value: string, dynamic: boolean, kind: string, start: number, end: number }} Dependency
 * @param {string} source
 * @param {string} filename
 * @returns {Dependency[]}
 */
export function moduleDependencies(source, filename) {
  const file = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  const dependencies = [];
  function add(node, kind) {
    if (!node) return;
    const specifier = prefix(node);
    if (specifier) dependencies.push({ ...specifier, kind, start: node.getStart(file), end: node.end });
  }
  function visit(node) {
    if (ts.isImportDeclaration(node)) add(node.moduleSpecifier, 'static');
    else if (ts.isExportDeclaration(node)) add(node.moduleSpecifier, 'export');
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal, 'type');
    else if (ts.isExternalModuleReference(node)) add(node.expression, 'require');
    else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0], 'dynamic');
      else if (requireCall(node.expression)) add(node.arguments[0], 'require');
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return dependencies;
}
const extensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const substitutions = { '.js': ['.ts', '.tsx', '.d.ts'], '.jsx': ['.tsx', '.d.ts'], '.mjs': ['.mts', '.d.mts'], '.cjs': ['.cts', '.d.cts'] };
export function createModuleGraph(readSource = filename => readFileSync(filename, 'utf8')) {
  /** @type {Map<string, { stamp: string, edges: Dependency[] }>} */
  const cache = new Map();
  /** @param {string} filename @returns {Dependency[]} */
  function dependencies(filename) {
    const stat = statSync(filename);
    const stamp = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
    if (cache.get(filename)?.stamp !== stamp) {
      cache.set(filename, { stamp, edges: moduleDependencies(readSource(filename), filename) });
    }
    return cache.get(filename).edges;
  }
  function targets(edge, filename) {
    const target = resolveImport(edge.value, filename);
    if (!target) return [];
    if (within(target, appRoot)) return [target];
    if (edge.dynamic && existsSync(target) && statSync(target).isDirectory()) {
      return readdirSync(target, { recursive: true }).filter(file => extensions.includes(path.extname(file))).map(file => canonicalPath(path.join(target, file)));
    }
    const extension = path.extname(target);
    const substitutes = (substitutions[extension] ?? []).map(ext => target.slice(0, -extension.length) + ext);
    const resolved = [...substitutes, target, ...[...extensions, '.d.ts'].map(ext => target + ext), ...[...extensions, '.d.ts'].map(ext => path.join(target, 'index' + ext))]
      .find(file => existsSync(file) && statSync(file).isFile());
    return resolved ? [canonicalPath(resolved)] : [];
  }
  /**
   * @param {string} filename
   * @param {(filename: string) => boolean} predicate
   * @param {Set<string>} seen
   * @returns {string[] | null}
   */
  function reaches(filename, predicate, seen = new Set()) {
    if (predicate(filename)) return [filename];
    if (seen.has(filename)) return null;
    seen.add(filename);
    for (const edge of dependencies(filename)) {
      for (const target of targets(edge, filename)) {
        const trail = reaches(target, predicate, seen);
        if (trail) return [filename, ...trail];
      }
    }
    return null;
  }
  return { dependencies, targets, reaches };
}
