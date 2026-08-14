'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import type { Venue } from '@prisma/client';
import { createVenue, updateVenue } from './actions';

interface VenueFormProps {
  venue?: Venue;
  onSuccess: () => void;
  onCancel: () => void;
}

export function VenueForm({ venue, onSuccess, onCancel }: VenueFormProps) {
  const [formData, setFormData] = useState({
    name: venue?.name || '',
    address: venue?.address || '',
    city: venue?.city || '',
    state: venue?.state || '',
    zip: venue?.zip || '',
    country: venue?.country || 'USA',
    website: venue?.website || '',
    mapUrl: venue?.mapUrl || '',
    parkingInfo: venue?.parkingInfo || '',
    accessibilityInfo: venue?.accessibilityInfo || '',
    wifiNetwork: venue?.wifiNetwork || '',
    wifiPassword: venue?.wifiPassword || '',
    emergencyContact: venue?.emergencyContact || '',
    floorPlanUrl: venue?.floorPlanUrl || '',
  });

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsLoading(true);

    try {
      const result = venue
        ? await updateVenue({ ...formData, id: venue.id })
        : await createVenue(formData);

      if (!result.success) {
        throw new Error(result.error || 'Failed to save venue');
      }

      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An error occurred');
      setIsLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && (
        <div className="rounded-lg bg-red-900 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="name" className="block text-sm font-medium text-gray-300">
            Venue Name <span className="text-red-400">*</span>
          </label>
          <input
            type="text"
            id="name"
            name="name"
            value={formData.name}
            onChange={handleChange}
            placeholder="e.g., Downtown Conference Center"
            className="mt-1 w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
            disabled={isLoading}
            required
          />
        </div>

        <div>
          <label htmlFor="country" className="block text-sm font-medium text-gray-300">
            Country <span className="text-red-400">*</span>
          </label>
          <input
            type="text"
            id="country"
            name="country"
            value={formData.country}
            onChange={handleChange}
            className="mt-1 w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
            disabled={isLoading}
            required
          />
        </div>
      </div>

      <div>
        <label htmlFor="address" className="block text-sm font-medium text-gray-300">
          Address <span className="text-red-400">*</span>
        </label>
        <input
          type="text"
          id="address"
          name="address"
          value={formData.address}
          onChange={handleChange}
          placeholder="123 Conference Way"
          className="mt-1 w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
          disabled={isLoading}
          required
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor="city" className="block text-sm font-medium text-gray-300">
            City <span className="text-red-400">*</span>
          </label>
          <input
            type="text"
            id="city"
            name="city"
            value={formData.city}
            onChange={handleChange}
            placeholder="San Francisco"
            className="mt-1 w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
            disabled={isLoading}
            required
          />
        </div>

        <div>
          <label htmlFor="state" className="block text-sm font-medium text-gray-300">
            State/Province <span className="text-red-400">*</span>
          </label>
          <input
            type="text"
            id="state"
            name="state"
            value={formData.state}
            onChange={handleChange}
            placeholder="CA"
            className="mt-1 w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
            disabled={isLoading}
            required
          />
        </div>

        <div>
          <label htmlFor="zip" className="block text-sm font-medium text-gray-300">
            ZIP/Postal Code <span className="text-red-400">*</span>
          </label>
          <input
            type="text"
            id="zip"
            name="zip"
            value={formData.zip}
            onChange={handleChange}
            placeholder="94102"
            className="mt-1 w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
            disabled={isLoading}
            required
          />
        </div>
      </div>

      <div>
        <label htmlFor="website" className="block text-sm font-medium text-gray-300">
          Website
        </label>
        <input
          type="url"
          id="website"
          name="website"
          value={formData.website}
          onChange={handleChange}
          placeholder="https://example.com"
          className="mt-1 w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
          disabled={isLoading}
        />
      </div>

      <div>
        <label htmlFor="mapUrl" className="block text-sm font-medium text-gray-300">
          Map URL
        </label>
        <input
          type="url"
          id="mapUrl"
          name="mapUrl"
          value={formData.mapUrl}
          onChange={handleChange}
          placeholder="https://maps.google.com/..."
          className="mt-1 w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
          disabled={isLoading}
        />
      </div>

      <div>
        <label htmlFor="floorPlanUrl" className="block text-sm font-medium text-gray-300">
          Floor Plan URL
        </label>
        <input
          type="url"
          id="floorPlanUrl"
          name="floorPlanUrl"
          value={formData.floorPlanUrl}
          onChange={handleChange}
          placeholder="https://example.com/floorplan.pdf"
          className="mt-1 w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
          disabled={isLoading}
        />
      </div>

      <div>
        <label htmlFor="parkingInfo" className="block text-sm font-medium text-gray-300">
          Parking Information
        </label>
        <textarea
          id="parkingInfo"
          name="parkingInfo"
          value={formData.parkingInfo}
          onChange={handleChange}
          placeholder="Street parking available, garage at rear entrance..."
          rows={2}
          className="mt-1 w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
          disabled={isLoading}
        />
      </div>

      <div>
        <label htmlFor="accessibilityInfo" className="block text-sm font-medium text-gray-300">
          Accessibility Information
        </label>
        <textarea
          id="accessibilityInfo"
          name="accessibilityInfo"
          value={formData.accessibilityInfo}
          onChange={handleChange}
          placeholder="Wheelchair accessible, elevator access, accessible restrooms..."
          rows={2}
          className="mt-1 w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
          disabled={isLoading}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="wifiNetwork" className="block text-sm font-medium text-gray-300">
            WiFi Network Name
          </label>
          <input
            type="text"
            id="wifiNetwork"
            name="wifiNetwork"
            value={formData.wifiNetwork}
            onChange={handleChange}
            placeholder="Conference-WiFi"
            className="mt-1 w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
            disabled={isLoading}
          />
        </div>

        <div>
          <label htmlFor="wifiPassword" className="block text-sm font-medium text-gray-300">
            WiFi Password
          </label>
          <input
            type="password"
            id="wifiPassword"
            name="wifiPassword"
            value={formData.wifiPassword}
            onChange={handleChange}
            placeholder="••••••••"
            className="mt-1 w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
            disabled={isLoading}
          />
        </div>
      </div>

      <div>
        <label htmlFor="emergencyContact" className="block text-sm font-medium text-gray-300">
          Emergency Contact
        </label>
        <input
          type="text"
          id="emergencyContact"
          name="emergencyContact"
          value={formData.emergencyContact}
          onChange={handleChange}
          placeholder="Manager Name: +1-555-0123"
          className="mt-1 w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
          disabled={isLoading}
        />
      </div>

      <div className="flex gap-3 border-t border-gray-700 pt-4">
        <button
          type="submit"
          disabled={isLoading}
          className="flex-1 rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {isLoading ? 'Saving...' : venue ? 'Update Venue' : 'Create Venue'}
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
