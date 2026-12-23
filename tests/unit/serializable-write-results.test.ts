/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
const m = vi.hoisted(() => ({ transaction: vi.fn(), effect: vi.fn(), read: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: { $transaction: m.transaction, event: { findUnique: m.read } } }));
vi.mock('@/lib/auth', () => ({ requireAdmin: async () => 'actor' }));
vi.mock('@/lib/authz', () => ({ requireAuthorized: async () => 'actor' }));
vi.mock('@/lib/event-permission', () => ({ requireSiteAdmin: async () => 'actor', requireEventPermission: async () => 'actor' }));
vi.mock('next/cache', () => ({ revalidatePath: m.effect, revalidateTag: m.effect, updateTag: m.effect, unstable_cache: (fn: unknown) => fn }));
import { saveOrganization } from '@/app/(admin)/organizer/organization/actions';
import { saveFirstRunOrgIdentity } from '@/app/setup/actions';
import { saveCampaignPhases } from '@/app/(admin)/organizer/organization/homepage/campaign/actions';
import { updateEventDetails } from '@/app/(admin)/organizer/events/[slug]/settings/actions/details';
const date = new Date('2027-01-01');
const event = { id: 'event', slug: 'event', startDate: date, endDate: date, status: 'DRAFT', _count: { sessions: 0 } };
const input = { name: 'Event', slug: 'event', description: null, startDate: date, endDate: date, status: 'DRAFT' as const, eventFormat: 'IN_PERSON' as const, eventType: 'CONFERENCE' as const, timezone: 'UTC', bannerUrl: null, websiteUrl: null, xHandle: null, linkedinUrl: null, hashtag: null };
const calls = [
  ['organization', () => saveOrganization({ name: 'Organization' })],
  ['first run organization', () => saveFirstRunOrgIdentity({ name: 'Organization' })],
  ['campaign', () => saveCampaignPhases({ organizationId: 'org', eventId: 'event', snapshot: [], rows: [] })],
  ['details', () => updateEventDetails('event', input)],
] as const;
const expected = { ok: false, code: 'ERR_API_006', status: 409, message: 'Request conflicts with current resource state' };
const conflict = () => new Prisma.PrismaClientKnownRequestError('SYNTHETIC_PRIVATE_429', { code: 'P2034', clientVersion: 'test' });
beforeEach(() => { vi.resetAllMocks(); m.read.mockResolvedValue(event); });
it.each(calls)('%s returns exact bounded exhaustion after three transactional callbacks', async (_name, call) => {
  const query = vi.fn().mockRejectedValue(conflict());
  const tx = new Proxy({}, { get: () => new Proxy({}, { get: () => query }) });
  m.transaction.mockImplementation(async run => run(tx));
  expect(await call()).toEqual(expected);
  expect(m.transaction).toHaveBeenCalledTimes(3);
  expect(query).toHaveBeenCalledTimes(3);
  expect(m.effect).not.toHaveBeenCalled();
});
it.each(calls)('%s preserves a lookalike that did not exhaust the runner', async (_name, call) => {
  const error = { code: 'P2034', message: 'synthetic lookalike' };
  m.transaction.mockRejectedValue(error);
  await expect(call()).rejects.toBe(error);
  expect(m.transaction).toHaveBeenCalledTimes(1);
});
it.each(calls)('%s preserves an ordinary post-commit failure', async (name, call) => {
  const error = conflict();
  m.transaction.mockResolvedValue(name === 'campaign' ? { ok: true, rows: [] } : event);
  m.effect.mockImplementation(() => { throw error; });
  await expect(call()).rejects.toBe(error);
  expect(m.transaction).toHaveBeenCalledTimes(1);
  expect(m.effect).toHaveBeenCalledTimes(1);
});

it('retry exhaustion uses the canonical AppError through the service and HTTP boundary', async () => {
  const { withSerializableRetry } = await import('@/lib/prisma-retry');
  const { AppError, errorResponseFromUnknown } = await import('@/lib/errors');
  m.transaction.mockRejectedValue(conflict());
  const failure = await withSerializableRetry(async () => null, { exhaustion: 'typed' }).catch(error => error);
  expect(failure).toBeInstanceOf(AppError);
  expect(failure).toMatchObject({ code: 'ERR_API_006', httpStatus: 409 });
  const response = errorResponseFromUnknown(failure);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ code: 'ERR_API_006', error: 'Request conflicts with current resource state' });
  expect(m.transaction).toHaveBeenCalledTimes(3);
});
