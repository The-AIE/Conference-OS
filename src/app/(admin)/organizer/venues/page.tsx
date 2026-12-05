'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useCallback, useEffect, useState } from 'react';
import { Plus, ChevronDown, ChevronUp, Edit2, Trash2, X } from 'lucide-react';
import { VenueForm } from './venue-form';
import { RoomForm } from './room-form';
import { BoothLayoutSection } from './booth-layout-section';
import type { Venue, Room } from '@prisma/client';
import {
  deleteVenue,
  deleteRoom,
  getVenues,
  type VenueLayoutWithBooths,
} from './actions';

interface VenueWithRooms extends Venue {
  rooms: Room[];
  boothLayouts: VenueLayoutWithBooths[];
}

export default function VenuesPage() {
  const [venues, setVenues] = useState<VenueWithRooms[]>([]);
  const [expandedVenues, setExpandedVenues] = useState<Set<string>>(new Set());
  const [editingVenue, setEditingVenue] = useState<VenueWithRooms | null>(null);
  const [editingRoom, setEditingRoom] = useState<{ venueId: string; room: Room } | null>(null);
  const [showNewVenueForm, setShowNewVenueForm] = useState(false);
  const [showNewRoomForm, setShowNewRoomForm] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Fetches and applies the venue list; it sets state only after the request
  // settles, so the mount effect below can call it directly.
  const fetchVenues = useCallback(
    () =>
      getVenues()
        .then((data) => {
          if (!data.success) {
            throw new Error(data.error || 'Failed to load venues');
          }
          setVenues(data.venues || []);
        })
        .catch((err: unknown) => {
          setError(err instanceof Error ? err.message : 'Failed to load venues');
        })
        .finally(() => {
          setIsLoading(false);
        }),
    []
  );

  // Load venues on mount (isLoading starts true).
  useEffect(() => {
    void fetchVenues();
  }, [fetchVenues]);

  const loadVenues = async () => {
    setIsLoading(true);
    setError(null);
    await fetchVenues();
  };

  const toggleVenueExpanded = (venueId: string) => {
    const newExpanded = new Set(expandedVenues);
    if (newExpanded.has(venueId)) {
      newExpanded.delete(venueId);
    } else {
      newExpanded.add(venueId);
    }
    setExpandedVenues(newExpanded);
  };

  const handleDeleteVenue = async (venueId: string) => {
    if (!window.confirm('Are you sure you want to delete this venue and all its rooms?')) {
      return;
    }
    try {
      const result = await deleteVenue(venueId);
      if (!result.success) {
        throw new Error(result.error || 'Failed to delete venue');
      }
      await loadVenues();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete venue');
    }
  };

  const handleDeleteRoom = async (roomId: string) => {
    if (!window.confirm('Are you sure you want to delete this room?')) {
      return;
    }
    try {
      const result = await deleteRoom(roomId);
      if (!result.success) {
        throw new Error(result.error || 'Failed to delete room');
      }
      await loadVenues();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete room');
    }
  };

  const handleVenueSaved = () => {
    setEditingVenue(null);
    setShowNewVenueForm(false);
    void loadVenues();
  };

  const handleRoomSaved = () => {
    setEditingRoom(null);
    setShowNewRoomForm(null);
    void loadVenues();
  };

  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-white">Venues & Rooms</h1>
          <p className="mt-2 text-gray-400">Manage conference venues and rooms</p>
        </div>
        <button
          onClick={() => setShowNewVenueForm(true)}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700 transition-colors"
        >
          <Plus className="h-5 w-5" />
          Add Venue
        </button>
      </div>

      {error && (
        <div className="mb-4 rounded-lg bg-red-900 px-4 py-3 text-red-200 flex items-center justify-between">
          {error}
          <button
            onClick={() => setError(null)}
            className="text-red-300 hover:text-red-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      )}

      {isLoading ? (
        <div className="rounded-lg border border-gray-700 bg-gray-800 px-6 py-12 text-center">
          <p className="text-gray-400">Loading venues...</p>
        </div>
      ) : venues.length === 0 ? (
        <div className="rounded-lg border border-gray-700 bg-gray-800 px-6 py-12 text-center">
          <p className="text-gray-400">No venues yet. Create one to get started!</p>
        </div>
      ) : (
        <div className="space-y-4">
          {venues.map((venue) => {
            const isExpanded = expandedVenues.has(venue.id);
            return (
              <div key={venue.id} className="rounded-lg border border-gray-700 bg-gray-800 overflow-hidden">
                {/* Venue Header */}
                <div className="flex items-center justify-between p-4 cursor-pointer hover:bg-gray-700 transition-colors"
                  onClick={() => toggleVenueExpanded(venue.id)}>
                  <div className="flex flex-1 items-center gap-3">
                    <button className="text-gray-400">
                      {isExpanded ? <ChevronUp className="h-5 w-5" /> : <ChevronDown className="h-5 w-5" />}
                    </button>
                    <div className="flex-1">
                      <h3 className="font-semibold text-white">{venue.name}</h3>
                      <p className="text-sm text-gray-400">{venue.city}, {venue.state} {venue.zip}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                    <button
                      onClick={() => setEditingVenue(venue)}
                      className="rounded-lg p-2 text-gray-400 hover:bg-gray-700 hover:text-gray-300 transition-colors"
                      title="Edit venue"
                    >
                      <Edit2 className="h-5 w-5" />
                    </button>
                    <button
                      onClick={() => handleDeleteVenue(venue.id)}
                      className="rounded-lg p-2 text-gray-400 hover:bg-red-900 hover:text-red-400 transition-colors"
                      title="Delete venue"
                    >
                      <Trash2 className="h-5 w-5" />
                    </button>
                  </div>
                </div>

                {/* Rooms + booth layouts */}
                {isExpanded && (
                  <div className="border-t border-gray-700 bg-gray-900 p-4">
                    <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <h4 className="text-sm font-semibold text-white">Rooms</h4>
                      <button
                        onClick={() => setShowNewRoomForm(venue.id)}
                        className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-gray-900"
                      >
                        <Plus className="h-4 w-4" />
                        Add Room
                      </button>
                    </div>

                    {venue.rooms.length === 0 ? (
                      <p className="text-gray-400 text-sm">No rooms for this venue yet.</p>
                    ) : (
                      <div className="space-y-2">
                        {venue.rooms.map((room) => (
                          <div
                            key={room.id}
                            className="flex items-center justify-between rounded-lg border border-gray-700 bg-gray-800 p-3"
                          >
                            <div>
                              <p className="font-medium text-white">{room.name}</p>
                              <p className="text-xs text-gray-400">
                                Type: {room.roomType}
                                {room.capacity != null
                                  ? ` • Capacity: ${room.capacity}`
                                  : ' • Capacity: —'}
                                {room.softCapacity != null && ` • Soft: ${room.softCapacity}`}
                              </p>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                onClick={() => setEditingRoom({ venueId: venue.id, room })}
                                className="rounded-lg p-2 text-gray-400 hover:bg-gray-700 hover:text-gray-300 transition-colors"
                                title="Edit room"
                              >
                                <Edit2 className="h-4 w-4" />
                              </button>
                              <button
                                onClick={() => handleDeleteRoom(room.id)}
                                className="rounded-lg p-2 text-gray-400 hover:bg-red-900 hover:text-red-400 transition-colors"
                                title="Delete room"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <BoothLayoutSection
                      venueId={venue.id}
                      layouts={venue.boothLayouts ?? []}
                      onChanged={loadVenues}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Venue Form Modal */}
      {(showNewVenueForm || editingVenue) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl rounded-lg border border-gray-700 bg-gray-800">
            <div className="flex items-center justify-between border-b border-gray-700 p-6">
              <h2 className="text-xl font-bold text-white">
                {editingVenue ? 'Edit Venue' : 'Add Venue'}
              </h2>
              <button
                onClick={() => {
                  setShowNewVenueForm(false);
                  setEditingVenue(null);
                }}
                className="text-gray-400 hover:text-gray-300"
              >
                <X className="h-6 w-6" />
              </button>
            </div>
            <div className="overflow-y-auto max-h-[80vh] p-6">
              <VenueForm
                venue={editingVenue || undefined}
                onSuccess={handleVenueSaved}
                onCancel={() => {
                  setShowNewVenueForm(false);
                  setEditingVenue(null);
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Room Form Modal */}
      {editingRoom || showNewRoomForm ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl rounded-lg border border-gray-700 bg-gray-800">
            <div className="flex items-center justify-between border-b border-gray-700 p-6">
              <h2 className="text-xl font-bold text-white">
                {editingRoom ? 'Edit Room' : 'Add Room'}
              </h2>
              <button
                onClick={() => {
                  setEditingRoom(null);
                  setShowNewRoomForm(null);
                }}
                className="text-gray-400 hover:text-gray-300"
              >
                <X className="h-6 w-6" />
              </button>
            </div>
            <div className="overflow-y-auto max-h-[80vh] p-6">
              <RoomForm
                venueId={editingRoom?.venueId || showNewRoomForm!}
                room={editingRoom?.room || undefined}
                onSuccess={handleRoomSaved}
                onCancel={() => {
                  setEditingRoom(null);
                  setShowNewRoomForm(null);
                }}
              />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
