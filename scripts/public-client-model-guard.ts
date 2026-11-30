/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Defence in depth for public 'use client' declarations, not a serialization check.
 * Fixture inventory (files under tests/unit/): G = public-client-model-guard.test.ts;
 * M = public-client-model-guard-mutation.test.ts. Test-title prefixes below identify
 * executable examples; this list does not promise arbitrary TypeScript coverage.
 * Caught shapes:
 * - Whole classified rows, arrays, Omit/Partial, aliases and namespace inheritance
 *   (G: rejects whole; rejects namespace; rejects resolved namespace).
 * - Imported/nested/transitive/cyclic DTOs and re-exports (G: follows local aliases;
 *   terminates cyclic; follows default named star).
 * - Prisma payloads/selects with whole nested relations, delegate/Result returns,
 *   inferred/computed returns and full private-column copies (G: rejects Prisma;
 *   rejects delegate; rejects whole relations; resolves inferred returns;
 *   rejects every row-returning).
 * - Contextual FC/memo/forwardRef/class props and generic bounds/defaults
 *   (G: resolves contextual; inspects generic constraints).
 * - Generated unlisted models and surviving selected-column origins, indexed
 *   columns and payload projections (M: denies every; discovers future; denies unlisted).
 * - Map/ReadonlyMap, Set/ReadonlySet, Record, Promise, arrays/tuples/unions,
 *   generic object/method/callable aliases/interfaces (M: traverses every generic;
 *   rejects whole rows in requested shapes).
 * - Readonly/Partial/Required/Omit mapped containers, instantiated KeyMap/Bag
 *   aliases, inline Map/Set intersections (M: rejects whole rows in mapped
 *   containers; rejects whole rows in inline intersections). Mapped-source argument
 *   discovery uses TypeScript's internal modifiersType; fixtures pin that behavior.
 * - Unresolved-name/import diagnostics 2304/2305/2307/2694 fail closed
 *   (M: distinguishes public DTOs); other type errors belong to typecheck.
 * Safe Pick DTOs and Readonly<Pick<...>> remain accepted (M: rejects whole rows in).
 * Known NOT caught: direct method returns on prop objects and children callback
 * parameters/returns without retained generic arguments; origins erased through
 * any/unknown or casts; runtime-assembled props; server-parent spreads hidden by
 * narrower DTOs; erased scalar origins and isolated private fields of classified
 * models. Typecheck handles other type errors. The explicit DTOs and exhaustive
 * sentinel tests in public-row-allowlists.test.ts for registration, both virtual
 * layouts and v1 event detail, plus code review, are the controls for these gaps.
 */
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import ts from 'typescript';
import { Prisma } from '@prisma/client';
import { privateColumns, publicColumns } from './public-row-contract';

const configPath = resolve('tsconfig.json');
const config = ts.readConfigFile(configPath, ts.sys.readFile);
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
const modelFile = resolve('__public_models.ts');
// Reuse parsed dependency files across fixtures; each Program still resolves its own types.
const sourceCache = new Map<string, ts.SourceFile>();
export function createGuard(files: string[], overlays: Record<string, string> = {}) {
  const modelSource = Object.values(Prisma.ModelName).map(model => `type ${model} = import('@prisma/client').${model};`).join('\n');
  const virtual = new Map(Object.entries(overlays).map(([file, text]) => [resolve(file), text]));
  virtual.set(modelFile, modelSource);
  const host = ts.createCompilerHost(options);
  const read = host.readFile.bind(host);
  const exists = host.fileExists.bind(host);
  host.fileExists = file => virtual.has(resolve(file)) || exists(file);
  host.readFile = file => virtual.get(resolve(file)) ?? read(file);
  host.getSourceFile = (file, languageVersion) => {
    const text = host.readFile(file);
    if (text === undefined) return undefined;
    const cached = sourceCache.get(file);
    if (!virtual.has(resolve(file)) && cached?.text === text) return cached;
    const source = ts.createSourceFile(file, text, languageVersion, true);
    if (!virtual.has(resolve(file))) sourceCache.set(file, source);
    return source;
  };
  // Virtual nested fixture directories also participate in TypeScript module resolution.
  const directoryExists = host.directoryExists?.bind(host);
  host.directoryExists = dir => [...virtual.keys()].some(file => file.startsWith(resolve(dir) + '/')) || !!directoryExists?.(dir);
  const program = ts.createProgram([...files.map(file => resolve(file)), modelFile], options, host);
  const checker = program.getTypeChecker();
  const modelTypes = new Map(program.getSourceFile(modelFile)!.statements.filter(ts.isTypeAliasDeclaration)
    .map(node => [node.name.text, checker.getTypeFromTypeNode(node.type)]));
  // Declaration identity distinguishes a selected model column from an unrelated
  // DTO with common names such as id/name. Pick, Partial and Prisma selects retain it.
  const deniedDeclarations = new Map<ts.Declaration, string>();
  const deniedPayloads = new Map<ts.Declaration, string>();
  for (const [model, type] of modelTypes) {
    if (Object.hasOwn(publicColumns, model)) continue;
    for (const property of type.getProperties()) {
      for (const declaration of property.declarations ?? []) {
        deniedDeclarations.set(declaration, model);
        for (const statement of declaration.getSourceFile().statements) {
          if (ts.isTypeAliasDeclaration(statement) && statement.name.text === `${model}GetPayload`) deniedPayloads.set(statement, model);
        }
      }
    }
  }
  function indexedColumn(node: ts.Node, seen = new Set<ts.Node>()): string | undefined {
    if (seen.has(node)) return;
    seen.add(node);
    if (ts.isIndexedAccessTypeNode(node)) {
      for (const property of checker.getTypeFromTypeNode(node.objectType).getProperties()) {
        for (const declaration of property.declarations ?? []) {
          const model = deniedDeclarations.get(declaration);
          if (model) return model;
        }
      }
    }
    if (ts.isTypeReferenceNode(node) || (ts.isImportTypeNode(node) && node.qualifier)) {
      let symbol = checker.getSymbolAtLocation(ts.isTypeReferenceNode(node) ? node.typeName : node.qualifier!);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      for (const declaration of symbol?.declarations ?? []) {
        const payload = deniedPayloads.get(declaration);
        if (payload && checker.getTypeFromTypeNode(node).getProperties().length) return payload;
        if (ts.isTypeAliasDeclaration(declaration)) {
          const model = indexedColumn(declaration.type, seen);
          if (model) return model;
        }
      }
    }
    // Only follow the resulting scalar annotation, not inputs to mapped projections.
    if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node) || ts.isParenthesizedTypeNode(node)) {
      return ts.forEachChild(node, child => indexedColumn(child, seen));
    }
  }
  function containsRow(type: ts.Type, seen = new Set<ts.Type>()): string | undefined {
    if (seen.has(type)) return;
    seen.add(type);
    if (type.flags & ts.TypeFlags.TypeParameter) {
      for (const bound of [type.getConstraint(), type.getDefault()]) {
        const model = bound && containsRow(bound, seen);
        if (model) return model;
      }
      return;
    }
    if (type.isUnionOrIntersection()) {
      for (const item of type.types) { const model = containsRow(item, seen); if (model) return model; }
      if (type.isUnion()) return;
    }
    if (!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return;
    for (const property of type.getProperties()) {
      for (const declaration of property.declarations ?? []) {
        const model = deniedDeclarations.get(declaration) ??
          (ts.isPropertySignature(declaration) && declaration.type ? indexedColumn(declaration.type) : undefined);
        if (model) return model;
      }
    }
    for (const [model, fields] of Object.entries(privateColumns)) {
      if (fields.length && fields.every(field => {
        const property = type.getProperty(field);
        const expected = modelTypes.get(model)!.getProperty(field);
        if (!property || !expected) return false;
        const actualType = checker.getNonNullableType(checker.getTypeOfSymbol(property));
        const expectedType = checker.getNonNullableType(checker.getTypeOfSymbol(expected));
        // Query filter objects have the same keys but incompatible column values.
        return !(actualType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) &&
          checker.isTypeAssignableTo(actualType, expectedType);
      })) return model;
    }
    const nested = [
      ...((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(type as ts.TypeReference) : []),
      ...((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped ? [] : type.aliasTypeArguments ?? []),
      ...checker.getIndexInfosOfType(type).map(info => info.type),
    ];
    // getProperties above resolves TypeScript's internal mapped source, including
    // instantiated aliases (KeyMap<T>). Walk its arguments, not the whole source:
    // walking Event itself would incorrectly reject Pick<Event, 'id' | 'name'>.
    const mappedSources = new Set<ts.Type>();
    let source = type;
    while ((source as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped && !mappedSources.has(source)) {
      mappedSources.add(source);
      const mappedSource = (source as ts.ObjectType & { modifiersType?: ts.Type }).modifiersType;
      if (!mappedSource) break;
      source = mappedSource;
      source.getProperties();
      if ((source as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) nested.push(...checker.getTypeArguments(source as ts.TypeReference));
      if (!((source as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped)) nested.push(...source.aliasTypeArguments ?? []);
    }
    const promised = checker.getAwaitedType(type);
    if (promised && promised !== type) nested.push(promised);
    // Callable values are not serialized rows; do not inspect their implementations here.
    if (!checker.getSignaturesOfType(type, ts.SignatureKind.Call).length) {
      nested.push(...type.getProperties().map(property => checker.getTypeOfSymbol(property)));
    }
    for (const child of nested) { const model = containsRow(child, seen); if (model) return model; }
  }
  const resolvedRows = new Map<ts.Type, string | undefined>();
  function rowModel(type: ts.Type) {
    if (resolvedRows.has(type)) return resolvedRows.get(type);
    const seen = new Set<ts.Type>();
    const model = containsRow(type, seen);
    // A complete traversal with no finding proves every visited node safe. For a
    // positive result only cache the root: unrelated visited siblings may be safe.
    if (!model) for (const visited of seen) resolvedRows.set(visited, undefined);
    resolvedRows.set(type, model);
    return model;
  }
  return (file: string): string[] => {
    const source = program.getSourceFile(resolve(file));
    if (!source || !source.statements.some(node => ts.isExpressionStatement(node) &&
      ts.isStringLiteral(node.expression) && node.expression.text === 'use client')) return [];
    const found = new Set<string>();
    const inspect = (node: ts.Node) => {
      const model = rowModel(checker.getTypeAtLocation(node));
      if (model) found.add(`${relative(process.cwd(), resolve(file))}:${model}`);
    };
    function inspectComponent(type: ts.Type) {
      for (const kind of [ts.SignatureKind.Call, ts.SignatureKind.Construct]) {
        for (const signature of checker.getSignaturesOfType(type, kind)) {
          const parameter = signature.parameters[0];
          const model = parameter && rowModel(checker.getTypeOfSymbol(parameter));
          if (model) found.add(`${relative(process.cwd(), resolve(file))}:${model}`);
        }
      }
    }
    const inspectedExports = new Set<ts.Symbol>();
    function inspectExport(symbol: ts.Symbol | undefined) {
      if (!symbol || inspectedExports.has(symbol)) return;
      inspectedExports.add(symbol);
      if (symbol.flags & ts.SymbolFlags.Alias) return inspectExport(checker.getAliasedSymbol(symbol));
      if (symbol.flags & ts.SymbolFlags.Module) {
        for (const exported of checker.getExportsOfModule(symbol)) inspectExport(exported);
      }
      if (symbol.flags & ts.SymbolFlags.Value) inspectComponent(checker.getTypeOfSymbol(symbol));
    }
    function visit(node: ts.Node) {
      if (ts.isIndexedAccessTypeNode(node) || ts.isTypeReferenceNode(node) || ts.isImportTypeNode(node)) {
        const model = indexedColumn(node);
        if (model) found.add(`${relative(process.cwd(), resolve(file))}:${model}`);
      }
      if (ts.isExportDeclaration(node) && !node.isTypeOnly) {
        if (node.exportClause && ts.isNamedExports(node.exportClause)) {
          for (const exported of node.exportClause.elements) {
            if (!exported.isTypeOnly) inspectExport(checker.getSymbolAtLocation(exported.name));
          }
        } else if (node.moduleSpecifier) {
          const exportModule = checker.getSymbolAtLocation(node.moduleSpecifier);
          if (exportModule) for (const exported of checker.getExportsOfModule(exportModule)) {
            // export * omits default; export * as Namespace includes it.
            if (node.exportClause || exported.name !== 'default') inspectExport(exported);
          }
        }
      }
      // Also check local DTO declarations: unused unsafe DTOs should not become future props.
      if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node)) inspect(node);
      if (ts.isVariableDeclaration(node) || ts.isExportAssignment(node)) {
        const value = ts.isVariableDeclaration(node) ? node.name : node.expression;
        const symbol = checker.getSymbolAtLocation(value);
        if (symbol) inspectExport(symbol);
        else inspectComponent(checker.getTypeAtLocation(value));
      }
      if (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
        for (const parameter of node.parameters) inspect(parameter);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    if (program.getSemanticDiagnostics(source).some(error => [2304, 2305, 2307, 2694].includes(error.code))) {
      found.add(`${relative(process.cwd(), resolve(file))}:unresolved-type`);
    }
    return [...found];
  };
}
export function findings(file: string, text = readFileSync(file, 'utf8'), overlays: Record<string, string> = {}) {
  return createGuard([file], { ...overlays, [file]: text })(file);
}
