'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ExternalLink,
  MapPinned,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import {
  resolveOpenInMapsUrl,
  toDateTimeLocalValue,
  type OffsiteEventFormInput,
} from '@/lib/offsite-events-core';
import { tzDateTimeWithZone } from '@/lib/format-time';
import type { EventSponsorOption } from '@/lib/offsite-events';
import {
  createOffsiteEventAction,
  updateOffsiteEventAction,
  deleteOffsiteEventAction,
} from './actions';

export interface OffsiteEventManagerRow {
  id: string;
  title: string;
  description: string | null;
  startTime: string | null;
  endTime: string | null;
  locationName: string | null;
  address: string | null;
  mapsUrl: string | null;
  sponsorId: string | null;
  capacity: number | null;
  isPublished: boolean;
  sponsor: {
    id: string;
    companyName: string;
    logoUrl: string | null;
  } | null;
}

interface FormState {
  title: string;
  description: string;
  startTime: string;
  endTime: string;
  locationName: string;
  address: string;
  mapsUrl: string;
  sponsorId: string;
  capacity: string;
  isPublished: boolean;
}

const EMPTY_FORM: FormState = {
  title: '',
  description: '',
  startTime: '',
  endTime: '',
  locationName: '',
  address: '',
  mapsUrl: '',
  sponsorId: '',
  capacity: '',
  isPublished: false,
};

function rowToForm(row: OffsiteEventManagerRow): FormState {
  return {
    title: row.title,
    description: row.description ?? '',
    startTime: toDateTimeLocalValue(row.startTime),
    endTime: toDateTimeLocalValue(row.endTime),
    locationName: row.locationName ?? '',
    address: row.address ?? '',
    // Show blank when mapsUrl is the auto-built keyless link so re-save
    // re-derives from address; keep explicit overrides visible.
    mapsUrl: row.mapsUrl ?? '',
    sponsorId: row.sponsorId ?? '',
    capacity: row.capacity != null ? String(row.capacity) : '',
    isPublished: row.isPublished,
  };
}

function formToInput(form: FormState): OffsiteEventFormInput {
  let capacity: number | null = null;
  if (form.capacity.trim() !== '') {
    capacity = Number.parseInt(form.capacity, 10);
  }
  return {
    title: form.title,
    description: form.description || null,
    startTime: form.startTime || null,
    endTime: form.endTime || null,
    locationName: form.locationName || null,
    address: form.address || null,
    mapsUrl: form.mapsUrl || null,
    sponsorId: form.sponsorId || null,
    capacity,
    isPublished: form.isPublished,
  };
}

const fieldClass =
  'mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none';

export default function OffsiteEventsManager({
  eventId,
  slug,
  eventName,
  timezone,
  events,
  sponsorOptions,
}: {
  eventId: string;
  slug: string;
  eventName: string;
  timezone: string;
  events: OffsiteEventManagerRow[];
  sponsorOptions: EventSponsorOption[];
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setError(null);
    setShowForm(true);
  };

  const openEdit = (row: OffsiteEventManagerRow) => {
    setEditingId(row.id);
    setForm(rowToForm(row));
    setError(null);
    setShowForm(true);
  };

  const closeForm = () => {
    setShowForm(false);
    setEditingId(null);
    setForm(EMPTY_FORM);
    setError(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const input = formToInput(form);
    if (!input.title.trim()) {
      setError('Title is required');
      return;
    }
    startTransition(async () => {
      const result = editingId
        ? await updateOffsiteEventAction(slug, editingId, input)
        : await createOffsiteEventAction(slug, eventId, input);
      if (!result.success) {
        setError(result.error ?? 'Save failed');
        return;
      }
      closeForm();
      router.refresh();
    });
  };

  const handleDelete = (row: OffsiteEventManagerRow) => {
    if (
      !window.confirm(
        `Delete offsite event “${row.title}”? This removes it from the public listing.`
      )
    ) {
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await deleteOffsiteEventAction(slug, row.id);
      if (!result.success) {
        setError(result.error ?? 'Delete failed');
        return;
      }
      router.refresh();
    });
  };

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <MapPinned className="h-6 w-6 text-blue-400" aria-hidden={true} />
            Offsite &amp; side events
          </h1>
          <p className="text-sm text-gray-400 mt-1 max-w-2xl">
            Dinners, mixers, and sponsor-hosted gatherings away from the main
            venue for {eventName}. Directions use a keyless “Open in Maps” link
            (no API key required). Publish to show on the public offsite page.
          </p>
          <p className="mt-2 text-xs text-gray-500">
            Public page:{' '}
            <Link
              href={`/events/${slug}/offsite`}
              className="text-blue-400 hover:underline"
              target="_blank"
              rel="noopener noreferrer"
            >
              /events/{slug}/offsite
            </Link>
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
        >
          <Plus className="h-4 w-4" aria-hidden={true} />
          Add offsite event
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
          >
            <X className="h-4 w-4" aria-hidden={true} />
          </button>
        </div>
      )}

      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-gray-700 bg-gray-800/60 p-4 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">
              {editingId ? 'Edit offsite event' : 'New offsite event'}
            </h2>
            <button
              type="button"
              onClick={closeForm}
              className="text-gray-400 hover:text-gray-200"
              aria-label="Close form"
            >
              <X className="h-4 w-4" aria-hidden={true} />
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-xs text-gray-400 sm:col-span-2">
              Title *
              <input
                required
                value={form.title}
                onChange={(e) =>
                  setForm((f) => ({ ...f, title: e.target.value }))
                }
                className={fieldClass}
                autoFocus
                maxLength={200}
                placeholder="Sponsor dinner, happy hour, tour…"
              />
            </label>

            <label className="block text-xs text-gray-400 sm:col-span-2">
              Description
              <textarea
                value={form.description}
                onChange={(e) =>
                  setForm((f) => ({ ...f, description: e.target.value }))
                }
                rows={3}
                className={fieldClass}
                maxLength={10000}
              />
            </label>

            <label className="block text-xs text-gray-400">
              Start
              <input
                type="datetime-local"
                value={form.startTime}
                onChange={(e) =>
                  setForm((f) => ({ ...f, startTime: e.target.value }))
                }
                className={fieldClass}
              />
            </label>

            <label className="block text-xs text-gray-400">
              End
              <input
                type="datetime-local"
                value={form.endTime}
                onChange={(e) =>
                  setForm((f) => ({ ...f, endTime: e.target.value }))
                }
                className={fieldClass}
              />
            </label>

            <label className="block text-xs text-gray-400">
              Venue / location name
              <input
                value={form.locationName}
                onChange={(e) =>
                  setForm((f) => ({ ...f, locationName: e.target.value }))
                }
                className={fieldClass}
                maxLength={300}
                placeholder="The Durham Hotel rooftop"
              />
            </label>

            <label className="block text-xs text-gray-400">
              Full address
              <input
                value={form.address}
                onChange={(e) =>
                  setForm((f) => ({ ...f, address: e.target.value }))
                }
                className={fieldClass}
                maxLength={500}
                placeholder="200 N Mangum St, Durham, NC 27701"
              />
            </label>

            <label className="block text-xs text-gray-400 sm:col-span-2">
              Maps URL override (optional)
              <input
                value={form.mapsUrl}
                onChange={(e) =>
                  setForm((f) => ({ ...f, mapsUrl: e.target.value }))
                }
                className={fieldClass}
                maxLength={2048}
                placeholder="Leave blank to auto-build a keyless Open in Maps link from the address"
              />
              <span className="mt-1 block text-[11px] text-gray-500">
                Default: Google Maps search link built from address — no API
                key. Override only if you need a custom deep link.
              </span>
            </label>

            <label className="block text-xs text-gray-400">
              Host sponsor
              <select
                value={form.sponsorId}
                onChange={(e) =>
                  setForm((f) => ({ ...f, sponsorId: e.target.value }))
                }
                className={fieldClass}
              >
                <option value="">None</option>
                {sponsorOptions.map((s) => (
                  <option key={s.sponsorId} value={s.sponsorId}>
                    {s.companyName}
                  </option>
                ))}
              </select>
              {sponsorOptions.length === 0 && (
                <span className="mt-1 block text-[11px] text-gray-500">
                  Add sponsors under Sponsors to attribute a host.
                </span>
              )}
            </label>

            <label className="block text-xs text-gray-400">
              Capacity (optional)
              <input
                type="number"
                min={1}
                step={1}
                value={form.capacity}
                onChange={(e) =>
                  setForm((f) => ({ ...f, capacity: e.target.value }))
                }
                className={fieldClass}
                placeholder="Open"
              />
            </label>

            <label className="flex items-center gap-2 text-sm text-gray-300 self-end pb-2">
              <input
                type="checkbox"
                checked={form.isPublished}
                onChange={(e) =>
                  setForm((f) => ({ ...f, isPublished: e.target.checked }))
                }
                className="h-4 w-4 rounded border-gray-600"
              />
              Published on public site
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={closeForm}
              className="rounded-md px-4 py-2 text-sm text-gray-300 hover:bg-gray-700"
              disabled={isPending}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isPending}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-60"
            >
              {isPending ? 'Saving…' : editingId ? 'Save changes' : 'Create'}
            </button>
          </div>
        </form>
      )}

      {events.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-700 bg-gray-900/40 px-6 py-12 text-center">
          <MapPinned
            className="mx-auto h-10 w-10 text-gray-600"
            aria-hidden={true}
          />
          <p className="mt-3 text-sm text-gray-400">
            No offsite events yet. Add a sponsor dinner, mixer, or side
            gathering to get started.
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {events.map((row) => {
            const mapsHref = resolveOpenInMapsUrl(row);
            return (
              <li
                key={row.id}
                className="rounded-xl border border-gray-700 bg-gray-800/40 p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold text-white">
                        {row.title}
                      </h3>
                      <span
                        className={
                          row.isPublished
                            ? 'rounded-full bg-emerald-900/50 px-2 py-0.5 text-[11px] font-medium text-emerald-300'
                            : 'rounded-full bg-gray-700 px-2 py-0.5 text-[11px] font-medium text-gray-300'
                        }
                      >
                        {row.isPublished ? 'Published' : 'Draft'}
                      </span>
                    </div>
                    {row.startTime && (
                      <p className="mt-1 text-sm text-gray-400">
                        {tzDateTimeWithZone(row.startTime, timezone)}
                        {row.endTime
                          ? ` – ${tzDateTimeWithZone(row.endTime, timezone)}`
                          : ''}
                      </p>
                    )}
                    {(row.locationName || row.address) && (
                      <p className="mt-1 text-sm text-gray-300">
                        {[row.locationName, row.address]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    )}
                    {row.sponsor && (
                      <p className="mt-1 text-xs text-gray-400">
                        Hosted by{' '}
                        <span className="text-gray-200">
                          {row.sponsor.companyName}
                        </span>
                      </p>
                    )}
                    {row.capacity != null && (
                      <p className="mt-1 text-xs text-gray-500">
                        Capacity: {row.capacity}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {mapsHref && (
                      <a
                        href={mapsHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-blue-300 hover:bg-gray-700"
                        title="Open in Maps"
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                        Maps
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => openEdit(row)}
                      className="rounded-md p-2 text-gray-300 hover:bg-gray-700"
                      aria-label={`Edit ${row.title}`}
                      disabled={isPending}
                    >
                      <Pencil className="h-4 w-4" aria-hidden />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(row)}
                      className="rounded-md p-2 text-red-300 hover:bg-red-950/40"
                      aria-label={`Delete ${row.title}`}
                      disabled={isPending}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
