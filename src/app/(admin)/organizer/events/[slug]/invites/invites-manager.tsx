/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { MailPlus, Plus, Trash2, X } from 'lucide-react';
import type { InviteFunnelCounts } from '@/lib/invite-lists';
import {
  createInviteListAction,
  deleteInviteListAction,
} from './actions';

export type InviteListSummary = {
  id: string;
  name: string;
  source: string | null;
  createdAt: string;
  funnel: InviteFunnelCounts;
};

const fieldClass =
  'mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none';

export default function InvitesManager({
  eventId,
  slug,
  eventName,
  lists,
}: {
  eventId: string;
  slug: string;
  eventName: string;
  lists: InviteListSummary[];
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');

  const createList = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await createInviteListAction(slug, eventId, {
        name,
        source: 'manual',
      });
      if (!result.success) {
        setError(result.error || 'Failed to create list');
        return;
      }
      setName('');
      setShowForm(false);
      if (result.id) {
        router.push(`/organizer/events/${slug}/invites/${result.id}`);
      } else {
        router.refresh();
      }
    });
  };

  const removeList = (list: InviteListSummary) => {
    if (
      !window.confirm(
        `Delete invite list "${list.name}" and all ${list.funnel.total} invitee(s)?`
      )
    ) {
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await deleteInviteListAction(slug, list.id);
      if (!result.success) {
        setError(result.error || 'Failed to delete list');
      } else {
        router.refresh();
      }
    });
  };

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <MailPlus className="h-6 w-6 text-blue-400" aria-hidden={true} />
            Invitation lists
          </h1>
          <p className="text-sm text-gray-400 mt-1">
            Upload audiences, send tracked invite links, and watch invited →
            opened → registered for {eventName}.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setShowForm(true);
            setError(null);
          }}
          className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
        >
          <Plus className="h-4 w-4" aria-hidden={true} />
          New list
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300"
        >
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
            <X className="h-4 w-4" aria-hidden={true} />
          </button>
        </div>
      )}

      {showForm && (
        <form
          onSubmit={createList}
          className="rounded-xl border border-gray-700 bg-gray-800/60 p-4 space-y-3 max-w-lg"
        >
          <label className="block text-xs text-gray-400">
            List name *
            <input
              required
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={fieldClass}
              placeholder="e.g. Past attendees 2025"
              autoFocus
            />
          </label>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={isPending || !name.trim()}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              Create list
            </button>
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setName('');
              }}
              className="rounded-lg bg-gray-700 px-4 py-2 text-sm font-medium text-gray-200 hover:bg-gray-600"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {lists.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-700 bg-gray-900/40 px-6 py-12 text-center">
          <p className="text-gray-300 font-medium">No invitation lists yet</p>
          <p className="text-sm text-gray-500 mt-1">
            Create a list, import a CSV of emails, and send tracked claim links.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-gray-700">
          <table className="min-w-full text-sm text-left">
            <thead className="bg-gray-800/80 text-gray-400 text-xs uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3 font-medium">List</th>
                <th className="px-4 py-3 font-medium">Total</th>
                <th className="px-4 py-3 font-medium">Invited</th>
                <th className="px-4 py-3 font-medium">Opened</th>
                <th className="px-4 py-3 font-medium">Registered</th>
                <th className="px-4 py-3 font-medium">Suppressed</th>
                <th className="px-4 py-3 font-medium sr-only">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800">
              {lists.map((list) => (
                <tr key={list.id} className="bg-gray-900/40 hover:bg-gray-800/40">
                  <td className="px-4 py-3">
                    <Link
                      href={`/organizer/events/${slug}/invites/${list.id}`}
                      className="font-medium text-blue-400 hover:text-blue-300"
                    >
                      {list.name}
                    </Link>
                    {list.source && (
                      <span className="ml-2 text-xs text-gray-500">
                        {list.source}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-gray-200 tabular-nums">
                    {list.funnel.total}
                  </td>
                  <td className="px-4 py-3 text-gray-200 tabular-nums">
                    {list.funnel.invited}
                  </td>
                  <td className="px-4 py-3 text-gray-200 tabular-nums">
                    {list.funnel.opened}
                  </td>
                  <td className="px-4 py-3 text-gray-200 tabular-nums">
                    {list.funnel.registered}
                  </td>
                  <td className="px-4 py-3 text-gray-400 tabular-nums">
                    {list.funnel.suppressed}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => removeList(list)}
                      disabled={isPending}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-red-300 hover:bg-red-500/10 disabled:opacity-50"
                      aria-label={`Delete ${list.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden={true} />
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
