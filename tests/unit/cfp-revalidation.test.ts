/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { rewriteCustomDomainHost } from '@/lib/middleware/custom-domain';
import type { McpAuthContext } from '@/lib/mcp-acl';
import { cfpPublicRevalidationPaths } from '@/lib/cfp-public-copy';
import { mapCustomDomainPath } from '@/lib/custom-domain-core';
const mocks = vi.hoisted(() => ({ update: vi.fn(), findUnique: vi.fn(), revalidatePath: vi.fn(), permission: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: {
  event: { update: mocks.update, findUnique: mocks.findUnique }, auditLog: { create: vi.fn() },
} }));
vi.mock('@/lib/middleware/event-access', () => ({
  resolveEventAccessReference: async () => 'first', enforceEventAccess: async () => null,
}));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: mocks.permission }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/prisma-retry', async () => {
  const { prisma } = await import('@/lib/db');
  return { withSerializableRetry: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma) };
});
import { updateCfpConfig } from '@/app/(admin)/organizer/events/[slug]/settings/actions/program';
import { updateEvent } from '@/lib/mcp-tools/handlers';
const ctx: McpAuthContext = { keyId: 'test-key', role: 'event_admin', eventId: 'event-1', scopes: ['mcp'] };
const expected = [
  ['/events/first'], ['/events/first/cfp'], ['/events/first/speak'], ['/events/first/speakers'],
  ['/organizer/events/first/settings'],
];
beforeEach(() => {
  vi.clearAllMocks();
  mocks.update.mockImplementation(async ({ data }) => ({ id: 'event-1', slug: 'first', ...data }));
  mocks.findUnique.mockResolvedValue({ startDate: new Date('2027-05-01'), endDate: new Date('2027-05-02'), _count: { sessions: 0 } });
});
function exactPaths() {
  expect(mocks.revalidatePath.mock.calls).toEqual(expected);
  expect(mocks.revalidatePath.mock.calls.flat()).not.toContain('/');
  expect(mocks.revalidatePath.mock.calls.flat().join(' ')).not.toMatch(/second|https?:|example\.test|layout/);
}
describe('CFP invalidation through real writers', () => {
  it('settings writes the config and invalidates exactly five ordered event paths', async () => {
    const data = { cfpOpen: false, cfpCloseDate: null, scholarshipOpen: false };
    expect(await updateCfpConfig('event-1', data)).toEqual({ ok: true, data: null });
    expect(mocks.update).toHaveBeenCalledWith({ where: { id: 'event-1' }, data, select: { slug: true } });
    exactPaths();
  });
  it.each([{ cfpOpen: true }, { cfpOpen: false }, { cfpCloseDate: '2027-02-01' }])(
    'MCP CFP-only patch %j works without datePatch', async patch => {
      await updateEvent(patch, ctx, 'event-1');
      expect(mocks.update.mock.calls[0][0].data).toEqual({ ...patch,
        ...('cfpCloseDate' in patch ? { cfpCloseDate: patch.cfpCloseDate ? new Date(patch.cfpCloseDate) : null } : {}),
      });
      expect(mocks.findUnique).not.toHaveBeenCalled();
      exactPaths();
    },
  );
  it('preserves MCP rejection of a null-only date patch', async () => {
    await expect(updateEvent({ cfpCloseDate: null }, ctx, 'event-1')).rejects.toThrow('No updatable event fields provided');
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
  it('MCP CFP plus event-date patch replaces the old invalidation', async () => {
    await updateEvent({ cfpOpen: true, endDate: '2027-05-03' }, ctx, 'event-1');
    exactPaths();
  });
  it('MCP non-CFP event-date patch keeps existing event-page behavior', async () => {
    await updateEvent({ endDate: '2027-05-03' }, ctx, 'event-1');
    expect(mocks.revalidatePath.mock.calls).toEqual([expected[0], expected[4]]);
  });
  it('MCP non-CFP patch without event dates keeps existing no-revalidation behavior', async () => {
    await updateEvent({ name: 'New name' }, ctx, 'event-1');
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
  it.each(['/', '/cfp', '/speak', '/speakers'])('real custom-domain rewrite maps %s to its internal cache path', async path => {
    const response = await rewriteCustomDomainHost(new NextRequest(`https://conf.example.test${path}`, {
      headers: { host: 'conf.example.test' },
    }));
    expect(response?.headers.get('x-middleware-rewrite')).toBe(`https://conf.example.test${mapCustomDomainPath(path, 'first')}`);
  });
  it('helper matches existing custom-domain destinations without hostname invalidation', () => {
    expect(cfpPublicRevalidationPaths('first')).toEqual(expected.slice(0, 4).flat());
    expect(['/', '/cfp', '/speak', '/speakers'].map(path => mapCustomDomainPath(path, 'first')))
      .toEqual(expected.slice(0, 4).flat());
  });
});
