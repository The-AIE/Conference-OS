'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, Plus, Trash2, Users } from 'lucide-react';
import { ErrorBanner } from '@/components/ui/error-banner';
import { addTeamMemberAction, removeTeamMemberAction } from '../actions';

export interface TeamMemberRow {
  /** The EventMember row id; Remove acts on exactly this row. */
  id: string;
  email: string;
  role: 'OWNER' | 'ADMIN' | 'REVIEWER';
  userId: string | null;
}

export default function TeamManager({
  eventId,
  slug,
  readOnly,
  members,
  roles,
}: {
  eventId: string;
  slug: string;
  readOnly: boolean;
  members: TeamMemberRow[];
  /**
   * Passed down from the server page rather than imported here — `@/lib/authz`
   * pulls in `@/lib/auth` (Clerk server SDK, Prisma via `@/lib/db`), so
   * importing it directly from this Client Component would leak all of that
   * into the browser bundle (matches the #966 "Client Component imported
   * server-only modules" lesson).
   */
  roles: readonly string[];
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<string>(roles.includes('ADMIN') ? 'ADMIN' : roles[0]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await addTeamMemberAction(slug, eventId, email, role);
      if (!result.success) {
        setError(result.error || 'Failed to add team member');
        return;
      }
      setEmail('');
      router.refresh();
    });
  };

  const remove = (member: TeamMemberRow) => {
    if (!window.confirm(`Remove ${member.email} from the team?`)) return;
    setError(null);
    startTransition(async () => {
      const result = await removeTeamMemberAction(slug, eventId, member.email, member.id);
      if (!result.success) {
        setError(result.error || 'Failed to remove team member');
        return;
      }
      router.refresh();
    });
  };

  return (
    <div className="p-6 space-y-6">
      <div>
        <Link
          href={`/organizer/events/${slug}/projects`}
          className="mb-1 flex items-center gap-1 text-xs text-gray-500 hover:text-gray-300"
        >
          <ArrowLeft className="h-3 w-3" aria-hidden={true} /> Projects
        </Link>
        <h1 className="flex items-center gap-2 text-2xl font-bold text-white">
          <Users className="h-6 w-6 text-blue-400" aria-hidden={true} />
          Team
        </h1>
        <p className="mt-1 text-sm text-gray-400">
          Members who can be assigned Production Hub tasks. Assign OWNER/ADMIN
          to organizing-team members; REVIEWER is for CFP reviewers only.
          Access resolves once the member signs in with this email.
        </p>
        {!readOnly && (
          <p className="mt-1 text-sm">
            <Link
              href="/organizer/admin/users"
              className="inline-flex min-h-11 items-center rounded-sm text-blue-400 hover:text-blue-300 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              Manage all organizers in Users &amp; roles
            </Link>
          </p>
        )}
      </div>

      <ErrorBanner error={error} onDismiss={() => setError(null)} />

      {!readOnly && (
        <form
          onSubmit={submit}
          className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-700 bg-gray-800/60 p-4"
        >
          <div className="flex-1 min-w-[220px]">
            <label className="text-xs font-medium text-gray-400" htmlFor="member-email">
              Email
            </label>
            <input
              id="member-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none"
              placeholder="name@example.com"
            />
          </div>
          <div>
            <label className="text-xs font-medium text-gray-400" htmlFor="member-role">
              Role
            </label>
            <select
              id="member-role"
              value={role}
              onChange={(e) => setRole(e.target.value)}
              className="mt-1 rounded-md border border-gray-600 bg-gray-900 px-2 py-2 text-sm text-gray-100"
            >
              {roles.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            disabled={isPending}
            className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" aria-hidden={true} /> Add
          </button>
        </form>
      )}

      <div className="overflow-x-auto rounded-xl border border-gray-800">
        <table className="w-full text-sm">
          <thead className="bg-gray-900/60 text-left text-xs uppercase tracking-wide text-gray-500">
            <tr>
              <th className="px-4 py-2">Email</th>
              <th className="px-4 py-2">Role</th>
              <th className="px-4 py-2">Status</th>
              {!readOnly && <th className="px-4 py-2 text-right">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-800">
            {members.map((member) => (
              <tr key={member.id} className="hover:bg-gray-900/40">
                <td className="px-4 py-2 text-gray-200">{member.email}</td>
                <td className="px-4 py-2 text-gray-300">{member.role}</td>
                <td className="px-4 py-2 text-gray-400">
                  {member.userId ? 'Signed in' : 'Invited (not yet signed in)'}
                </td>
                {!readOnly && (
                  <td className="px-4 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => remove(member)}
                      aria-label={`Remove ${member.email}`}
                      className="rounded-md p-1 text-gray-500 hover:bg-red-500/10 hover:text-red-400"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden={true} />
                    </button>
                  </td>
                )}
              </tr>
            ))}
            {members.length === 0 && (
              <tr>
                <td colSpan={readOnly ? 3 : 4} className="px-4 py-6 text-center text-gray-500">
                  No team members yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
