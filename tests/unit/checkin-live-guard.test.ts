/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ rows: [] as Array<Record<string, string>>, confirm: vi.fn(), identity: vi.fn(), data: vi.fn(), log: vi.fn() }));
vi.mock('@/lib/auth', () => ({ resolveCurrentIdentity: mocks.identity, isIdentityProviderConfigured: () => true }));
vi.mock('next/navigation', () => ({ redirect: (path: string) => { throw new Error(path); } }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ error: mocks.log }) }));
vi.mock('@/lib/db', () => ({ prisma: {
  eventMember: { findMany: async ({ where }: { where: { eventId: string; status: string } }) => mocks.rows.filter(row => row.eventId === where.eventId && row.status === where.status), updateMany: mocks.confirm },
  registration: { findMany: mocks.data, findFirst: mocks.data, updateMany: mocks.data, count: mocks.data },
} }));
vi.mock('@/lib/checkin-reconciliation', () => ({ reconcileCheckInScan: mocks.data }));
import { checkInAttendee, undoCheckIn, searchAttendees, lookupByQrCode, getCheckInStats } from '@/lib/checkin-staff-actions';
const calls = [() => searchAttendees('event_a', 'Ada'), () => lookupByQrCode('event_a', 'qr'), () => checkInAttendee('event_a', 'reg'), () => undoCheckIn('event_a', 'reg'), () => getCheckInStats('event_a')];
beforeEach(() => {
  vi.resetAllMocks();
  mocks.rows = [{ id: 'member', eventId: 'event_a', userId: 'staff', email: 'staff@example.com', role: 'CHECKIN', status: 'ACTIVE' }];
  mocks.identity.mockResolvedValue({ status: 'ok', subject: 'staff', actor: { id: 'staff', email: 'staff@example.com', role: 'checkin' } });
  mocks.confirm.mockResolvedValue({ count: 1 });
});
it.each(['wrong-event', 'unassigned', 'REVOKED', 'REMOVED', 'identity-mismatch', 'email-mismatch', 'removed-after-read'])('all kiosk actions deny %s through the real guard', async (state) => {
  if (state === 'wrong-event') mocks.rows[0].eventId = 'event_b';
  if (state === 'unassigned') mocks.rows = [];
  if (state === 'REVOKED' || state === 'REMOVED') mocks.rows[0].status = state;
  if (state === 'identity-mismatch') mocks.rows[0].userId = 'another';
  if (state === 'email-mismatch') mocks.rows[0].email = 'another@example.com';
  if (state === 'removed-after-read') mocks.confirm.mockResolvedValue({ count: 0 });
  for (const call of calls) await expect(call()).rejects.toThrow('/unauthorized');
  expect(mocks.data).not.toHaveBeenCalled();
  expect(mocks.log).not.toHaveBeenCalled();
});
it('same-event ACTIVE CHECKIN reaches the write and confirms the identity and email together', async () => {
  mocks.data.mockResolvedValue({ status: 'checked_in', message: 'Attendee checked in successfully.' });
  await expect(checkInAttendee('event_a', 'reg')).resolves.toBeUndefined();
  expect(mocks.data).toHaveBeenCalledWith('event_a', expect.objectContaining({ registrationId: 'reg' }));
  expect(mocks.confirm).toHaveBeenCalledWith({ where: { id: 'member', eventId: 'event_a', status: 'ACTIVE', role: 'CHECKIN', email: 'staff@example.com', OR: [{ userId: 'staff' }, { userId: null }] }, data: { userId: 'staff' } });
});
it('staff failures return and log only fixed text', async () => {
  mocks.data.mockRejectedValue(new Error('private fixture identifier'));
  const messages = ['Failed to search attendees', 'Failed to lookup QR code', 'Failed to check in attendee', 'Failed to undo check-in', 'Failed to get check-in stats'];
  for (const [index, call] of calls.entries()) await expect(call()).rejects.toThrow(messages[index]);
  expect(mocks.log.mock.calls).toEqual([['searchAttendees error:'], ['lookupByQrCode error:'], ['checkInAttendee error:'], ['undoCheckIn error:'], ['getCheckInStats error:']]);
});
