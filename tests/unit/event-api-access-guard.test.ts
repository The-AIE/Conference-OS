/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { EVENT_API_ACCESS_EXCEPTIONS, eventApiAccessViolations } from '@/lib/event-api-access-guard';
const sources = Object.fromEntries(readdirSync('src/app/api', { recursive: true, encoding: 'utf8' })
  .filter((path) => /(?:^|\/)route\.tsx?$/.test(path))
  .map((path) => [`src/app/api/${path}`, readFileSync(`src/app/api/${path}`, 'utf8')]));
it('inventories every API handler, including event-owned record identifiers (#528)', () => {
  expect(eventApiAccessViolations(sources)).toEqual([]);
  for (const [path, reason] of Object.entries(EVENT_API_ACCESS_EXCEPTIONS)) {
    expect(sources, path).toHaveProperty(path);
    expect(reason.length, path).toBeGreaterThan(20);
  }
});
it('rejects new event-slug and owned-record handlers without an actual gate call (#528)', () => {
  for (const source of [
    'export async function GET(req) { return lookup(req.eventSlug); }',
    'export async function GET(req) { return lookup(req.sessionId); }',
    'import { requirePublicEventAccess } from "@/lib/public-event-access";',
    '// requirePublicEventAccess(req, slug)',
    'const example = "requirePublicEventAccess(req, slug)";',
  ]) expect(eventApiAccessViolations({ 'src/app/api/new/route.ts': source })).toEqual(['src/app/api/new/route.ts']);
  expect(eventApiAccessViolations({ 'src/app/api/new/route.ts': 'await requirePublicEventAccess(req, slug)' })).toEqual([]);
});
it('exceptions apply to exact paths only, and deleting a gate fails (#528)', () => {
  const existing = 'src/app/api/public/session-card-data/route.ts';
  expect(eventApiAccessViolations({ [existing]: sources[existing].replace('await requirePublicEventAccess(req, eventSlug)', 'undefined') })).toEqual([existing]);
  for (const path of Object.keys(EVENT_API_ACCESS_EXCEPTIONS)) {
    const neighbor = path.replace('/route.', '/extra/route.');
    expect(eventApiAccessViolations({ [neighbor]: 'return event;' })).toEqual([neighbor]);
    expect(eventApiAccessViolations({ [path]: 'return event;' }, {})).toEqual([path]);
  }
});
