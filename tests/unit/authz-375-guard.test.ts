/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * The-AIE/Conference-OS#375 — per-export authorization port for the
 * site-wide organizer trees (part 5). Exact refs use the auth-matrix
 * splitter (`exportedFunctionBodies`). Whether an export is guarded is
 * `analyzeSource` / `assessFunction` from
 * scripts/check-server-action-guards.mjs. That checker sees
 * `export const f = async () => ...`, which the regex splitter misses,
 * and it rejects a guard inside `if (false)`, which the regex first-await
 * accepts. A fatal parse throws. "Cannot evaluate" is not "guarded".
 *
 * `events/[slug]/` is not scanned. Part 4 (#374) is unmerged on this
 * base, so that tree still calls `requireAdmin(`. This PR does not edit
 * it. `requireAdminApi(` is a different function and is not a hit.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import baselineJson from '../../scripts/server-action-guards.baseline.json';
import {
  analyzeSource as analyzeSourceUntyped,
  assessFunction as assessFunctionUntyped,
} from '../../scripts/check-server-action-guards.mjs';

const repoRoot = process.cwd();

type GuardViolation = {
  function: string;
  code: string;
  detail: string;
};

type AnalyzeResult = {
  fatal: Array<{ code: string; detail?: string; function?: string }>;
  violations: GuardViolation[];
  actions: string[];
};

type AssessResult = {
  fatal: Array<{ code: string; detail?: string }>;
  problem: { code: string; detail: string } | null;
};

type Fn = { name: string; body: string };
type GuardRecord = { body: RegExp; first: RegExp };

function analyzeSource(fileName: string, text: string): AnalyzeResult {
  return analyzeSourceUntyped(fileName, text) as AnalyzeResult;
}

function assessFunction(fileName: string, text: string, functionName: string): AssessResult {
  return assessFunctionUntyped(fileName, text, functionName) as AssessResult;
}

const BASELINE_KEYS = new Set(
  (baselineJson as { entries: Array<{ file: string; function: string }> }).entries.map(
    (entry) => `${entry.file}\0${entry.function}`,
  ),
);

/** Call to `requireAdmin`, not `requireAdminApi` or `requireAdminOr…`. */
const REQUIRE_ADMIN_CALL = /(?<![\w])requireAdmin\s*\(/;

const SITE: GuardRecord = {
  body: /await requireSiteAdmin\(\s*\)/,
  first: /await requireSiteAdmin\(\s*\)/,
};

const ADMIN = 'src/app/(admin)/organizer/admin';
const VENUES = 'src/app/(admin)/organizer/venues';
const REVIEWS = 'src/app/(admin)/organizer/reviews';
const BUGS = 'src/app/(admin)/organizer/bug-reports';
const ORG = 'src/app/(admin)/organizer/organization';
const COMPLIANCE = 'src/app/(admin)/organizer/compliance';
const LEGAL = 'src/app/(admin)/organizer/legal';
const SUPPORT = 'src/app/(admin)/organizer/support';
const SEARCH = 'src/app/(admin)/organizer/search';
const HEALTH = 'src/app/(admin)/organizer/health';
const EVENTS_NEW = 'src/app/(admin)/organizer/events/new';

/**
 * Site-wide trees this PR ports. `events/[slug]` is part 4 (#374, unmerged
 * on this base) and is absent. `events/new` is the only events path this
 * PR ports; the parent `events/` directory still contains `[slug]`.
 */
const TREES = [
  ADMIN,
  VENUES,
  REVIEWS,
  BUGS,
  ORG,
  COMPLIANCE,
  LEGAL,
  SUPPORT,
  SEARCH,
  HEALTH,
  EVENTS_NEW,
];

/**
 * Files whose `requireAdmin()` calls this PR replaced. Every exported
 * function in these files is checked. Other `'use server'` files in the
 * trees keep their existing gates (`requireAuthorized`, `requireAdminApi`)
 * and are only checked for a new `requireAdmin(` and for parser
 * violations outside the baseline.
 */
const PORTED_FILES = [
  `${ADMIN}/announcement/actions.ts`,
  `${ADMIN}/announcement/page.tsx`,
  `${ADMIN}/badges/actions.ts`,
  `${ADMIN}/demo-mode/page.tsx`,
  `${ADMIN}/esp/actions.ts`,
  `${ADMIN}/esp/page.tsx`,
  `${ADMIN}/integrations/page.tsx`,
  `${ADMIN}/karma/actions.ts`,
  `${ADMIN}/karma/page.tsx`,
  `${ADMIN}/qa-mode/actions.ts`,
  `${ADMIN}/qa-mode/page.tsx`,
  `${ADMIN}/test-mode/actions.ts`,
  `${ADMIN}/test-mode/page.tsx`,
  `${VENUES}/actions.ts`,
  `${REVIEWS}/actions.ts`,
  `${REVIEWS}/page.tsx`,
  `${BUGS}/actions.ts`,
  `${BUGS}/page.tsx`,
  `${ORG}/actions.ts`,
  `${ORG}/page.tsx`,
  `${COMPLIANCE}/data-requests/actions.ts`,
  `${COMPLIANCE}/data-requests/page.tsx`,
  `${LEGAL}/actions.ts`,
  `${LEGAL}/page.tsx`,
  `${SUPPORT}/sponsors/actions.ts`,
  `${SEARCH}/page.tsx`,
  `${HEALTH}/page.tsx`,
  `${EVENTS_NEW}/actions.ts`,
];

/**
 * Per-file, per-export ref overrides. A ported export with no override
 * must call `requireSiteAdmin()`.
 */
const VENUES_ACTIONS = `${VENUES}/actions.ts`;
const REVIEWS_ACTIONS = `${REVIEWS}/actions.ts`;
const BUGS_ACTIONS = `${BUGS}/actions.ts`;
const ORG_ACTIONS = `${ORG}/actions.ts`;
const COMPLIANCE_ACTIONS = `${COMPLIANCE}/data-requests/actions.ts`;
const LEGAL_ACTIONS = `${LEGAL}/actions.ts`;
const SUPPORT_ACTIONS = `${SUPPORT}/sponsors/actions.ts`;
const SEARCH_PAGE = `${SEARCH}/page.tsx`;
const HEALTH_PAGE = `${HEALTH}/page.tsx`;
const EVENTS_NEW_ACTIONS = `${EVENTS_NEW}/actions.ts`;

/**
 * Exports the checker cannot see a guard on, so they stay in the baseline.
 * A skip is not a pass: each name must still be a baseline entry, and its
 * body must not contain a ported guard. #388 emptied this map. Putting a
 * resolved export back here to dodge the ported check fails the membership
 * assertion below, because those names are no longer baseline entries.
 */
const UNPORTED_EXPORTS: Record<string, readonly string[]> = {};

/**
 * Intentionally public actions. They are not site-admin ports and they
 * must not stay on the baseline. The checker, not this list, decides
 * whether the public marker is valid. A listed name the checker still
 * flags is a violation.
 */
const PUBLIC_EXPORTS: Record<string, readonly string[]> = {
  [BUGS_ACTIONS]: ['submitBugReportAction'],
};

function refGuard(source: string): GuardRecord {
  const pattern = new RegExp(source);
  return { body: pattern, first: pattern };
}

const GUARD_OVERRIDES: Record<string, Record<string, GuardRecord>> = {
  [VENUES_ACTIONS]: {
    updateRoom: refGuard(
      String.raw`await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*resource:\s*'room'\s*,\s*id:\s*input\.id\s*\}\s*\)`,
    ),
    deleteRoom: refGuard(
      String.raw`await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*resource:\s*'room'\s*,\s*id:\s*roomId\s*\}\s*\)`,
    ),
    updateVenueBoothAction: refGuard(
      String.raw`await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*resource:\s*'booth'\s*,\s*id:\s*input\.id\s*\}\s*\)`,
    ),
    deleteVenueBoothAction: refGuard(
      String.raw`await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*resource:\s*'booth'\s*,\s*id:\s*boothId\s*\}\s*\)`,
    ),
    setVenueBoothArchivedAction: refGuard(
      String.raw`await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*resource:\s*'booth'\s*,\s*id:\s*boothId\s*\}\s*\)`,
    ),
  },
  [REVIEWS_ACTIONS]: {
    createEventTestimonial: refGuard(
      String.raw`await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*eventId\s*\}\s*\)`,
    ),
    updateEventReviewIcon: refGuard(
      String.raw`await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*eventId\s*\}\s*\)`,
    ),
  },
  [SUPPORT_ACTIONS]: {
    assignUnroutedInboundAction: refGuard(
      String.raw`await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*eventId:\s*destinationEventId\s*\}\s*\)`,
    ),
  },
};

const KARMA_ACTIONS = `${ADMIN}/karma/actions.ts`;

function walk(rel: string): string[] {
  const abs = join(repoRoot, rel);
  const out: string[] = [];
  for (const entry of readdirSync(abs)) {
    const child = join(abs, entry);
    const relChild = join(rel, entry).split('\\').join('/');
    if (statSync(child).isDirectory()) {
      out.push(...walk(relChild));
    } else if (entry.endsWith('.ts') || entry.endsWith('.tsx')) {
      out.push(relChild);
    }
  }
  return out;
}

function read(rel: string): string {
  return readFileSync(join(repoRoot, rel), 'utf8');
}

function treeFiles(): string[] {
  return TREES.flatMap(walk);
}

function requireAdminHits(rel: string, source: string): string[] {
  const hits: string[] = [];
  source.split('\n').forEach((line, index) => {
    if (REQUIRE_ADMIN_CALL.test(line)) {
      hits.push(`${rel}:${index + 1}:${line.trim()}`);
    }
    REQUIRE_ADMIN_CALL.lastIndex = 0;
  });
  return hits;
}

function exportedFunctionBodies(source: string): Fn[] {
  const starts = [
    ...source.matchAll(/^export (?:async )?function (\w+)/gm),
    ...source.matchAll(/^export default async function (\w+)/gm),
  ]
    .map((match) => ({ name: match[1]!, index: match.index! }))
    .sort((a, b) => a.index - b.index);
  return starts.map((start, index) => ({
    name: start.name,
    body: source.slice(start.index, starts[index + 1]?.index ?? source.length),
  }));
}

function parameterList(body: string): string {
  const paren = body.indexOf('(');
  if (paren < 0) throw new Error(`no parameters in ${body.slice(0, 80)}`);
  let depth = 0;
  for (let i = paren; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return body.slice(0, i + 1);
    }
  }
  throw new Error(`unbalanced parameters in ${body.slice(0, 80)}`);
}

function functionBody(body: string): string {
  const params = parameterList(body);
  const brace = body.indexOf('{', params.length);
  if (brace < 0) throw new Error(`no body in ${body.slice(0, 80)}`);
  return body.slice(brace);
}

/** The first `await` statement only. A later guard on the next line does not count. */
function firstAwaitStatement(inner: string): string {
  const awaitAt = inner.search(/\bawait\b/);
  if (awaitAt < 0) return '';
  let depth = 0;
  for (let i = awaitAt; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '(' || ch === '{' || ch === '[') depth += 1;
    else if (ch === ')' || ch === '}' || ch === ']') depth -= 1;
    else if (ch === ';' && depth === 0) return inner.slice(awaitAt, i);
  }
  return inner.slice(awaitAt);
}

function assertParses(source: string, kind: ts.ScriptKind = ts.ScriptKind.TS): void {
  const file = ts.createSourceFile(
    kind === ts.ScriptKind.TSX ? 'guard.tsx' : 'guard.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    kind,
  ) as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] };
  if (!file.parseDiagnostics) {
    throw new Error('parser produced no diagnostics list — cannot evaluate');
  }
  expect(file.parseDiagnostics).toEqual([]);
}

function guardFor(rel: string, name: string): GuardRecord {
  return GUARD_OVERRIDES[rel]?.[name] ?? SITE;
}

/**
 * Empty list means every export's guard matches its ref and is the first
 * await. Throws when the file has no exported function — that is not a pass.
 */
function unguardedExports(source: string, rel: string): string[] {
  const fns = exportedFunctionBodies(source);
  if (fns.length === 0) {
    throw new Error(`${rel} has no exported functions — cannot evaluate the guard`);
  }
  const skip = new Set(UNPORTED_EXPORTS[rel] ?? []);
  const publicNames = new Set(PUBLIC_EXPORTS[rel] ?? []);
  const checked = fns.filter((fn) => !skip.has(fn.name));
  if (checked.length === 0) {
    throw new Error(`${rel} has no ported exports — cannot evaluate the guard`);
  }
  const violations: string[] = [];
  for (const fn of checked) {
    if (publicNames.has(fn.name)) {
      const result = analyzeSource(rel, source);
      if (result.fatal.length > 0) {
        violations.push(
          `${fn.name}: cannot evaluate public marker (${result.fatal.map((item) => item.code).join(',')})`,
        );
        continue;
      }
      const problem = result.violations.find((item) => item.function === fn.name);
      if (problem) {
        violations.push(`${fn.name}: listed public but checker reports ${problem.code}`);
      }
      continue;
    }
    const record = guardFor(rel, fn.name);
    if (!record.body.test(fn.body)) {
      violations.push(`${fn.name}: missing ${record.body}`);
      continue;
    }
    const statement = firstAwaitStatement(functionBody(fn.body));
    if (!statement) {
      violations.push(`${fn.name}: no await — guard cannot be shown to run first`);
      continue;
    }
    if (!record.first.test(statement)) {
      violations.push(`${fn.name}: first await is not the guard (${statement.trim()})`);
    }
  }
  return violations;
}

function replaceExport(source: string, name: string, edit: (body: string) => string): string {
  const fns = exportedFunctionBodies(source);
  const fn = fns.find((item) => item.name === name);
  if (!fn) throw new Error(`missing export ${name}`);
  const start = source.indexOf(fn.body);
  const next = edit(fn.body);
  if (next === fn.body) throw new Error(`mutation did not change ${name}`);
  return source.slice(0, start) + next + source.slice(start + fn.body.length);
}

function serverActionFiles(): string[] {
  return treeFiles().filter((rel) => /['"]use server['"]/.test(read(rel)));
}

describe('authz part 5 guard position (#375)', () => {
  test('scan roots are the site-wide trees and never events/[slug]', () => {
    expect(TREES).toEqual([
      ADMIN,
      VENUES,
      REVIEWS,
      BUGS,
      ORG,
      COMPLIANCE,
      LEGAL,
      SUPPORT,
      SEARCH,
      HEALTH,
      EVENTS_NEW,
    ]);
    const files = treeFiles();
    expect(files.length).toBeGreaterThan(0);
    for (const rel of files) {
      expect(TREES.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`))).toBe(true);
      expect(rel.includes('/events/[slug]/')).toBe(false);
      expect(rel.includes('/tests/')).toBe(false);
    }
  });

  test('ported trees contain zero requireAdmin( calls', () => {
    const files = treeFiles();
    expect(files.length).toBeGreaterThan(0);
    const hits = files.flatMap((rel) => requireAdminHits(rel, read(rel)));
    expect(hits).toEqual([]);
  });

  test('requireAdmin( is a hit and requireAdminApi( is not', () => {
    const rel = `${ADMIN}/fixture.ts`;
    expect(requireAdminHits(rel, 'await requireAdmin();\n')).toEqual([
      `${rel}:1:await requireAdmin();`,
    ]);
    expect(requireAdminHits(rel, 'await requireAdminApi();\n')).toEqual([]);
    expect(requireAdminHits(rel, 'await requireAdminOrDemoEvent(slug);\n')).toEqual([]);
    expect(requireAdminHits(rel, 'await requireSiteAdmin();\n')).toEqual([]);
    expect(requireAdminHits(rel, '// still blocked: requireAdmin(\n')).toEqual([
      `${rel}:1:// still blocked: requireAdmin(`,
    ]);
  });

  test('injecting requireAdmin( into a ported file is reported', () => {
    const source = read(KARMA_ACTIONS);
    const mutated = source.replace('await requireSiteAdmin();', 'await requireAdmin();');
    expect(mutated).not.toBe(source);
    assertParses(mutated);
    const hits = requireAdminHits(KARMA_ACTIONS, mutated);
    expect(hits.join('\n')).toContain('requireAdmin(');
    expect(requireAdminHits(KARMA_ACTIONS, source)).toEqual([]);
  });

  test('unported exports stay on the baseline and are not claimed as site-admin', () => {
    const entries = Object.entries(UNPORTED_EXPORTS);
    for (const [rel, names] of entries) {
      const bodies = exportedFunctionBodies(read(rel));
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) {
        expect(BASELINE_KEYS.has(`${rel}\0${name}`), `${rel} ${name}`).toBe(true);
        const fn = bodies.find((item) => item.name === name);
        if (!fn) throw new Error(`${rel} ${name} missing — cannot evaluate the skip`);
        expect(fn.body).not.toMatch(/requireSiteAdmin\s*\(/);
        expect(fn.body).not.toMatch(/requireEventPermission\s*\(/);
        expect(REQUIRE_ADMIN_CALL.test(fn.body)).toBe(false);
        REQUIRE_ADMIN_CALL.lastIndex = 0;
      }
    }
    // #388 resolved the last two bug-report baseline rows. They must not
    // be listed as unported, and they must not still be baseline entries.
    expect(UNPORTED_EXPORTS[BUGS_ACTIONS]).toBeUndefined();
    expect(BASELINE_KEYS.has(`${BUGS_ACTIONS}\0getQaPageFeedbackAction`)).toBe(false);
    expect(BASELINE_KEYS.has(`${BUGS_ACTIONS}\0submitBugReportAction`)).toBe(false);
  });

  test('every ported export is guarded before its first await', () => {
    expect(PORTED_FILES.length).toBeGreaterThan(0);
    for (const rel of PORTED_FILES) {
      const violations = unguardedExports(read(rel), rel);
      expect(violations, violations.join('\n')).toEqual([]);
    }
  });

  test('the parser checker reports no new unguarded action in a ported tree', () => {
    const files = serverActionFiles();
    expect(files.length).toBeGreaterThanOrEqual(2);
    const unexpected: string[] = [];
    for (const rel of files) {
      const source = read(rel);
      const result = analyzeSource(rel, source);
      if (result.fatal.length > 0) {
        throw new Error(`${rel} cannot be evaluated: ${JSON.stringify(result.fatal)}`);
      }
      for (const violation of result.violations) {
        if (!BASELINE_KEYS.has(`${rel}\0${violation.function}`)) {
          unexpected.push(`${rel} ${violation.function} ${violation.code}`);
        }
      }
      if (!PORTED_FILES.includes(rel)) {
        if (REQUIRE_ADMIN_CALL.test(source)) {
          throw new Error(`${rel} still calls requireAdmin and has no guard catalog — cannot evaluate`);
        }
        continue;
      }
      if (result.actions.length === 0) {
        throw new Error(`${rel} has no actions — cannot evaluate the guard`);
      }
      const regexNames = new Set(exportedFunctionBodies(source).map((fn) => fn.name));
      for (const action of result.actions) {
        if (!regexNames.has(action)) {
          unexpected.push(
            `${rel} ${action} is an action the regex splitter missed and the catalog does not name`,
          );
        }
      }
    }
    expect(unexpected).toEqual([]);
  });

  test('a file that does not parse is not treated as guarded', () => {
    const source = '"use server";\nexport async function broken( {\n  await requireSiteAdmin();\n}\n';
    const result = analyzeSource('src/broken.ts', source);
    expect(result.fatal.length).toBeGreaterThan(0);
    expect(result.violations).toEqual([]);
    expect(() => {
      if (result.fatal.length > 0) {
        throw new Error(`cannot evaluate the guard: ${result.fatal.map((item) => item.code).join(',')}`);
      }
    }).toThrow(/cannot evaluate/);
  });

  test('parser names an unguarded arrow export that the regex splitter misses', () => {
    const source = `"use server";
import { requireSiteAdmin } from "@/lib/event-permission";
export async function kept() {
  await requireSiteAdmin();
  return 1;
}
export const dropped = async () => {
  return 1;
};
`;
    assertParses(source);
    const regexNames = exportedFunctionBodies(source).map((fn) => fn.name);
    expect(regexNames).toEqual(['kept']);
    expect(regexNames).not.toContain('dropped');
    const result = analyzeSource('src/mixed-module.ts', source);
    expect(result.fatal).toEqual([]);
    const dropped = result.violations.find((violation) => violation.function === 'dropped');
    if (!dropped) throw new Error('mixed module was not evaluated — cannot treat that as guarded');
    expect(dropped.code).toBe('missing-guard');
    expect(result.violations.some((violation) => violation.function === 'kept')).toBe(false);
    const assessed = assessFunction('src/mixed-module.ts', source, 'dropped');
    expect(assessed.fatal).toEqual([]);
    expect(assessed.problem?.code).toBe('missing-guard');
    const kept = assessFunction('src/mixed-module.ts', source, 'kept');
    expect(kept.fatal).toEqual([]);
    expect(kept.problem).toBeNull();
  });

  test('parser rejects a guard inside if(false) that the regex first-await accepts', () => {
    const source = `"use server";
import { requireSiteAdmin } from "@/lib/event-permission";
export async function saveThing() {
  if (false) {
    await requireSiteAdmin();
  }
  return 1;
}
`;
    assertParses(source);
    const fn = exportedFunctionBodies(source).find((item) => item.name === 'saveThing');
    if (!fn) throw new Error('saveThing missing — cannot evaluate');
    const statement = firstAwaitStatement(functionBody(fn.body));
    expect(statement).toMatch(/requireSiteAdmin/);
    const result = analyzeSource('src/dead-guard.ts', source);
    expect(result.fatal).toEqual([]);
    expect(result.violations.map((violation) => violation.function)).toEqual(['saveThing']);
    expect(result.violations[0]?.code).toBe('conditional-await');
    const assessed = assessFunction('src/dead-guard.ts', source, 'saveThing');
    expect(assessed.fatal).toEqual([]);
    expect(assessed.problem?.code).toBe('conditional-await');

    const live = source.replace('if (false) {\n    await requireSiteAdmin();\n  }\n  return 1;', 'await requireSiteAdmin();\n  return 1;');
    expect(live).not.toBe(source);
    assertParses(live);
    const liveResult = analyzeSource('src/live-guard.ts', live);
    expect(liveResult.fatal).toEqual([]);
    expect(liveResult.violations).toEqual([]);
  });

  test('dropping the guard from deleteKarmaActivity names that export', () => {
    const source = read(KARMA_ACTIONS);
    expect(unguardedExports(source, KARMA_ACTIONS)).toEqual([]);
    const before = analyzeSource(KARMA_ACTIONS, source);
    expect(before.fatal).toEqual([]);
    expect(before.violations.filter((item) => item.function === 'deleteKarmaActivity')).toEqual([]);
    const mutated = replaceExport(source, 'deleteKarmaActivity', (body) =>
      body.replace(/await requireSiteAdmin\(\);\n/, ''),
    );
    assertParses(mutated);
    expect(mutated).toMatch(/export async function deleteKarmaActivity/);
    const violations = unguardedExports(mutated, KARMA_ACTIONS);
    expect(violations.join('\n')).toMatch(/deleteKarmaActivity/);
    expect(violations.some((item) => item.startsWith('createKarmaActivity'))).toBe(false);
    expect(violations.some((item) => item.startsWith('ensureDefaultKarmaActivities'))).toBe(false);
    const result = analyzeSource(KARMA_ACTIONS, mutated);
    expect(result.fatal).toEqual([]);
    expect(result.violations.map((item) => item.function)).toContain('deleteKarmaActivity');
    expect(result.violations.some((item) => item.function === 'createKarmaActivity')).toBe(false);
    expect(result.violations.some((item) => item.function === 'ensureDefaultKarmaActivities')).toBe(false);
    const assessed = assessFunction(KARMA_ACTIONS, mutated, 'deleteKarmaActivity');
    expect(assessed.fatal).toEqual([]);
    expect(assessed.problem).not.toBeNull();
  });

  test('wrapping deleteKarmaActivity guard in if(false) is reported unguarded', () => {
    const source = read(KARMA_ACTIONS);
    const mutated = replaceExport(source, 'deleteKarmaActivity', (body) =>
      body.replace(
        'await requireSiteAdmin();',
        'if (false) {\n      await requireSiteAdmin();\n    }',
      ),
    );
    assertParses(mutated);
    const fn = exportedFunctionBodies(mutated).find((item) => item.name === 'deleteKarmaActivity');
    if (!fn) throw new Error('deleteKarmaActivity missing — cannot evaluate');
    expect(firstAwaitStatement(functionBody(fn.body))).toMatch(/requireSiteAdmin/);
    const assessed = assessFunction(KARMA_ACTIONS, mutated, 'deleteKarmaActivity');
    expect(assessed.fatal).toEqual([]);
    expect(assessed.problem?.code).toBe('conditional-await');
    const siblings = analyzeSource(KARMA_ACTIONS, mutated);
    expect(siblings.violations.some((item) => item.function === 'updateKarmaActivity')).toBe(false);
    expect(siblings.violations.some((item) => item.function === 'deleteKarmaActivity')).toBe(true);
  });

  test('dropping the guard from updateLayoutAction names that export', () => {
    const source = read(VENUES_ACTIONS);
    expect(unguardedExports(source, VENUES_ACTIONS)).toEqual([]);
    const mutated = replaceExport(source, 'updateLayoutAction', (body) =>
      body.replace(/await requireSiteAdmin\(\);\n/, ''),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, VENUES_ACTIONS);
    expect(violations.join('\n')).toMatch(/updateLayoutAction/);
    expect(violations.some((item) => item.startsWith('getVenues'))).toBe(false);
    expect(violations.some((item) => item.startsWith('setVenueBoothArchivedAction'))).toBe(false);
    const result = analyzeSource(VENUES_ACTIONS, mutated);
    expect(result.fatal).toEqual([]);
    expect(result.violations.map((item) => item.function)).toContain('updateLayoutAction');
    expect(result.violations.some((item) => item.function === 'createLayoutAction')).toBe(false);
    expect(result.violations.some((item) => item.function === 'deleteLayoutAction')).toBe(false);
  });

  test('dropping the guard from toggleConferenceReviewHighlight names that export', () => {
    const source = read(REVIEWS_ACTIONS);
    expect(unguardedExports(source, REVIEWS_ACTIONS)).toEqual([]);
    const mutated = replaceExport(source, 'toggleConferenceReviewHighlight', (body) =>
      body.replace(/await requireSiteAdmin\(\);\n/, ''),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, REVIEWS_ACTIONS);
    expect(violations.join('\n')).toMatch(/toggleConferenceReviewHighlight/);
    expect(violations.some((item) => item.startsWith('setTestimonialStatus'))).toBe(false);
    expect(violations.some((item) => item.startsWith('deleteConferenceReview'))).toBe(false);
    const result = analyzeSource(REVIEWS_ACTIONS, mutated);
    expect(result.fatal).toEqual([]);
    expect(result.violations.map((item) => item.function)).toContain('toggleConferenceReviewHighlight');
    expect(result.violations.some((item) => item.function === 'setConferenceReviewStatus')).toBe(false);
    expect(result.violations.some((item) => item.function === 'deleteConferenceReview')).toBe(false);
  });

  test('dropping the guard from exportBugReportsAction names that export', () => {
    const source = read(BUGS_ACTIONS);
    expect(unguardedExports(source, BUGS_ACTIONS)).toEqual([]);
    const mutated = replaceExport(source, 'exportBugReportsAction', (body) =>
      body.replace(/await requireSiteAdmin\(\);\n/, ''),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, BUGS_ACTIONS);
    expect(violations.join('\n')).toMatch(/exportBugReportsAction/);
    expect(violations.some((item) => item.startsWith('updateBugReportStatusAction'))).toBe(false);
    expect(violations.some((item) => item.startsWith('sendBugReportToGitHubAction'))).toBe(false);
    const result = analyzeSource(BUGS_ACTIONS, mutated);
    expect(result.fatal).toEqual([]);
    expect(result.violations.map((item) => item.function)).toContain('exportBugReportsAction');
    expect(result.violations.some((item) => item.function === 'updateBugReportStatusAction')).toBe(false);
    expect(result.violations.some((item) => item.function === 'sendBugReportToGitHubAction')).toBe(false);
  });

  test('dropping the guard from saveOrganization names that export', () => {
    const source = read(ORG_ACTIONS);
    expect(unguardedExports(source, ORG_ACTIONS)).toEqual([]);
    const mutated = replaceExport(source, 'saveOrganization', (body) =>
      body.replace(/await requireSiteAdmin\(\);\n/, ''),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, ORG_ACTIONS);
    expect(violations.join('\n')).toMatch(/saveOrganization/);
    const result = analyzeSource(ORG_ACTIONS, mutated);
    expect(result.fatal).toEqual([]);
    expect(result.violations.map((item) => item.function)).toEqual(['saveOrganization']);
  });

  test('dropping the guard from eraseDataSubjectAction names that export', () => {
    const source = read(COMPLIANCE_ACTIONS);
    expect(unguardedExports(source, COMPLIANCE_ACTIONS)).toEqual([]);
    const mutated = replaceExport(source, 'eraseDataSubjectAction', (body) =>
      body.replace(/const clerkUserId = await requireSiteAdmin\(\);\n/, ''),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, COMPLIANCE_ACTIONS);
    expect(violations.join('\n')).toMatch(/eraseDataSubjectAction/);
    expect(violations.some((item) => item.startsWith('exportDataSubjectAction'))).toBe(false);
    const result = analyzeSource(COMPLIANCE_ACTIONS, mutated);
    expect(result.fatal).toEqual([]);
    expect(result.violations.map((item) => item.function)).toContain('eraseDataSubjectAction');
    expect(result.violations.some((item) => item.function === 'exportDataSubjectAction')).toBe(false);
  });

  test('dropping the guard from saveLegalDocument names that export', () => {
    const source = read(LEGAL_ACTIONS);
    expect(unguardedExports(source, LEGAL_ACTIONS)).toEqual([]);
    const mutated = replaceExport(source, 'saveLegalDocument', (body) =>
      body.replace(/await requireSiteAdmin\(\);\n/, ''),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, LEGAL_ACTIONS);
    expect(violations.join('\n')).toMatch(/saveLegalDocument/);
    const result = analyzeSource(LEGAL_ACTIONS, mutated);
    expect(result.fatal).toEqual([]);
    expect(result.violations.map((item) => item.function)).toEqual(['saveLegalDocument']);
  });

  test('dropping the guard from assignUnroutedInboundAction names that export', () => {
    const source = read(SUPPORT_ACTIONS);
    expect(unguardedExports(source, SUPPORT_ACTIONS)).toEqual([]);
    const mutated = replaceExport(source, 'assignUnroutedInboundAction', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventId: destinationEventId \}\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, SUPPORT_ACTIONS);
    expect(violations.join('\n')).toMatch(/assignUnroutedInboundAction/);
    const result = analyzeSource(SUPPORT_ACTIONS, mutated);
    expect(result.fatal).toEqual([]);
    expect(result.violations.map((item) => item.function)).toEqual(['assignUnroutedInboundAction']);
  });

  test('dropping the guard from OrganizerSearchIndexPage names that export', () => {
    const source = read(SEARCH_PAGE);
    expect(unguardedExports(source, SEARCH_PAGE)).toEqual([]);
    const mutated = replaceExport(source, 'OrganizerSearchIndexPage', (body) =>
      body.replace(/await requireSiteAdmin\(\);\n/, ''),
    );
    assertParses(mutated, ts.ScriptKind.TSX);
    const violations = unguardedExports(mutated, SEARCH_PAGE);
    expect(violations.join('\n')).toMatch(/OrganizerSearchIndexPage/);
    const result = analyzeSource(SEARCH_PAGE, mutated);
    expect(result.fatal).toEqual([]);
    // Pages are not 'use server' modules, so the action checker does not
    // see them. The export catalog above is what names this function.
    expect(result.actions).toEqual([]);
  });

  test('dropping the guard from OrganizerHealthPage names that export', () => {
    const source = read(HEALTH_PAGE);
    expect(unguardedExports(source, HEALTH_PAGE)).toEqual([]);
    const mutated = replaceExport(source, 'OrganizerHealthPage', (body) =>
      body.replace(/await requireSiteAdmin\(\);\n/, ''),
    );
    assertParses(mutated, ts.ScriptKind.TSX);
    const violations = unguardedExports(mutated, HEALTH_PAGE);
    expect(violations.join('\n')).toMatch(/OrganizerHealthPage/);
    const result = analyzeSource(HEALTH_PAGE, mutated);
    expect(result.fatal).toEqual([]);
    expect(result.actions).toEqual([]);
  });

  test('dropping the guard from createEvent names that export', () => {
    const source = read(EVENTS_NEW_ACTIONS);
    expect(unguardedExports(source, EVENTS_NEW_ACTIONS)).toEqual([]);
    const mutated = replaceExport(source, 'createEvent', (body) =>
      body.replace(/await requireSiteAdmin\(\);\n/, ''),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, EVENTS_NEW_ACTIONS);
    expect(violations.join('\n')).toMatch(/createEvent/);
    const result = analyzeSource(EVENTS_NEW_ACTIONS, mutated);
    expect(result.fatal).toEqual([]);
    expect(result.violations.map((item) => item.function)).toEqual(['createEvent']);
  });
});
