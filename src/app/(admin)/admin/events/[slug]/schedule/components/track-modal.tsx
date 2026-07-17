'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useEffect } from 'react';
import { Track, Room } from '@prisma/client';
import { X } from 'lucide-react';

interface TrackModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  track?: Track;
  rooms: Room[];
  onClose: () => void;
  onCreate: (data: Omit<Track, 'id' | 'eventId'>) => Promise<void>;
  onUpdate: (trackId: string, data: Partial<Omit<Track, 'id' | 'eventId'>>) => Promise<void>;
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

  if (!open) return null;

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
      <div className="bg-gray-800 rounded-lg w-full max-w-md max-h-[90vh] overflow-y-auto">
        <div className="sticky top-0 bg-gray-800 border-b border-gray-700 p-6 flex justify-between items-center">
          <h2 className="text-2xl font-bold text-white">
            {mode === 'create' ? 'Create Track' : 'Edit Track'}
          </h2>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-white"
          >
            <X size={24} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-6">
          {/* Track Name */}
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-2">
              Track Name *
            </label>
            <input
              type="text"
              name="name"
              value={formData.name}
              onChange={handleChange}
              required
              className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
              placeholder="e.g., Frontend, Backend, DevOps"
            />
          </div>

          {/* Description */}
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-2">
              Description
            </label>
            <textarea
              name="description"
              value={formData.description}
              onChange={handleChange}
              rows={3}
              className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
              placeholder="Track description (optional)"
            />
          </div>

          {/* Color */}
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-3">
              Color
            </label>
            <div className="grid grid-cols-4 gap-2">
              {TRACK_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  onClick={() => setFormData((prev) => ({ ...prev, color }))}
                  className={`w-full h-10 rounded-lg border-2 transition ${
                    formData.color === color
                      ? 'border-white'
                      : 'border-gray-600 hover:border-gray-500'
                  }`}
                  style={{ backgroundColor: color }}
                  title={color}
                />
              ))}
            </div>
          </div>

          {/* Room */}
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-2">
              Primary Room (Optional)
            </label>
            <select
              name="roomId"
              value={formData.roomId}
              onChange={handleChange}
              className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white focus:border-blue-500 focus:outline-none"
            >
              <option value="">No Room Assigned</option>
              {rooms.map((room) => (
                <option key={room.id} value={room.id}>
                  {room.name}
                </option>
              ))}
            </select>
          </div>

          {/* Form Actions */}
          <div className="border-t border-gray-700 pt-6 flex gap-3 justify-end">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded-lg font-medium transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isLoading}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-medium transition disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isLoading ? 'Saving...' : mode === 'create' ? 'Create' : 'Update'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
