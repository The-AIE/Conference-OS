'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from 'react';
import { UserPlus, UserMinus } from 'lucide-react';
import { toast } from 'sonner';
import {
  addCfpReviewer,
  removeCfpReviewer,
} from './reviewer-actions';

export interface CfpReviewerRow {
  id: string;
  email: string;
  name: string | null;
  status: string;
  clerkUserId: string | null;
  createdAt: string;
}

interface ReviewersSectionProps {
  slug: string;
  eventId: string;
  reviewers: CfpReviewerRow[];
  /** When true, hide mutation controls (demo read-only). */
  readOnly?: boolean;
}

function statusBadge(status: string): string {
  switch (status) {
    case 'ACTIVE':
      return 'bg-green-900/40 text-green-200 border-green-700';
    case 'INVITED':
      return 'bg-blue-900/40 text-blue-200 border-blue-700';
    case 'REMOVED':
      return 'bg-gray-700 text-gray-400 border-gray-600';
    default:
      return 'bg-gray-700 text-gray-300 border-gray-600';
  }
}

function statusLabel(status: string): string {
  switch (status) {
    case 'ACTIVE':
      return 'Active';
    case 'INVITED':
      return 'Invited';
    case 'REMOVED':
      return 'Removed';
    default:
      return status;
  }
}

export function ReviewersSection({
  slug,
  eventId,
  reviewers: initialReviewers,
  readOnly = false,
}: ReviewersSectionProps) {
  const [reviewers, setReviewers] = useState(initialReviewers);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const activeList = reviewers.filter((r) => r.status !== 'REMOVED');
  const removedList = reviewers.filter((r) => r.status === 'REMOVED');

  const handleAdd = () => {
    setError(null);
    startTransition(async () => {
      const result = await addCfpReviewer(
        slug,
        eventId,
        email,
        name.trim() || null
      );
      if (!result.success) {
        setError(result.error || 'Failed to add reviewer');
        toast.error(result.error || 'Failed to add reviewer');
        return;
      }
      if (result.emailSent) {
        toast.success(`Invited ${email.trim().toLowerCase()} — email sent`);
      } else if (result.emailSkipped) {
        toast.success(
          `Saved ${email.trim().toLowerCase()} — invite email not sent (Resend not configured or delivery failed)`
        );
      } else {
        toast.success(`Invited ${email.trim().toLowerCase()}`);
      }
      setEmail('');
      setName('');
      // Optimistic row; page revalidation will reconcile.
      setReviewers((prev) => {
        const normalized = email.trim().toLowerCase();
        const existing = prev.find((r) => r.email === normalized);
        if (existing) {
          return prev.map((r) =>
            r.email === normalized
              ? {
                  ...r,
                  status: 'INVITED',
                  name: name.trim() || r.name,
                }
              : r
          );
        }
        return [
          {
            id: result.id ?? `local-${normalized}`,
            email: normalized,
            name: name.trim() || null,
            status: 'INVITED',
            clerkUserId: null,
            createdAt: new Date().toISOString(),
          },
          ...prev,
        ];
      });
    });
  };

  const handleRemove = (reviewer: CfpReviewerRow) => {
    setError(null);
    startTransition(async () => {
      const result = await removeCfpReviewer(slug, eventId, reviewer.id);
      if (!result.success) {
        setError(result.error || 'Failed to remove reviewer');
        toast.error(result.error || 'Failed to remove reviewer');
        return;
      }
      toast.success(`Removed ${reviewer.email}`);
      setReviewers((prev) =>
        prev.map((r) =>
          r.id === reviewer.id ? { ...r, status: 'REMOVED' } : r
        )
      );
    });
  };

  return (
    <section
      className="rounded-lg border border-gray-700 bg-gray-800 p-6 space-y-4"
      data-testid="cfp-reviewers-section"
      aria-labelledby="cfp-reviewers-heading"
    >
      <div>
        <h2
          id="cfp-reviewers-heading"
          className="text-xl font-semibold text-white"
        >
          Reviewers
        </h2>
        <p className="mt-1 text-sm text-gray-400">
          Invite committee members by email. When Resend is configured they get
          a magic-link invite (no account required to start scoring). They can
          score submissions; only organizers can accept or decline proposals.
        </p>
      </div>

      {!readOnly && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            handleAdd();
          }}
        >
          <label className="flex flex-col gap-1 text-sm text-gray-300">
            Email
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={isPending}
              placeholder="reviewer@example.com"
              className="rounded-lg border border-gray-600 bg-gray-900 px-3 py-2 text-white placeholder-gray-500 min-w-[220px]"
              autoComplete="email"
              data-testid="cfp-reviewer-email"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-gray-300">
            Name (optional)
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={isPending}
              placeholder="Optional"
              className="rounded-lg border border-gray-600 bg-gray-900 px-3 py-2 text-white placeholder-gray-500 min-w-[160px]"
              data-testid="cfp-reviewer-name"
            />
          </label>
          <button
            type="submit"
            disabled={isPending || !email.trim()}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed"
            data-testid="cfp-reviewer-add"
          >
            <UserPlus className="h-4 w-4" aria-hidden />
            {isPending ? 'Saving…' : 'Add reviewer'}
          </button>
        </form>
      )}

      {error && (
        <p className="text-sm text-red-300" role="alert">
          {error}
        </p>
      )}

      {activeList.length === 0 ? (
        <p className="text-sm text-gray-400">No reviewers invited yet.</p>
      ) : (
        <ul className="divide-y divide-gray-700 rounded-lg border border-gray-700">
          {activeList.map((reviewer) => (
            <li
              key={reviewer.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              data-testid={`cfp-reviewer-row-${reviewer.id}`}
            >
              <div>
                <p className="text-sm font-medium text-white">
                  {reviewer.name || reviewer.email}
                </p>
                {reviewer.name ? (
                  <p className="text-xs text-gray-400">{reviewer.email}</p>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusBadge(
                    reviewer.status
                  )}`}
                >
                  {statusLabel(reviewer.status)}
                </span>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => handleRemove(reviewer)}
                    disabled={isPending}
                    className="inline-flex items-center gap-1 rounded-md border border-gray-600 px-2 py-1 text-xs text-gray-300 hover:bg-gray-700 disabled:opacity-50"
                    data-testid={`cfp-reviewer-remove-${reviewer.id}`}
                  >
                    <UserMinus className="h-3 w-3" aria-hidden />
                    Remove
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {removedList.length > 0 && (
        <details className="text-sm text-gray-400">
          <summary className="cursor-pointer hover:text-gray-300">
            {removedList.length} removed reviewer
            {removedList.length === 1 ? '' : 's'}
          </summary>
          <ul className="mt-2 space-y-1 pl-2">
            {removedList.map((r) => (
              <li key={r.id} className="text-gray-500">
                {r.email}{' '}
                <span className="text-xs">({statusLabel(r.status)})</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
