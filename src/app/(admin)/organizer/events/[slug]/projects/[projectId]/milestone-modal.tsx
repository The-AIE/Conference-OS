'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { Trash2, X } from 'lucide-react';
import {
  PROJECT_MILESTONE_STATUSES,
  type ProjectMilestoneStatusValue,
} from '@/lib/project-task-core';
import {
  createMilestoneAction,
  deleteMilestoneAction,
  updateMilestoneAction,
} from '../milestone-actions';
import type { MilestoneRow } from './project-board-manager';

function toDateInputValue(iso: string | null): string {
  if (!iso) return '';
  return iso.slice(0, 10);
}

const STATUS_LABELS: Record<ProjectMilestoneStatusValue, string> = {
  OPEN: 'Open',
  DONE: 'Done',
};

export default function MilestoneModal({
  slug,
  eventId,
  projectId,
  milestone,
  eventStartAt,
  onClose,
  onSaved,
  onDeleted,
}: {
  slug: string;
  eventId: string;
  projectId: string;
  milestone: MilestoneRow | null;
  eventStartAt: string;
  onClose: () => void;
  onSaved: () => void;
  onDeleted: (id: string) => void;
}) {
  const [name, setName] = useState(milestone?.name ?? '');
  const [dueAt, setDueAt] = useState(toDateInputValue(milestone?.dueAt ?? null));
  const [status, setStatus] = useState<ProjectMilestoneStatusValue>(
    milestone?.status ?? 'OPEN'
  );
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const isEditing = Boolean(milestone);
  const titleId = useId();
  const nameInputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    nameInputRef.current?.focus();

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'Tab') {
        const panel = panelRef.current;
        if (!panel) return;
        const focusable = Array.from(
          panel.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previouslyFocused?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Milestone name is required');
      return;
    }
    setError(null);
    const input = { name, dueAt, status };
    startTransition(async () => {
      const result = milestone
        ? await updateMilestoneAction(slug, eventId, projectId, milestone.id, input)
        : await createMilestoneAction(slug, eventId, projectId, input);
      if (!result.success) {
        setError(result.error || 'Failed to save milestone');
        return;
      }
      onSaved();
    });
  };

  const remove = () => {
    if (!milestone) return;
    if (
      !window.confirm(
        `Delete milestone "${milestone.name}"? Linked tasks will become unassigned from it.`
      )
    ) {
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await deleteMilestoneAction(slug, eventId, projectId, milestone.id);
      if (!result.success) {
        setError(result.error || 'Failed to delete milestone');
        return;
      }
      onDeleted(milestone.id);
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Close milestone dialog"
        onClick={onClose}
        className="absolute inset-0 bg-black/60"
      />
      <form
        ref={panelRef}
        onSubmit={submit}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative z-10 w-full max-w-md rounded-xl border border-gray-700 bg-gray-900 p-5 shadow-xl focus:outline-none"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 id={titleId} className="text-sm font-semibold text-white">
            {isEditing ? 'Edit milestone' : 'New milestone'}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4 text-gray-400" aria-hidden={true} />
          </button>
        </div>

        {error && (
          <div className="mb-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-300">
            {error}
          </div>
        )}

        <div className="space-y-3">
          <div>
            <label className="text-xs font-medium text-gray-400" htmlFor="milestone-name">
              Name
            </label>
            <input
              id="milestone-name"
              ref={nameInputRef}
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={160}
              placeholder="CFP closed"
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-gray-400" htmlFor="milestone-due">
                Due date
              </label>
              <input
                id="milestone-due"
                type="date"
                value={dueAt}
                onChange={(e) => setDueAt(e.target.value)}
                className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-2 py-2 text-sm text-gray-100"
              />
              {dueAt && eventStartAt && (
                <p className="mt-1 text-[11px] text-gray-500">
                  Relative to event start — set on the server as T-offset in the strip.
                </p>
              )}
            </div>
            <div>
              <label className="text-xs font-medium text-gray-400" htmlFor="milestone-status">
                Status
              </label>
              <select
                id="milestone-status"
                value={status}
                onChange={(e) => setStatus(e.target.value as ProjectMilestoneStatusValue)}
                className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-2 py-2 text-sm text-gray-100"
              >
                {PROJECT_MILESTONE_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABELS[s]}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <div className="mt-5 flex items-center justify-between border-t border-gray-800 pt-4">
          {isEditing ? (
            <button
              type="button"
              onClick={remove}
              disabled={isPending}
              className="flex items-center gap-1 rounded-lg px-3 py-2 text-sm text-red-400 hover:bg-red-500/10 disabled:opacity-50"
            >
              <Trash2 className="h-4 w-4" aria-hidden={true} /> Delete
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-4 py-2 text-sm text-gray-300 hover:bg-gray-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isPending}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              Save
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
