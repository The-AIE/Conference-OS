/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #9 — the organizer Travel settings editor's save path: add/remove hotel
 * blocks, validate before saving, and call the server action with sanitized
 * data. The server action itself (`updateEventTravelContent`) is mocked so
 * this test exercises only the client component's save-path logic — the
 * action's own persistence is covered by relying on the same
 * `sanitizeTravelContent` both sides share (event-travel-content.test.ts).
 */

import { createElement } from 'react';
import { fireEvent } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const updateEventTravelContentMock = vi.fn(
  async (
    _eventId: string,
    data: { hotels: unknown[]; transitInfo: string | null }
  ) => ({
    travelContent: { hotels: data.hotels, transitInfo: data.transitInfo },
    updatedAt: new Date('2026-08-27T00:00:00Z'),
  })
);

vi.mock('@/app/(admin)/organizer/events/[slug]/settings/actions', () => ({
  updateEventTravelContent: (...args: [string, { hotels: unknown[]; transitInfo: string | null }]) =>
    updateEventTravelContentMock(...args),
}));

const toastSuccessMock = vi.fn();
const toastErrorMock = vi.fn();
vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccessMock(...args),
    error: (...args: unknown[]) => toastErrorMock(...args),
  },
}));

const { default: TravelSection } = await import(
  '../../src/app/(admin)/organizer/events/[slug]/settings/sections/travel'
);

const EVENT = { id: 'event-1', slug: 'devconf' };

describe('organizer Travel settings — save path (#9)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('starts with zero hotel rows and a Save that persists empty content', async () => {
    render(
      createElement(TravelSection, {
        event: EVENT,
        pageConfig: null,
        venue: null,
        venueSettingsHref: '/organizer/events/devconf/settings?tab=venue-rooms',
      })
    );

    expect(screen.getByText(/No hotel blocks yet/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save travel settings' }));
    await vi.waitFor(() => {
      expect(updateEventTravelContentMock).toHaveBeenCalledTimes(1);
    });
    expect(updateEventTravelContentMock).toHaveBeenCalledWith('event-1', {
      hotels: [],
      transitInfo: null,
    });
    await vi.waitFor(() => {
      expect(toastSuccessMock).toHaveBeenCalled();
    });
  });

  it('adds a hotel row, fills it in, and saves it through the action', async () => {
    render(
      createElement(TravelSection, {
        event: EVENT,
        pageConfig: null,
        venue: null,
        venueSettingsHref: '/organizer/events/devconf/settings?tab=venue-rooms',
      })
    );

    fireEvent.click(screen.getByRole('button', { name: '+ Add hotel block' }));

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Marriott Marquis' },
    });
    fireEvent.change(screen.getByLabelText('Rate'), {
      target: { value: '$189/night' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save travel settings' }));

    await vi.waitFor(() => {
      expect(updateEventTravelContentMock).toHaveBeenCalledTimes(1);
    });
    const [, payload] = updateEventTravelContentMock.mock.calls[0];
    expect(payload.hotels).toHaveLength(1);
    expect(payload.hotels[0]).toMatchObject({
      name: 'Marriott Marquis',
      rate: '$189/night',
    });
  });

  it.each([
    ['schemeless domain', 'rooms.example/book'],
    ['whitespace-only optional link', '   '],
  ])('submits a %s for authoritative shared normalization', async (_case, bookingUrl) => {
    render(
      createElement(TravelSection, {
        event: EVENT,
        pageConfig: null,
        venue: null,
        venueSettingsHref: '/organizer/events/devconf/settings?tab=venue-rooms',
      })
    );
    fireEvent.click(screen.getByRole('button', { name: '+ Add hotel block' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Hotel' } });
    fireEvent.change(screen.getByLabelText('Booking URL'), { target: { value: bookingUrl } });
    fireEvent.click(screen.getByRole('button', { name: 'Save travel settings' }));

    await vi.waitFor(() => expect(updateEventTravelContentMock).toHaveBeenCalledTimes(1));
    expect(updateEventTravelContentMock.mock.calls[0][1].hotels[0]).toMatchObject({ bookingUrl });
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).toHaveBeenCalledTimes(1);
  });

  it('refuses an unsafe booking-link scheme without calling the action', async () => {
    render(
      createElement(TravelSection, {
        event: EVENT,
        pageConfig: null,
        venue: null,
        venueSettingsHref: '/organizer/events/devconf/settings?tab=venue-rooms',
      })
    );
    fireEvent.click(screen.getByRole('button', { name: '+ Add hotel block' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Hotel' } });
    fireEvent.change(screen.getByLabelText('Booking URL'), { target: { value: 'javascript:alert(1)' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save travel settings' }));

    await vi.waitFor(() => expect(toastErrorMock).toHaveBeenCalledTimes(1));
    expect(updateEventTravelContentMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it('refuses to save a hotel row with a blank name (client-side validation)', async () => {
    render(
      createElement(TravelSection, {
        event: EVENT,
        pageConfig: null,
        venue: null,
        venueSettingsHref: '/organizer/events/devconf/settings?tab=venue-rooms',
      })
    );

    fireEvent.click(screen.getByRole('button', { name: '+ Add hotel block' }));
    // Leave the name blank.
    fireEvent.click(screen.getByRole('button', { name: 'Save travel settings' }));

    await vi.waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalled();
    });
    expect(updateEventTravelContentMock).not.toHaveBeenCalled();
  });

  it('removes a hotel row via its Remove button before saving', async () => {
    render(
      createElement(TravelSection, {
        event: EVENT,
        pageConfig: null,
        venue: null,
        venueSettingsHref: '/organizer/events/devconf/settings?tab=venue-rooms',
      })
    );

    fireEvent.click(screen.getByRole('button', { name: '+ Add hotel block' }));
    expect(screen.getAllByTestId('admin-hotel-block-row')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: /Remove hotel 1/ }));
    expect(screen.queryAllByTestId('admin-hotel-block-row')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Save travel settings' }));
    await vi.waitFor(() => {
      expect(updateEventTravelContentMock).toHaveBeenCalledWith('event-1', {
        hotels: [],
        transitInfo: null,
      });
    });
  });

  it('warns before leaving for Venue & Rooms when there are unsaved changes', () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(
      createElement(TravelSection, {
        event: EVENT,
        pageConfig: null,
        venue: { parkingInfo: 'Garage on 4th.' },
        venueSettingsHref: '/organizer/events/devconf/settings?tab=venue-rooms',
      })
    );

    fireEvent.click(screen.getByRole('button', { name: '+ Add hotel block' }));
    const link = screen.getByRole('link', { name: 'Venue & Rooms' });
    const event = fireEvent.click(link);

    expect(confirmSpy).toHaveBeenCalled();
    // confirm() returned false -> the click's default (navigation) is prevented.
    expect(event).toBe(false);
    confirmSpy.mockRestore();
  });

  it('does not warn before leaving for Venue & Rooms when there is nothing unsaved', () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(
      createElement(TravelSection, {
        event: EVENT,
        pageConfig: null,
        venue: { parkingInfo: 'Garage on 4th.' },
        venueSettingsHref: '/organizer/events/devconf/settings?tab=venue-rooms',
      })
    );

    fireEvent.click(screen.getByRole('link', { name: 'Venue & Rooms' }));
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  // #9 round 3 review, blocking finding 1: a save in flight must not mark
  // an edit made DURING that request as clean just because the request
  // (which never included that edit) happened to succeed.
  it('keeps isDirty after a successful save if a field was edited while the save was in flight', async () => {
    let resolveSave: (value: {
      travelContent: { hotels: unknown[]; transitInfo: string | null };
      updatedAt: Date;
    }) => void = () => {};
    updateEventTravelContentMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        })
    );

    render(
      createElement(TravelSection, {
        event: EVENT,
        pageConfig: null,
        venue: { parkingInfo: 'Garage on 4th.' },
        venueSettingsHref: '/organizer/events/devconf/settings?tab=venue-rooms',
      })
    );

    fireEvent.click(screen.getByRole('button', { name: '+ Add hotel block' }));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Marriott Marquis' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save travel settings' }));
    await vi.waitFor(() => {
      expect(updateEventTravelContentMock).toHaveBeenCalledTimes(1);
    });

    // A field is edited WHILE the request above is still pending — this
    // edit was never part of the payload just sent.
    fireEvent.change(screen.getByLabelText('Rate'), {
      target: { value: '$199/night' },
    });

    resolveSave({
      travelContent: {
        hotels: [{ id: 'h1', name: 'Marriott Marquis' }],
        transitInfo: null,
      },
      updatedAt: new Date('2026-08-27T00:00:00Z'),
    });
    await vi.waitFor(() => {
      expect(toastSuccessMock).toHaveBeenCalled();
    });

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('link', { name: 'Venue & Rooms' }));
    expect(confirmSpy).toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it('shows the existing venue parking info read-only and links to Venue & Rooms, without a parking input', () => {
    render(
      createElement(TravelSection, {
        event: EVENT,
        pageConfig: null,
        venue: { parkingInfo: 'Self-park garage on 4th St, $22/day.' },
        venueSettingsHref: '/organizer/events/devconf/settings?tab=venue-rooms',
      })
    );

    expect(
      screen.getByText('Self-park garage on 4th St, $22/day.')
    ).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Venue & Rooms' });
    expect(link.getAttribute('href')).toBe(
      '/organizer/events/devconf/settings?tab=venue-rooms'
    );
    // No writable parking field exists in this editor — parking data isn't
    // duplicated, only linked to.
    expect(screen.queryByLabelText(/parking/i)).toBeNull();
  });
});
