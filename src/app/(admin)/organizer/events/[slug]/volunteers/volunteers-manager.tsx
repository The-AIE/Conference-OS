'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  ChevronDown,
  ChevronRight,
  Plus,
  Trash2,
  Pencil,
  X,
} from 'lucide-react';
import { toDateTimeLocalValue } from '@/lib/format-time';
import {
  formatSlotSummary,
  type VolunteerNeedInput,
} from '@/lib/volunteers-core';
import {
  createVolunteerNeedAction,
  updateVolunteerNeedAction,
  deleteVolunteerNeedAction,
  updateVolunteerSignupStatusAction,
} from './actions';

type SignupStatus = 'SIGNED_UP' | 'CONFIRMED' | 'CANCELLED';

interface SignupRow {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  notes: string | null;
  status: SignupStatus;
  createdAt: string;
}

interface NeedRow {
  id: string;
  title: string;
  description: string | null;
  slotsNeeded: number | null;
  location: string | null;
  startTime: string | null;
  endTime: string | null;
  displayOrder: number;
  isPublished: boolean;
  activeCount: number;
  signups: SignupRow[];
}

interface NeedFormState {
  title: string;
  description: string;
  slotsNeeded: string;
  location: string;
  startTime: string;
  endTime: string;
  displayOrder: string;
  isPublished: boolean;
}

const EMPTY_FORM: NeedFormState = {
  title: '',
  description: '',
  slotsNeeded: '',
  location: '',
  startTime: '',
  endTime: '',
  displayOrder: '0',
  isPublished: true,
};

function needToForm(need: NeedRow): NeedFormState {
  return {
    title: need.title,
    description: need.description ?? '',
    slotsNeeded: need.slotsNeeded != null ? String(need.slotsNeeded) : '',
    location: need.location ?? '',
    startTime: toDateTimeLocalValue(need.startTime),
    endTime: toDateTimeLocalValue(need.endTime),
    displayOrder: String(need.displayOrder),
    isPublished: need.isPublished,
  };
}

function formToInput(form: NeedFormState): VolunteerNeedInput {
  const slotsRaw = form.slotsNeeded.trim();
  const orderRaw = form.displayOrder.trim();
  return {
    title: form.title,
    description: form.description || null,
    slotsNeeded: slotsRaw === '' ? null : Number.parseInt(slotsRaw, 10),
    location: form.location || null,
    startTime: form.startTime || null,
    endTime: form.endTime || null,
    displayOrder: orderRaw === '' ? 0 : Number.parseInt(orderRaw, 10),
    isPublished: form.isPublished,
  };
}

const STATUS_STYLES: Record<SignupStatus, string> = {
  SIGNED_UP:
    'bg-yellow-100 dark:bg-yellow-900/30 text-yellow-800 dark:text-yellow-200',
  CONFIRMED:
    'bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-200',
  CANCELLED: 'bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300',
};

const fieldClass =
  'mt-1 w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-white';

export default function VolunteersManager({
  eventId,
  slug,
  eventName,
  needs,
}: {
  eventId: string;
  slug: string;
  eventName: string;
  needs: NeedRow[];
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<NeedFormState>(EMPTY_FORM);

  const run = (fn: () => Promise<{ success: boolean; error?: string }>) => {
    setError(null);
    startTransition(async () => {
      const result = await fn();
      if (!result.success) {
        setError(result.error || 'Something went wrong');
      } else {
        setShowForm(false);
        setEditingId(null);
        setForm(EMPTY_FORM);
        router.refresh();
      }
    });
  };

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setShowForm(true);
    setError(null);
  };

  const openEdit = (need: NeedRow) => {
    setEditingId(need.id);
    setForm(needToForm(need));
    setShowForm(true);
    setError(null);
  };

  const submitForm = (e: React.FormEvent) => {
    e.preventDefault();
    const input = formToInput(form);
    if (editingId) {
      run(() => updateVolunteerNeedAction(slug, editingId, input));
    } else {
      run(() => createVolunteerNeedAction(slug, eventId, input));
    }
  };

  const removeNeed = (need: NeedRow) => {
    if (
      !window.confirm(
        `Delete "${need.title}"? This also removes all signups for this need.`
      )
    ) {
      return;
    }
    run(() => deleteVolunteerNeedAction(slug, need.id));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Volunteers
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Define volunteer needs for {eventName} and review signups. Public
            visitors only see published needs.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          disabled={isPending}
          className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          <Plus className="h-4 w-4" aria-hidden />
          Add need
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-800 dark:text-red-200"
        >
          {error}
        </div>
      )}

      {showForm && (
        <form
          onSubmit={submitForm}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-6 space-y-4"
        >
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
              {editingId ? 'Edit volunteer need' : 'New volunteer need'}
            </h2>
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setEditingId(null);
              }}
              className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700"
              aria-label="Close form"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="text-sm font-medium text-slate-700 dark:text-slate-300 sm:col-span-2">
              Title *
              <input
                required
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                className={fieldClass}
                maxLength={200}
              />
            </label>
            <label className="text-sm font-medium text-slate-700 dark:text-slate-300 sm:col-span-2">
              Description
              <textarea
                value={form.description}
                onChange={(e) =>
                  setForm({ ...form, description: e.target.value })
                }
                rows={3}
                className={fieldClass}
                maxLength={5000}
              />
            </label>
            <label className="text-sm font-medium text-slate-700 dark:text-slate-300">
              Slots needed
              <input
                type="number"
                min={1}
                step={1}
                placeholder="Open-ended"
                value={form.slotsNeeded}
                onChange={(e) =>
                  setForm({ ...form, slotsNeeded: e.target.value })
                }
                className={fieldClass}
              />
            </label>
            <label className="text-sm font-medium text-slate-700 dark:text-slate-300">
              Location
              <input
                value={form.location}
                onChange={(e) => setForm({ ...form, location: e.target.value })}
                className={fieldClass}
                maxLength={300}
              />
            </label>
            <label className="text-sm font-medium text-slate-700 dark:text-slate-300">
              Start
              <input
                type="datetime-local"
                value={form.startTime}
                onChange={(e) =>
                  setForm({ ...form, startTime: e.target.value })
                }
                className={fieldClass}
              />
            </label>
            <label className="text-sm font-medium text-slate-700 dark:text-slate-300">
              End
              <input
                type="datetime-local"
                value={form.endTime}
                onChange={(e) => setForm({ ...form, endTime: e.target.value })}
                className={fieldClass}
              />
            </label>
            <label className="text-sm font-medium text-slate-700 dark:text-slate-300">
              Display order
              <input
                type="number"
                min={0}
                step={1}
                value={form.displayOrder}
                onChange={(e) =>
                  setForm({ ...form, displayOrder: e.target.value })
                }
                className={fieldClass}
              />
            </label>
            <label className="flex items-center gap-2 text-sm font-medium text-slate-700 dark:text-slate-300 self-end pb-2">
              <input
                type="checkbox"
                checked={form.isPublished}
                onChange={(e) =>
                  setForm({ ...form, isPublished: e.target.checked })
                }
                className="h-4 w-4 rounded border-slate-300"
              />
              Published on public site
            </label>
          </div>

          <div className="flex gap-3">
            <button
              type="submit"
              disabled={isPending}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {isPending ? 'Saving…' : editingId ? 'Save changes' : 'Create need'}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setEditingId(null);
              }}
              className="rounded-md border border-slate-300 dark:border-slate-600 px-4 py-2 text-sm text-slate-700 dark:text-slate-200"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {needs.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-900/40 px-6 py-12 text-center">
          <p className="text-slate-700 dark:text-slate-300 font-medium">
            No volunteer needs yet
          </p>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Add a need (for example registration desk or AV helper) to start
            collecting signups.
          </p>
        </div>
      ) : (
        <ul className="space-y-4">
          {needs.map((need) => {
            const isOpen = expanded[need.id] ?? false;
            return (
              <li
                key={need.id}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 overflow-hidden"
              >
                <div className="flex flex-wrap items-start justify-between gap-3 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                        {need.title}
                      </h3>
                      {!need.isPublished && (
                        <span className="rounded-full bg-slate-200 dark:bg-slate-700 px-2 py-0.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                          Draft
                        </span>
                      )}
                      <span className="text-sm tabular-nums text-slate-600 dark:text-slate-400">
                        {formatSlotSummary(need.activeCount, need.slotsNeeded)}
                      </span>
                    </div>
                    {need.description && (
                      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400 line-clamp-2">
                        {need.description}
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap gap-3 text-xs text-slate-500 dark:text-slate-400">
                      {need.location && <span>📍 {need.location}</span>}
                      {need.startTime && (
                        <span>
                          {new Date(need.startTime).toLocaleString()}
                          {need.endTime
                            ? ` – ${new Date(need.endTime).toLocaleString()}`
                            : ''}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setExpanded((prev) => ({
                          ...prev,
                          [need.id]: !isOpen,
                        }))
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-600 px-3 py-1.5 text-sm text-slate-700 dark:text-slate-200"
                      aria-expanded={isOpen}
                    >
                      {isOpen ? (
                        <ChevronDown className="h-4 w-4" aria-hidden />
                      ) : (
                        <ChevronRight className="h-4 w-4" aria-hidden />
                      )}
                      Signups ({need.signups.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(need)}
                      disabled={isPending}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-600 px-3 py-1.5 text-sm text-slate-700 dark:text-slate-200 disabled:opacity-50"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => removeNeed(need)}
                      disabled={isPending}
                      className="inline-flex items-center gap-1 rounded-md border border-red-300 dark:border-red-800 px-3 py-1.5 text-sm text-red-700 dark:text-red-300 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      Delete
                    </button>
                  </div>
                </div>

                {isOpen && (
                  <div className="border-t border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40 p-4">
                    {need.signups.length === 0 ? (
                      <p className="text-sm text-slate-500 dark:text-slate-400">
                        No signups yet for this need.
                      </p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="min-w-full text-sm">
                          <thead>
                            <tr className="text-left text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
                              <th className="pb-2 pr-4 font-medium">Name</th>
                              <th className="pb-2 pr-4 font-medium">Email</th>
                              <th className="pb-2 pr-4 font-medium">Phone</th>
                              <th className="pb-2 pr-4 font-medium">Status</th>
                              <th className="pb-2 font-medium">Signed up</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                            {need.signups.map((signup) => (
                              <tr key={signup.id}>
                                <td className="py-2 pr-4 text-slate-900 dark:text-white">
                                  <div>{signup.name}</div>
                                  {signup.notes && (
                                    <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 max-w-xs">
                                      {signup.notes}
                                    </div>
                                  )}
                                </td>
                                <td className="py-2 pr-4 text-slate-700 dark:text-slate-300">
                                  <a
                                    href={`mailto:${signup.email}`}
                                    className="underline-offset-2 hover:underline"
                                  >
                                    {signup.email}
                                  </a>
                                </td>
                                <td className="py-2 pr-4 text-slate-700 dark:text-slate-300">
                                  {signup.phone || '—'}
                                </td>
                                <td className="py-2 pr-4">
                                  <select
                                    value={signup.status}
                                    disabled={isPending}
                                    onChange={(e) => {
                                      const status = e.target
                                        .value as SignupStatus;
                                      run(() =>
                                        updateVolunteerSignupStatusAction(
                                          slug,
                                          signup.id,
                                          status
                                        )
                                      );
                                    }}
                                    className={`rounded-full border-0 px-2 py-1 text-xs font-medium ${STATUS_STYLES[signup.status]}`}
                                    aria-label={`Status for ${signup.name}`}
                                  >
                                    <option value="SIGNED_UP">Signed up</option>
                                    <option value="CONFIRMED">Confirmed</option>
                                    <option value="CANCELLED">Cancelled</option>
                                  </select>
                                </td>
                                <td className="py-2 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                                  {new Date(signup.createdAt).toLocaleString()}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
