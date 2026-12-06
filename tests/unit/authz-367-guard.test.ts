/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * The-AIE/Conference-OS#367 — per-export authorization port.
 * Exact refs still use the auth-matrix splitter (`exportedFunctionBodies`
 * / `assertEveryExportGuarded`): a whole-file match stays green when one
 * export loses its guard. Which actions exist, and whether the guard is
 * unconditional, comes from `analyzeSource` in
 * scripts/check-server-action-guards.mjs (syntax-aware export discovery
 * and straight-line guard detection). A file that cannot be evaluated
 * throws; it does not pass.
 *
 * The zero-`requireAdmin(` scan reads only non-test source under the six
 * tree prefixes. It does not read `tests/`, `esp/**`, or `virtual/**`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { analyzeSource } from '../../scripts/check-server-action-guards.mjs';

const repoRoot = process.cwd();

const TREES = [
  'src/app/(admin)/organizer/events/[slug]/tickets',
  'src/app/(admin)/organizer/events/[slug]/ce-readiness',
  'src/app/(admin)/organizer/events/[slug]/attendance',
  'src/app/(admin)/organizer/events/[slug]/invites',
  'src/app/(admin)/organizer/events/[slug]/expenses',
  'src/app/(admin)/organizer/events/[slug]/community-partners',
];

/**
 * No event identifier in the function arguments. Resource strings outside
 * EventPermissionRef's named literals are not invented. #367 tickets:
 * deleteDiscountCode, updateTicketType, deleteTicketType, cancelRegistration.
 */
const SITE_ADMIN = new Set([
  'deleteDiscountCode',
  'updateTicketType',
  'deleteTicketType',
  'cancelRegistration',
]);

/** `{ eventId: input.eventId }` — the input object carries eventId. */
const EVENT_ID_INPUT = new Set([
  'createDiscountCode',
  'createTicketType',
  'reorderTicketTierGroup',
  'saveRegistrationQuestion',
  'bulkRefundRegistrations',
]);

/** `{ eventId }` — a positional eventId argument. */
const EVENT_ID_BARE = new Set([
  'archiveRegistrationQuestion',
  'listRegistrations',
  'markInvoicePaid',
  'sendInvoiceWithStripe',
]);

/** `{ eventSlug: input.eventSlug }`. */
const EVENT_SLUG_INPUT = new Set([
  'recordSessionScanAction',
  'correctEvidenceAction',
  'resolveExceptionAction',
  'syncVirtualEvidenceAction',
  'runDetectorsAction',
  'loadSessionRosterAction',
  'searchRegistrationsAction',
]);

type Fn = { name: string; body: string };
type SourceFile = { rel: string; text: string };

function exportedFunctionBodies(source: string): Fn[] {
  const starts = [...source.matchAll(/^export (?:async )?function (\w+)/gm)].map(
    (m) => ({ name: m[1]!, index: m.index! }),
  );
  return starts.map((s, i) => ({
    name: s.name,
    body: source.slice(s.index, starts[i + 1]?.index ?? source.length),
  }));
}

/**
 * Every exported function in `source` must match one of `guards` in its
 * own body. Copied from tests/spec/auth-matrix.spec.ts so a guard that
 * exists on a sibling export cannot satisfy this one.
 */
function assertEveryExportGuarded(
  source: string,
  guards: RegExp[],
  opts?: { skip?: string[] },
): void {
  const fns = exportedFunctionBodies(source);
  const skip = new Set(opts?.skip ?? []);
  const unguarded = fns
    .filter((f) => !skip.has(f.name))
    .filter((f) => !guards.some((g) => g.test(f.body)))
    .map((f) => f.name);
  expect(unguarded, `unguarded exported function(s): ${unguarded.join(', ')}`).toEqual([]);
}

function walk(rel: string): string[] {
  const abs = join(repoRoot, rel);
  const out: string[] = [];
  for (const entry of readdirSync(abs)) {
    const child = join(abs, entry);
    const relChild = join(rel, entry);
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

function serverActionFiles(): string[] {
  return treeFiles().filter((rel) => /['"]use server['"]/.test(read(rel)));
}

function parameterList(body: string): string {
  const paren = body.indexOf('(');
  if (paren < 0) throw new Error(`no parameters in ${body.slice(0, 80)}`);
  let depth = 0;
  for (let i = paren; i < body.length; i += 1) {
    if (body[i] === '(') depth += 1;
    else if (body[i] === ')') {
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

const SLUG_GUARD =
  /await requireEventPermission\(\s*['"]event:manage['"]\s*,\s*\{\s*eventSlug:\s*slug\s*\}\s*\)/;
const EVENT_SLUG_INPUT_GUARD =
  /await requireEventPermission\(\s*['"]event:manage['"]\s*,\s*\{\s*eventSlug:\s*input\.eventSlug\s*\}\s*\)/;
const EVENT_ID_INPUT_GUARD =
  /await requireEventPermission\(\s*['"]event:manage['"]\s*,\s*\{\s*eventId:\s*input\.eventId\s*\}\s*\)/;
const EVENT_ID_BARE_GUARD =
  /await requireEventPermission\(\s*['"]event:manage['"]\s*,\s*\{\s*eventId\s*\}\s*\)/;
const SITE_GUARD = /await requireSiteAdmin\(\s*\)/;

function guardPattern(name: string): RegExp {
  if (SITE_ADMIN.has(name)) return SITE_GUARD;
  if (EVENT_ID_INPUT.has(name)) return EVENT_ID_INPUT_GUARD;
  if (EVENT_ID_BARE.has(name)) return EVENT_ID_BARE_GUARD;
  if (EVENT_SLUG_INPUT.has(name)) return EVENT_SLUG_INPUT_GUARD;
  return SLUG_GUARD;
}

/** Text scan. A comment that contains the token is a hit; the check does not parse. */
function requireAdminHits(files: SourceFile[]): string[] {
  const hits: string[] = [];
  for (const file of files) {
    const lines = file.text.split('\n');
    lines.forEach((line, index) => {
      if (line.includes('requireAdmin(')) {
        hits.push(`${file.rel}:${index + 1}:${line.trim()}`);
      }
    });
  }
  return hits;
}

/**
 * File name passed to the checker when the caller has no real path.
 * `@/` imports resolve from this prefix; the file does not need to exist.
 */
const CHECKER_FILE =
  'src/app/(admin)/organizer/events/[slug]/tickets/actions/fixture.ts';

/**
 * Empty list means every discovered action has a straight-line allowlisted
 * guard (analyzeSource) and every named function declaration matches its
 * own ref. Throws when the checker cannot parse the file or finds no
 * action — that is not "ok".
 *
 * The textual first-await scan is not the authority. A guard inside
 * `if (false)` is the first textual await and still a violation.
 */
function guardViolations(source: string, fileName = CHECKER_FILE): string[] {
  const analyzed = analyzeSource(fileName, source);
  if (analyzed.fatal.length > 0) {
    throw new Error(
      `cannot evaluate the guard: ${analyzed.fatal
        .map((item: { code: string; detail: string }) => `${item.code}: ${item.detail}`)
        .join('; ')}`,
    );
  }
  if (analyzed.actions.length === 0) {
    throw new Error('no exported functions — cannot evaluate the guard');
  }

  const violations: string[] = [];
  for (const item of analyzed.violations as Array<{
    function: string;
    code: string;
    detail: string;
  }>) {
    violations.push(`${item.function}: ${item.code}: ${item.detail}`);
  }

  const fns = exportedFunctionBodies(source);
  const seen = new Set(fns.map((fn) => fn.name));
  const actions = analyzed.actions as string[];
  for (const name of actions) {
    if (!seen.has(name)) {
      violations.push(
        `${name}: syntax-aware discovery found an export the named-function ref check did not see`,
      );
    }
  }

  for (const fn of fns) {
    if (!actions.includes(fn.name)) {
      violations.push(
        `${fn.name}: named export was not checked by the server-action guard checker`,
      );
      continue;
    }
    const known =
      SITE_ADMIN.has(fn.name) ||
      EVENT_ID_INPUT.has(fn.name) ||
      EVENT_ID_BARE.has(fn.name) ||
      EVENT_SLUG_INPUT.has(fn.name) ||
      parameterList(fn.body).includes('slug');
    if (!known) {
      violations.push(`${fn.name}: no expected ref — cannot evaluate`);
      continue;
    }
    const pattern = guardPattern(fn.name);
    if (!pattern.test(fn.body)) {
      violations.push(`${fn.name}: missing ${pattern}`);
    }
  }
  return violations;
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

function braceDelta(text: string): number {
  return (text.match(/\{/g) ?? []).length - (text.match(/\}/g) ?? []).length;
}

function assertGuarded(source: string, fileName = CHECKER_FILE): void {
  for (const fn of exportedFunctionBodies(source)) {
    assertEveryExportGuarded(fn.body, [guardPattern(fn.name)]);
  }
  const violations = guardViolations(source, fileName);
  expect(violations, violations.join('\n')).toEqual([]);
}

/** Fixture shape the server-action checker accepts: directive, then real imports. */
function serverModule(body: string): string {
  return `"use server";
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
${body}
`;
}

function replaceExport(
  source: string,
  name: string,
  edit: (body: string) => string,
): string {
  const fns = exportedFunctionBodies(source);
  const fn = fns.find((item) => item.name === name);
  if (!fn) throw new Error(`missing export ${name}`);
  const start = source.indexOf(fn.body);
  const next = edit(fn.body);
  if (next === fn.body) throw new Error(`mutation did not change ${name}`);
  return source.slice(0, start) + next + source.slice(start + fn.body.length);
}

describe('authz part 3 guard position (#367)', () => {
  test('the ported trees contain zero requireAdmin( calls', () => {
    const files = treeFiles();
    expect(files.length).toBeGreaterThan(0);
    for (const rel of files) {
      const posix = rel.split('\\').join('/');
      expect(TREES.some((tree) => posix.startsWith(tree))).toBe(true);
      expect(posix.includes('/esp/')).toBe(false);
      expect(posix.includes('/virtual/')).toBe(false);
      expect(posix.startsWith('tests/')).toBe(false);
    }
    expect(requireAdminHits(files.map((rel) => ({ rel, text: read(rel) })))).toEqual([]);
  });

  test('a requireAdmin( token in a tree file is a hit and a permission call is not', () => {
    const rel = 'src/app/(admin)/organizer/events/[slug]/tickets/actions/discounts.ts';
    expect(
      requireAdminHits([
        { rel, text: "await requireEventPermission('event:manage', { eventId: input.eventId });\n" },
      ]),
    ).toEqual([]);
    expect(
      requireAdminHits([{ rel, text: 'await requireSiteAdmin();\n// requireAdmin(\n' }]),
    ).toEqual([`${rel}:2:// requireAdmin(`]);
    expect(
      requireAdminHits([{ rel, text: 'await requireAdmin();\n' }]),
    ).toEqual([`${rel}:1:await requireAdmin();`]);
  });

  test('an unsplittable server module throws instead of passing', () => {
    expect(() => guardViolations('export const log = createLogger("x");\n')).toThrow(
      /no exported functions/,
    );
  });

  test('every use-server export is guarded with its own ref before its first await', () => {
    const files = serverActionFiles();
    expect(files.length).toBeGreaterThanOrEqual(9);
    for (const rel of files) {
      assertGuarded(read(rel), rel);
    }
  });

  test('site-admin exports in the ported trees are exactly the no-identifier set', () => {
    const found = new Set<string>();
    for (const rel of serverActionFiles()) {
      for (const fn of exportedFunctionBodies(read(rel))) {
        if (SITE_GUARD.test(fn.body)) found.add(fn.name);
      }
    }
    expect([...found].sort()).toEqual([...SITE_ADMIN].sort());
  });

  test('dropping the guard from markInvoicePaid names that export', () => {
    const rel = 'src/app/(admin)/organizer/events/[slug]/tickets/actions/registrations.ts';
    const source = read(rel);
    assertGuarded(source);
    const mutated = replaceExport(source, 'markInvoicePaid', (body) =>
      body.replace(
        /(?:const actorId = )?await requireEventPermission\('event:manage', \{ eventId \}\);\n/,
        '',
      ),
    );
    expect(mutated).toMatch(/export async function markInvoicePaid/);
    expect(braceDelta(mutated)).toBe(braceDelta(source));
    expect(() => assertEveryExportGuarded(mutated, [EVENT_ID_BARE_GUARD, SITE_GUARD, EVENT_ID_INPUT_GUARD])).toThrow(
      /markInvoicePaid/,
    );
    const violations = guardViolations(mutated);
    expect(violations.join('\n')).toMatch(/markInvoicePaid/);
    expect(violations.some((item) => item.startsWith('listRegistrations'))).toBe(false);
    expect(violations.some((item) => item.startsWith('sendInvoiceWithStripe'))).toBe(false);
  });

  test('moving listRegistrations guard below the cleanup write names that export', () => {
    const rel = 'src/app/(admin)/organizer/events/[slug]/tickets/actions/registrations.ts';
    const source = read(rel);
    assertGuarded(source);
    const mutated = replaceExport(source, 'listRegistrations', (body) =>
      body.replace(
        /(await requireEventPermission\('event:manage', \{ eventId \}\);\n\n)(\s*await cleanupExpiredPendingRegistrations\(\{ eventId \}\);\n)/,
        '$2$1',
      ),
    );
    expect(mutated).toMatch(
      /await cleanupExpiredPendingRegistrations\(\{ eventId \}\);\n\s*await requireEventPermission\('event:manage', \{ eventId \}\);/,
    );
    expect(braceDelta(mutated)).toBe(braceDelta(source));
    const violations = guardViolations(mutated);
    expect(violations.join('\n')).toMatch(/listRegistrations/);
    expect(violations.some((item) => item.startsWith('markInvoicePaid'))).toBe(false);
    expect(violations.some((item) => item.startsWith('cancelRegistration'))).toBe(false);
  });

  test('attendance roster export guards with the slug after the route param', () => {
    const rel = 'src/app/(admin)/organizer/events/[slug]/attendance/export/route.ts';
    const source = read(rel);
    const fns = exportedFunctionBodies(source);
    if (fns.length === 0) {
      throw new Error('attendance export route has no exported function — cannot evaluate');
    }
    expect(fns.map((fn) => fn.name)).toEqual(['GET']);
    const body = fns[0]!.body;
    expect(body).not.toMatch(/requireAdmin\s*\(/);
    assertEveryExportGuarded(body, [SLUG_GUARD]);
    const inner = functionBody(body);
    const first = firstAwaitStatement(inner);
    expect(first).toMatch(/await context\.params\b/);
    const paramsAt = body.search(/await context\.params\b/);
    const guardAt = body.search(/await requireEventPermission\(/);
    const readAt = body.search(/await prisma\b/);
    expect(paramsAt).toBeGreaterThanOrEqual(0);
    expect(guardAt).toBeGreaterThan(paramsAt);
    expect(readAt).toBeGreaterThan(guardAt);
  });

  test('dropping the guard from syncVirtualEvidenceAction names that export', () => {
    const rel = 'src/app/(admin)/organizer/events/[slug]/attendance/actions.ts';
    const source = read(rel);
    assertGuarded(source);
    const mutated = replaceExport(source, 'syncVirtualEvidenceAction', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventSlug: input\.eventSlug \}\);\n/,
        '',
      ),
    );
    expect(mutated).toMatch(/export async function syncVirtualEvidenceAction/);
    expect(braceDelta(mutated)).toBe(braceDelta(source));
    expect(() => assertEveryExportGuarded(mutated, [EVENT_SLUG_INPUT_GUARD])).toThrow(
      /syncVirtualEvidenceAction/,
    );
    const violations = guardViolations(mutated);
    expect(violations.join('\n')).toMatch(/syncVirtualEvidenceAction/);
    expect(violations.some((item) => item.startsWith('resolveExceptionAction'))).toBe(false);
    expect(violations.some((item) => item.startsWith('runDetectorsAction'))).toBe(false);
  });

  test('dropping the guard from createExpenseItemAction names that export', () => {
    const rel = 'src/app/(admin)/organizer/events/[slug]/expenses/actions.ts';
    const source = read(rel);
    assertGuarded(source);
    const mutated = replaceExport(source, 'createExpenseItemAction', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventSlug: slug \}\);\n/,
        '',
      ),
    );
    expect(mutated).toMatch(/export async function createExpenseItemAction/);
    expect(braceDelta(mutated)).toBe(braceDelta(source));
    expect(() => assertEveryExportGuarded(mutated, [SLUG_GUARD])).toThrow(
      /createExpenseItemAction/,
    );
    const violations = guardViolations(mutated);
    expect(violations.join('\n')).toMatch(/createExpenseItemAction/);
    expect(violations.some((item) => item.startsWith('deleteExpenseCategoryAction'))).toBe(
      false,
    );
    expect(violations.some((item) => item.startsWith('updateExpenseItemAction'))).toBe(false);
  });

  test('dropping the guard from addPartnerContactAction names that export', () => {
    const rel =
      'src/app/(admin)/organizer/events/[slug]/community-partners/actions.ts';
    const source = read(rel);
    assertGuarded(source);
    const mutated = replaceExport(source, 'addPartnerContactAction', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventSlug: slug \}\);\n/,
        '',
      ),
    );
    expect(mutated).toMatch(/export async function addPartnerContactAction/);
    expect(braceDelta(mutated)).toBe(braceDelta(source));
    expect(() => assertEveryExportGuarded(mutated, [SLUG_GUARD])).toThrow(
      /addPartnerContactAction/,
    );
    const violations = guardViolations(mutated);
    expect(violations.join('\n')).toMatch(/addPartnerContactAction/);
    expect(violations.some((item) => item.startsWith('updateCommunityPartnerAction'))).toBe(
      false,
    );
    expect(violations.some((item) => item.startsWith('deletePartnerContactAction'))).toBe(
      false,
    );
  });

  test('dropping the guard from addInviteeAction names that export', () => {
    const rel = 'src/app/(admin)/organizer/events/[slug]/invites/actions.ts';
    const source = read(rel);
    assertGuarded(source);
    const mutated = replaceExport(source, 'addInviteeAction', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventSlug: slug \}\);\n/,
        '',
      ),
    );
    expect(mutated).toMatch(/export async function addInviteeAction/);
    expect(braceDelta(mutated)).toBe(braceDelta(source));
    expect(() => assertEveryExportGuarded(mutated, [SLUG_GUARD])).toThrow(/addInviteeAction/);
    const violations = guardViolations(mutated);
    expect(violations.join('\n')).toMatch(/addInviteeAction/);
    expect(violations.some((item) => item.startsWith('deleteInviteListAction'))).toBe(false);
    expect(violations.some((item) => item.startsWith('importInviteesCsvAction'))).toBe(false);
  });

  test('dropping the guard from deleteCeProviderApprovalAction names that export', () => {
    const rel = 'src/app/(admin)/organizer/events/[slug]/ce-readiness/actions.ts';
    const source = read(rel);
    assertGuarded(source);
    const mutated = replaceExport(source, 'deleteCeProviderApprovalAction', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventSlug: slug \}\);\n/,
        '',
      ),
    );
    expect(mutated).toMatch(/export async function deleteCeProviderApprovalAction/);
    expect(braceDelta(mutated)).toBe(braceDelta(source));
    expect(() => assertEveryExportGuarded(mutated, [SLUG_GUARD])).toThrow(
      /deleteCeProviderApprovalAction/,
    );
    const violations = guardViolations(mutated);
    expect(violations.join('\n')).toMatch(/deleteCeProviderApprovalAction/);
    expect(violations.some((item) => item.startsWith('upsertCeProviderApprovalAction'))).toBe(
      false,
    );
    expect(violations.some((item) => item.startsWith('upsertCeProgramRoleAction'))).toBe(false);
  });

  test('a site-admin export that uses an event slug ref names that export', () => {
    const rel = 'src/app/(admin)/organizer/events/[slug]/tickets/actions/discounts.ts';
    const source = read(rel);
    assertGuarded(source);
    const mutated = replaceExport(source, 'deleteDiscountCode', (body) =>
      body.replace(
        /await requireSiteAdmin\(\);/,
        "await requireEventPermission('event:manage', { eventSlug: slug });",
      ),
    );
    expect(mutated).toMatch(/deleteDiscountCode/);
    expect(braceDelta(mutated)).toBe(braceDelta(source));
    const violations = guardViolations(mutated);
    expect(violations.join('\n')).toMatch(/deleteDiscountCode/);
    expect(violations.some((item) => item.startsWith('createDiscountCode'))).toBe(false);
  });

  test('a direct guard passes and a guard inside if (false) does not', () => {
    const direct = serverModule(`
export async function safe(slug: string) {
  await requireEventPermission('event:manage', { eventSlug: slug });
  await prisma.event.findMany();
}
`);
    assertGuarded(direct);

    const conditional = serverModule(`
export async function unsafe(slug: string) {
  if (false) {
    await requireEventPermission('event:manage', { eventSlug: slug });
  }
  await prisma.event.findMany();
}
`);
    expect(conditional).toMatch(/if \(false\)/);
    expect(braceDelta(conditional)).toBe(0);
    const violations = guardViolations(conditional);
    expect(violations.join('\n')).toMatch(/unsafe/);
    expect(violations.join('\n')).toMatch(/conditional-await/);
    expect(violations.some((item) => item.startsWith('safe:'))).toBe(false);
    expect(() => assertGuarded(conditional)).toThrow(/unsafe/);
  });

  test('an unguarded exported arrow is reported beside a guarded named function', () => {
    const mixed = serverModule(`
export async function safe(slug: string) {
  await requireEventPermission('event:manage', { eventSlug: slug });
}
export const unsafe = async (slug: string) => {
  await prisma.event.findMany();
};
`);
    expect(mixed).toMatch(/export const unsafe = async/);
    expect(braceDelta(mixed)).toBe(0);
    const violations = guardViolations(mixed);
    expect(violations.join('\n')).toMatch(/unsafe/);
    expect(violations.join('\n')).toMatch(/unguarded-await/);
    expect(violations.some((item) => item.startsWith('safe:'))).toBe(false);
  });

  test('an unguarded action in a multiline grouped export is reported', () => {
    const grouped = serverModule(`
export async function safe(slug: string) {
  await requireEventPermission('event:manage', { eventSlug: slug });
}
async function unsafe(slug: string) {
  await prisma.event.findMany();
}
export {
  unsafe,
};
`);
    expect(grouped).toMatch(/export \{\n {2}unsafe,\n\}/);
    expect(braceDelta(grouped)).toBe(0);
    const violations = guardViolations(grouped);
    expect(violations.join('\n')).toMatch(/unsafe/);
    expect(violations.join('\n')).toMatch(/unguarded-await/);
    expect(violations.some((item) => item.startsWith('safe:'))).toBe(false);
  });
});
