/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import * as rights from '../../src/lib/data-subject-rights';
import { publicSurface } from '../../scripts/check-data-subject-rights-split.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript') as typeof import('typescript');

/**
 * Public names of src/lib/data-subject-rights at merge-base 9b00d21f
 * (the base file, read before the split). Order is source order.
 * The test re-reads that blob and fails if this list drifts from it.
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

function gitShowBaseSource(): { sha: string; text: string } {
  let sha = '';
  try {
    sha = execFileSync('git', ['merge-base', 'HEAD', 'origin/main'], {
      encoding: 'utf8',
    }).trim();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`git merge-base HEAD origin/main failed: ${message}`);
  }
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`merge-base did not return a full sha: ${JSON.stringify(sha)}`);
  }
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

describe('data-subject-rights public exports', () => {
  it('matches the checked-in list to the base-sha file and the live module', () => {
    const expected = sortedUnique(EXPECTED_EXPORTS, 'checked-in list');
    const base = gitShowBaseSource();
    const surface = publicSurface(base.text, 'src/lib/data-subject-rights.ts');
    expect(sortedUnique(surface.all, 'base file')).toEqual(expected);

    const entry = moduleEntry();
    expect(sortedUnique(exportedNamesFromChecker(entry), 'checker')).toEqual(expected);

    const runtime = sortedUnique(Object.keys(rights), 'runtime');
    expect(runtime).toEqual(sortedUnique(surface.values, 'base values'));
    for (const typeName of surface.types) {
      expect(runtime).not.toContain(typeName);
      expect(expected).toContain(typeName);
    }
  });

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
    const diagnostics = sourceFile.parseDiagnostics ?? [];
    if (diagnostics.length > 0) {
      throw new Error(
        `cannot parse ${entry}: ${diagnostics
          .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
          .join('; ')}`,
      );
    }
    for (const statement of sourceFile.statements) {
      if (ts.isExportDeclaration(statement) && !statement.exportClause) {
        throw new Error(`${entry} uses export *, which is forbidden`);
      }
    }
  });
});
