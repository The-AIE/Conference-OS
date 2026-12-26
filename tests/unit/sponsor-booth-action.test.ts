/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, expect, it, vi } from 'vitest';
import { setBoothPurchaseAccessAction } from '@/app/(admin)/organizer/events/[slug]/sponsorship/booth-access-action';

const mocks = vi.hoisted(() => ({
  gate: vi.fn(), event: vi.fn(), set: vi.fn(), refresh: vi.fn(),
}));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: mocks.gate }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: mocks.event } } }));
vi.mock('@/lib/services/sponsor-booths', () => ({ setBoothPurchaseAccess: mocks.set }));
vi.mock('@/lib/services/sponsorship-action-result', () => ({ sponsorshipActionFailure: () => ({ success: false }) }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.refresh }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.event.mockResolvedValue({ id: 'event' });
});

it('denies an unauthorized caller before loading or writing a sponsorship', async () => {
  mocks.gate.mockRejectedValue(new Error('No access'));
  expect((await setBoothPurchaseAccessAction('summit', 'es', 'purchase', true)).success).toBe(false);
  expect(mocks.gate).toHaveBeenCalledWith('event:manage', { eventSlug: 'summit' });
  expect(mocks.event).not.toHaveBeenCalled();
  expect(mocks.set).not.toHaveBeenCalled();
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it('refuses a filter object as the purchase selector', async () => {
  expect((await setBoothPurchaseAccessAction('summit', 'es', { not: '' } as never, true)).success).toBe(false);
  expect(mocks.set).not.toHaveBeenCalled();
});

it.each([true, false])('applies organizer designation %s to the resolved event and purchase', async enabled => {
  expect(await setBoothPurchaseAccessAction('summit', 'es', 'purchase', enabled)).toEqual({ success: true });
  expect(mocks.event).toHaveBeenCalledWith({ where: { slug: 'summit' }, select: { id: true } });
  expect(mocks.set).toHaveBeenCalledWith('event', 'es', 'purchase', enabled);
  expect(mocks.refresh).toHaveBeenCalledWith('/sponsor/es');
});
