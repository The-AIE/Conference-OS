'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createEvent } from './actions';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import type { EventStatus } from '@prisma/client';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';

export default function NewEventPage() {
  const router = useRouter();
  const [formData, setFormData] = useState<{
    name: string;
    slug: string;
    description: string;
    startDate: string;
    endDate: string;
    status: EventStatus;
  }>({
    name: '',
    slug: '',
    description: '',
    startDate: '',
    endDate: '',
    status: 'DRAFT',
  });
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Auto-generate slug from name
  const generateSlug = (name: string) => {
    return name
      .toLowerCase()
      .trim()
      .replace(/[^\w\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-');
  };

  const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const name = e.target.value;
    setFormData((prev) => ({
      ...prev,
      name,
      slug: generateSlug(name),
    }));
  };

  const handleSlugChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData((prev) => ({
      ...prev,
      slug: e.target.value.toLowerCase().replace(/[^\w-]/g, ''),
    }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsLoading(true);

    try {
      // Validation
      if (!formData.name.trim()) {
        throw new Error('Event name is required');
      }
      if (!formData.slug.trim()) {
        throw new Error('Event slug is required');
      }
      if (!formData.startDate) {
        throw new Error('Start date is required');
      }
      if (!formData.endDate) {
        throw new Error('End date is required');
      }

      const startDate = new Date(formData.startDate);
      const endDate = new Date(formData.endDate);

      if (startDate >= endDate) {
        throw new Error('End date must be after start date');
      }

      const result = await createEvent({
        name: formData.name.trim(),
        slug: formData.slug.trim(),
        description: formData.description.trim() || undefined,
        startDate,
        endDate,
        status: formData.status,
      });

      if (!result.success) {
        throw new Error(result.error || 'Failed to create event');
      }

      // Redirect to event settings
      router.push(`/organizer/events/${result.eventId}/settings`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An error occurred');
      setIsLoading(false);
    }
  };

  return (
    <div>
      <Link
        href="/organizer/events"
        className="inline-flex items-center gap-2 text-gray-400 hover:text-gray-300 mb-6 transition-colors"
      >
        <ArrowLeft className="h-5 w-5" />
        Back to Events
      </Link>

      <div className="max-w-2xl">
        <div className="mb-8">
          <h1 className="text-3xl font-bold text-white">Create Event</h1>
          <p className="mt-2 text-gray-400">Add a new conference event</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6 rounded-lg border border-gray-700 bg-gray-800 p-6">
          {error && (
            <div className="rounded-lg bg-red-900 px-4 py-3 text-sm text-red-200">
              {error}
            </div>
          )}

          {/* Event Name */}
          <div>
            <label
              htmlFor="name"
              className="flex items-center gap-1.5 text-sm font-medium text-gray-300"
            >
              Event Name <span className="text-red-400">*</span>
              <FieldHelp fieldKey="event-settings.name" label="Event Name" />
            </label>
            <input
              type="text"
              id="name"
              value={formData.name}
              onChange={handleNameChange}
              placeholder="e.g., Tech Conference 2024"
              aria-describedby={fieldHelpDescribedById('event-settings.name')}
              className="mt-2 w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
              disabled={isLoading}
            />
          </div>

          {/* Slug */}
          <div>
            <label
              htmlFor="slug"
              className="flex items-center gap-1.5 text-sm font-medium text-gray-300"
            >
              URL Slug <span className="text-red-400">*</span>
              <FieldHelp fieldKey="event-settings.slug" label="URL Slug" />
            </label>
            <input
              type="text"
              id="slug"
              value={formData.slug}
              onChange={handleSlugChange}
              placeholder="tech-conference-2024"
              aria-describedby={fieldHelpDescribedById('event-settings.slug')}
              className="mt-2 w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
              disabled={isLoading}
            />
          </div>

          {/* Description */}
          <div>
            <label htmlFor="description" className="block text-sm font-medium text-gray-300">
              Description
            </label>
            <textarea
              id="description"
              value={formData.description}
              onChange={(e) => setFormData((prev) => ({ ...prev, description: e.target.value }))}
              placeholder="Brief description of the event"
              rows={4}
              className="mt-2 w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
              disabled={isLoading}
            />
          </div>

          {/* Dates */}
          <div className="grid gap-6 sm:grid-cols-2">
            <div>
              <label htmlFor="startDate" className="block text-sm font-medium text-gray-300">
                Start Date <span className="text-red-400">*</span>
              </label>
              <input
                type="datetime-local"
                id="startDate"
                value={formData.startDate}
                onChange={(e) => setFormData((prev) => ({ ...prev, startDate: e.target.value }))}
                className="mt-2 w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white focus:border-blue-500 focus:outline-none"
                disabled={isLoading}
              />
            </div>
            <div>
              <label htmlFor="endDate" className="block text-sm font-medium text-gray-300">
                End Date <span className="text-red-400">*</span>
              </label>
              <input
                type="datetime-local"
                id="endDate"
                value={formData.endDate}
                onChange={(e) => setFormData((prev) => ({ ...prev, endDate: e.target.value }))}
                className="mt-2 w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white focus:border-blue-500 focus:outline-none"
                disabled={isLoading}
              />
            </div>
          </div>

          {/* Status */}
          <div>
            <label htmlFor="status" className="block text-sm font-medium text-gray-300">
              Status
            </label>
            <select
              id="status"
              value={formData.status}
              onChange={(e) =>
                setFormData((prev) => ({ ...prev, status: e.target.value as EventStatus }))
              }
              className="mt-2 w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white focus:border-blue-500 focus:outline-none"
              disabled={isLoading}
            >
              <option value="DRAFT">Draft</option>
              <option value="PUBLISHED">Published</option>
              <option value="CANCELLED">Cancelled</option>
              <option value="COMPLETED">Completed</option>
            </select>
          </div>

          {/* Submit */}
          <div className="flex gap-3">
            <button
              type="submit"
              disabled={isLoading}
              className="flex-1 rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {isLoading ? 'Creating...' : 'Create Event'}
            </button>
            <Link
              href="/organizer/events"
              className="flex-1 rounded-lg border border-gray-600 px-4 py-2 font-medium text-gray-300 hover:bg-gray-700 transition-colors text-center"
            >
              Cancel
            </Link>
          </div>
        </form>
      </div>
    </div>
  );
}
