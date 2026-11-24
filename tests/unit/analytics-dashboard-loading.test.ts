/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** @vitest-environment jsdom */

/**
 * The editable analytics view shows its loading skeleton again when the
 * event changes while it stays mounted, instead of showing the previous
 * event's result until the new fetch settles.
 */

import { createElement } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const mocks = vi.hoisted(() => ({ getAnalyticsData: vi.fn() }));

vi.mock('@/app/(admin)/organizer/events/[slug]/analytics/actions', () => ({
  getAnalyticsData: (...args: unknown[]) => mocks.getAnalyticsData(...args),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('@/lib/client-errors', () => ({ captureClientError: vi.fn() }));

const { default: AnalyticsDashboard } = await import(
  '@/app/(admin)/organizer/events/[slug]/analytics/analytics-dashboard'
);

const pnl = {
  revenuePlanCents: 0,
  revenueActualCents: 0,
  expensesBudgetedCents: 0,
  expensesActualCents: 0,
  expensesVarianceCents: 0,
  netPlanCents: 0,
  netActualCents: 0,
  marginPlan: null,
  marginActual: null,
  revenueTargetCents: null,
  varianceToTargetCents: null,
};

describe('AnalyticsDashboard loading state', () => {
  it('shows the skeleton again when the event changes under a mounted dashboard', async () => {
    mocks.getAnalyticsData.mockImplementation((eventId: string) =>
      eventId === 'evt_a' ? Promise.reject(new Error('down')) : new Promise(() => {}),
    );
    const eventA = { id: 'evt_a', name: 'A', slug: 'a' };
    const eventB = { id: 'evt_b', name: 'B', slug: 'b' };

    const { rerender } = render(createElement(AnalyticsDashboard, { event: eventA, pnl }));
    expect(screen.getByText('Loading analytics')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Loading analytics')).toBeNull());

    rerender(createElement(AnalyticsDashboard, { event: eventB, pnl }));
    expect(screen.getByText('Loading analytics')).toBeTruthy();
  });

  it('keeps read-only Retry settled, since read-only never fetches', () => {
    mocks.getAnalyticsData.mockClear();
    const event = { id: 'evt_demo', name: 'Demo', slug: 'demo' };
    render(createElement(AnalyticsDashboard, { event, pnl, readOnly: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.queryByText('Loading analytics')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(mocks.getAnalyticsData).not.toHaveBeenCalled();
  });
});
