/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { existsSync, readFileSync, realpathSync, statSync, lstatSync, readdirSync } from 'node:fs';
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
function prefix(node) {
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) return prefix(node.expression);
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
function unparenthesized(node) {
  return ts.isParenthesizedExpression(node) ? unparenthesized(node.expression) : node;
}
function commonJsLoader(file) {
  let checker;
  function declarations(node) {
    // Bind only this source, lazily. TypeScript handles hoisting, catch/loop
    // scopes and shadowing; no module resolution or filesystem reads are needed.
    checker ??= ts.createProgram([file.fileName], { noResolve: true, noLib: true, allowJs: true }, {
      getSourceFile: name => name === file.fileName ? file : undefined,
      getDefaultLibFileName: () => '', getCurrentDirectory: () => '',
      getCanonicalFileName: name => name, useCaseSensitiveFileNames: () => true,
      getNewLine: () => '\n', fileExists: () => false, readFile: () => undefined,
      writeFile: () => {},
    }).getTypeChecker();
    // Erased declarations do not shadow a runtime built-in loader.
    return (checker.getSymbolAtLocation(node)?.declarations ?? []).filter(declaration =>
      !(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient) &&
      !ts.isTypeOnlyImportDeclaration(declaration));
  }
  function builtin(node, name) {
    return named(node, name) && declarations(node).length === 0;
  }
  function moduleName(node) {
    return node && ts.isStringLiteralLike(node) && ['module', 'node:module'].includes(node.text);
  }
  function moduleImport(declaration) {
    for (let parent = declaration.parent; parent; parent = parent.parent) {
      if (ts.isImportDeclaration(parent)) return moduleName(parent.moduleSpecifier);
    }
    return false;
  }
  function moduleObject(node) {
    node = unparenthesized(node);
    return (ts.isIdentifier(node) && declarations(node).some(declaration =>
      (ts.isNamespaceImport(declaration) || ts.isImportClause(declaration)) && moduleImport(declaration))) ||
      (ts.isCallExpression(node) && builtin(unparenthesized(node.expression), 'require') && moduleName(node.arguments[0]));
  }
  function factory(node) {
    node = unparenthesized(node);
    if (builtin(node, 'createRequire')) return true;
    if (ts.isPropertyAccessExpression(node)) return node.name.text === 'createRequire' && moduleObject(node.expression);
    return ts.isIdentifier(node) && declarations(node).some(declaration => {
      if (ts.isImportSpecifier(declaration)) {
        return (declaration.propertyName ?? declaration.name).text === 'createRequire' && moduleImport(declaration);
      }
      if (ts.isBindingElement(declaration) && named(declaration.propertyName ?? declaration.name, 'createRequire')) {
        const binding = declaration.parent;
        return ts.isObjectBindingPattern(binding) && ts.isVariableDeclaration(binding.parent) &&
          binding.parent.initializer && moduleObject(binding.parent.initializer);
      }
      return false;
    });
  }
  function createdLoader(node) {
    node = unparenthesized(node);
    return ts.isCallExpression(node) && factory(node.expression);
  }
  function loader(node) {
    node = unparenthesized(node);
    return builtin(node, 'require') || createdLoader(node) ||
      (ts.isIdentifier(node) && declarations(node).some(declaration =>
        ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) &&
        declaration.initializer && createdLoader(declaration.initializer)));
  }
  return node => {
    node = unparenthesized(node);
    return loader(node) || (ts.isPropertyAccessExpression(node) && node.name.text === 'resolve' && loader(node.expression));
  };
}
/**
 * @typedef {{ value: string, dynamic: boolean, kind: string, start: number, end: number }} Dependency
 * @param {string} source
 * @param {string} filename
 * @returns {Dependency[]}
 */
export function moduleDependencies(source, filename) {
  const file = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  const requireCall = commonJsLoader(file);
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
const extensions = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const ignored = new Set(['.git', '.next', 'node_modules', 'dist', 'build', 'vendor', 'coverage', 'generated', 'out', '.vercel', '.turbo', 'test-results', 'playwright-report']);
const excluded = file => file.split(path.sep).some(part => ignored.has(part));
export function displayPath(file, root = repositoryRoot) {
  return within(file, root) ? path.relative(root, file).split(path.sep).join('/') : `<external>/${path.basename(file)}`;
}
// Static resolution uses TypeScript's parsed options and resolver. The split
// guards (check-mcp-handlers-split/check-install-updates-split) instead validate
// closed, in-memory file inventories and deliberately reject ambiguous imports.
// Boundary divergence: reject unresolved app paths; expand dynamic prefixes (TS resolves literals).
export function createModuleGraph(readSource = file => readFileSync(file, 'utf8'), { root = repositoryRoot } = {}) {
  const canonical = new Map(), watched = new Map(), parsed = new Map(), resolved = new Map(), safe = new Map();
  const stats = { parses: 0, resolutions: 0, visits: 0, realpaths: 0 };
  let active = false, options, observations = new Map();
  function observe(file) {
    try {
      const link = lstatSync(file), stat = statSync(file);
      return { stamp: `${link.ino}:${link.ctimeMs}:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`, stat };
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return { stamp: error.code };
      throw new Error(`Cannot inspect ${displayPath(file, root)}`, { cause: error });
    }
  }
  function info(file) {
    if (!observations.has(file)) observations.set(file, observe(file));
    const value = observations.get(file);
    watched.set(file, value.stamp);
    return value;
  }
  function real(file) {
    if (canonical.has(file)) return canonical.get(file);
    // Watch every ancestor as well: replacing a directory symlink changes
    // resolution even when the terminal file has the same timestamp.
    info(file);
    const parent = path.dirname(file);
    if (parent !== file) info(parent);
    const stat = info(file).stat;
    if (stat) stats.realpaths++;
    const result = stat ? realpathSync(file) : parent === file ? file : path.join(real(parent), path.basename(file));
    if (result !== file) { real(parent); info(result); }
    canonical.set(file, result);
    return result;
  }
  const host = {
    fileExists: file => !excluded(file) && !!info(file).stat?.isFile(),
    directoryExists: file => !excluded(file) && !!info(file).stat?.isDirectory(),
    readFile: file => host.fileExists(file) ? readFileSync(file, 'utf8') : undefined,
    realpath: real,
    readDirectory: () => [],
    useCaseSensitiveFileNames: true,
    getCurrentDirectory: () => root,
  };
  function snapshot(run) {
    if (active) return run();
    observations = new Map();
    let changed = false;
    for (const [file, stamp] of watched) {
      const value = observe(file);
      observations.set(file, value);
      if (value.stamp !== stamp) changed = true;
    }
    if (changed) { canonical.clear(); resolved.clear(); safe.clear(); options = undefined; watched.clear(); }
    active = true;
    try { return run(); } finally { active = false; }
  }
  function config() {
    if (!options) {
      const configFile = path.join(root, 'tsconfig.json');
      const loaded = ts.readConfigFile(configFile, host.readFile);
      if (loaded.error) throw new Error('Cannot read boundary tsconfig');
      const parsedConfig = ts.parseJsonConfigFileContent(loaded.config, host, root, undefined, configFile);
      if (parsedConfig.errors.some(error => error.code !== 18003)) throw new Error('Cannot parse boundary tsconfig');
      options = parsedConfig.options;
    }
    return options;
  }
  function dependencies(filename) {
    const { stamp, stat } = info(filename);
    if (!stat?.isFile()) throw new Error(`Cannot read ${displayPath(filename, root)}`);
    if (parsed.get(filename)?.stamp !== stamp) {
      const edges = moduleDependencies(readSource(filename), filename);
      parsed.set(filename, { stamp, edges }); stats.parses++;
    }
    return parsed.get(filename).edges;
  }
  function candidates(value, filename) {
    if (path.isAbsolute(value)) return [value];
    if (value.startsWith('.')) return [path.resolve(path.dirname(filename), value)];
    const opts = config(), paths = opts.paths ?? {};
    const key = Object.keys(paths).filter(key => {
      const [head, tail] = key.split('*');
      return key.includes('*') ? value.startsWith(head) && value.endsWith(tail) : key === value;
    }).sort((a, b) => (b.includes('*') ? b.indexOf('*') : Infinity) - (a.includes('*') ? a.indexOf('*') : Infinity))[0];
    if (!key) return opts.baseUrl ? [path.resolve(opts.baseUrl, value)] : [];
    const [head, tail] = key.split('*');
    const match = value.slice(head.length, tail ? -tail.length : undefined).replace(/^[\\/]+/, '');
    return paths[key].map(target => path.resolve(opts.baseUrl ?? opts.pathsBasePath ?? root, target.replace('*', match)));
  }
  function expand(prefix) {
    const files = new Set(), seen = new Set();
    function walk(file, filter = '') {
      if (excluded(file)) return;
      const canonical = real(file), stat = info(canonical).stat;
      if (excluded(canonical) || seen.has(canonical)) return;
      seen.add(canonical);
      if (stat?.isFile() && extensions.has(path.extname(canonical))) files.add(canonical);
      else if (stat?.isDirectory()) {
        for (const name of readdirSync(file).sort()) if (name.startsWith(filter)) walk(path.join(file, name));
      }
    }
    // Even an existing basename may be only part of a longer segment.
    if (prefix.endsWith(path.sep)) walk(prefix);
    else walk(path.dirname(prefix), path.basename(prefix));
    return [...files].sort();
  }
  function targets(edge, filename) {
    filename = real(filename);
    const key = JSON.stringify([filename, edge.value, edge.dynamic]);
    if (resolved.has(key)) return resolved.get(key);
    stats.resolutions++;
    const opts = config(), logical = candidates(edge.value, filename);
    const appTargets = logical.map(real).filter(file => within(file, path.join(root, 'src/app')));
    let result;
    if (edge.dynamic && appTargets.length) result = appTargets;
    else if (edge.dynamic) {
      result = [...new Set(logical.flatMap(target => expand(target + (edge.value.endsWith('/') ? path.sep : ''))))];
    } else {
      const normalized = edge.value.replace(/^(.*?\/)[/]+/, '$1');
      const hit = ts.resolveModuleName(normalized, filename, opts, host).resolvedModule;
      result = hit && !excluded(hit.resolvedFileName) ? [real(hit.resolvedFileName)] : [];
    }
    if (!result.length) result = appTargets;
    // App paths are forbidden even if unresolved or named like an ignored tree.
    result = result.filter(file => within(file, path.join(root, 'src/app')) || !excluded(file));
    resolved.set(key, result);
    return result;
  }
  function reaches(filename, predicate) {
    const proven = safe.get(predicate) ?? new Set();
    safe.set(predicate, proven);
    const seen = new Set();
    function visit(file) {
      if (predicate(file)) return [file];
      if (seen.has(file) || proven.has(file)) return null;
      seen.add(file); stats.visits++;
      for (const edge of dependencies(file)) for (const target of targets(edge, file)) {
        const trail = visit(target);
        if (trail) return [file, ...trail];
      }
      return null;
    }
    const trail = visit(real(filename));
    // Commit negatives only after the entire reachable closure is exhausted.
    // Back edges in a partially searched SCC are never treated as proof.
    if (!trail) for (const file of seen) proven.add(file);
    return trail;
  }
  return { stats, snapshot, dependencies: file => snapshot(() => dependencies(file)),
    targets: (edge, file) => snapshot(() => targets(edge, file)),
    reaches: (file, predicate) => snapshot(() => reaches(file, predicate)) };
}
