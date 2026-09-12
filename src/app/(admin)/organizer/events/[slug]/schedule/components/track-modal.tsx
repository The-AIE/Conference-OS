'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useEffect } from 'react';
import type { Track, Room } from '@prisma/client';
import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';

interface TrackModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  track?: Track;
  rooms: Room[];
  onClose: () => void;
  // #1826: icon, orderIndex and marketingDescription are public presentation,
  // edited from the homepage side rather than the schedule builder, so this
  // operational modal neither collects nor overwrites them. #1983: the same
  // holds for `listed` (set through the update_track MCP tool).
  onCreate: (data: Omit<Track, 'id' | 'eventId' | 'seedBatch' | 'icon' | 'orderIndex' | 'marketingDescription' | 'listed'>) => Promise<void>;
  onUpdate: (trackId: string, data: Partial<Omit<Track, 'id' | 'eventId' | 'seedBatch' | 'icon' | 'orderIndex' | 'marketingDescription' | 'listed'>>) => Promise<void>;
}

const TRACK_COLORS = [
  '#FF6B6B', // Red
  '#4ECDC4', // Teal
  '#45B7D1', // Blue
  '#FFA07A', // Light Salmon
  '#98D8C8', // Mint
  '#F7DC6F', // Yellow
  '#BB8FCE', // Purple
  '#85C1E9', // Light Blue
];

export default function TrackModal({
  open,
  mode,
  track,
  rooms,
  onClose,
  onCreate,
  onUpdate,
}: TrackModalProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [formData, setFormData] = useState({
    name: '',
    description: '',
    color: '',
    roomId: '',
  });

  // Initialize form data when track changes
  useEffect(() => {
    if (track && mode === 'edit') {
      setFormData({
        name: track.name,
        description: track.description || '',
        color: track.color || '',
        roomId: track.roomId || '',
      });
    } else {
      setFormData({
        name: '',
        description: '',
        color: '',
        roomId: '',
      });
    }
  }, [track, mode, open]);

  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>
  ) => {
    const { name, value } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: value,
    }));
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsLoading(true);

    try {
      const data = {
        name: formData.name,
        description: formData.description || null,
        color: formData.color || null,
        roomId: formData.roomId || null,
      };

      if (mode === 'create') {
        await onCreate(data);
      } else if (track) {
        await onUpdate(track.id, data);
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg bg-gray-800 shadow-2xl focus:outline-none">
          <div className="sticky top-0 flex items-start justify-between gap-4 border-b border-gray-700 bg-gray-800 p-6">
            <div>
              <Dialog.Title className="text-2xl font-bold text-white">
                {mode === 'create' ? 'Create track' : 'Edit track'}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-gray-400">
                Set the track details and optional default room.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close track form"
                className="rounded-md p-1 text-gray-400 transition hover:bg-gray-700 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                <X aria-hidden="true" size={24} />
              </button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSubmit} className="space-y-6 p-6">
            <div>
              <label
                htmlFor="track-name"
                className="mb-2 block text-sm font-medium text-gray-300"
              >
                Track name *
              </label>
              <input
                id="track-name"
                type="text"
                name="name"
                value={formData.name}
                onChange={handleChange}
                required
                autoFocus
                className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                placeholder="e.g., Frontend, Backend, DevOps"
              />
            </div>

            <div>
              <label
                htmlFor="track-description"
                className="mb-2 block text-sm font-medium text-gray-300"
              >
                Description
              </label>
              <textarea
                id="track-description"
                name="description"
                value={formData.description}
                onChange={handleChange}
                rows={3}
                className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                placeholder="Track description (optional)"
              />
            </div>

            <fieldset>
              <legend className="mb-3 block text-sm font-medium text-gray-300">Color</legend>
              <div className="grid grid-cols-4 gap-2">
                {TRACK_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={`Use ${color} for this track`}
                    aria-pressed={formData.color === color}
                    onClick={() => setFormData((prev) => ({ ...prev, color }))}
                    className={`h-10 w-full rounded-lg border-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
                      formData.color === color
                        ? 'border-white'
                        : 'border-gray-600 hover:border-gray-500'
                    }`}
                    style={{ backgroundColor: color }}
                    title={color}
                  />
                ))}
              </div>
            </fieldset>

            <div>
              <label
                htmlFor="track-room"
                className="mb-2 block text-sm font-medium text-gray-300"
              >
                Default room (optional)
              </label>
              <select
                id="track-room"
                name="roomId"
                value={formData.roomId}
                onChange={handleChange}
                className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white focus:border-blue-500 focus:outline-none"
              >
                <option value="">No room assigned</option>
                {rooms.map((room) => (
                  <option key={room.id} value={room.id}>
                    {room.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex justify-end gap-3 border-t border-gray-700 pt-6">
              <Dialog.Close asChild>
                <button
                  type="button"
                  className="rounded-lg bg-gray-700 px-4 py-2 font-medium text-white transition hover:bg-gray-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                >
                  Cancel
                </button>
              </Dialog.Close>
              <button
                type="submit"
                disabled={isLoading}
                className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white transition hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isLoading ? 'Saving...' : mode === 'create' ? 'Create' : 'Update'}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
