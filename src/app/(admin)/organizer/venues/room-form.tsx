'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState } from 'react';
import type { Prisma, Room } from '@prisma/client';
import { RoomType } from '@prisma/client';
import { validateRoomCapacityField } from '@/lib/room-capacity';
import { createRoom, updateRoom } from './actions';

interface RoomFormProps {
  venueId: string;
  room?: Room;
  onSuccess: () => void;
  onCancel: () => void;
}

const ROOM_TYPES = Object.values(RoomType);

const AV_EQUIPMENT_OPTIONS = [
  'PROJECTOR',
  'SCREEN',
  'MICROPHONE',
  'SPEAKERS',
  'VIDEO_CONFERENCE',
  'RECORDING',
  'LIGHTING',
  'SOUND_SYSTEM',
];

function equipmentEnabled(value: Prisma.JsonValue, equipment: string): boolean {
  return Array.isArray(value) ? value.includes(equipment)
    : value !== null && typeof value === 'object' && value[equipment] === true;
}

export function RoomForm({ venueId, room, onSuccess, onCancel }: RoomFormProps) {
  const [formData, setFormData] = useState({
    name: room?.name || '',
    roomType: room?.roomType || 'BREAKOUT',
    // null = blank/unset; do not coerce missing capacity into 0
    capacity: room?.capacity ?? null as number | null,
    softCapacity: room?.softCapacity || undefined,
    floor: room?.floor || '',
    building: room?.building || '',
    accessibleEntrance: room?.accessibleEntrance || false,
    notes: room?.notes || '',
    isActive: room?.isActive ?? true,
    avEquipment: (room?.avEquipment ?? null) as Prisma.JsonValue,
  });

  const [equipmentChanged, setEquipmentChanged] = useState(false);
  const [softCapacityChanged, setSoftCapacityChanged] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleEquipmentToggle = (equipment: string) => {
    setEquipmentChanged(true);
    setFormData((prev) => ({
      ...prev,
      avEquipment: Array.isArray(prev.avEquipment)
        ? prev.avEquipment.includes(equipment)
          ? prev.avEquipment.filter((e) => e !== equipment)
          : [...prev.avEquipment, equipment]
        : { ...(prev.avEquipment !== null && typeof prev.avEquipment === 'object' && Object.getPrototypeOf(prev.avEquipment) === Object.prototype ? prev.avEquipment : {}), [equipment]: !equipmentEnabled(prev.avEquipment, equipment) },
    }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsLoading(true);

    try {
      // Validation
      if (!formData.name.trim()) {
        throw new Error('Room name is required');
      }
      const capacityError = validateRoomCapacityField(
        formData.capacity,
        formData.softCapacity
      );
      if (capacityError) {
        throw new Error(capacityError);
      }

      if (room) {
        // Update existing room
        const result = await updateRoom({
          id: room.id,
          venueId,
          name: formData.name.trim(),
          roomType: formData.roomType as RoomType,
          capacity: formData.capacity,
          ...(softCapacityChanged ? { softCapacity: formData.softCapacity ?? null } : {}),
          floor: formData.floor.trim() || undefined,
          building: formData.building.trim() || undefined,
          accessibleEntrance: formData.accessibleEntrance,
          notes: formData.notes.trim() || undefined,
          isActive: formData.isActive,
          ...(equipmentChanged ? { avEquipment: formData.avEquipment as Prisma.JsonObject | Prisma.JsonArray | null } : {}),
        });

        if (!result.success) {
          throw new Error(result.error || 'Failed to update room');
        }
      } else {
        // Create new room
        const result = await createRoom({
          venueId,
          name: formData.name.trim(),
          roomType: formData.roomType as RoomType,
          capacity: formData.capacity,
          softCapacity: formData.softCapacity || undefined,
          floor: formData.floor.trim() || undefined,
          building: formData.building.trim() || undefined,
          accessibleEntrance: formData.accessibleEntrance,
          notes: formData.notes.trim() || undefined,
          isActive: formData.isActive,
          ...(equipmentChanged ? { avEquipment: formData.avEquipment as Prisma.JsonObject | Prisma.JsonArray | null } : {}),
        });

        if (!result.success) {
          throw new Error(result.error || 'Failed to create room');
        }
      }

      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An error occurred');
      setIsLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {error && (
        <div className="rounded-lg bg-red-900 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {/* Room Name */}
      <div>
        <label htmlFor="name" className="block text-sm font-medium text-gray-300">
          Room Name <span className="text-red-400">*</span>
        </label>
        <input
          type="text"
          id="name"
          value={formData.name}
          onChange={(e) => setFormData((prev) => ({ ...prev, name: e.target.value }))}
          placeholder="e.g., Grand Ballroom"
          className="mt-2 w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
          disabled={isLoading}
        />
      </div>

      {/* Room Type and Capacity */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor="roomType" className="block text-sm font-medium text-gray-300">
            Room Type <span className="text-red-400">*</span>
          </label>
          <select
            id="roomType"
            value={formData.roomType}
            onChange={(e) =>
              setFormData((prev) => ({
                ...prev,
                roomType: e.target.value as RoomType,
              }))
            }
            className="mt-2 w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white focus:border-blue-500 focus:outline-none"
            disabled={isLoading}
          >
            {ROOM_TYPES.map((type) => (
              <option key={type} value={type}>
                {type.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="capacity" className="block text-sm font-medium text-gray-300">
            Capacity
          </label>
          <input
            type="number"
            id="capacity"
            value={formData.capacity ?? ''}
            onChange={(e) =>
              setFormData((prev) => ({
                ...prev,
                // Empty string → null (unset). valueAsNumber (not parseInt)
                // so a decimal like "100.5" surfaces as invalid instead of
                // being silently truncated to 100.
                capacity: e.target.value === '' ? null : e.target.valueAsNumber,
              }))
            }
            placeholder="Optional"
            min="1"
            className="mt-2 w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
            disabled={isLoading}
          />
          <p className="mt-1 text-xs text-gray-400">Leave blank if capacity is unknown</p>
        </div>

        <div>
          <label htmlFor="softCapacity" className="block text-sm font-medium text-gray-300">
            Soft Capacity
          </label>
          <input
            type="number"
            id="softCapacity"
            value={formData.softCapacity || ''}
            onChange={(e) => {
              setSoftCapacityChanged(true);
              setFormData((prev) => ({ ...prev, softCapacity: e.target.value === '' ? undefined : e.target.valueAsNumber }));
            }}
            placeholder="80"
            min="1"
            className="mt-2 w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
            disabled={isLoading}
          />
          <p className="mt-1 text-xs text-gray-400">Recommended comfortable capacity</p>
        </div>
      </div>

      {/* Floor and Building */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="floor" className="block text-sm font-medium text-gray-300">
            Floor
          </label>
          <input
            type="text"
            id="floor"
            value={formData.floor}
            onChange={(e) => setFormData((prev) => ({ ...prev, floor: e.target.value }))}
            placeholder="e.g., Ground Floor, 3"
            className="mt-2 w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
            disabled={isLoading}
          />
        </div>

        <div>
          <label htmlFor="building" className="block text-sm font-medium text-gray-300">
            Building
          </label>
          <input
            type="text"
            id="building"
            value={formData.building}
            onChange={(e) => setFormData((prev) => ({ ...prev, building: e.target.value }))}
            placeholder="e.g., Building A, West Wing"
            className="mt-2 w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
            disabled={isLoading}
          />
        </div>
      </div>

      {/* AV Equipment */}
      <div>
        <label className="block text-sm font-medium text-gray-300 mb-3">
          AV Equipment
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          {AV_EQUIPMENT_OPTIONS.map((equipment) => (
            <label key={equipment} className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={equipmentEnabled(formData.avEquipment, equipment)}
                onChange={() => handleEquipmentToggle(equipment)}
                disabled={isLoading}
                className="rounded border-gray-600 bg-gray-700 text-blue-600 focus:ring-blue-500"
              />
              <span className="text-sm text-gray-300">{equipment.replace(/_/g, ' ')}</span>
            </label>
          ))}
        </div>
      </div>

      {/* Accessibility */}
      <div className="flex items-center gap-3">
        <label htmlFor="accessibleEntrance" className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            id="accessibleEntrance"
            checked={formData.accessibleEntrance}
            onChange={(e) => setFormData((prev) => ({ ...prev, accessibleEntrance: e.target.checked }))}
            disabled={isLoading}
            className="rounded border-gray-600 bg-gray-700 text-blue-600 focus:ring-blue-500"
          />
          <span className="text-sm font-medium text-gray-300">Accessible Entrance</span>
        </label>
      </div>

      {/* Notes */}
      <div>
        <label htmlFor="notes" className="block text-sm font-medium text-gray-300">
          Notes
        </label>
        <textarea
          id="notes"
          value={formData.notes}
          onChange={(e) => setFormData((prev) => ({ ...prev, notes: e.target.value }))}
          placeholder="Additional notes about the room..."
          rows={3}
          className="mt-2 w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
          disabled={isLoading}
        />
      </div>

      {/* Active Status */}
      <div className="flex items-center gap-3">
        <label htmlFor="isActive" className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            id="isActive"
            checked={formData.isActive}
            onChange={(e) => setFormData((prev) => ({ ...prev, isActive: e.target.checked }))}
            disabled={isLoading}
            className="rounded border-gray-600 bg-gray-700 text-blue-600 focus:ring-blue-500"
          />
          <span className="text-sm font-medium text-gray-300">Active</span>
        </label>
      </div>

      {/* Submit Buttons */}
      <div className="flex gap-3 pt-4">
        <button
          type="submit"
          disabled={isLoading}
          className="flex-1 rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {isLoading ? 'Saving...' : room ? 'Update Room' : 'Create Room'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={isLoading}
          className="flex-1 rounded-lg border border-gray-600 px-4 py-2 font-medium text-gray-300 hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
