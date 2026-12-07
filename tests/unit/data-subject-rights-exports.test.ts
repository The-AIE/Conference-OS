/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { publicSurface } from '../../scripts/check-data-subject-rights-split.mjs';
import { missingPinnedCommits } from '../../scripts/lib/pinned-history.mjs';
import baseSurface from '../fixtures/split-base-surfaces/data-subject-rights.json';

/**
 * Public names of src/lib/data-subject-rights at the split base 9b00d21f
 * (the base file, read before the split). Order is source order.
 * The test compares it with that blob's surface in
 * tests/fixtures/split-base-surfaces and fails if this list drifts from it.
 */
const EXPECTED_EXPORTS = [
  'REDACTED_NAME',
  'REDACTED_VOLUNTEER_GRANT_TEXT',
  'VOLUNTEER_WAIVER_ERASURE_MANUAL_REVIEW_ERROR',
  'VolunteerWaiverErasureManualReviewError',
  'DataSubjectRequestType',
  'DataSubjectRequestStatus',
  'DataSubjectDb',
  'DataSubjectTransactionalDb',
  'ERASE_DATA_SUBJECT_TX_TIMEOUT_MS',
  'ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS',
  'normalizeSubjectEmail',
  'isValidSubjectEmail',
  'anonymizeEmail',
  'isAnonymizedEmail',
  'RegistrationPiiSnapshot',
  'isRegistrationErased',
  'registrationErasureUpdate',
  'subjectEmailLookupValues',
  'VolunteerProfilePiiSnapshot',
  'isVolunteerProfileErased',
  'isVolunteerGrantTextRedacted',
  'volunteerErasedAlias',
  'volunteerProfileErasureUpdate',
  'filterExportRowsToSubject',
  'DataSubjectExportBundle',
  'ExportDataSubjectResult',
  'EraseDataSubjectResult',
  'exportDataSubject',
  'eraseDataSubject',
] as const;

function sortedUnique(names: readonly string[], label: string): string[] {
  const sorted = [...names].sort();
  for (let index = 1; index < sorted.length; index += 1) {
    if (sorted[index] === sorted[index - 1]) {
      throw new Error(`${label} lists ${sorted[index]} more than once`);
    }
  }
  return sorted;
}

// The split (#368 / PR #372) was cut from this commit. It is pinned, not the
// current merge-base: after the split merged, a later merge-base no longer has
// src/lib/data-subject-rights.ts, which turned main red (2026-11-24).
const SPLIT_BASE_SHA = '9b00d21f8ccb1622334d1146b2f8059b45c7f120';

/**
 * The base file's public surface, frozen in a fixture so a shallow clone runs
 * every check below. When the pinned commit is present (CI checks out full
 * history), the fixture is re-derived from the blob and must match it.
 */
function splitBaseSurface(): { all: string[]; values: string[]; types: string[] } {
  expect(baseSurface.sha).toBe(SPLIT_BASE_SHA);
  const frozen = { all: baseSurface.all, values: baseSurface.values, types: baseSurface.types };
  const base = gitShowBaseSource();
  if (base) {
    const derived = publicSurface(base.text, 'src/lib/data-subject-rights.ts');
    expect(frozen).toEqual({ all: derived.all, values: derived.values, types: derived.types });
  }
  return frozen;
}

function gitShowBaseSource(): { sha: string; text: string } | null {
  const sha = SPLIT_BASE_SHA;
  // Throws under CI=true: the CI checkout has full history, so the fixture
  // must always be re-derived from the blob there.
  if (missingPinnedCommits([sha]).length > 0) return null;
  let text = '';
  try {
    text = execFileSync('git', ['show', `${sha}:src/lib/data-subject-rights.ts`], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`git show ${sha}:src/lib/data-subject-rights.ts failed: ${message}`);
  }
  if (!text.includes('export ')) {
    throw new Error('base file text has no exports; cannot evaluate the export list');
  }
  return { sha, text };
}

function moduleEntry(): string {
  const file = path.resolve('src/lib/data-subject-rights.ts');
  const index = path.resolve('src/lib/data-subject-rights/index.ts');
  const fileExists = existsSync(file);
  const indexExists = existsSync(index);
  if (fileExists === indexExists) {
    throw new Error(
      fileExists
        ? 'both src/lib/data-subject-rights.ts and src/lib/data-subject-rights/index.ts exist'
        : 'data-subject-rights module entry is missing',
    );
  }
  return fileExists ? file : index;
}

function exportedNamesFromChecker(entryFile: string): string[] {
  const configPath = ts.findConfigFile('./', ts.sys.fileExists, 'tsconfig.json');
  if (!configPath) throw new Error('tsconfig.json not found; cannot evaluate exports');
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error) {
    throw new Error(
      `tsconfig.json unreadable: ${ts.flattenDiagnosticMessageText(read.error.messageText, '\n')}`,
    );
  }
  const parsed = ts.parseJsonConfigFileContent(
    read.config,
    ts.sys,
    path.dirname(configPath),
  );
  const program = ts.createProgram({
    rootNames: [entryFile],
    options: { ...parsed.options, noEmit: true },
  });
  const sourceFile = program.getSourceFile(entryFile);
  if (!sourceFile) throw new Error(`checker did not load ${entryFile}`);
  const checker = program.getTypeChecker();
  const symbol = checker.getSymbolAtLocation(sourceFile);
  if (!symbol) throw new Error(`no module symbol for ${entryFile}; cannot evaluate exports`);
  const exported = checker.getExportsOfModule(symbol);
  if (exported.length === 0) {
    throw new Error(`checker reported no exports for ${entryFile}`);
  }
  return exported.map((item) => item.getName());
}

function assertSourceParsed(sourceFile: ts.SourceFile, fileName: string): void {
  const diagnostics = (sourceFile as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] })
    .parseDiagnostics;
  if (!Array.isArray(diagnostics)) {
    throw new Error(
      `parser reported no diagnostic list for ${fileName}; cannot evaluate syntax`,
    );
  }
  if (diagnostics.length === 0) return;
  throw new Error(
    `cannot parse ${fileName}: ${diagnostics
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
      .join('; ')}`,
  );
}

describe('data-subject-rights public exports', () => {
  // The checker builds a program for the barrel. Under a full vitest run that
  // exceeds the 5s default, so the limit is this test's own budget.
  it('matches the checked-in list to the base-sha file and the live module', async () => {
    const expected = sortedUnique(EXPECTED_EXPORTS, 'checked-in list');
    const surface = splitBaseSurface();
    expect(sortedUnique(surface.all, 'base file')).toEqual(expected);

    const entry = moduleEntry();
    expect(sortedUnique(exportedNamesFromChecker(entry), 'checker')).toEqual(expected);

    let runtimeKeys: string[];
    try {
      runtimeKeys = Object.keys(await import('../../src/lib/data-subject-rights'));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`cannot load data-subject-rights: ${message}`);
    }
    const runtime = sortedUnique(runtimeKeys, 'runtime');
    expect(runtime).toEqual(sortedUnique(surface.values, 'base values'));
    for (const typeName of surface.types) {
      expect(runtime).not.toContain(typeName);
      expect(expected).toContain(typeName);
    }
  }, 30_000);

  it('does not use export *', () => {
    const entry = moduleEntry();
    const text = readFileSync(entry, 'utf8');
    const sourceFile = ts.createSourceFile(
      entry,
      text,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    assertSourceParsed(sourceFile, entry);
    for (const statement of sourceFile.statements) {
      if (ts.isExportDeclaration(statement) && !statement.exportClause) {
        throw new Error(`${entry} uses export *, which is forbidden`);
      }
    }
  });

  it('fails closed when the parser omits its diagnostic list', () => {
    const sourceFile = ts.createSourceFile(
      'x.ts',
      'export const a = 1;\n',
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    delete (sourceFile as { parseDiagnostics?: unknown }).parseDiagnostics;
    expect(() => assertSourceParsed(sourceFile, 'x.ts')).toThrow(/no diagnostic list/);
  });

  it('fails closed when the source does not parse', () => {
    const sourceFile = ts.createSourceFile(
      'x.ts',
      'export const = ;\n',
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    expect(() => assertSourceParsed(sourceFile, 'x.ts')).toThrow(/cannot parse/);
  });
});

const SPLIT_DIR = path.resolve('src/lib/data-subject-rights');
const SPLIT_MODULES = [
  'alias.ts', 'copied-identity.ts', 'coverage-models.ts', 'coverage.ts', 'email-identity.ts', 'email-lookup.ts', 'erase.ts', 'erasure-adapters.ts', 'erasure-discovery.ts', 'erasure-orchestration.ts', 'erasure-pass.ts', 'erasure-plan.ts', 'erasure-verification.ts', 'export-error.ts', 'export-fields.ts', 'export-projection.ts', 'export-read.ts', 'export-serialize.ts', 'export.ts', 'index.ts', 'inventory.ts',
  'paged-scan.ts', 'phone-lookup.ts', 'primary-models.ts', 'receipts.ts', 'redact.ts', 'requests.ts', 'retention.ts', 'subject.ts', 'volunteers.ts',
] as const;
const MODULE_LINE_CAP = 500;

/** Sibling a file may name. index is the barrel; erase and export stay apart. */
const ALLOWED_SIBLINGS: Record<(typeof SPLIT_MODULES)[number], ReadonlySet<string>> = {
  'paged-scan.ts': new Set(),
  'retention.ts': new Set(),
  'copied-identity.ts': new Set(['paged-scan.ts', 'alias.ts', 'redact.ts', 'subject.ts']),
  'alias.ts': new Set(['retention.ts', 'email-lookup.ts', 'email-identity.ts']),
  'coverage-models.ts': new Set(['inventory.ts']),
  'coverage.ts': new Set(['paged-scan.ts', 'copied-identity.ts', 'primary-models.ts', 'alias.ts', 'coverage-models.ts', 'inventory.ts', 'email-lookup.ts', 'redact.ts', 'phone-lookup.ts']),
  'inventory.ts': new Set(),
  'email-identity.ts': new Set(),
  'email-lookup.ts': new Set(['email-identity.ts']),
  'erasure-adapters.ts': new Set(['primary-models.ts', 'coverage-models.ts', 'subject.ts', 'erasure-plan.ts', 'alias.ts']),
  'erasure-discovery.ts': new Set(['paged-scan.ts', 'copied-identity.ts', 'alias.ts', 'coverage.ts', 'coverage-models.ts', 'primary-models.ts', 'email-lookup.ts', 'receipts.ts', 'erasure-plan.ts', 'erasure-adapters.ts', 'subject.ts']),
  'erasure-pass.ts': new Set(['alias.ts', 'requests.ts', 'receipts.ts', 'subject.ts', 'erasure-discovery.ts', 'erasure-adapters.ts']),
  'erasure-plan.ts': new Set(['copied-identity.ts', 'alias.ts', 'coverage.ts', 'coverage-models.ts', 'primary-models.ts', 'redact.ts', 'subject.ts']),
  'primary-models.ts': new Set(['inventory.ts']),
  'phone-lookup.ts': new Set(),
  'redact.ts': new Set(['alias.ts', 'phone-lookup.ts']),
  'requests.ts': new Set(['alias.ts', 'subject.ts', 'receipts.ts']),
  'receipts.ts': new Set(['retention.ts', 'alias.ts', 'email-lookup.ts', 'redact.ts']),
  'subject.ts': new Set(['retention.ts', 'email-identity.ts', 'alias.ts']),
  'volunteers.ts': new Set(['subject.ts', 'alias.ts']),
  'export-error.ts': new Set(),
  'export.ts': new Set(['export-error.ts', 'subject.ts', 'alias.ts', 'receipts.ts', 'export-read.ts', 'export-serialize.ts']),
  'export-serialize.ts': new Set(['coverage-models.ts', 'export-fields.ts', 'export-projection.ts', 'inventory.ts', 'export-read.ts', 'export.ts']),
  // P5 public entry delegates only to the reviewed catalog orchestration.
  'erase.ts': new Set(['erasure-orchestration.ts']),
  'erasure-orchestration.ts': new Set(['retention.ts', 'subject.ts', 'alias.ts', 'receipts.ts', 'requests.ts', 'coverage.ts', 'phone-lookup.ts', 'erasure-discovery.ts', 'erasure-pass.ts', 'erasure-verification.ts']),
  'erasure-verification.ts': new Set(['alias.ts', 'requests.ts', 'erasure-discovery.ts', 'erasure-adapters.ts', 'subject.ts']),
  'export-fields.ts': new Set(['coverage-models.ts']),
  'export-read.ts': new Set(['copied-identity.ts', 'alias.ts', 'coverage.ts', 'erasure-discovery.ts', 'email-lookup.ts', 'export-fields.ts', 'export-projection.ts', 'subject.ts', 'primary-models.ts', 'erasure-adapters.ts']),
  'export-projection.ts': new Set(['alias.ts', 'redact.ts', 'phone-lookup.ts', 'export-fields.ts']),
  'index.ts': new Set(['subject.ts', 'volunteers.ts', 'export.ts', 'erase.ts']),
};

function moduleLineCount(text: string, fileName: string): number {
  if (text.length === 0) {
    throw new Error(`${fileName} is empty; cannot evaluate the 500-line cap`);
  }
  const newlines = text.split('\n').length - 1;
  // A missing trailing newline still holds a last line. Counting only wc -l
  // would let a 501st line hide.
  return text.endsWith('\n') ? newlines : newlines + 1;
}

function splitModuleFiles(): string[] {
  if (!existsSync(SPLIT_DIR)) {
    throw new Error(`${SPLIT_DIR} is missing; cannot evaluate the split layout`);
  }
  let entries: { name: string; isFile: () => boolean }[];
  try {
    entries = readdirSync(SPLIT_DIR, { withFileTypes: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot read ${SPLIT_DIR}: ${message}`);
  }
  for (const entry of entries) {
    if (!entry.isFile()) {
      throw new Error(`${entry.name} in ${SPLIT_DIR} is not a file; cannot evaluate the module set`);
    }
  }
  const names = entries.map((entry) => entry.name).sort();
  const expected = [...SPLIT_MODULES];
  if (names.join('\n') !== expected.join('\n')) {
    throw new Error(
      `module set is [${names.join(', ')}]; expected exactly [${expected.join(', ')}]`,
    );
  }
  return expected;
}

function siblingTargets(specifier: string, fromFile: string): string[] {
  const folder = 'src/lib/data-subject-rights';
  const alias = '@/lib/data-subject-rights';
  let relative: string | null = null;
  if (specifier === alias || specifier === `${alias}/index`) {
    return [...SPLIT_MODULES];
  }
  if (specifier.startsWith(`${alias}/`)) {
    relative = specifier.slice(alias.length + 1);
  } else if (specifier.startsWith('.')) {
    const joined = path.posix.normalize(path.posix.join(folder, specifier));
    if (joined === folder || joined === `${folder}/index`) return [...SPLIT_MODULES];
    if (!joined.startsWith(`${folder}/`)) return [];
    relative = joined.slice(folder.length + 1);
  } else {
    return [];
  }
  relative = relative.replace(/\.(tsx|ts|jsx|mjs|cjs|js)$/, '');
  if (relative.endsWith('/index')) relative = relative.slice(0, -'/index'.length);
  if (relative === '' || relative === 'index') return [...SPLIT_MODULES];
  const fileName = relative.endsWith('.ts') ? relative : `${relative}.ts`;
  if ((SPLIT_MODULES as readonly string[]).includes(fileName)) return [fileName];
  throw new Error(
    `${fromFile} imports ${JSON.stringify(specifier)}, which is not a known data-subject-rights module; cannot evaluate the import graph`,
  );
}

function recordSpecifier(specifier: string, fromFile: string, edges: Set<string>): void {
  for (const target of siblingTargets(specifier, fromFile)) {
    edges.add(target);
  }
}

function literalSpecifier(node: ts.Node, fromFile: string, kind: string): string {
  if (!ts.isStringLiteral(node)) {
    throw new Error(
      `${fromFile} has a non-literal ${kind}; cannot evaluate the import graph`,
    );
  }
  return node.text;
}

function siblingEdges(fileName: string, text: string): Set<string> {
  const sourceFile = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  assertSourceParsed(sourceFile, fileName);
  const edges = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) {
        recordSpecifier(
          literalSpecifier(node.moduleSpecifier, fileName, 'module specifier'),
          fileName,
          edges,
        );
      } else if (ts.isExportDeclaration(node) && !node.exportClause) {
        throw new Error(`${fileName} uses export * with no specifier; cannot evaluate the import graph`);
      }
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      recordSpecifier(
        literalSpecifier(node.moduleReference.expression, fileName, 'import ='),
        fileName,
        edges,
      );
    } else if (ts.isCallExpression(node)) {
      const dynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const dynamicRequire =
        ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if (dynamicImport || dynamicRequire) {
        const arg = node.arguments[0];
        if (!arg) {
          throw new Error(
            `${fileName} has ${dynamicImport ? 'import()' : 'require()'} with no specifier; cannot evaluate the import graph`,
          );
        }
        recordSpecifier(
          literalSpecifier(arg, fileName, dynamicImport ? 'import()' : 'require()'),
          fileName,
          edges,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return edges;
}

function assertAllowedSiblingEdges(fileName: keyof typeof ALLOWED_SIBLINGS, text: string): void {
  const allowed = ALLOWED_SIBLINGS[fileName];
  if (!allowed) throw new Error(`no import rule for ${fileName}; cannot evaluate the import graph`);
  for (const edge of siblingEdges(fileName, text)) {
    if (!allowed.has(edge)) throw new Error(`${fileName} -> ${edge} is not allowed`);
  }
}

describe('data-subject-rights split layout', () => {
  it.each((['copied-identity.ts', 'coverage.ts', 'erasure-adapters.ts', 'erasure-discovery.ts', 'erasure-pass.ts', 'export-read.ts'] as const).flatMap(file =>
    [...ALLOWED_SIBLINGS[file]].map(permitted => ({ file, permitted }))))('$file permits $permitted but never the public eraser', ({ file, permitted }) => {
    const source = `import { allowed } from './${permitted}';`;
    expect(() => assertAllowedSiblingEdges(file, source)).not.toThrow();
    expect(() => assertAllowedSiblingEdges(file, `${source}\nimport { erase } from './erase';`)).toThrow(`${file} -> erase.ts is not allowed`);
  });

  it.each([
    ['subject.ts', 'alias'], ['volunteers.ts', 'alias'],
    ['export.ts', 'alias'], ['export.ts', 'receipts'],
    ['erase.ts', 'erasure-orchestration'],
    ['erasure-orchestration.ts', 'alias'], ['erasure-orchestration.ts', 'receipts'],
    ['requests.ts', 'receipts'], ['receipts.ts', 'alias'], ['receipts.ts', 'email-lookup'],
    ['receipts.ts', 'redact'], ['erasure-orchestration.ts', 'requests'],
  ] as const)('%s permits %s while still rejecting an unlisted sibling', (file, permitted) => {
    const source = `import { allowed } from './${permitted}';`;
    expect(() => assertAllowedSiblingEdges(file, source)).not.toThrow();
    expect(() => assertAllowedSiblingEdges(file, `${source}\nimport { unlisted } from './inventory';`)).toThrow(`${file} -> inventory.ts is not allowed`);
  });

  it.each(['subject', 'volunteers', 'alias', 'receipts', 'requests'])('rejects former inline erasure dependency %s', module => {
    expect(() => assertAllowedSiblingEdges('erase.ts', `import { old } from './${module}';`)).toThrow(`erase.ts -> ${module}.ts is not allowed`);
  });

  it('keeps every module at or under 500 lines and the allowed import edges', () => {
    const files = splitModuleFiles();
    for (const fileName of files) {
      const fullPath = path.join(SPLIT_DIR, fileName);
      let text = '';
      try {
        text = readFileSync(fullPath, 'utf8');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`cannot read ${fileName}: ${message}`);
      }
      const lines = moduleLineCount(text, fileName);
      expect(lines, fileName).toBeLessThanOrEqual(MODULE_LINE_CAP);
      assertAllowedSiblingEdges(fileName as keyof typeof ALLOWED_SIBLINGS, text);
    }
  });
});

it.each(['erasure-orchestration.ts', 'erasure-verification.ts'] as const)('%s permits only its exact verification sibling set', file => {
   for (const dependency of ALLOWED_SIBLINGS[file]) {
     expect(() => assertAllowedSiblingEdges(file, `import { value } from './${dependency.slice(0, -3)}';`)).not.toThrow();
   }
   expect(() => assertAllowedSiblingEdges(file, "import { value } from './volunteers';")).toThrow();
 });

it.each(['export.ts', 'export-error.ts', 'export-serialize.ts', 'receipts.ts'] as const)('%s rejects unlisted dependencies after export activation', file => {
  for (const dependency of ALLOWED_SIBLINGS[file]) expect(() => assertAllowedSiblingEdges(file, `import { value } from './${dependency.slice(0, -3)}';`)).not.toThrow();
  expect(() => assertAllowedSiblingEdges(file, "import { value } from './volunteers';")).toThrow();
});

it.each(['retention.ts', 'paged-scan.ts'])('keeps the pure helper %s free of sibling capabilities', file => {
  expect(() => assertAllowedSiblingEdges(file as keyof typeof ALLOWED_SIBLINGS, "import { erase } from './erase';")).toThrow('is not allowed');
});
