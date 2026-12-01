/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync, readdirSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { EVENT_API_ACCESS_EXCEPTIONS, EVENT_API_MIDDLEWARE_ROUTES, eventApiAccessViolations } from '@/lib/event-api-access-guard';
import { NextRequest } from 'next/server';
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: async () => ({ id: 'gated', slug: 'gated', status: 'PUBLISHED', visibility: 'PRIVATE', accessPasswordHash: 'hash' }) } } }));
vi.mock('@/lib/event-member', () => ({ getEventMemberAccess: async () => null }));
import { enforceEventAccess } from '@/lib/middleware/event-access';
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
  const unregistered = 'src/app/api/new/route.ts';
  expect(eventApiAccessViolations({ [unregistered]: 'return event;' }, Object.create({ [unregistered]: 'inherited exception' }))).toEqual([unregistered]);
  const existing = 'src/app/api/public/session-card-data/route.ts';
  expect(eventApiAccessViolations({ [existing]: sources[existing].replace('await requirePublicEventAccess(req, eventSlug)', 'undefined') })).toEqual([existing]);
  for (const path of Object.keys(EVENT_API_ACCESS_EXCEPTIONS)) {
    const neighbor = path.replace('/route.', '/extra/route.');
    expect(eventApiAccessViolations({ [neighbor]: 'return event;' })).toEqual([neighbor]);
    expect(eventApiAccessViolations({ [path]: 'return event;' }, {})).toEqual([path]);
  }
});

it('every middleware exception actually resolves and denies its event before a handler (#528)', async () => {
  for (const [path, url] of Object.entries(EVENT_API_MIDDLEWARE_ROUTES)) {
    expect(sources, path).toHaveProperty(path);
    expect((await enforceEventAccess(new NextRequest(`https://conference.example${url}`)))?.status, path).toBe(401);
    expect(eventApiAccessViolations({ [path]: 'return event;' }, {}, {})).toEqual([path]);
  }
});
