/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// #868: the passes and physical-booth sections moved out of
// sponsor-dashboard.tsx into their own panels. These tests render the real
// dashboard and pin what the move must keep: section order, the shared
// pending state and error banner, and every action call with its arguments.

import { createElement } from 'react';
import { act, fireEvent } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  allocate: vi.fn(),
  revoke: vi.fn(),
  hold: vi.fn(),
  confirm: vi.fn(),
  release: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/app/(public)/sponsor/[eventSponsorId]/actions', () => ({
  toggleBenefitAction: vi.fn(),
  claimAddOnAction: vi.fn(),
  saveVirtualBoothAction: vi.fn(),
  addOfferAction: vi.fn(),
  deleteOfferAction: vi.fn(),
  addAssetAction: vi.fn(),
  deleteAssetAction: vi.fn(),
  discloseConsenteeAttendeesAction: vi.fn(),
  allocateCompTicketsAction: mocks.allocate,
  revokeCompTicketAction: mocks.revoke,
  holdBoothAction: mocks.hold,
  confirmBoothAction: mocks.confirm,
  releaseMyBoothAction: mocks.release,
}));
import SponsorDashboard from '@/app/(public)/sponsor/[eventSponsorId]/sponsor-dashboard';

type Booth = { id: string; boothNumber: string; sizeLabel: string; status: string; heldUntil: Date | null };

function props(overrides: { myBooth?: Booth | null; boothIncluded?: boolean; pickable?: boolean } = {}) {
  return {
    eventSponsor: {
      id: 'es-1',
      event: { name: 'Conf', slug: 'conf' },
      sponsor: { companyName: 'Acme' },
      tier: { name: 'Gold', boothIncluded: overrides.boothIncluded ?? true, boothSizeOptions: ['10x10'], benefitItems: [{ id: 'b1' }] },
      benefitStatuses: [{ benefitId: 'b1', completed: true }],
      addOns: [],
      virtualBooth: null,
    },
    myBooth: overrides.myBooth ?? null,
    pickableBooths: overrides.pickable === false ? [] : [
      { id: 'bt1', boothNumber: '101', sizeLabel: '10x10', status: 'AVAILABLE', heldUntil: null, price: 100000, isFree: true },
    ],
    addOns: [],
    effectiveBenefits: [{ id: 'b1', name: 'Logo', description: 'd', quantity: null }],
    passesPanel: {
      issued: 1, claimed: 1, checkedIn: 0, cancelled: 0, unclaimed: 0, revoked: 1, unknown: 0,
      summaryLabel: '1 of 1 claimed',
      rows: [{ id: 'c1', ticketTypeName: 'GA', partnerStatus: 'claimed' as const, attendeeName: 'Ann', checkInAt: null, checkInLabel: null, canRevoke: true }],
    },
    compUsage: { allotment: 4, claimed: 1, open: 0, remaining: 3, summaryLabel: '1 / 4', tierTicketsIncluded: 4, overrideAllotment: null },
    ticketTypes: [{ id: 't1', name: 'GA', isComped: false }, { id: 't2', name: 'Comp', isComped: true }],
    boothPath: '/events/conf/booth/es-1',
  };
}

const flush = () => act(async () => { await Promise.resolve(); });

beforeEach(() => { vi.clearAllMocks(); });

it('renders the booth panel between add-ons and the virtual booth, and the passes panel last', () => {
  const { container } = render(createElement(SponsorDashboard, props()));
  const headings = [...container.querySelectorAll('h2')].map((h) => h.textContent?.trim());
  expect(headings).toEqual([
    'Consented attendee list',
    'Your benefits',
    'Add-on sponsorships',
    'Physical booth',
    'Virtual tradeshow booth',
    'Your passes & benefits',
  ]);
  expect(screen.getByTestId('comp-pass-summary').textContent).toBe('1 of 1 claimed');
  expect(screen.getByText('1 revoked pass excluded from the claimed count.')).toBeTruthy();
  expect(screen.getByText(/from Gold tier/)).toBeTruthy();
});

it('omits the booth panel when the tier has no booth and no inventory is pickable', () => {
  render(createElement(SponsorDashboard, props({ boothIncluded: false, pickable: false })));
  expect(screen.queryByText('Physical booth')).toBeNull();
});

it('generates claim links for the sponsor, sharing pending state with the rest of the dashboard', async () => {
  let resolve!: (value: unknown) => void;
  mocks.allocate.mockReturnValue(new Promise((r) => { resolve = r; }));
  render(createElement(SponsorDashboard, props()));
  expect((screen.getByLabelText('Ticket type for complimentary passes') as HTMLSelectElement).value).toBe('t2');
  fireEvent.change(screen.getByLabelText('Number of claim links'), { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText('Link expiry in days (optional)'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: /Generate 2 links/ }));

  expect(mocks.allocate).toHaveBeenCalledWith('es-1', { ticketTypeId: 't2', count: 2, expiryDays: null });
  // The consent button lives in the dashboard; it must see the panel's transition.
  expect(screen.getByRole('button', { name: 'Loading…' })).toBeTruthy();

  await act(async () => { resolve({ success: true, seats: [{ id: 's1', claimUrl: 'https://x.test/claim/1' }] }); });
  expect(screen.getByText('https://x.test/claim/1')).toBeTruthy();
  expect(mocks.refresh).toHaveBeenCalledTimes(1);
});

it('reports panel validation and action failures in the dashboard error banner', async () => {
  mocks.revoke.mockResolvedValue({ success: false, error: 'revoke failed' });
  render(createElement(SponsorDashboard, props()));
  fireEvent.change(screen.getByLabelText('Number of claim links'), { target: { value: '0' } });
  fireEvent.click(screen.getByRole('button', { name: /Generate 0 links/ }));
  expect(screen.getByText('Enter how many claim links to generate (at least 1).')).toBeTruthy();
  expect(mocks.allocate).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
  await flush();
  expect(mocks.revoke).toHaveBeenCalledWith('es-1', 'c1');
  expect(screen.getByText('revoke failed')).toBeTruthy();
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it('holds a pickable booth for the sponsor', async () => {
  mocks.hold.mockResolvedValue({ success: true });
  render(createElement(SponsorDashboard, props()));
  fireEvent.click(screen.getByTitle('Hold booth 101 (Available)'));
  await flush();
  expect(mocks.hold).toHaveBeenCalledWith('es-1', 'bt1');
  expect(mocks.refresh).toHaveBeenCalledTimes(1);
});

it('confirms or releases a held booth and releases an assigned one', async () => {
  mocks.confirm.mockResolvedValue({ success: true });
  mocks.release.mockResolvedValue({ success: true });
  const held = render(createElement(SponsorDashboard, props({
    myBooth: { id: 'bt1', boothNumber: '101', sizeLabel: '10x10', status: 'HELD', heldUntil: null },
  })));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm booth' }));
  await flush();
  fireEvent.click(screen.getByRole('button', { name: 'Let it go' }));
  await flush();
  expect(mocks.confirm).toHaveBeenCalledWith('es-1', 'bt1');
  expect(mocks.release).toHaveBeenCalledWith('es-1', 'bt1');
  held.unmount();

  render(createElement(SponsorDashboard, props({
    myBooth: { id: 'bt2', boothNumber: '102', sizeLabel: '10x10', status: 'ASSIGNED', heldUntil: null },
  })));
  expect(screen.getByText('Booth 102 (10x10) is yours.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Release booth' }));
  await flush();
  expect(mocks.release).toHaveBeenLastCalledWith('es-1', 'bt2');
});

it('keeps release available without offering confirmation after booth eligibility changes', async () => {
  mocks.release.mockResolvedValue({ success: true });
  for (const status of ['HELD', 'ASSIGNED']) {
    const view = render(createElement(SponsorDashboard, props({
      boothIncluded: false, pickable: false,
      myBooth: { id: 'bt1', boothNumber: '101', sizeLabel: '10x10', status, heldUntil: null },
    })));
    expect(screen.queryByRole('button', { name: 'Confirm booth' })).toBeNull();
    if (status === 'HELD') expect(screen.getByText(/no longer eligible/)).toBeTruthy();
    else expect(screen.getByText(/101 .* is yours/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: status === 'HELD' ? 'Let it go' : 'Release booth' }));
    await flush();
    view.unmount();
  }
  expect(mocks.release).toHaveBeenCalledTimes(2);
  expect(mocks.confirm).not.toHaveBeenCalled();
});

it('caps the selected type and drops stale choices after a refresh', async () => {
  const data = { ...props(), ticketTypes: [
    { id: 't1', name: 'GA', isComped: false, remaining: 2 },
    { id: 't2', name: 'Comp', isComped: true, remaining: 1 },
  ] };
  const view = render(createElement(SponsorDashboard, data));
  const count = screen.getByLabelText('Number of claim links');
  expect(count.getAttribute('max')).toBe('1');
  expect(screen.getByRole('option', { name: /Comp .*1 remaining/ })).toBeTruthy();
  fireEvent.change(count, { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: /Generate 2 links/ }));
  expect(mocks.allocate).not.toHaveBeenCalled();
  view.rerender(createElement(SponsorDashboard, { ...data, ticketTypes: data.ticketTypes.slice(0, 1) }));
  expect(count.getAttribute('max')).toBe('2');
  mocks.allocate.mockResolvedValue({ success: true, seats: [] });
  fireEvent.click(screen.getByRole('button', { name: /Generate 2 links/ }));
  await flush();
  expect(mocks.allocate).toHaveBeenCalledWith('es-1', { ticketTypeId: 't1', count: 2, expiryDays: 30 });
});
