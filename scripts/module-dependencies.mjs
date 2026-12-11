/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync, realpathSync, statSync, lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
export const repositoryRoot = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
export const appRoot = realpathSync(path.join(repositoryRoot, 'src/app'));
export function within(filename, root) {
  return filename === root || filename.startsWith(root + path.sep);
}
function unwrap(node) {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
  return node;
}
function prefixes(node) {
  node = unwrap(node);
  if (ts.isStringLiteralLike(node)) return [{ value: node.text, dynamic: false }];
  const join = (left, right) => left.length === 1 && !left[0].dynamic && right.length === 1 && !right[0].dynamic
    ? [{ value: left[0].value + right[0].value, dynamic: false }]
    : [...left, ...right].map(part => ({ ...part, dynamic: true }));
  if (ts.isTemplateExpression(node)) {
    let parts = [{ value: node.head.text, dynamic: false }];
    for (const span of node.templateSpans) parts = join(join(parts, prefixes(span.expression)), [{ value: span.literal.text, dynamic: false }]);
    return parts;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return join(prefixes(node.left), prefixes(node.right));
  return [];
}
function named(node, name) { return ts.isIdentifier(node) && node.text === name; }
function unparenthesized(node) {
  node = unwrap(node);
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.CommaToken ? unparenthesized(node.right) : node;
}
export const dependencyStats = { parses: 0, programs: 0 };
const sources = new Map();
// Bind a single parsed source without module resolution or filesystem access.
export function sourceChecker(file) {
  return ts.createProgram([file.fileName], { noResolve: true, noLib: true, allowJs: true }, {
    getSourceFile: name => name === file.fileName ? file : undefined,
    getDefaultLibFileName: () => '', getCurrentDirectory: () => '',
    getCanonicalFileName: name => name, useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n', fileExists: () => false, readFile: () => undefined,
    writeFile: () => {},
  }).getTypeChecker();
}
function commonJsLoader(file) {
  let checker;
  const factories = new Set(['createRequire']), aliases = new Set(), variables = [], bindings = [];
  function collect(node) {
    if (ts.isBindingElement(node) && named(node.propertyName ?? node.name, 'createRequire') && ts.isIdentifier(node.name)) factories.add(node.name.text);
    if (ts.isImportSpecifier(node) && (node.propertyName ?? node.name).text === 'createRequire') factories.add(node.name.text);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) variables.push(node);
    ts.forEachChild(node, collect);
  }
  collect(file);
  for (const node of variables) {
    const init = unparenthesized(node.initializer);
    if (!ts.isCallExpression(init)) continue;
    const callee = unparenthesized(init.expression);
    if ((ts.isIdentifier(callee) && factories.has(callee.text)) ||
        (ts.isPropertyAccessExpression(callee) && callee.name.text === 'createRequire')) aliases.add(node.name.text);
    else if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'bind') bindings.push([node.name.text, callee.expression]);
  }
  function declarations(node) {
    // Bind lazily: TypeScript handles hoisting and lexical shadowing.
    if (!checker) dependencyStats.programs++;
    checker ??= sourceChecker(file);
    // Erased declarations do not shadow a runtime built-in loader.
    return (checker.getSymbolAtLocation(node)?.declarations ?? []).filter(declaration =>
      !(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient) &&
      !ts.isTypeOnlyImportDeclaration(declaration));
  }
  const builtin = (node, name) => named(node, name) && declarations(node).length === 0;
  const moduleName = node => node && ts.isStringLiteralLike(node) && ['module', 'node:module'].includes(node.text);
  const moduleImport = declaration => moduleName(ts.findAncestor(declaration, ts.isImportDeclaration)?.moduleSpecifier);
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
    return ts.isIdentifier(node) && factories.has(node.text) && declarations(node).some(declaration => {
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
    return ts.isCallExpression(node) && (factory(node.expression) ||
      (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'bind' && loader(node.expression.expression)));
  }
  function loader(node) {
    node = unparenthesized(node);
    return builtin(node, 'require') || createdLoader(node) ||
      (ts.isPropertyAccessExpression(node) && node.name.text === 'resolve' && loader(node.expression)) ||
      (ts.isIdentifier(node) && aliases.has(node.text) && declarations(node).some(declaration =>
        ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) &&
        declaration.initializer && createdLoader(declaration.initializer)));
  }
  // Resolve only syntactically possible loader aliases before asking the checker.
  for (let size = -1; size !== aliases.size;) {
    size = aliases.size;
    for (const [name, expression] of bindings) {
      const base = unparenthesized(expression);
      const receiver = ts.isPropertyAccessExpression(base) && base.name.text === 'resolve' ? unparenthesized(base.expression) : base;
      if (named(receiver, 'require') || (ts.isIdentifier(receiver) && aliases.has(receiver.text)) || createdLoader(receiver)) aliases.add(name);
    }
  }
  return call => {
    const callee = unparenthesized(call.expression);
    if (ts.isPropertyAccessExpression(callee) && ['call', 'apply', 'bind'].includes(callee.name.text) && loader(callee.expression)) {
      const argument = call.arguments[1];
      return callee.name.text === 'apply' ? (argument && ts.isArrayLiteralExpression(argument) ? argument.elements[0] : undefined) : argument;
    }
    return loader(callee) ? call.arguments[0] : undefined;
  };
}
// Share the same content cache for saved dependencies and ESLint's unsaved source.
export function moduleDependencies(source, filename) {
  if (sources.get(filename)?.source === source) return sources.get(filename).edges;
  dependencyStats.parses++;
  const file = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  const requireCall = commonJsLoader(file), dependencies = [];
  function add(node, kind) {
    if (node) for (const part of prefixes(node)) if (part.value) dependencies.push({ ...part, kind, start: node.getStart(file), end: node.end });
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier, ts.isImportDeclaration(node) ? 'static' : 'export');
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal, 'type');
    else if (ts.isExternalModuleReference(node)) add(node.expression, 'require');
    else if (ts.isCallExpression(node)) add(node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : requireCall(node), node.expression.kind === ts.SyntaxKind.ImportKeyword ? 'dynamic' : 'require');
    ts.forEachChild(node, visit);
  }
  visit(file);
  sources.set(filename, { source, edges: dependencies });
  return dependencies;
}
const extensions = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const ignored = new Set(['.git', '.next', 'node_modules', 'dist', 'build', 'vendor', 'coverage', 'out', '.vercel', '.turbo', 'test-results', 'playwright-report']);
export function displayPath(file, root = repositoryRoot) {
  return within(file, root) ? path.relative(root, file).split(path.sep).join('/') : `<external>/${path.basename(file)}`;
}
// Filesystem/resolution proofs belong to one bounded walk, never an editor lifetime.
// Only parsed source is shared across walks, keyed by exact content.
export function boundaryCause(error) {
  return error?.boundaryCause ?? `${['TypeError', 'RangeError', 'SyntaxError'].includes(error?.name) ? error.name : 'Error'} in dependency analysis`;
}
export function createModuleGraph(readSource = file => readFileSync(file, 'utf8'), { root = repositoryRoot, stop = () => false } = {}) {
  const excluded = file => within(file, root) && !within(file, path.join(root, 'src')) && path.relative(root, file).split(path.sep).some(part => ignored.has(part));
  let active = false, options, canonical, observations, listings, resolved, safe;
  const stats = { parses: 0, resolutions: 0, visits: 0, realpaths: 0, observations: 0 };
  function checked(operation, file, run) {
    try { return run(); } catch (error) {
      if (!error.boundaryCause) error.boundaryCause = `${operation} ${['ENOENT', 'EACCES', 'EPERM', 'EIO', 'ELOOP', 'ENOTDIR', 'CHANGED'].includes(error.code) ? error.code : ['TypeError', 'RangeError', 'SyntaxError'].includes(error.name) ? error.name : 'Error'}: ${displayPath(file, root)}`;
      throw error;
    }
  }
  function observe(file) {
    stats.observations++;
    return checked('inspect', file, () => {
      try {
        const link = lstatSync(file), stat = statSync(file);
        // Existence probes do not depend on unrelated directory entries or metadata.
        const stamp = stat.isDirectory() && !link.isSymbolicLink() ? `${stat.ino}:${stat.mode}`
          : `${link.ino}:${link.ctimeMs}:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
        return { stamp, stat };
      } catch (error) {
        if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return { stamp: error.code };
        throw error;
      }
    });
  }
  function info(file) {
    if (!observations.has(file)) observations.set(file, observe(file));
    return observations.get(file);
  }
  function real(file) {
    if (!canonical.has(file)) {
      const parent = path.dirname(file), stat = info(file).stat;
      if (stat) stats.realpaths++;
      canonical.set(file, stat ? checked('realpath', file, () => realpathSync(file)) : parent === file ? file : path.join(real(parent), path.basename(file)));
    }
    return canonical.get(file);
  }
  const host = {
    fileExists: file => !excluded(file) && !!info(file).stat?.isFile(),
    directoryExists: file => !excluded(file) && !!info(file).stat?.isDirectory(),
    readFile: file => host.fileExists(file) ? checked('read', file, () => readFileSync(file, 'utf8')) : undefined,
    realpath: real, readDirectory: () => [], useCaseSensitiveFileNames: true, getCurrentDirectory: () => root,
  };
  function snapshot(run) {
    if (active) return run();
    canonical = new Map(); observations = new Map(); listings = new Map(); resolved = new Map(); safe = new Map(); options = undefined;
    active = true;
    try {
      const result = run();
      for (const [file, value] of observations) if (observe(file).stamp !== value.stamp) {
        checked('changed', file, () => { throw Object.assign(new Error(), { code: 'CHANGED' }); });
      }
      for (const [file, names] of listings) if (JSON.stringify(list(file)) !== JSON.stringify(names)) {
        checked('changed', file, () => { throw Object.assign(new Error(), { code: 'CHANGED' }); });
      }
      return result;
    } finally { active = false; }
  }
  function config() {
    if (!options) {
      const file = path.join(root, 'tsconfig.json'), loaded = ts.readConfigFile(file, host.readFile);
      const parsed = loaded.error ? { errors: [loaded.error] } : ts.parseJsonConfigFileContent(loaded.config, host, root, undefined, file);
      const error = parsed.errors.find(error => error.code !== 18003);
      if (error) throw Object.assign(new Error(), { boundaryCause: `config TS${error.code}: ${displayPath(error.file?.fileName ?? file, root)}` });
      options = parsed.options;
    }
    return options;
  }
  function dependencies(filename) {
    info(filename);
    const source = checked('read', filename, () => readSource(filename));
    const before = dependencyStats.parses, edges = moduleDependencies(source, filename);
    stats.parses += dependencyStats.parses - before;
    return edges;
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
        if (!listings.has(file)) listings.set(file, list(file));
        for (const name of listings.get(file)) if (name.startsWith(filter)) walk(path.join(file, name));
      }
    }
    // Even an existing basename may be only part of a longer segment.
    if (prefix.endsWith(path.sep)) walk(prefix);
    else walk(path.dirname(prefix), path.basename(prefix));
    return [...files].sort();
  }
  function list(file) { return checked('read directory', file, () => readdirSync(file)).sort(); }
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
      if (stop(file) || seen.has(file) || proven.has(file)) return null;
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
    reaches: (file, predicate) => snapshot(() => reaches(file, predicate)), canonical: real };
}
