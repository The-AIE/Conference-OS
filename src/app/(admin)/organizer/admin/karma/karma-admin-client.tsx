'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import {
  createKarmaActivity,
  deleteKarmaActivity,
  ensureDefaultKarmaActivities,
  updateKarmaActivity,
} from './actions';

export type KarmaActivityRow = {
  id: string;
  key: string;
  label: string;
  points: number;
  description: string | null;
  isActive: boolean;
  isOneTime: boolean;
  fulfillment: string | null;
  category: string | null;
  targetUrl: string | null;
  sortOrder: number;
  updatedAt: string;
};

export function KarmaAdminClient({
  activities: initial,
}: {
  activities: KarmaActivityRow[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [key, setKey] = useState('');
  const [label, setLabel] = useState('');
  const [points, setPoints] = useState('10');
  const [description, setDescription] = useState('');

  function refresh() {
    startTransition(() => router.refresh());
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    const result = await createKarmaActivity({
      key,
      label,
      points: Number(points),
      description: description || null,
      isActive: true,
    });
    if (!result.success) {
      setError(result.error);
      return;
    }
    setKey('');
    setLabel('');
    setPoints('10');
    setDescription('');
    setMessage('Activity created.');
    refresh();
  }

  async function handleToggle(row: KarmaActivityRow) {
    setError(null);
    const result = await updateKarmaActivity(row.id, {
      isActive: !row.isActive,
    });
    if (!result.success) {
      setError(result.error);
      return;
    }
    refresh();
  }

  async function handleSavePoints(row: KarmaActivityRow, nextPoints: string) {
    setError(null);
    const result = await updateKarmaActivity(row.id, {
      points: Number(nextPoints),
      label: row.label,
    });
    if (!result.success) {
      setError(result.error);
      return;
    }
    setMessage(`Updated ${row.key}.`);
    refresh();
  }

  async function handleDelete(row: KarmaActivityRow) {
    if (!window.confirm(`Delete activity “${row.key}”? Ledger history is kept.`)) {
      return;
    }
    setError(null);
    const result = await deleteKarmaActivity(row.id);
    if (!result.success) {
      setError(result.error);
      return;
    }
    setMessage(`Deleted ${row.key}.`);
    refresh();
  }

  async function handleSeed() {
    setError(null);
    const result = await ensureDefaultKarmaActivities();
    if (!result.success) {
      setError(result.error);
      return;
    }
    setMessage('Default catalog ensured (existing rows not overwritten).');
    refresh();
  }

  return (
    <div className="space-y-8">
      {error ? (
        <p className="rounded-md border border-red-800 bg-red-950/40 px-3 py-2 text-sm text-red-300" role="alert">
          {error}
        </p>
      ) : null}
      {message ? (
        <p className="rounded-md border border-emerald-800 bg-emerald-950/40 px-3 py-2 text-sm text-emerald-300">
          {message}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={handleSeed}
          disabled={pending}
          className="rounded-md border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-100 hover:bg-gray-700 disabled:opacity-50"
        >
          Ensure default catalog
        </button>
        <span className="text-xs text-gray-500">
          Upserts launch keys without changing organizer-edited points.
        </span>
      </div>

      <form
        onSubmit={handleCreate}
        className="rounded-lg border border-gray-700 bg-gray-800/60 p-4"
      >
        <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-400">
          Add activity
        </h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block text-sm text-gray-300">
            Key
            <input
              value={key}
              onChange={(e) => setKey(e.target.value)}
              required
              placeholder="profile_complete"
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-2 py-1.5 text-sm text-white"
            />
          </label>
          <label className="block text-sm text-gray-300">
            Label
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              required
              placeholder="Complete profile"
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-2 py-1.5 text-sm text-white"
            />
          </label>
          <label className="block text-sm text-gray-300">
            Points
            <input
              type="number"
              min={0}
              step={1}
              value={points}
              onChange={(e) => setPoints(e.target.value)}
              required
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-2 py-1.5 text-sm text-white"
            />
          </label>
          <label className="block text-sm text-gray-300 sm:col-span-2 lg:col-span-1">
            Description
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-2 py-1.5 text-sm text-white"
            />
          </label>
        </div>
        <button
          type="submit"
          disabled={pending}
          className="mt-3 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
        >
          Create
        </button>
      </form>

      <div className="overflow-x-auto rounded-lg border border-gray-700">
        <table className="min-w-full text-left text-sm text-gray-200">
          <thead className="bg-gray-900 text-xs uppercase tracking-wide text-gray-400">
            <tr>
              <th className="px-3 py-2">Key</th>
              <th className="px-3 py-2">Label</th>
              <th className="px-3 py-2">Points</th>
              <th className="px-3 py-2">Fulfillment</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {initial.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-gray-500">
                  No activities yet. Use “Ensure default catalog” or add one.
                </td>
              </tr>
            ) : (
              initial.map((row) => (
                <tr
                  key={row.id}
                  className="border-t border-gray-800 odd:bg-gray-900/40"
                >
                  <td className="px-3 py-2 font-mono text-xs text-blue-300">
                    {row.key}
                    {row.isOneTime ? (
                      <div className="mt-0.5 text-[10px] uppercase tracking-wide text-amber-500">
                        one-time
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2">
                    <div className="font-medium text-white">{row.label}</div>
                    {row.description ? (
                      <div className="text-xs text-gray-500">{row.description}</div>
                    ) : null}
                    {row.category ? (
                      <div className="mt-0.5 text-[10px] uppercase tracking-wide text-gray-500">
                        {row.category}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2">
                    <input
                      type="number"
                      min={0}
                      defaultValue={row.points}
                      className="w-20 rounded border border-gray-600 bg-gray-900 px-1.5 py-1 text-sm"
                      onBlur={(e) => {
                        if (Number(e.target.value) !== row.points) {
                          void handleSavePoints(row, e.target.value);
                        }
                      }}
                      aria-label={`Points for ${row.key}`}
                    />
                  </td>
                  <td className="px-3 py-2 font-mono text-xs text-gray-400">
                    {row.fulfillment ?? '—'}
                    {row.targetUrl ? (
                      <div className="mt-0.5 max-w-[12rem] truncate text-[10px] text-gray-500" title={row.targetUrl}>
                        {row.targetUrl}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={
                        row.isActive
                          ? 'text-emerald-400'
                          : 'text-gray-500'
                      }
                    >
                      {row.isActive ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void handleToggle(row)}
                        className="text-xs text-blue-400 hover:underline"
                      >
                        {row.isActive ? 'Deactivate' : 'Activate'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(row)}
                        className="text-xs text-red-400 hover:underline"
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
