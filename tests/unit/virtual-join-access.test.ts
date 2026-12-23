/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  user: vi.fn(), staff: vi.fn(), registration: vi.fn(), session: vi.fn(), url: vi.fn(), rate: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ prisma: {
  session: { findFirst: mocks.session }, registration: { findFirst: mocks.registration },
  virtualSession: { findFirst: mocks.url },
} }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.user }));
vi.mock('@/lib/event-member', () => ({ requireEventMemberAction: mocks.staff }));
vi.mock('@/lib/rate-limit', () => ({ assertPublicActionRateLimit: mocks.rate }));
import { getVirtualSessionJoinUrl } from '../../src/app/(public)/events/[eventSlug]/virtual/[sessionId]/join-actions';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.rate.mockResolvedValue({ ok: true });
  mocks.user.mockResolvedValue({ id: 'attendee-1' });
  mocks.staff.mockResolvedValue(null);
  mocks.registration.mockImplementation(({ where }) => where.eventId === 'event-1' && where.clerkUserId === 'attendee-1' && where.status === 'CONFIRMED' ? { id: 'registration-1' } : null);
  mocks.session.mockResolvedValue({ id: 'session-1', eventId: 'event-1', event: { scheduleStatus: 'PUBLISHED' } });
  mocks.url.mockResolvedValue({ provider: 'ZOOM', joinUrl: 'https://example.com/attendee-room' });
});
it('returns a join DTO only for the caller confirmed in the session event', async () => {
  expect(await getVirtualSessionJoinUrl('conference', 'session-1')).toEqual({ success: true, joinUrl: 'https://example.com/attendee-room' });
  expect(mocks.session).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'session-1', isPublished: true, event: { slug: 'conference' } } }));
  expect(mocks.url).toHaveBeenCalledWith(expect.objectContaining({ where: { sessionId: 'session-1', session: { eventId: 'event-1' } } }));
});
it.each(['anonymous', 'pending', 'cancelled', 'other-event', 'other-account'])('denies %s without querying join credentials', async kind => {
  if (kind === 'anonymous') mocks.user.mockResolvedValue(null);
  else mocks.registration.mockResolvedValue(null);
  const result = await getVirtualSessionJoinUrl('conference', 'session-1');
  expect(result).toEqual({ success: false, error: 'Register for this event and sign in to join live sessions.' });
  expect(mocks.url).not.toHaveBeenCalled();
});
it.each(['OWNER', 'ADMIN', 'global_admin'])('permits authorized event staff or site admin: %s', async kind => {
  mocks.registration.mockResolvedValue(null);
  mocks.staff.mockResolvedValue({ kind });
  expect((await getVirtualSessionJoinUrl('conference', 'session-1')).success).toBe(true);
  expect(mocks.staff).toHaveBeenCalledWith('event-1', 'event:manage');
});
it('applies the public action rate limit before any reads', async () => {
  mocks.rate.mockResolvedValue({ ok: false, error: 'limited' });
  expect(await getVirtualSessionJoinUrl('conference', 'session-1')).toEqual({ success: false, error: 'limited' });
  expect(mocks.session).not.toHaveBeenCalled();
  expect(mocks.rate).toHaveBeenCalledWith('public:virtual-join', 'publicForm');
});
it.each(['missing', 'draft'])('denies %s sessions before reading the URL', async kind => {
  mocks.session.mockResolvedValue(kind === 'missing' ? null : { eventId: 'event-1', event: { scheduleStatus: 'DRAFT' } });
  expect((await getVirtualSessionJoinUrl('conference', 'session-1')).success).toBe(false);
  expect(mocks.url).not.toHaveBeenCalled();
});
it('fails closed on database errors without disclosing the error', async () => {
  mocks.registration.mockRejectedValue(new Error('SENTINEL_private_database'));
  expect(await getVirtualSessionJoinUrl('conference', 'session-1')).toEqual({ success: false, error: 'Unable to load join details.' });
});
