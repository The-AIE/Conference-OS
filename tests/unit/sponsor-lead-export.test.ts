/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { leadCsvRow } from '@/lib/sponsor-lead-export';
import { exportSponsorLeadsAction } from '@/app/(public)/sponsor/[eventSponsorId]/lead-export-actions';

const mocks = vi.hoisted(() => ({
  portal: vi.fn(), actor: vi.fn(), grants: vi.fn(), transaction: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ requireAuthOrDemoEventSponsor: mocks.portal, getCurrentUser: mocks.actor }));
vi.mock('@/lib/sponsor-access', () => ({ sponsorAccessForUser: mocks.grants }));
vi.mock('@/lib/db', () => ({ prisma: { $transaction: mocks.transaction } }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.portal.mockResolvedValue({ mode: 'user', readOnly: false, userId: 'actor' });
  mocks.actor.mockResolvedValue({ id: 'actor', email: 'user@example.org', role: 'sponsor' });
  mocks.grants.mockResolvedValue([]);
});

it('rejects malformed ids, demo and signed-out sessions before looking up grants', async () => {
  const denied = async (id: string) => {
    expect(await exportSponsorLeadsAction(id)).toEqual({ success: false, error: expect.any(String) });
  };
  await denied('../other');
  await denied(' ');
  expect(mocks.portal).not.toHaveBeenCalled();
  mocks.portal.mockResolvedValueOnce({ mode: 'demo', readOnly: true, userId: null });
  await denied('one');
  mocks.portal.mockRejectedValueOnce(new Error('private@example.org'));
  await denied('one');
  mocks.actor.mockResolvedValueOnce(null);
  await denied('one');
  mocks.actor.mockResolvedValueOnce({ id: 'other', role: 'admin' });
  await denied('one');
  expect(mocks.grants).not.toHaveBeenCalled();
  expect(mocks.transaction).not.toHaveBeenCalled();
});

it('requires an exact current #866 grant before starting an export transaction', async () => {
  mocks.grants.mockResolvedValueOnce([{ id: 'other', sponsorId: 'same', eventId: 'elsewhere' }]);
  expect(await exportSponsorLeadsAction('one')).toEqual({ success: false, error: expect.any(String) });
  expect(mocks.grants).toHaveBeenCalledWith('actor', 'user@example.org', { id: 'one' });
  expect(mocks.transaction).not.toHaveBeenCalled();
});

it('rejects a failed commit without returning draft rows or database messages', async () => {
  mocks.grants.mockResolvedValueOnce([{ id: 'one', eventId: 'event', sponsorId: 'company' }]);
  mocks.transaction.mockRejectedValue(new Error('private@example.org'));
  const result = await exportSponsorLeadsAction('one');
  expect(mocks.transaction).toHaveBeenCalledOnce();
  expect(result).toEqual({ success: false, error: expect.any(String) });
  expect(JSON.stringify(result)).not.toContain('private');
});

it('quotes CSV and neutralizes formula prefixes even behind controls, Unicode spaces or a BOM', () => {
  expect(leadCsvRow({
    firstName: 'Jo, "Jo"', lastName: '山田', email: null, companyName: 'First\r\nSecond', jobTitle: 'Director',
  })).toBe('"Jo, ""Jo""",山田,,"First\r\nSecond",Director');
  for (const prefix of ['=', '+', '-', '@', '\t=', '\n+', '\r-', ' \u0001@', '\ufeff\u00a0=', '\u200B@']) {
    const value = prefix + 'TEST';
    const cell = /[\r\n]/.test(value) ? '"\'' + value + '"' : "'" + value;
    expect(leadCsvRow({
      firstName: value, lastName: value, email: value, companyName: value, jobTitle: value,
    })).toBe(Array(5).fill(cell).join(','));
  }
});
