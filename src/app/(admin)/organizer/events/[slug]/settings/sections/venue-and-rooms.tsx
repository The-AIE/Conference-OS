'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useSettingsMutation } from "../settings-mutation";
import { rowResult } from "../settings-adapters";
import { useState } from 'react';
import type { Event, Venue, Room } from '@prisma/client';
import { updateEventVenue } from '../actions';
import Link from 'next/link';
import { ExternalLink } from 'lucide-react';

interface VenueAndRoomsSectionProps {
  event: Event & {
    venue: (Venue & { rooms: Room[] }) | null;
  };
  venues: (Venue & { rooms: Room[] })[];
}

export default function VenueAndRoomsSection({
  event,
  venues,
}: VenueAndRoomsSectionProps) {
  const { pending: isLoading, run, locked } = useSettingsMutation("venue-and-rooms");
  const [selectedVenueId, setSelectedVenueId] = useState<string | null>(
    event.venueId || null
  );
  const [retryVenueId, setRetryVenueId] = useState<string | null | undefined>();

  const handleVenueChange = async (venueId: string | null) => {
    if (locked()) return;
    setSelectedVenueId(venueId);
    setRetryVenueId(undefined);
    const confirmed = await run(() => updateEventVenue(event.id, venueId), {
      adapt: rowResult,
      success: "Venue updated successfully",
    });
    if (!confirmed) setRetryVenueId(venueId);
  };

  const currentVenue = venues.find((v) => v.id === selectedVenueId);

  return (
    <div className="max-w-2xl">
      <h2 className="text-xl font-bold text-white mb-6">Venue & Rooms</h2>

      <div className="space-y-6">
        <div>
          <label className="block text-sm font-medium text-gray-300 mb-2">
            Select Venue
          </label>
          <select
            value={selectedVenueId || ''}
            onChange={(e) =>
              handleVenueChange(e.target.value || null)
            }
            disabled={isLoading}
            className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white focus:border-blue-500 focus:outline-none disabled:opacity-50"
          >
            <option value="">No Venue Selected</option>
            {venues.map((venue) => (
              <option key={venue.id} value={venue.id}>
                {venue.name}
              </option>
            ))}
          </select>
          {retryVenueId === selectedVenueId && (
            <button type="button" disabled={isLoading} onClick={() => handleVenueChange(selectedVenueId)}
              className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-white disabled:opacity-50">
              {isLoading ? 'Saving…' : 'Save venue'}
            </button>
          )}
        </div>

        {currentVenue && (
          <div className="rounded-lg bg-gray-800 border border-gray-700 p-6">
            <div className="mb-4">
              <h3 className="text-lg font-semibold text-white">
                {currentVenue.name}
              </h3>
              {currentVenue.address && (
                <p className="text-sm text-gray-400 mt-2">
                  {currentVenue.address}, {currentVenue.city}, {currentVenue.state}
                </p>
              )}
              {currentVenue.address && (
                <p className="text-sm text-gray-400 mt-1">
                  {currentVenue.address}
                </p>
              )}
            </div>

            {currentVenue.rooms.length > 0 ? (
              <div>
                <h4 className="text-sm font-medium text-gray-300 mb-3">
                  Rooms ({currentVenue.rooms.length})
                </h4>
                <div className="space-y-2">
                  {currentVenue.rooms.map((room) => (
                    <div
                      key={room.id}
                      className="flex items-center justify-between rounded bg-gray-700 px-3 py-2"
                    >
                      <div>
                        <p className="text-sm font-medium text-white">
                          {room.name}
                        </p>
                        {room.roomType && (
                          <p className="text-xs text-gray-400">
                            Type: {room.roomType}
                          </p>
                        )}
                        {room.capacity != null && (
                          <p className="text-xs text-gray-400">
                            Capacity: {room.capacity}
                          </p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-sm text-gray-400">No rooms available</p>
            )}

            <div className="mt-6 flex gap-2">
              <Link
                href="/organizer/venues"
                className="inline-flex items-center gap-2 rounded-lg bg-gray-700 px-4 py-2 text-sm font-medium text-gray-300 hover:bg-gray-600 transition-colors"
              >
                Manage Venues
                <ExternalLink className="h-4 w-4" />
              </Link>
            </div>
          </div>
        )}

        {!selectedVenueId && (
          <div className="rounded-lg bg-gray-800 border border-dashed border-gray-600 p-6 text-center">
            <p className="text-gray-400">No venue selected</p>
            <p className="text-xs text-gray-500 mt-2">
              Select a venue above to view and manage its rooms
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
