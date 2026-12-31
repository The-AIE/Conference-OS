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
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  disclose: vi.fn(),
  allocate: vi.fn(),
  change: vi.fn(),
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
  discloseConsenteeAttendeesAction: mocks.disclose,
  allocateCompTicketsAction: mocks.allocate,
  revokeCompTicketAction: vi.fn(),
  holdBoothAction: mocks.hold,
  confirmBoothAction: mocks.confirm,
  releaseMyBoothAction: mocks.release,
}));
vi.mock('@/app/(public)/sponsor/[eventSponsorId]/pass-actions', () => ({ changeSponsorPassAction: mocks.change }));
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
    reportAvailable: true,
    boothPath: '/events/conf/booth/es-1',
  };
}

const flush = () => act(async () => { await Promise.resolve(); });

beforeEach(() => { vi.clearAllMocks(); mocks.change.mockReset(); });

it.each(['denied', 'transport'])('clears the old consent list and audit summary during a %s retry', async failure => {
  const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const revoke = vi.fn();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:synthetic');
    static revokeObjectURL = revoke;
  });
  onTestFinished(() => {
    clicked.mockRestore();
    vi.unstubAllGlobals();
  });
  let settle!: () => void;
  mocks.disclose.mockResolvedValueOnce({
    success: true, attendees: [{ registrationId: 'r1', firstName: 'Test', lastName: 'Guest', email: 'guest@example.test' }],
    auditLogId: 'first-audit', csv: 'email\nguest@example.test', totalRegistrations: 2, excludedCount: 1,
  });
  mocks.disclose.mockReturnValueOnce(new Promise((resolve, reject) => {
    settle = () => failure === 'denied'
      ? resolve({ success: false, error: 'fixture-private-detail' })
      : reject(new Error('fixture-private-detail'));
  }));

  render(createElement(SponsorDashboard, props()));
  const download = () => fireEvent.click(screen.getByRole('button', { name: /View & download consented list/ }));
  download();
  await flush();
  screen.getByText('guest@example.test');
  screen.getByText(/first-audit/);
  expect(clicked).toHaveBeenCalledTimes(1);
  expect(revoke).toHaveBeenCalledWith('blob:synthetic');
  download();
  // Settle the transition even when a stale display regresses. A pending
  // action can otherwise interfere with unrelated dashboard tests.
  try {
    expect(screen.queryByText('guest@example.test')).toBeNull();
    expect(screen.queryByText(/first-audit/)).toBeNull();
    expect(screen.queryByText(/excluded without active consent/)).toBeNull();
  } finally {
    await act(async () => { settle(); });
  }
  screen.getByText('Could not load consented attendees.');
  expect(screen.queryByText(/fixture-private-detail/)).toBeNull();
  expect(screen.queryByText('guest@example.test')).toBeNull();
  expect(screen.queryByText(/first-audit/)).toBeNull();
  expect(mocks.disclose).toHaveBeenCalledTimes(2);
  expect(clicked).toHaveBeenCalledTimes(1);
  expect(revoke).toHaveBeenCalledTimes(1);
});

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
  mocks.change.mockResolvedValue({ success: false, status: 'limited', error: 'revoke failed' });
  render(createElement(SponsorDashboard, openSeat()));
  fireEvent.change(screen.getByLabelText('Number of claim links'), { target: { value: '0' } });
  fireEvent.click(screen.getByRole('button', { name: /Generate 0 links/ }));
  expect(screen.getByText('Enter how many claim links to generate (at least 1).')).toBeTruthy();
  expect(mocks.allocate).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
  await flush();
  expect(mocks.change).toHaveBeenCalledWith('es-1', { operation: 'revoke', id: 'c1', expectedVersion: 123 });
  expect(screen.getByText('revoke failed')).toBeTruthy();
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it('unmounts the report and clears its data when eligibility changes', async () => {
  const data = props();
  const view = render(createElement(SponsorDashboard, { ...data, reportAvailable: false }));
  expect(screen.queryByText('Consented attendee list')).toBeNull();
  expect(screen.queryByRole('button', { name: /View & download/ })).toBeNull();
  view.rerender(createElement(SponsorDashboard, data));
  mocks.disclose.mockResolvedValueOnce({
    success: true, attendees: [{ registrationId: 'r1', firstName: 'Test', lastName: 'Guest', email: 'guest@example.test' }],
    auditLogId: 'old-audit', totalRegistrations: 1, excludedCount: 0,
  });
  fireEvent.click(screen.getByRole('button', { name: /View & download/ }));
  await flush();
  screen.getByText('guest@example.test');
  view.rerender(createElement(SponsorDashboard, { ...data, reportAvailable: false }));
  expect(screen.queryByText('guest@example.test')).toBeNull();
  view.rerender(createElement(SponsorDashboard, data));
  expect(screen.queryByText('guest@example.test')).toBeNull();
  expect(screen.queryByText(/old-audit/)).toBeNull();
});

it.each(['sponsorship changes', 'eligibility is lost and restored'])(
  'discards an in-flight download after %s', async change => {
  const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:synthetic');
    static revokeObjectURL = vi.fn();
  });
  onTestFinished(() => {
    clicked.mockRestore();
    vi.unstubAllGlobals();
  });
  let settle!: () => void;
  mocks.disclose.mockReturnValueOnce(new Promise(resolve => {
    settle = () => resolve({ success: true, auditLogId: 'stale-audit', csv: 'email', attendees: [] });
  }));
  const data = props();
  const view = render(createElement(SponsorDashboard, data));
  fireEvent.click(screen.getByRole('button', { name: /View & download/ }));
  try {
    if (change === 'sponsorship changes') {
      view.rerender(createElement(SponsorDashboard, { ...data, eventSponsor: { ...data.eventSponsor, id: 'es-2' } }));
    } else {
      view.rerender(createElement(SponsorDashboard, { ...data, reportAvailable: false }));
      expect(screen.queryByRole('heading', { name: 'Consented attendee list' })).toBeNull();
      view.rerender(createElement(SponsorDashboard, data));
      screen.getByRole('heading', { name: 'Consented attendee list' });
    }
  } finally {
    // Finish the original transition even if the intermediate assertion fails.
    await act(async () => { settle(); });
  }
  expect(mocks.disclose).toHaveBeenCalledWith('es-1');
  expect(clicked).not.toHaveBeenCalled();
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(screen.queryByText(/stale-audit/)).toBeNull();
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

function openSeat(recipient: string | null = null, version = 123, expired = false) {
  const data = props();
  const seat = { ...data.passesPanel.rows[0], partnerStatus: 'unclaimed' as const, attendeeName: null,
    assignment: { recipient, version, expired, delivery: recipient ? 'unconfirmed' as const : 'open' as const } };
  return { ...data, passesPanel: { ...data.passesPanel, rows: [seat] } };
}

it('keeps even inconsistent claimed rows read-only', () => {
  const data = openSeat();
  render(createElement(SponsorDashboard, { ...data, passesPanel: { ...data.passesPanel,
    rows: [{ ...data.passesPanel.rows[0], partnerStatus: 'claimed', attendeeName: 'Ann' }] } }));
  expect(screen.queryByRole('button', { name: /^(Assign|Revoke|Reassign|Resend)$/ })).toBeNull();
});

it('sends one scoped assignment and refreshes on a failed delivery even with no seats left', async () => {
  let finish!: () => void;
  mocks.change.mockReturnValueOnce(new Promise(resolve => {
    finish = () => resolve({ success: false, status: 'retry', error: 'Delivery was not confirmed.' });
  }));
  const data = openSeat();
  data.compUsage.remaining = 0;
  render(createElement(SponsorDashboard, data));
  fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
  fireEvent.change(screen.getByLabelText('Recipient email'), { target: { value: 'guest@example.test' } });
  const button = screen.getByRole('button', { name: 'Assign and send' }) as HTMLButtonElement;
  fireEvent.click(button);
  fireEvent.submit(button.form!);
  expect(button.disabled).toBe(true);
  expect(screen.getByText('Updating pass…')).toBeTruthy();
  expect(mocks.change.mock.calls).toEqual([['es-1',
    { id: 'c1', expectedVersion: 123, operation: 'assign', email: 'guest@example.test', name: null }]]);
  await act(async () => finish());
  expect(screen.getByText('Delivery was not confirmed.')).toBeTruthy();
  expect(mocks.refresh).toHaveBeenCalledTimes(1);
  expect(mocks.allocate).not.toHaveBeenCalled();
});

it('resumes the same pass on reload and drops stale input when the recipient changes', async () => {
  const view = render(createElement(SponsorDashboard, openSeat('first@example.test')));
  expect(screen.getByText(/Delivery unconfirmed/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Reassign' }));
  fireEvent.change(screen.getByLabelText('Recipient email'), { target: { value: 'stale@example.test' } });
  view.rerender(createElement(SponsorDashboard, openSeat('next@example.test', 124)));
  expect(screen.queryByDisplayValue('stale@example.test')).toBeNull();
  expect(screen.queryByText(/first@example.test/)).toBeNull();
  mocks.change.mockResolvedValueOnce({ success: false, status: 'conflict', error: 'Check the pass.' });
  fireEvent.click(screen.getByRole('button', { name: 'Resend' }));
  await flush();
  expect(mocks.change.mock.calls).toEqual([['es-1', { id: 'c1', expectedVersion: 124, operation: 'resend' }]]);
  expect(screen.getByText('Check the pass.')).toBeTruthy();
  expect(mocks.refresh).toHaveBeenCalledTimes(1);
  view.rerender(createElement(SponsorDashboard, props()));
  expect(screen.queryByRole('button', { name: 'Resend' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull();
  expect(screen.queryByText(/next@example.test/)).toBeNull();
});

it('reassigns without allocating and clears a replaced link even before refresh returns', async () => {
  mocks.allocate.mockResolvedValueOnce({ success: true, seats: [{ id: 'c1', claimUrl: 'https://example.test/old' }] });
  mocks.change.mockResolvedValueOnce({ success: true, status: 'sent' });
  const view = render(createElement(SponsorDashboard, openSeat()));
  fireEvent.click(screen.getByRole('button', { name: /Generate 1 link/ }));
  await flush();
  expect(screen.getByText('https://example.test/old')).toBeTruthy();
  view.rerender(createElement(SponsorDashboard, openSeat('first@example.test', 125)));
  expect(screen.queryByText('https://example.test/old')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Reassign' }));
  fireEvent.change(screen.getByLabelText('Recipient email'), { target: { value: 'replacement@example.test' } });
  fireEvent.change(screen.getByLabelText('Recipient name (optional)'), { target: { value: ' New Guest ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Reassign and send' }));
  await flush();
  expect(mocks.change.mock.calls).toEqual([['es-1', { operation: 'reassign', id: 'c1',
    expectedVersion: 125, email: 'replacement@example.test', name: 'New Guest' }]]);
  expect(screen.getByText('Pass email sent.')).toBeTruthy();
  expect(mocks.allocate).toHaveBeenCalledTimes(1);
  expect(mocks.refresh).toHaveBeenCalledTimes(2);
});

it('offers only revocation on an expired pass and handles a lost receipt privately', async () => {
  const view = render(createElement(SponsorDashboard, openSeat('former@example.test', 129, true)));
  expect(screen.queryByRole('button', { name: /^(Resend|Reassign|Assign)$/ })).toBeNull();
  mocks.change.mockRejectedValueOnce(new Error('sensitive-detail'));
  fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
  await flush();
  expect(screen.getByText(/Could not confirm this change/)).toBeTruthy();
  expect(screen.queryByText(/sensitive-detail/)).toBeNull();
  expect(mocks.refresh).toHaveBeenCalledTimes(1);
  mocks.change.mockResolvedValueOnce({ success: true, status: 'revoked' });
  fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
  await flush();
  expect(screen.getByText('Pass revoked.')).toBeTruthy();
  const changed = openSeat();
  changed.eventSponsor.id = 'different';
  view.rerender(createElement(SponsorDashboard, changed));
  expect(screen.queryByText('Pass revoked.')).toBeNull();
  expect(screen.queryByText(/former@example.test/)).toBeNull();
});
