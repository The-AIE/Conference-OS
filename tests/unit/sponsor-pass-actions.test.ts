/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { changeSponsorPassAction } from '@/app/(public)/sponsor/[eventSponsorId]/pass-actions';

const m = vi.hoisted(() => ({
  portal: vi.fn(), actor: vi.fn(), grants: vi.fn(), lookup: vi.fn(), limit: vi.fn(),
  run: vi.fn(), delivery: vi.fn(), refresh: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ requireAuthOrDemoEventSponsor: m.portal, getCurrentUser: m.actor }));
vi.mock('@/lib/db', () => ({ prisma: { eventSponsor: { findUnique: m.lookup } } }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimitPreset: m.limit }));
vi.mock('@/lib/sponsor-access', () => ({ sponsorAccessForUser: m.grants }));
vi.mock('@/lib/services/sponsor-pass-assignment', () => ({ changeSponsorPass: m.run }));
vi.mock('@/lib/services/sponsor-pass-delivery', () => ({ deliverSponsorPass: m.delivery }));
vi.mock('next/cache', () => ({ revalidatePath: m.refresh }));

const actor = { id: 'member', email: 'member@example.test', role: 'sponsor' };
const portal = { mode: 'user', readOnly: false, userId: actor.id };
const grant = { id: 'es', eventId: 'event', sponsorId: 'company' };
const seat = { id: 'seat', expectedVersion: 52 };
const resend = { ...seat, operation: 'resend' };
const guest = { name: null, email: 'guest@example.test' };

beforeEach(() => {
  vi.resetAllMocks();
  m.portal.mockResolvedValue(portal);
  m.actor.mockResolvedValue(actor);
  m.grants.mockResolvedValue([grant]);
  m.lookup.mockResolvedValue({ eventId: grant.eventId, event: { demoMode: false } });
  m.limit.mockResolvedValue({ allowed: true });
  m.run.mockResolvedValue('sent');
});

it.each(['assign', 'reassign', 'resend', 'revoke'])('binds %s to one session, sponsorship and seat', async operation => {
  const input = { ...seat, operation, ...(['assign', 'reassign'].includes(operation) ? guest : {}) };
  const status = operation === 'revoke' ? 'revoked' : 'sent';
  m.run.mockResolvedValue(status);
  expect(await changeSponsorPassAction('es', input)).toEqual({ success: true, status });
  expect(m.portal).toHaveBeenCalledWith('es', '/sponsor/es');
  expect(m.grants).toHaveBeenCalledWith(actor.id, actor.email, { id: 'es' });
  expect(m.lookup).toHaveBeenCalledWith({ where: grant, select: { eventId: true, event: { select: { demoMode: true } } } });
  expect(m.run).toHaveBeenCalledTimes(1);
  expect(m.run).toHaveBeenCalledWith(actor, { ...input, eventId: 'event', eventSponsorId: 'es' }, m.delivery);
  expect(m.refresh).toHaveBeenCalledWith('/sponsor/es');
  if (operation === 'revoke') expect(m.limit).not.toHaveBeenCalled();
  else expect(m.limit).toHaveBeenCalledWith('sponsor:pass-delivery', actor.id, 'publicForm');
});

it.each(['demo', 'read only', 'no subject', 'signed out', 'mismatch', 'missing actor', 'missing grant',
  'sibling grant', 'removed', 'demo event', 'admin demo', 'limit', 'limiter error'])('denies %s', async mode => {
  if (mode === 'demo') m.portal.mockResolvedValue({ ...portal, mode: 'demo' });
  if (mode === 'read only') m.portal.mockResolvedValue({ ...portal, readOnly: true });
  if (mode === 'no subject') m.portal.mockResolvedValue({ ...portal, userId: null });
  if (mode === 'signed out') m.portal.mockRejectedValue(new Error(guest.email));
  if (mode === 'mismatch') m.actor.mockResolvedValue({ id: 'another', role: 'admin' });
  if (mode === 'missing actor') m.actor.mockResolvedValue(null);
  if (mode === 'missing grant') m.grants.mockResolvedValue([]);
  if (mode === 'sibling grant') m.grants.mockResolvedValue([{ ...grant, id: 'other' }]);
  if (mode === 'removed') m.lookup.mockResolvedValue(null);
  if (mode === 'admin demo') m.actor.mockResolvedValue({ ...actor, role: 'admin' });
  if (mode === 'admin demo' || mode === 'demo event') m.lookup.mockResolvedValue({ eventId: 'event', event: { demoMode: true } });
  if (mode === 'limit') m.limit.mockResolvedValue({ allowed: false });
  if (mode === 'limiter error') m.limit.mockResolvedValue({ allowed: true, backendError: true });
  const result = await changeSponsorPassAction('es', resend);
  expect(result.success).toBe(false);
  expect(JSON.stringify(result)).not.toContain(guest.email);
  expect(m.run).not.toHaveBeenCalled();
  expect(m.delivery).not.toHaveBeenCalled();
});

it('refuses unsafe paths, invalid versions and client-supplied authority or receipt fields', async () => {
  for (const id of ['../es', 'es\n', '', 'x'.repeat(129)]) {
    expect((await changeSponsorPassAction(id, resend)).success).toBe(false);
  }
  expect(m.portal).not.toHaveBeenCalled();
  for (const extra of ['eventId', 'eventSponsorId', 'claimedByEmail', 'email', 'claimTokenHash', 'role', 'status', 'path']) {
    expect((await changeSponsorPassAction('es', { ...resend, [extra]: 'extra' })).success).toBe(false);
  }
  for (const expectedVersion of [-1, 0.5, NaN, Number.MAX_SAFE_INTEGER + 1, '52']) {
    expect((await changeSponsorPassAction('es', { ...resend, expectedVersion })).success).toBe(false);
  }
  expect(m.lookup).not.toHaveBeenCalled();
  expect(m.run).not.toHaveBeenCalled();
});

it.each(['conflict', 'retry', 'exception', 'cache'])('returns only fixed status and safe copy for %s', async mode => {
  const privateDiagnostic = new Error('private-' + guest.email);
  if (mode === 'exception') m.run.mockRejectedValue(privateDiagnostic);
  else if (mode === 'cache') m.refresh.mockImplementation(() => { throw privateDiagnostic; });
  else m.run.mockResolvedValue(mode);
  const result = await changeSponsorPassAction('es', resend);
  const status = mode === 'exception' || mode === 'cache' ? 'unavailable' : mode;
  expect(result).toEqual({ success: false, status, error: expect.any(String) });
  expect(JSON.stringify(result)).not.toContain(guest.email);
  expect(m.run).toHaveBeenCalledTimes(1);
  if (mode !== 'exception') expect(m.refresh).toHaveBeenCalledWith('/sponsor/es');
});
