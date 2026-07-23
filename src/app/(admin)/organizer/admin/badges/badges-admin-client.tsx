'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import {
  createBadge,
  deleteBadge,
  ensureDefaultBadges,
  updateBadge,
} from './actions';

export type BadgeRow = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  iconUrl: string | null;
  criteria: string | null;
  isActive: boolean;
  awardCount: number;
  updatedAt: string;
};

export function BadgesAdminClient({
  badges: initial,
}: {
  badges: BadgeRow[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [criteria, setCriteria] = useState('{"minKarma":25}');

  function refresh() {
    startTransition(() => router.refresh());
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    const result = await createBadge({
      key,
      name,
      description: description || null,
      criteria,
      isActive: true,
    });
    if (!result.success) {
      setError(result.error);
      return;
    }
    setKey('');
    setName('');
    setDescription('');
    setCriteria('{"minKarma":25}');
    setMessage('Badge created.');
    refresh();
  }

  async function handleToggle(row: BadgeRow) {
    setError(null);
    const result = await updateBadge(row.id, { isActive: !row.isActive });
    if (!result.success) {
      setError(result.error);
      return;
    }
    refresh();
  }

  async function handleDelete(row: BadgeRow) {
    if (
      !window.confirm(
        `Delete badge “${row.key}”? ${row.awardCount} award(s) will cascade.`
      )
    ) {
      return;
    }
    setError(null);
    const result = await deleteBadge(row.id);
    if (!result.success) {
      setError(result.error);
      return;
    }
    setMessage(`Deleted ${row.key}.`);
    refresh();
  }

  async function handleSeed() {
    setError(null);
    const result = await ensureDefaultBadges();
    if (!result.success) {
      setError(result.error);
      return;
    }
    setMessage('Default badges ensured (existing rows not overwritten).');
    refresh();
  }

  return (
    <div className="space-y-8">
      {error ? (
        <p
          className="rounded-md border border-red-800 bg-red-950/40 px-3 py-2 text-sm text-red-300"
          role="alert"
        >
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
          Ensure default badges
        </button>
        <span className="text-xs text-gray-500">
          Ladder (Liftoff → Interstellar) plus role badges.
        </span>
      </div>

      <form
        onSubmit={handleCreate}
        className="rounded-lg border border-gray-700 bg-gray-800/60 p-4"
      >
        <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-400">
          Add badge
        </h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="block text-sm text-gray-300">
            Key
            <input
              value={key}
              onChange={(e) => setKey(e.target.value)}
              required
              placeholder="liftoff"
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-2 py-1.5 text-sm text-white"
            />
          </label>
          <label className="block text-sm text-gray-300">
            Name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              placeholder="Liftoff"
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-2 py-1.5 text-sm text-white"
            />
          </label>
          <label className="block text-sm text-gray-300 sm:col-span-2">
            Description
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-2 py-1.5 text-sm text-white"
            />
          </label>
          <label className="block text-sm text-gray-300 sm:col-span-2">
            Criteria (JSON)
            <input
              value={criteria}
              onChange={(e) => setCriteria(e.target.value)}
              required
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-2 py-1.5 font-mono text-sm text-white"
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
              <th className="px-3 py-2">Name</th>
              <th className="px-3 py-2">Criteria</th>
              <th className="px-3 py-2">Awards</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {initial.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-gray-500">
                  No badges yet. Use “Ensure default badges” or add one.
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
                  </td>
                  <td className="px-3 py-2">
                    <div className="font-medium text-white">{row.name}</div>
                    {row.description ? (
                      <div className="text-xs text-gray-500">
                        {row.description}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs text-gray-400">
                    {row.criteria ?? '—'}
                  </td>
                  <td className="px-3 py-2 tabular-nums">{row.awardCount}</td>
                  <td className="px-3 py-2">
                    <span
                      className={
                        row.isActive ? 'text-emerald-400' : 'text-gray-500'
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
