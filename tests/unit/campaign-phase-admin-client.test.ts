/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '../helpers/component-render';
import type { CampaignPhaseAdminRow } from '@/app/(admin)/organizer/organization/homepage/campaign/campaign-phase-core';

const saveCampaignPhases = vi.hoisted(() => vi.fn());
vi.mock('@/app/(admin)/organizer/organization/homepage/campaign/actions', () => ({
  saveCampaignPhases,
}));

const { default: CampaignPhaseClient } = await import(
  '@/app/(admin)/organizer/organization/homepage/campaign/campaign-phase-client'
);

const rows: CampaignPhaseAdminRow[] = [
  {
    id: 'phase_1',
    key: 'announced',
    label: 'Conference announced',
    startsAt: '2026-11-01T14:00:00.000Z',
    ctaText: 'View schedule',
    ctaHref: '/events/example/schedule',
    altText: null,
    altHref: null,
    showKeys: ['schedule'],
    hideKeys: [],
    updatedAt: '2026-09-06T12:00:00.000Z',
  },
  {
    id: 'phase_2',
    key: 'tickets',
    label: 'Tickets available',
    startsAt: '2026-12-01T14:00:00.000Z',
    ctaText: 'Register',
    ctaHref: '/events/example/register',
    altText: 'Questions?',
    altHref: '#contact',
    showKeys: ['contact'],
    hideKeys: ['manifesto'],
    updatedAt: '2026-09-06T12:05:00.000Z',
  },
];

function renderClient(initialRows = rows) {
  return render(
    createElement(CampaignPhaseClient, {
      organizationId: 'org_1',
      organizationName: 'ConferenceOS',
      eventId: 'event_1',
      eventName: 'Example Conference',
      eventSlug: 'example',
      homepageKeys: ['schedule', 'contact', 'manifesto'],
      initialRows,
    }),
  );
}

describe('CampaignPhaseClient accessible full-set editor (#1860)', () => {
  beforeEach(() => {
    saveCampaignPhases.mockReset();
    saveCampaignPhases.mockResolvedValue({ ok: true, rows });
  });

  it('uses native labelled controls, ordered-list semantics, and labelled visibility groups', () => {
    renderClient();

    const list = screen.getByRole('list', { name: 'Campaign phases in activation order' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getAllByLabelText('Phase key')[0]?.getAttribute('readonly')).not.toBeNull();
    expect(screen.getAllByLabelText('Phase label')).toHaveLength(2);
    expect(screen.getAllByLabelText('Activation date and time (UTC)')).toHaveLength(2);
    expect(screen.getAllByRole('group', { name: 'Force sections visible' })).toHaveLength(2);
    expect(screen.getAllByRole('group', { name: 'Force sections hidden' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Move Conference announced earlier' }).getAttribute('type')).toBe('button');
    expect(screen.getByRole('button', { name: 'Delete Tickets available' }).getAttribute('type')).toBe('button');
  });

  it('creates, edits, deletes, and reorders with keyboard-operable buttons', () => {
    renderClient();
    const later = screen.getByRole('button', { name: 'Move Conference announced later' });
    later.focus();
    expect(document.activeElement).toBe(later);
    fireEvent.click(later);
    expect((screen.getAllByLabelText('Phase key')[0] as HTMLInputElement).value).toBe('tickets');

    fireEvent.change(screen.getAllByLabelText('Phase label')[0]!, {
      target: { value: 'Tickets now available' },
    });
    expect((screen.getAllByLabelText('Phase label')[0] as HTMLInputElement).value).toBe('Tickets now available');

    fireEvent.click(screen.getByRole('button', { name: 'Delete Conference announced' }));
    expect(screen.getAllByLabelText('Phase key')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Add campaign phase' }));
    expect(screen.getAllByLabelText('Phase key')).toHaveLength(2);
    expect(screen.getAllByLabelText('Phase key')[1]?.getAttribute('readonly')).toBeNull();
  });

  it('runs shared validation on the client and blocks malformed saves', async () => {
    renderClient();
    fireEvent.change(screen.getAllByLabelText('Phase label')[0]!, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save campaign phases' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/label/i);
    expect(saveCampaignPhases).not.toHaveBeenCalled();
  });

  it('submits the complete snapshot and normalized reordered set', async () => {
    renderClient();
    fireEvent.click(screen.getByRole('button', { name: 'Move Conference announced later' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save campaign phases' }));

    await waitFor(() => expect(saveCampaignPhases).toHaveBeenCalledTimes(1));
    expect(saveCampaignPhases).toHaveBeenCalledWith({
      organizationId: 'org_1',
      eventId: 'event_1',
      snapshot: [
        { id: 'phase_1', updatedAt: '2026-09-06T12:00:00.000Z' },
        { id: 'phase_2', updatedAt: '2026-09-06T12:05:00.000Z' },
      ],
      rows: [
        { ...rows[1], startsAt: rows[0]!.startsAt },
        { ...rows[0], startsAt: rows[1]!.startsAt },
      ],
    });
    expect(screen.getByRole('status').textContent).toMatch(/saved/i);
  });

  it('keeps the creation control available in the safe empty state and surfaces stale saves', async () => {
    saveCampaignPhases.mockResolvedValueOnce({
      ok: false,
      code: 'stale',
      message: 'These campaign phases changed in another tab. Reload the page before saving.',
    });
    renderClient([]);
    expect(screen.getByText(/no campaign phases yet/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add campaign phase' }));
    fireEvent.change(screen.getByLabelText('Phase key'), { target: { value: 'new-phase' } });
    fireEvent.change(screen.getByLabelText('Phase label'), { target: { value: 'New phase' } });
    fireEvent.change(screen.getByLabelText('Activation date and time (UTC)'), {
      target: { value: '2027-01-01T12:00' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save campaign phases' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/another tab.*reload/i);
  });

  it('exposes stale stored homepage keys so an organizer can remove them', () => {
    renderClient([{ ...rows[0]!, showKeys: ['removed-section'] }]);
    const staleKey = screen.getByLabelText(
      'removed-section (no longer configured; uncheck before saving)',
    );
    expect((staleKey as HTMLInputElement).checked).toBe(true);
    fireEvent.click(staleKey);
    expect((staleKey as HTMLInputElement).checked).toBe(false);
  });
});
