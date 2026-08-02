'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { Trash2, X } from 'lucide-react';
import {
  PROJECT_TASK_PRIORITIES,
  PROJECT_TASK_PRIORITY_LABELS,
  PROJECT_TASK_STATUSES,
  PROJECT_TASK_STATUS_LABELS,
  type ProjectTaskPriorityValue,
  type ProjectTaskStatusValue,
} from '@/lib/project-task-core';
import { createTaskAction, deleteTaskAction, updateTaskAction } from '../actions';
import type { MilestoneRow, TaskRow, TeamMemberOption } from './project-board-manager';

function toDateInputValue(iso: string | null): string {
  if (!iso) return '';
  return iso.slice(0, 10);
}

export default function TaskDrawer({
  slug,
  eventId,
  projectId,
  task,
  defaultStatus,
  readOnly,
  members,
  milestones,
  onClose,
  onSaved,
  onDeleted,
}: {
  slug: string;
  eventId: string;
  projectId: string;
  task: TaskRow | null;
  defaultStatus: ProjectTaskStatusValue;
  readOnly: boolean;
  members: TeamMemberOption[];
  milestones: MilestoneRow[];
  onClose: () => void;
  onSaved: () => void;
  onDeleted: (taskId: string) => void;
}) {
  const [title, setTitle] = useState(task?.title ?? '');
  const [description, setDescription] = useState(task?.description ?? '');
  const [status, setStatus] = useState<ProjectTaskStatusValue>(task?.status ?? defaultStatus);
  const [priority, setPriority] = useState<ProjectTaskPriorityValue>(task?.priority ?? 'MEDIUM');
  const [assigneeClerkId, setAssigneeClerkId] = useState(task?.assigneeClerkId ?? '');
  const [milestoneId, setMilestoneId] = useState(task?.milestoneId ?? '');
  const [startAt, setStartAt] = useState(toDateInputValue(task?.startAt ?? null));
  const [dueAt, setDueAt] = useState(toDateInputValue(task?.dueAt ?? null));
  const [blockedReason, setBlockedReason] = useState(task?.blockedReason ?? '');
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const isEditing = Boolean(task);
  const titleId = useId();
  const titleInputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLFormElement>(null);

  // Basic modal semantics for this custom overlay (a fourth cross-vendor
  // review round found none): move focus into the panel on open, restore it
  // to whatever had focus before (e.g. the board card that opened this) on
  // close, and close on Escape. Deliberately NOT a full Tab-focus trap — a
  // native <dialog>/focus-trap library would be the complete fix, but this
  // covers the two most user-visible gaps (focus starts on the obscured
  // board; Escape does nothing) without a bigger rewrite of the overlay.
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    // A fifth cross-vendor review round caught that the title input is
    // `disabled` in read-only (demo) mode, and browsers silently ignore
    // `.focus()` on a disabled control — so the dialog opened with focus
    // still on the obscured board. Fall back to the panel itself
    // (`tabIndex={-1}` below makes it a valid, if unremarkable, focus
    // target) whenever the preferred field can't actually take focus.
    if (readOnly) {
      panelRef.current?.focus();
    } else {
      titleInputRef.current?.focus();
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    }
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previouslyFocused?.focus?.();
    };
    // onClose/readOnly intentionally omitted — both are stable for the
    // lifetime of one drawer instance (a new TaskDrawer element is mounted
    // per open, never re-purposed with a different task or mode); re-running
    // this on every render would keep stealing focus back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('Task title is required');
      return;
    }
    setError(null);
    const input = {
      title,
      description,
      status,
      priority,
      assigneeClerkId,
      milestoneId,
      startAt,
      dueAt,
      blockedReason,
    };
    startTransition(async () => {
      const result = task
        ? await updateTaskAction(slug, eventId, task.id, input)
        : await createTaskAction(slug, eventId, projectId, input);
      if (!result.success) {
        setError(result.error || 'Failed to save task');
        return;
      }
      onSaved();
    });
  };

  const remove = () => {
    if (!task) return;
    if (!window.confirm(`Delete task "${task.title}"? This cannot be undone.`)) return;
    setError(null);
    startTransition(async () => {
      const result = await deleteTaskAction(slug, eventId, task.id);
      if (!result.success) {
        setError(result.error || 'Failed to delete task');
        return;
      }
      onDeleted(task.id);
    });
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <button
        type="button"
        aria-label="Close task panel"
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
        className="relative z-10 flex h-full w-full max-w-md flex-col gap-4 overflow-y-auto border-l border-gray-700 bg-gray-900 p-5 focus:outline-none"
      >
        <div className="flex items-center justify-between">
          <h2 id={titleId} className="text-sm font-semibold text-white">
            {isEditing ? 'Edit task' : 'New task'}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4 text-gray-400" aria-hidden={true} />
          </button>
        </div>

        {error && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-300">
            {error}
          </div>
        )}

        <div>
          <label className="text-xs font-medium text-gray-400" htmlFor="task-title">
            Title
          </label>
          <input
            id="task-title"
            ref={titleInputRef}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            disabled={readOnly}
            maxLength={200}
            className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none disabled:opacity-60"
          />
        </div>

        <div>
          <label className="text-xs font-medium text-gray-400" htmlFor="task-description">
            Description
          </label>
          <textarea
            id="task-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={readOnly}
            rows={3}
            maxLength={4000}
            className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none disabled:opacity-60"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-xs font-medium text-gray-400" htmlFor="task-status">
              Status
            </label>
            <select
              id="task-status"
              value={status}
              onChange={(e) => setStatus(e.target.value as ProjectTaskStatusValue)}
              disabled={readOnly}
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-2 py-2 text-sm text-gray-100 disabled:opacity-60"
            >
              {PROJECT_TASK_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {PROJECT_TASK_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-gray-400" htmlFor="task-priority">
              Priority
            </label>
            <select
              id="task-priority"
              value={priority}
              onChange={(e) => setPriority(e.target.value as ProjectTaskPriorityValue)}
              disabled={readOnly}
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-2 py-2 text-sm text-gray-100 disabled:opacity-60"
            >
              {PROJECT_TASK_PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {PROJECT_TASK_PRIORITY_LABELS[p]}
                </option>
              ))}
            </select>
          </div>
        </div>

        {status === 'BLOCKED' && (
          <div>
            <label className="text-xs font-medium text-gray-400" htmlFor="task-blocked-reason">
              Blocked reason
            </label>
            <input
              id="task-blocked-reason"
              value={blockedReason}
              onChange={(e) => setBlockedReason(e.target.value)}
              disabled={readOnly}
              maxLength={500}
              placeholder="Waiting on venue confirmation…"
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-gray-100 disabled:opacity-60"
            />
          </div>
        )}

        <div>
          <label className="text-xs font-medium text-gray-400" htmlFor="task-assignee">
            Assignee
          </label>
          <select
            id="task-assignee"
            value={assigneeClerkId}
            onChange={(e) => setAssigneeClerkId(e.target.value)}
            disabled={readOnly}
            className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-2 py-2 text-sm text-gray-100 disabled:opacity-60"
          >
            <option value="">Unassigned</option>
            {members.map((m) => (
              <option key={m.clerkUserId} value={m.clerkUserId}>
                {m.email} ({m.role})
              </option>
            ))}
          </select>
          {members.length === 0 && (
            <p className="mt-1 text-xs text-gray-500">
              No signed-in team members yet — add one on the Team page.
            </p>
          )}
        </div>

        {milestones.length > 0 && (
          <div>
            <label className="text-xs font-medium text-gray-400" htmlFor="task-milestone">
              Milestone
            </label>
            <select
              id="task-milestone"
              value={milestoneId}
              onChange={(e) => setMilestoneId(e.target.value)}
              disabled={readOnly}
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-2 py-2 text-sm text-gray-100 disabled:opacity-60"
            >
              <option value="">No milestone</option>
              {milestones.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-xs font-medium text-gray-400" htmlFor="task-start">
              Start
            </label>
            <input
              id="task-start"
              type="date"
              value={startAt}
              onChange={(e) => setStartAt(e.target.value)}
              disabled={readOnly}
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-2 py-2 text-sm text-gray-100 disabled:opacity-60"
            />
          </div>
          <div>
            <label className="text-xs font-medium text-gray-400" htmlFor="task-due">
              Due
            </label>
            <input
              id="task-due"
              type="date"
              value={dueAt}
              onChange={(e) => setDueAt(e.target.value)}
              disabled={readOnly}
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-2 py-2 text-sm text-gray-100 disabled:opacity-60"
            />
          </div>
        </div>

        <div className="mt-auto flex items-center justify-between border-t border-gray-800 pt-4">
          {isEditing && !readOnly ? (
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
            {!readOnly && (
              <button
                type="submit"
                disabled={isPending}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
              >
                Save
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
