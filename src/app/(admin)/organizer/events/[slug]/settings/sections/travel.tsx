'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #9: organizer editor for the public Travel section. Add/edit/remove hotel
 * blocks, set free-text transit info. Parking is read-only here — it stays
 * owned by Venue.parkingInfo (Venue & Rooms tab) so there is exactly one
 * place to edit it.
 */

import { useRef, useState, type MouseEvent } from 'react';
import type { Event, EventPageConfig, Venue } from '@prisma/client';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { captureClientError } from '@/lib/client-errors';
import {
  generateHotelBlockId,
  sanitizeTravelContent,
  type TravelHotelBlock,
} from '@/lib/event-travel-content';
import { urlFieldError } from '@/lib/url-field-guard';
import { updateEventTravelContent } from '../actions';

interface TravelSectionProps {
  event: Pick<Event, 'id' | 'slug'>;
  pageConfig: EventPageConfig | null;
  venue: Pick<Venue, 'parkingInfo'> | null;
  /** Query-param link to the Venue & Rooms tab (settings tabs are client
   * state, not routes — see `?tab=` handling in the settings page.tsx). */
  venueSettingsHref: string;
}

function emptyHotel(): TravelHotelBlock {
  return {
    id: generateHotelBlockId(),
    name: '',
    rate: null,
    bookingDeadline: null,
    bookingUrl: null,
    address: null,
    notes: null,
  };
}

export default function TravelSection({
  event,
  pageConfig,
  venue,
  venueSettingsHref,
}: TravelSectionProps) {
  const initial = sanitizeTravelContent(pageConfig?.travelContent);
  const [hotels, setHotels] = useState<TravelHotelBlock[]>(initial.hotels);
  const [transitInfo, setTransitInfo] = useState(initial.transitInfo ?? '');
  const [isSaving, setIsSaving] = useState(false);
  // #9 round 2 review, blocking finding 4: tracks unsaved edits so the
  // Venue & Rooms handoff (a full navigation, since settings tabs live in
  // the URL's `?tab=`) can warn before silently discarding them.
  const [isDirty, setIsDirty] = useState(false);
  // #9 round 3 review, blocking finding 1: inputs stay enabled during a
  // save, so a mutation can land WHILE a request is in flight. The naive
  // `setIsDirty(false)` on success would clear that edit's dirty flag even
  // though it was never part of the submitted payload. `savingRef` marks
  // the in-flight window; `editedDuringSaveRef` records whether a mutation
  // happened inside it, so a successful save only clears `isDirty` when
  // nothing changed since the request was sent.
  const savingRef = useRef(false);
  const editedDuringSaveRef = useRef(false);

  const markDirty = () => {
    setIsDirty(true);
    if (savingRef.current) {
      editedDuringSaveRef.current = true;
    }
  };

  const updateHotel = (id: string, patch: Partial<TravelHotelBlock>) => {
    markDirty();
    setHotels((prev) =>
      prev.map((hotel) => (hotel.id === id ? { ...hotel, ...patch } : hotel))
    );
  };

  const addHotel = () => {
    if (hotels.length >= 20) {
      toast.error('Up to 20 hotel blocks are supported per event.');
      return;
    }
    markDirty();
    setHotels((prev) => [...prev, emptyHotel()]);
  };

  const removeHotel = (id: string) => {
    markDirty();
    setHotels((prev) => prev.filter((hotel) => hotel.id !== id));
  };

  const handleTransitInfoChange = (value: string) => {
    markDirty();
    setTransitInfo(value);
  };

  const handleLeaveForVenueSettings = (
    e: MouseEvent<HTMLAnchorElement>
  ) => {
    if (
      isDirty &&
      !window.confirm(
        'You have unsaved Travel changes. Leave without saving?'
      )
    ) {
      e.preventDefault();
    }
  };

  const handleSave = async () => {
    for (const hotel of hotels) {
      if (!hotel.name.trim()) {
        toast.error('Every hotel block needs a name (or remove the row).');
        return;
      }
      if (hotel.bookingUrl) {
        const error = urlFieldError(hotel.bookingUrl, {
          label: `${hotel.name || 'Hotel'} booking link`,
          allowSiteRelativePath: false,
        });
        if (error) {
          toast.error(error);
          return;
        }
      }
      if (
        hotel.bookingDeadline &&
        !/^\d{4}-\d{2}-\d{2}$/.test(hotel.bookingDeadline)
      ) {
        toast.error(`${hotel.name || 'Hotel'}: booking deadline must be a date.`);
        return;
      }
    }

    setIsSaving(true);
    savingRef.current = true;
    editedDuringSaveRef.current = false;
    try {
      await updateEventTravelContent(event.id, {
        hotels: hotels.map((hotel) => ({
          id: hotel.id,
          name: hotel.name,
          rate: hotel.rate,
          bookingDeadline: hotel.bookingDeadline,
          bookingUrl: hotel.bookingUrl,
          address: hotel.address,
          notes: hotel.notes,
        })),
        transitInfo: transitInfo.trim() || null,
      });
      // #9 round 2 review, blocking finding 4: do NOT overwrite local state
      // from the server's response here — inputs stay enabled during the
      // save, so a keystroke made mid-flight would otherwise be silently
      // discarded when the (now-stale) response lands. What's on screen is
      // exactly what was just validated and submitted.
      //
      // #9 round 3 review, blocking finding 1: only clear `isDirty` when
      // nothing mutated state during this save's in-flight window — an
      // edit typed after Save was clicked was never part of the payload
      // above and must still be treated (and warned about) as unsaved.
      setIsDirty(editedDuringSaveRef.current);
      toast.success('Travel settings saved');
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Failed to save travel settings'
      );
      captureClientError({
        code: 'ERR_CLI_002',
        message: error instanceof Error ? error.message : 'A client request failed',
        source: 'travel-settings',
      });
    } finally {
      setIsSaving(false);
      savingRef.current = false;
    }
  };

  const parkingInfo = venue?.parkingInfo?.trim() || null;

  return (
    <div className="space-y-10">
      <div>
        <h2 className="text-xl font-semibold text-white">Travel</h2>
        <p className="mt-1 text-sm text-gray-400">
          Hotel blocks, transit info, and parking for the public Travel page.
          Empty fields are omitted from the public page — no placeholders.
        </p>
      </div>

      {/* Hotel blocks */}
      <div>
        <div className="mb-3 flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-400">
            Hotel blocks
          </h3>
          <button
            type="button"
            onClick={addHotel}
            disabled={isSaving}
            className="rounded-md border border-gray-600 px-3 py-1.5 text-xs font-semibold text-gray-200 hover:bg-gray-800 disabled:opacity-50"
          >
            + Add hotel block
          </button>
        </div>

        {hotels.length === 0 ? (
          <p className="rounded-md border border-dashed border-gray-700 p-4 text-sm text-gray-500">
            No hotel blocks yet. Add one to show it on the public Travel page.
          </p>
        ) : (
          <ul className="space-y-4" data-testid="admin-hotel-block-list">
            {hotels.map((hotel, index) => (
              <li
                key={hotel.id}
                className="space-y-3 rounded-lg border border-gray-700 bg-gray-900/50 p-4"
                data-testid="admin-hotel-block-row"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                    Hotel {index + 1}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeHotel(hotel.id)}
                    disabled={isSaving}
                    aria-label={`Remove ${hotel.name || `hotel ${index + 1}`}`}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-red-300 hover:bg-red-900/30 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Remove
                  </button>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor={`${hotel.id}-name`}
                      className="mb-1 block text-xs font-medium text-gray-400"
                    >
                      Name
                    </label>
                    <input
                      id={`${hotel.id}-name`}
                      type="text"
                      value={hotel.name}
                      onChange={(e) =>
                        updateHotel(hotel.id, { name: e.target.value })
                      }
                      placeholder="Marriott Marquis"
                      className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`${hotel.id}-rate`}
                      className="mb-1 block text-xs font-medium text-gray-400"
                    >
                      Rate
                    </label>
                    <input
                      id={`${hotel.id}-rate`}
                      type="text"
                      value={hotel.rate ?? ''}
                      onChange={(e) =>
                        updateHotel(hotel.id, { rate: e.target.value })
                      }
                      placeholder="$189/night + tax"
                      className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`${hotel.id}-deadline`}
                      className="mb-1 block text-xs font-medium text-gray-400"
                    >
                      Booking deadline
                    </label>
                    <input
                      id={`${hotel.id}-deadline`}
                      type="date"
                      value={hotel.bookingDeadline ?? ''}
                      onChange={(e) =>
                        updateHotel(hotel.id, {
                          bookingDeadline: e.target.value || null,
                        })
                      }
                      className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`${hotel.id}-url`}
                      className="mb-1 block text-xs font-medium text-gray-400"
                    >
                      Booking URL
                    </label>
                    <input
                      id={`${hotel.id}-url`}
                      type="text"
                      value={hotel.bookingUrl ?? ''}
                      onChange={(e) =>
                        updateHotel(hotel.id, { bookingUrl: e.target.value })
                      }
                      placeholder="https://…"
                      className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label
                      htmlFor={`${hotel.id}-address`}
                      className="mb-1 block text-xs font-medium text-gray-400"
                    >
                      Address (optional)
                    </label>
                    <input
                      id={`${hotel.id}-address`}
                      type="text"
                      value={hotel.address ?? ''}
                      onChange={(e) =>
                        updateHotel(hotel.id, { address: e.target.value })
                      }
                      className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label
                      htmlFor={`${hotel.id}-notes`}
                      className="mb-1 block text-xs font-medium text-gray-400"
                    >
                      Notes (optional)
                    </label>
                    <input
                      id={`${hotel.id}-notes`}
                      type="text"
                      value={hotel.notes ?? ''}
                      onChange={(e) =>
                        updateHotel(hotel.id, { notes: e.target.value })
                      }
                      placeholder="Mention the conference code for the group rate"
                      className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
                    />
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Transit info */}
      <div>
        <label
          htmlFor="travel-transit-info"
          className="mb-3 block text-sm font-semibold uppercase tracking-wide text-gray-400"
        >
          Transit info
        </label>
        <textarea
          id="travel-transit-info"
          value={transitInfo}
          onChange={(e) => handleTransitInfoChange(e.target.value)}
          rows={5}
          placeholder="Fly into SFO (25 min by rideshare). BART Powell St is 2 blocks from the venue…"
          className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
        />
        <p className="mt-1 text-xs text-gray-500">
          Airport and ground-transit guidance. Leave blank to omit this block.
        </p>
      </div>

      {/* Parking — read-only, owned by Venue & Rooms */}
      <div className="rounded-lg border border-gray-700 bg-gray-900/30 p-4">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-400">
          Parking
        </h3>
        <p className="mt-1 text-xs text-gray-500">
          Parking is managed on the{' '}
          <a
            href={venueSettingsHref}
            onClick={handleLeaveForVenueSettings}
            className="text-nebula-400 hover:underline"
          >
            Venue &amp; Rooms
          </a>{' '}
          tab and reused here, not duplicated.
        </p>
        {parkingInfo ? (
          <p className="mt-2 rounded-md border border-dashed border-gray-700 p-3 text-sm text-gray-400">
            {parkingInfo}
          </p>
        ) : (
          <p className="mt-2 text-sm text-gray-600">
            No parking info set yet on Venue &amp; Rooms.
          </p>
        )}
      </div>

      <button
        type="button"
        onClick={() => void handleSave()}
        disabled={isSaving}
        className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
      >
        {isSaving ? 'Saving…' : 'Save travel settings'}
      </button>
    </div>
  );
}
