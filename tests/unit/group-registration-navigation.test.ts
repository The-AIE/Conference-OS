/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement, type ReactNode } from 'react';
import { fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) =>
    createElement('a', { href, onClick: (event: React.MouseEvent) => { event.preventDefault(); router.push(href); } }, children),
}));
vi.mock('@/app/(public)/events/[eventSlug]/register/group/actions', () => ({ createGroupOrder: vi.fn(), updateGroupSeat: vi.fn() }));

import GroupRegistrationClient from '@/app/(public)/events/[eventSlug]/register/group/group-client';

it('leaves the group capability with a document request so the complete root layout is restored', () => {
  render(createElement(GroupRegistrationClient, {
    event: { id: 'event', slug: 'conference', name: 'Conference', startDate: '2027-05-01T13:00:00Z', timezone: 'UTC', ticketSaleOpen: true, ticketTypes: [] },
    groupOrder: { accessToken: 'issued-order', purchaserEmail: 'buyer@example.invalid', quantity: 2, amountCents: 0, paymentMethod: 'STRIPE', paymentStatus: 'PAID', status: 'ACTIVE', claimExpiresAt: '2027-04-01T00:00:00Z', ticketType: { name: 'Community pass' }, ticketOrder: null, seats: [] },
  }));
  const link = screen.getByRole('link', { name: 'View Schedule' });
  let documentNavigation = false;
  const observe = (event: MouseEvent) => {
    documentNavigation = !event.defaultPrevented;
    // Observe the browser default without asking jsdom to load another document.
    event.preventDefault();
  };
  document.addEventListener('click', observe, { once: true });
  fireEvent.click(link);
  expect(link.getAttribute('href')).toBe('/events/conference/schedule');
  expect(link.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(documentNavigation).toBe(true);
  expect(router.push).not.toHaveBeenCalled();
});
