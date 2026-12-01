/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ authenticate: vi.fn(), user: vi.fn(), member: vi.fn() }));
vi.mock('@clerk/nextjs/server', () => ({ clerkClient: async () => ({ authenticateRequest: mocks.authenticate, users: { getUser: mocks.user } }) }));
vi.mock('@/lib/db', () => ({ prisma: { eventMember: { findFirst: mocks.member } } }));
import { clerkIdentityProvider } from '@/lib/identity/clerk';
import { getEventMemberAccess } from '@/lib/event-member';
beforeEach(() => {
  vi.stubEnv('CLERK_SECRET_KEY', 'configured');
  vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'configured');
  mocks.authenticate.mockResolvedValue({ toAuth: () => ({ userId: 'staff' }) });
  mocks.user.mockResolvedValue({ id: 'staff', publicMetadata: { role: 'attendee' } });
  mocks.member.mockResolvedValue({ id: 'membership', userId: 'staff', status: 'ACTIVE', role: 'ADMIN' });
});
afterEach(() => vi.unstubAllEnvs());
it('authenticates the actual middleware request before resolving event-specific staff (#528)', async () => {
  const request = new Request('https://conference.example/events/gated');
  const access = await getEventMemberAccess('event', () => clerkIdentityProvider.resolveRequestActor!(request));
  expect(access).toMatchObject({ kind: 'member', clerkUserId: 'staff', eventMemberRole: 'ADMIN' });
  expect(mocks.authenticate).toHaveBeenCalledWith(request);
  expect(mocks.member.mock.calls.at(-1)?.[0].where).toEqual({ eventId: 'event', status: 'ACTIVE', OR: [{ userId: 'staff' }] });
  mocks.member.mockResolvedValue(null);
  expect(await getEventMemberAccess('other-event', () => clerkIdentityProvider.resolveRequestActor!(request))).toBeNull();
});
it('rejects anonymous, forged, unavailable, and mismatched identities (#528)', async () => {
  const request = new Request('https://conference.example/events/gated', { headers: { 'x-user-id': 'staff' } });
  mocks.authenticate.mockResolvedValue({ toAuth: () => ({ userId: null }) });
  expect(await clerkIdentityProvider.resolveRequestActor!(request)).toEqual({ status: 'unauthenticated' });
  mocks.authenticate.mockRejectedValue(new Error('unavailable'));
  expect(await clerkIdentityProvider.resolveRequestActor!(request)).toEqual({ status: 'transient_error' });
  mocks.authenticate.mockResolvedValue({ toAuth: () => ({ userId: 'staff' }) });
  mocks.user.mockResolvedValue({ id: 'different', publicMetadata: { role: 'admin' } });
  expect(await getEventMemberAccess('event', () => clerkIdentityProvider.resolveRequestActor!(request))).toBeNull();
  vi.stubEnv('CLERK_SECRET_KEY', '');
  expect(await clerkIdentityProvider.resolveRequestActor!(request)).toEqual({ status: 'unconfigured' });
});
