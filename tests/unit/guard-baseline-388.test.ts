/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The-AIE/Conference-OS#388 — the 57 organizer, setup, and remaining
 * baseline rows. Each (a)/(d) export is clean under analyzeSource, and a
 * database await inserted before its guard is reported. The parser must
 * still accept the mutated source. submitBugReportAction is (c): a public
 * marker, an allowlisted return shape, and writes only the caller's new
 * BugReport row (plus that row's GitHub mirror URL).
 *
 * Declaration count is RESOLVED.length (57). The baseline started at 116
 * entries on c0bb334a. This branch removed these 57. Main's #397 removed
 * the other 59 public entries. checkRepository on the merged tree reports
 * an empty list, so none of these 57 remain and nothing else is listed.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import baselineJson from '../../scripts/server-action-guards.baseline.json';
import {
  analyzeSource as analyzeSourceUntyped,
  assessFunction as assessFunctionUntyped,
  reconcileBaseline as reconcileBaselineUntyped,
} from '../../scripts/check-server-action-guards.mjs';

const repoRoot = process.cwd();

type GuardViolation = { function: string; code: string; detail: string };
type AnalyzeResult = {
  fatal: Array<{ code: string; detail?: string; function?: string }>;
  violations: GuardViolation[];
};
type AssessResult = {
  fatal: Array<{ code: string; detail?: string }>;
  problem: { code: string; detail: string } | null;
};

function analyzeSource(fileName: string, text: string): AnalyzeResult {
  return analyzeSourceUntyped(fileName, text) as AnalyzeResult;
}

function assessFunction(fileName: string, text: string, functionName: string): AssessResult {
  return assessFunctionUntyped(fileName, text, functionName) as AssessResult;
}

function reconcileBaseline(
  violations: GuardViolation[],
  entries: Array<{ file: string; function: string }>,
): { ok: boolean; stale: Array<{ file: string; function: string }> } {
  return reconcileBaselineUntyped(violations, entries) as {
    ok: boolean;
    stale: Array<{ file: string; function: string }>;
  };
}

const RESOLVED: ReadonlyArray<{ file: string; function: string }> = [
  { file: 'src/app/(admin)/organizer/admin/mcp-access/actions.ts', function: 'revokeMcpConnectionAction' },
  { file: 'src/app/(admin)/organizer/admin/mcp-access/actions.ts', function: 'saveMcpSignInLifetimeAction' },
  { file: 'src/app/(admin)/organizer/admin/mcp-access/actions.ts', function: 'signOutMcpEverywhereAction' },
  { file: 'src/app/(admin)/organizer/admin/users/actions.ts', function: 'addOrganizerAction' },
  { file: 'src/app/(admin)/organizer/admin/users/actions.ts', function: 'changeEventRoleAction' },
  { file: 'src/app/(admin)/organizer/admin/users/actions.ts', function: 'refreshAccessDirectoryAction' },
  { file: 'src/app/(admin)/organizer/admin/users/actions.ts', function: 'removeEventMembershipAction' },
  { file: 'src/app/(admin)/organizer/admin/users/actions.ts', function: 'searchAccessAction' },
  { file: 'src/app/(admin)/organizer/admin/users/actions.ts', function: 'setMcpAccessAction' },
  { file: 'src/app/(admin)/organizer/admin/users/actions.ts', function: 'setSiteAdminAction' },
  { file: 'src/app/(admin)/organizer/bug-reports/actions.ts', function: 'getQaPageFeedbackAction' },
  { file: 'src/app/(admin)/organizer/bug-reports/actions.ts', function: 'submitBugReportAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/cfp/reviewer-actions.ts', function: 'addCfpReviewer' },
  { file: 'src/app/(admin)/organizer/events/[slug]/cfp/reviewer-actions.ts', function: 'removeCfpReviewer' },
  { file: 'src/app/(admin)/organizer/events/[slug]/integrations/actions.ts', function: 'pushEventToCrmAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/integrations/actions.ts', function: 'saveEventIntegrationConfigAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/integrations/actions.ts', function: 'setEventIntegrationEnabledAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/integrations/actions.ts', function: 'testMondayConnectionAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/messaging/actions.ts', function: 'sendBroadcast' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/actions.ts', function: 'createProjectAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/actions.ts', function: 'createTaskAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/actions.ts', function: 'deleteTaskAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/actions.ts', function: 'moveTaskAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/actions.ts', function: 'setProjectStatusAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/actions.ts', function: 'updateProjectAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/actions.ts', function: 'updateTaskAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/milestone-actions.ts', function: 'createMilestoneAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/milestone-actions.ts', function: 'deleteMilestoneAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/milestone-actions.ts', function: 'rescheduleTaskDatesAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/milestone-actions.ts', function: 'updateMilestoneAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/plan-actions.ts', function: 'acknowledgePlanFigureAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/plan-actions.ts', function: 'markPlanOfRecordAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/plan-actions.ts', function: 'recordPlanDocumentAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/plan-actions.ts', function: 'supersedeTaskAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/playbook-actions.ts', function: 'createProjectFromPlaybookAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/playbook-actions.ts', function: 'previewPlaybookAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/playbook-actions.ts', function: 'saveProjectAsTemplateAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/task-collab-actions.ts', function: 'addTaskNoteAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/task-collab-actions.ts', function: 'deleteTaskAttachmentAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/projects/task-collab-actions.ts', function: 'listTaskCollabAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/recap/actions.ts', function: 'exportRecapsForBeehiiv' },
  { file: 'src/app/(admin)/organizer/events/[slug]/recap/actions.ts', function: 'generateSessionRecaps' },
  { file: 'src/app/(admin)/organizer/events/[slug]/recap/actions.ts', function: 'updateSessionRecap' },
  { file: 'src/app/(admin)/organizer/events/[slug]/reports/report-actions.ts', function: 'previewReportAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/segments/actions.ts', function: 'createSegmentAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/segments/actions.ts', function: 'deleteSegmentAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/segments/actions.ts', function: 'previewSegmentCountAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/segments/actions.ts', function: 'pushSegmentToCrmAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/segments/actions.ts', function: 'querySegmentMatchesAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/segments/actions.ts', function: 'updateSegmentAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/volunteers/program-actions.ts', function: 'getOrganizerVolunteerProgramAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/volunteers/program-actions.ts', function: 'saveVolunteerProgramAction' },
  { file: 'src/app/(admin)/organizer/events/[slug]/volunteers/program-actions.ts', function: 'selectCurrentVolunteerWaiverVersionAction' },
  { file: 'src/app/setup/actions.ts', function: 'checkAdminExists' },
  { file: 'src/app/setup/actions.ts', function: 'claimAdminRole' },
  { file: 'src/app/setup/actions.ts', function: 'getFirstRunStatus' },
  { file: 'src/app/setup/actions.ts', function: 'getSetupHardeningReport' },
];

const PUBLIC_ACTION = 'submitBugReportAction';
const BUGS = 'src/app/(admin)/organizer/bug-reports/actions.ts';
const RETURN_FIELDS = new Set(['success', 'id', 'error', 'reason']);

function read(rel: string): string {
  return readFileSync(join(repoRoot, rel), 'utf8');
}

function assertParses(source: string, fileName: string): void {
  const file = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  ) as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] };
  if (!file.parseDiagnostics) {
    throw new Error(`${fileName} parser produced no diagnostics list — cannot evaluate`);
  }
  expect(file.parseDiagnostics).toEqual([]);
}

/** Insert a database await as the first statement of an exported function body. */
function insertDatabaseAwait(source: string, name: string): string {
  const file = ts.createSourceFile(
    `${name}.ts`,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  let fn: ts.FunctionDeclaration | undefined;
  function visit(node: ts.Node): void {
    if (
      ts.isFunctionDeclaration(node) &&
      node.name?.text === name &&
      node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      fn = node;
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (!fn?.body) throw new Error(`${name} has no body — cannot evaluate the mutation`);
  const brace = fn.body.getStart(file);
  if (source[brace] !== '{') {
    throw new Error(`${name} body does not start at a brace — cannot evaluate the mutation`);
  }
  const statement = 'await prisma.event.findFirst({ where: { id: "evt_mutation" } });';
  return `${source.slice(0, brace + 1)}\n  ${statement}\n${source.slice(brace + 1)}`;
}

function exportedFunction(source: string, name: string): ts.FunctionDeclaration {
  const file = ts.createSourceFile('action.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let found: ts.FunctionDeclaration | undefined;
  function visit(node: ts.Node): void {
    if (
      ts.isFunctionDeclaration(node) &&
      node.name?.text === name &&
      node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      found = node;
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (!found?.body) throw new Error(`${name} is not an exported function — cannot evaluate`);
  return found;
}

function returnFieldSets(fn: ts.FunctionDeclaration): string[][] {
  const sets: string[][] = [];
  function visit(node: ts.Node): void {
    if (ts.isReturnStatement(node) && node.expression && ts.isObjectLiteralExpression(node.expression)) {
      sets.push(
        node.expression.properties.map((property) => {
          if (ts.isSpreadAssignment(property)) return `...${property.expression.getText()}`;
          if (ts.isShorthandPropertyAssignment(property) || ts.isPropertyAssignment(property)) {
            return property.name.getText();
          }
          return property.getText();
        }),
      );
    }
    ts.forEachChild(node, visit);
  }
  visit(fn);
  return sets;
}

function returnsOnlyAllowlist(source: string, name: string): boolean {
  const sets = returnFieldSets(exportedFunction(source, name));
  if (sets.length === 0) return false;
  return sets.every((fields) => fields.every((field) => RETURN_FIELDS.has(field)));
}

type BugWrite = { method: string; argsText: string };

function bugReportWrites(source: string, name: string): BugWrite[] {
  const fn = exportedFunction(source, name);
  const writes: BugWrite[] = [];
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText();
      if (callee.startsWith('prisma.')) {
        const method = callee.startsWith('prisma.bugReport.')
          ? callee.slice('prisma.bugReport.'.length)
          : `other:${callee}`;
        writes.push({ method, argsText: node.arguments.map((argument) => argument.getText()).join('\n') });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(fn);
  return writes;
}

/** create of a new row, or update of that row's githubIssueUrl only. */
function writesOwnSubmissionOnly(writes: BugWrite[]): boolean {
  if (writes.length === 0) return false;
  return writes.every((write) => {
    if (write.method === 'create') return true;
    if (write.method !== 'update') return false;
    return (
      write.argsText.includes('where: { id: created.id }') &&
      write.argsText.includes('githubIssueUrl:') &&
      !write.argsText.includes('reporterEmail') &&
      !write.argsText.includes('reporterClerkId') &&
      !write.argsText.includes('reporterName')
    );
  });
}

describe('issue 388 resolved guard entries', () => {
  test('declaration count is 57 and those rows left the baseline', () => {
    expect(RESOLVED).toHaveLength(57);
    const names = new Set(RESOLVED.map((entry) => `${entry.file}\0${entry.function}`));
    expect(names.size).toBe(57);
    const entries = (baselineJson as { entries: Array<{ file: string; function: string }> }).entries;
    expect(entries).toEqual([]);
    for (const entry of entries) {
      expect(names.has(`${entry.file}\0${entry.function}`)).toBe(false);
    }
  });

  test('each guarded export is clean, and a database await before the guard is a violation that still parses', () => {
    const byFile = new Map<string, string[]>();
    for (const entry of RESOLVED) {
      if (entry.function === PUBLIC_ACTION) continue;
      const names = byFile.get(entry.file) ?? [];
      names.push(entry.function);
      byFile.set(entry.file, names);
    }

    let checked = 0;
    for (const [file, names] of byFile) {
      const source = read(file);
      const clean = analyzeSource(file, source);
      if (clean.fatal.length > 0) {
        throw new Error(`${file} cannot be evaluated: ${JSON.stringify(clean.fatal)}`);
      }
      for (const name of names) {
        expect(clean.violations.find((violation) => violation.function === name), name).toBeUndefined();
        const assessed = assessFunction(file, source, name);
        expect(assessed.fatal, name).toEqual([]);
        expect(assessed.problem, name).toBeNull();

        const mutated = insertDatabaseAwait(source, name);
        expect(mutated).not.toBe(source);
        assertParses(mutated, file);
        const result = analyzeSource(file, mutated);
        expect(result.fatal, name).toEqual([]);
        const hit = result.violations.find((violation) => violation.function === name);
        if (!hit) {
          throw new Error(`${name} mutation was not reported — cannot treat that as guarded`);
        }
        expect(hit.code, name).toBe('unguarded-await');
        checked += 1;
      }
    }
    expect(checked).toBe(56);
  });

  test('a resolved setup action left on the baseline is stale', () => {
    const file = 'src/app/setup/actions.ts';
    const result = analyzeSource(file, read(file));
    expect(result.fatal).toEqual([]);
    expect(result.violations.find((violation) => violation.function === 'checkAdminExists')).toBeUndefined();
    const reconciled = reconcileBaseline(result.violations, [
      { file, function: 'checkAdminExists' },
    ]);
    expect(reconciled.ok).toBe(false);
    expect(reconciled.stale).toEqual([{ file, function: 'checkAdminExists' }]);
  });

  test('submitBugReportAction returns only the allowlist and writes only the new row', () => {
    const source = read(BUGS);
    const clean = analyzeSource(BUGS, source);
    expect(clean.fatal).toEqual([]);
    expect(clean.violations.find((violation) => violation.function === PUBLIC_ACTION)).toBeUndefined();
    expect(returnsOnlyAllowlist(source, PUBLIC_ACTION)).toBe(true);
    const writes = bugReportWrites(source, PUBLIC_ACTION);
    expect(writes.map((write) => write.method).sort()).toEqual(['create', 'update']);
    expect(writesOwnSubmissionOnly(writes)).toBe(true);

    const extraField = source.replace(
      'return { success: true, id: created.id };',
      'return { success: true, id: created.id, reporterEmail: created.reporterEmail };',
    );
    expect(extraField).not.toBe(source);
    assertParses(extraField, BUGS);
    expect(returnsOnlyAllowlist(extraField, PUBLIC_ACTION)).toBe(false);

    const extraWrite = source.replace(
      'data: { githubIssueUrl: mirrored.url },',
      'data: { githubIssueUrl: mirrored.url, reporterEmail: "other@example.com" },',
    );
    expect(extraWrite).not.toBe(source);
    assertParses(extraWrite, BUGS);
    expect(writesOwnSubmissionOnly(bugReportWrites(extraWrite, PUBLIC_ACTION))).toBe(false);

    const markerGone = source.replace(/\/\/ server-action-guard: public[^\n]*\n/, '');
    expect(markerGone).not.toBe(source);
    assertParses(markerGone, BUGS);
    const unmarked = analyzeSource(BUGS, markerGone);
    expect(unmarked.fatal).toEqual([]);
    expect(unmarked.violations.find((violation) => violation.function === PUBLIC_ACTION)?.code).toBe(
      'unguarded-await',
    );
  });
});
