/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #2307 — a demo-mode rejection on the people-query page renders the
 * read-only notice, not the red error banner.
 */

import { createElement } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const mocks = vi.hoisted(() => ({
  querySegmentMatchesAction: vi.fn(),
  createSegmentAction: vi.fn(),
  updateSegmentAction: vi.fn(),
  deleteSegmentAction: vi.fn(),
  pushSegmentToCrmAction: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

vi.mock('@/app/(admin)/organizer/events/[slug]/segments/actions', () => ({
  querySegmentMatchesAction: mocks.querySegmentMatchesAction,
  createSegmentAction: mocks.createSegmentAction,
  updateSegmentAction: mocks.updateSegmentAction,
  deleteSegmentAction: mocks.deleteSegmentAction,
  pushSegmentToCrmAction: mocks.pushSegmentToCrmAction,
}));

import SegmentsManager from '../../src/app/(admin)/organizer/events/[slug]/segments/segments-manager';

const props = {
  eventId: 'event_1',
  slug: 'ai-space-jam',
  eventName: 'AI Space Jam',
  segments: [],
  ticketTypes: [],
};

function renderManager() {
  return render(createElement(SegmentsManager, props));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createSegmentAction.mockResolvedValue({ success: true, id: 'seg_1' });
  mocks.updateSegmentAction.mockResolvedValue({ success: true, id: 'seg_1' });
  mocks.deleteSegmentAction.mockResolvedValue({ success: true });
  mocks.pushSegmentToCrmAction.mockResolvedValue({ success: true });
});

describe('SegmentsManager demo rejection (#2307)', () => {
  it('renders the read-only notice instead of the error banner when the match query is rejected as demo', async () => {
    mocks.querySegmentMatchesAction.mockResolvedValue({
      success: false,
      readOnly: true,
    });

    renderManager();

    expect(await screen.findByText('Demo — read only')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Dismiss error' })).toBeNull();
    expect(screen.queryByText('NEXT_REDIRECT')).toBeNull();
    expect(screen.queryByText('Failed to load matches')).toBeNull();
  });

  it('renders the read-only notice instead of the error banner when saving a segment is rejected as demo', async () => {
    mocks.querySegmentMatchesAction.mockResolvedValue({
      success: true,
      count: 0,
      page: 1,
      pageSize: 25,
      totalPages: 0,
      rows: [],
    });
    mocks.createSegmentAction.mockResolvedValue({
      success: false,
      readOnly: true,
    });

    renderManager();

    await waitFor(() => {
      expect(mocks.querySegmentMatchesAction).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save as segment' }));
    fireEvent.change(screen.getByPlaceholderText(/Checked-in VIP/), {
      target: { value: 'VIP attendees' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create segment' }));

    expect(await screen.findByText('Demo — read only')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Dismiss error' })).toBeNull();
    expect(screen.queryByText('NEXT_REDIRECT')).toBeNull();
    expect(screen.queryByText('Failed to save segment')).toBeNull();
  });
});
