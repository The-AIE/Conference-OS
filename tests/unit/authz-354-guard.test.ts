/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * The-AIE/Conference-OS#354 — per-export authorization port for support,
 * CRM, and promotions. Same splitter as tests/spec/auth-matrix.spec.ts:
 * a whole-file match stays green when one export loses its guard.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

const repoRoot = process.cwd();

const TREES = [
  'src/app/(admin)/organizer/events/[slug]/support',
  'src/app/(admin)/organizer/events/[slug]/crm',
  'src/app/(admin)/organizer/events/[slug]/promotions',
];

/** No event identifier at the guard. Revision 2's expected site-wide set. */
const SITE_ADMIN = new Set([
  'getMetaAdsConnectionState',
  'testMetaAdsConnection',
  'getLinkedInAdsConnectionState',
  'testLinkedInAdsConnection',
  'getGoogleAdsConnectionActionState',
  'testGoogleAdsConnection',
  'listPromotionPlaybooks',
  'getPromotionAdsChannelToggles',
]);

type Fn = { name: string; body: string };

function exportedFunctionBodies(source: string): Fn[] {
  const starts = [...source.matchAll(/^export (?:async )?function (\w+)/gm)].map(
    (m) => ({ name: m[1]!, index: m.index! }),
  );
  return starts.map((s, i) => ({
    name: s.name,
    body: source.slice(s.index, starts[i + 1]?.index ?? source.length),
  }));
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

function serverActionFiles(): string[] {
  return TREES.flatMap(walk).filter((rel) => /['"]use server['"]/.test(read(rel)));
}

/** Parameter list only, so `destinationEventId` is not an event id field. */
function parameterList(body: string): string {
  const paren = body.indexOf('(');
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
const EVENT_ID_GUARD =
  /await requireEventPermission\(\s*['"]event:manage['"]\s*,\s*\{\s*eventId:\s*input\.eventId\s*\}\s*\)/;
const SITE_GUARD = /await requireSiteAdmin\(\s*\)/;
const HELPER_GUARD = /await requireOrganizerEventAccess\(\s*\{/;
const HELPER_CATCH =
  /await requireEventPermission\(\s*['"]event:manage['"]\s*,\s*\{\s*eventId:\s*input\.eventId\s*\}\s*\)\.catch\(\(\)\s*=>\s*null\)/;

function guardPattern(name: string, body: string): RegExp {
  if (name === 'requireOrganizerEventAccess') return HELPER_CATCH;
  if (SITE_ADMIN.has(name)) return SITE_GUARD;
  if (HELPER_GUARD.test(body)) return HELPER_GUARD;
  if (/\beventId\b/.test(parameterList(body))) return EVENT_ID_GUARD;
  return SLUG_GUARD;
}

/**
 * Empty list means every export is guarded and the guard is the first
 * await. A non-empty list names the export and the branch that failed.
 * Throws (does not return "ok") when the source cannot be split.
 */
function guardViolations(source: string, opts?: { skip?: string[] }): string[] {
  const skip = new Set(opts?.skip ?? []);
  const fns = exportedFunctionBodies(source);
  if (fns.length === 0) {
    throw new Error('no exported functions — cannot evaluate the guard');
  }
  const violations: string[] = [];
  for (const fn of fns) {
    if (skip.has(fn.name)) continue;
    const pattern = guardPattern(fn.name, fn.body);
    if (!pattern.test(fn.body)) {
      violations.push(`${fn.name}: missing ${pattern}`);
      continue;
    }
    const inner = functionBody(fn.body);
    const statement = firstAwaitStatement(inner);
    if (!statement) {
      violations.push(`${fn.name}: no await — guard cannot be shown to run first`);
      continue;
    }
    if (!pattern.test(statement)) {
      violations.push(`${fn.name}: first await is not the guard (${statement.trim()})`);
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

function assertGuarded(source: string, opts?: { skip?: string[] }): void {
  const violations = guardViolations(source, opts);
  expect(violations, violations.join('\n')).toEqual([]);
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

describe('authz part 2 guard position (#354)', () => {
  test('the three trees contain zero requireAdmin( calls', () => {
    const hits: string[] = [];
    for (const rel of TREES.flatMap(walk)) {
      const lines = read(rel).split('\n');
      lines.forEach((line, index) => {
        if (line.includes('requireAdmin(')) {
          hits.push(`${rel}:${index + 1}:${line.trim()}`);
        }
      });
    }
    expect(hits).toEqual([]);
  });

  test('every use-server export is guarded before its first await', () => {
    const files = serverActionFiles();
    expect(files.length).toBeGreaterThanOrEqual(12);
    for (const rel of files) {
      assertGuarded(read(rel));
    }
  });

  test('requireOrganizerEventAccess keeps catch-to-null on the event id ref', () => {
    const source = read(
      'src/app/(admin)/organizer/events/[slug]/promotions/actions/_shared.ts',
    );
    assertGuarded(source, { skip: ['isAdChannelId', 'loadEventContext'] });
    const helper = exportedFunctionBodies(source).find(
      (fn) => fn.name === 'requireOrganizerEventAccess',
    );
    expect(helper).toBeDefined();
    expect(helper?.body).toMatch(HELPER_CATCH);
    expect(helper?.body).not.toMatch(/requireAdmin\s*\(/);
  });

  test('site-wide promotions exports are exactly the revision 2 list', () => {
    const found = new Set<string>();
    for (const rel of serverActionFiles()) {
      for (const fn of exportedFunctionBodies(read(rel))) {
        if (SITE_GUARD.test(fn.body)) found.add(fn.name);
      }
    }
    expect([...found].sort()).toEqual([...SITE_ADMIN].sort());
  });

  test('dropping the guard from a middle support export names that export', () => {
    const rel = 'src/app/(admin)/organizer/events/[slug]/support/actions/cases.ts';
    const source = read(rel);
    assertGuarded(source);
    const mutated = replaceExport(source, 'heartbeatSupportCasePresenceAction', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventSlug: slug \}\);\n/,
        '',
      ),
    );
    expect(mutated).toMatch(/export async function heartbeatSupportCasePresenceAction/);
    expect(braceDelta(mutated)).toBe(braceDelta(source));
    const violations = guardViolations(mutated);
    expect(violations.join('\n')).toMatch(/heartbeatSupportCasePresenceAction/);
    expect(violations.some((item) => item.startsWith('replyToSupportCaseAction'))).toBe(
      false,
    );
  });

  test('moving a support guard below the first read names that export', () => {
    const rel = 'src/app/(admin)/organizer/events/[slug]/support/actions/queues.ts';
    const source = read(rel);
    assertGuarded(source);
    const mutated = replaceExport(source, 'updateSupportQueueAction', (body) =>
      body.replace(
        /(await requireEventPermission\('event:manage', \{ eventSlug: slug \}\);\n)(\s*const event = await resolveEvent\(slug\);\n)/,
        '$2$1',
      ),
    );
    expect(mutated).toMatch(/const event = await resolveEvent\(slug\);/);
    const violations = guardViolations(mutated);
    expect(violations.join('\n')).toMatch(/updateSupportQueueAction/);
    expect(violations.some((item) => item.startsWith('createSupportQueueAction'))).toBe(
      false,
    );
  });

  test('dropping requireSiteAdmin from listPromotionPlaybooks names that export', () => {
    const rel = 'src/app/(admin)/organizer/events/[slug]/promotions/actions/generation.ts';
    const source = read(rel);
    assertGuarded(source);
    const mutated = replaceExport(source, 'listPromotionPlaybooks', (body) =>
      body.replace(/await requireSiteAdmin\(\);\n/, ''),
    );
    expect(mutated).toMatch(/export async function listPromotionPlaybooks/);
    const violations = guardViolations(mutated);
    expect(violations.join('\n')).toMatch(/listPromotionPlaybooks/);
    expect(violations.some((item) => item.startsWith('generatePromotionAssets'))).toBe(
      false,
    );
  });

  test('dropping the eventId guard from updateMetaCampaignStatus names that export', () => {
    const rel = 'src/app/(admin)/organizer/events/[slug]/promotions/actions/meta.ts';
    const source = read(rel);
    assertGuarded(source);
    const mutated = replaceExport(source, 'updateMetaCampaignStatus', (body) =>
      body.replace(
        /await requireEventPermission\("event:manage", \{ eventId: input\.eventId \}\);\n/,
        '',
      ),
    );
    const violations = guardViolations(mutated);
    expect(violations.join('\n')).toMatch(/updateMetaCampaignStatus/);
    expect(violations.some((item) => item.startsWith('pushAssetSetToMeta'))).toBe(false);
  });

  test('dropping the helper call from updateCampaignLandingPage names that export', () => {
    const rel =
      'src/app/(admin)/organizer/events/[slug]/promotions/actions/campaign-pages.ts';
    const source = read(rel);
    assertGuarded(source);
    const mutated = replaceExport(source, 'updateCampaignLandingPage', (body) =>
      body.replace(
        /const access = await requireOrganizerEventAccess\(\{\s*eventId: input\.eventId,\s*slug: input\.slug,\s*\}\);\n\s*if \(!access\.ok\) return \{ success: false, error: access\.error \};\n/,
        '',
      ),
    );
    expect(mutated).toMatch(/export async function updateCampaignLandingPage/);
    expect(braceDelta(mutated)).toBe(braceDelta(source));
    const violations = guardViolations(mutated);
    expect(violations.join('\n')).toMatch(/updateCampaignLandingPage/);
    expect(violations.some((item) => item.startsWith('createCampaignLandingPage'))).toBe(
      false,
    );
  });

  test('dropping catch-to-null from requireOrganizerEventAccess names that export', () => {
    const rel = 'src/app/(admin)/organizer/events/[slug]/promotions/actions/_shared.ts';
    const source = read(rel);
    const mutated = replaceExport(source, 'requireOrganizerEventAccess', (body) =>
      body.replace(/\.catch\(\(\) => null\)/, ''),
    );
    expect(mutated).toMatch(/await requireEventPermission\(/);
    expect(mutated).not.toMatch(/requireOrganizerEventAccess[\s\S]*\.catch\(\(\) => null\)/);
    const violations = guardViolations(mutated, {
      skip: ['isAdChannelId', 'loadEventContext'],
    });
    expect(violations.join('\n')).toMatch(/requireOrganizerEventAccess/);
  });
});
