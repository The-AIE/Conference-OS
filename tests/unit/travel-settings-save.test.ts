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
import { sanitizeTravelContent } from '@/lib/event-travel-content'; import { updateEventTravelContent as realSave } from '@/app/(admin)/organizer/events/[slug]/settings/actions/travel'; import { act, fireEvent } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const db = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() })); vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: db.read }, eventPageConfig: { upsert: db.write } } })); vi.mock('@/lib/event-permission', () => ({ requireEventPermission: vi.fn() })); vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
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
const mountTravel = (parkingInfo?: string) => render(createElement(TravelSection, { event: EVENT, pageConfig: null, venue: parkingInfo ? { parkingInfo } : null, venueSettingsHref: '/organizer/events/devconf/settings?tab=venue-rooms', }));

const submitHotel = (bookingUrl: string) => { mountTravel(); fireEvent.click(screen.getByRole('button', { name: '+ Add hotel block' })); fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Hotel' } }); fireEvent.change(screen.getByLabelText('Booking URL'), { target: { value: bookingUrl } }); fireEvent.click(screen.getByRole('button', { name: 'Save travel settings' })); };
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
  }); it.each([ ['schemeless domain', 'rooms.example/book'], ['whitespace-only optional link', '   '], ])('submits a %s for authoritative shared normalization', async (_case, bookingUrl) => { submitHotel(bookingUrl); await vi.waitFor(() => expect(updateEventTravelContentMock).toHaveBeenCalledTimes(1)); expect(updateEventTravelContentMock.mock.calls[0][1].hotels[0]).toMatchObject({ bookingUrl }); expect(toastErrorMock).not.toHaveBeenCalled();
  expect(toastSuccessMock).toHaveBeenCalledTimes(1); }); it('refuses an unsafe booking-link scheme without calling the action', async () => { submitHotel('javascript:alert(1)'); await vi.waitFor(() => expect(toastErrorMock).toHaveBeenCalledTimes(1)); expect(updateEventTravelContentMock).not.toHaveBeenCalled(); expect(toastSuccessMock).not.toHaveBeenCalled();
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
    expect((screen.getByLabelText('Rate') as HTMLInputElement).value).toBe('$199/night'); expect(toastSuccessMock).toHaveBeenCalledWith('Submitted travel settings saved; newer edits remain unsaved.');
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
it.each(['rooms.example/book', 'https://127.0.0.1/private', 'https://user:pass@rooms.example/book'])('displays exactly the persisted normalized snapshot for %s', async bookingUrl => {
  vi.clearAllMocks(); db.read.mockResolvedValue({ id: EVENT.id, slug: EVENT.slug }); db.write.mockImplementation(async ({ update }) => ({ travelContent: update.travelContent, updatedAt: new Date('2027-01-01') })); updateEventTravelContentMock.mockImplementationOnce(async (id, data) => { const result = await realSave(id, data as Parameters<typeof realSave>[1]); if ('ok' in result) throw new Error('Unexpected refusal');
  return result; }); mountTravel(); fireEvent.click(screen.getByRole('button', { name: '+ Add hotel block' })); fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' Hotel ' } }); fireEvent.change(screen.getByLabelText('Booking URL'), { target: { value: bookingUrl } }); fireEvent.change(screen.getByLabelText('Transit info'), { target: { value: ' Station ' } }); const deadline = screen.getByLabelText('Booking deadline');
  deadline.setAttribute('type', 'text'); fireEvent.change(deadline, { target: { value: '2027-02-30' } }); await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save travel settings' })); });
  expect(db.write).toHaveBeenCalledTimes(1); const persisted = db.write.mock.calls[0][0].update.travelContent; expect(persisted).toEqual(sanitizeTravelContent(updateEventTravelContentMock.mock.calls[0][1])); expect(persisted.hotels[0].bookingDeadline).toBe(null); expect(screen.getByText('Hotel blocks, transit info, and parking for the public event page. Saves replace all travel content; the last save wins. Empty or invalid optional fields are omitted.')).toBeTruthy();
  for (const [label, key] of [['Name', 'name'], ['Booking URL', 'bookingUrl'], ['Booking deadline', 'bookingDeadline']] as const) expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe(persisted.hotels[0][key] ?? ''); expect((screen.getByLabelText('Transit info') as HTMLTextAreaElement).value).toBe(persisted.transitInfo); expect(toastSuccessMock).toHaveBeenCalledWith('Travel settings saved. Review the normalized hotel fields below.');
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false); fireEvent.click(screen.getByRole('link', { name: 'Venue & Rooms' })); expect(confirm).not.toHaveBeenCalled(); confirm.mockRestore(); });
