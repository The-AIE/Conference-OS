'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  DndContext,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { ArrowLeft, GripVertical, LayoutGrid, List, Plus, User, X } from 'lucide-react';
import {
  PROJECT_TASK_PRIORITY_LABELS,
  PROJECT_TASK_STATUSES,
  PROJECT_TASK_STATUS_LABELS,
  filterMyProjectTasks,
  formatMilestoneOffset,
  groupProjectTasksByStatus,
  type ProjectTaskPriorityValue,
  type ProjectTaskStatusValue,
} from '@/lib/project-task-core';
import { moveTaskAction } from '../actions';
import TaskDrawer from './task-drawer';

export interface TaskRow {
  id: string;
  title: string;
  description: string | null;
  status: ProjectTaskStatusValue;
  priority: ProjectTaskPriorityValue;
  assigneeClerkId: string | null;
  milestoneId: string | null;
  startAt: string | null;
  dueAt: string | null;
  completedAt: string | null;
  blockedReason: string | null;
  sortOrder: number;
  tags: string[];
  createdAt: string;
}

export interface MilestoneRow {
  id: string;
  name: string;
  dueAt: string | null;
  status: 'OPEN' | 'DONE';
}

export interface TeamMemberOption {
  clerkUserId: string;
  email: string;
  role: string;
}

const PRIORITY_DOT: Record<ProjectTaskPriorityValue, string> = {
  LOW: 'bg-gray-500',
  MEDIUM: 'bg-amber-500',
  HIGH: 'bg-red-500',
};

function TaskCard({
  task,
  memberByClerkId,
  readOnly,
  onOpen,
}: {
  task: TaskRow;
  memberByClerkId: Map<string, TeamMemberOption>;
  readOnly: boolean;
  onOpen: () => void;
}) {
  const { listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: task.id,
    disabled: readOnly,
  });
  const assignee = task.assigneeClerkId ? memberByClerkId.get(task.assigneeClerkId) : null;

  return (
    <div
      ref={setNodeRef}
      style={
        transform
          ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }
          : undefined
      }
      className={`group rounded-lg border border-gray-700 bg-gray-800/80 p-3 text-left ${
        isDragging ? 'z-10 opacity-70 shadow-lg' : ''
      }`}
    >
      <div className="flex items-start gap-2">
        {/* Read-only viewers (demo mode) get no drag affordance at all —
            requireAdmin() would reject the resulting moveTaskAction anyway,
            but showing a grip handle that always 403s is bad UX (cross-
            vendor review finding). */}
        {!readOnly && (
          // Mouse/touch drag only (PointerSensor) — no KeyboardSensor is
          // configured (this board isn't built on @dnd-kit/sortable, so
          // there's no ready-made keyboard coordinate strategy for a
          // column-based drop target). Spreading dnd-kit's full `attributes`
          // here would make this a real, focusable `role="button"` whose own
          // injected `aria-describedby` instructions tell a screen-reader
          // user to press Space to pick it up — which does nothing without a
          // KeyboardSensor (a fourth cross-vendor review round called this
          // out as actively misleading). Only spreading `listeners` keeps
          // the pointer/touch drag working while making this element
          // inert to keyboard/AT — List view's Up/Down buttons are the
          // real, fully-functional keyboard-accessible move path instead.
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className="mt-0.5 cursor-grab touch-none text-gray-500 hover:text-gray-300"
            {...listeners}
          >
            <GripVertical className="h-3.5 w-3.5" aria-hidden={true} />
          </button>
        )}
        <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left">
          <p className="truncate text-sm font-medium text-white">{task.title}</p>
          <div className="mt-1.5 flex items-center gap-2 text-xs text-gray-400">
            <span
              className={`h-1.5 w-1.5 rounded-full ${PRIORITY_DOT[task.priority]}`}
              aria-hidden={true}
            />
            {PROJECT_TASK_PRIORITY_LABELS[task.priority]}
            {task.dueAt && (
              <span>· due {new Date(task.dueAt).toLocaleDateString()}</span>
            )}
            {assignee && (
              <span className="flex items-center gap-1 truncate">
                <User className="h-3 w-3" aria-hidden={true} />
                {assignee.email}
              </span>
            )}
          </div>
          {task.status === 'BLOCKED' && task.blockedReason && (
            <p className="mt-1 truncate text-xs text-red-400">Blocked: {task.blockedReason}</p>
          )}
        </button>
      </div>
    </div>
  );
}

function BoardColumn({
  status,
  tasks,
  memberByClerkId,
  readOnly,
  onOpenTask,
}: {
  status: ProjectTaskStatusValue;
  tasks: TaskRow[];
  memberByClerkId: Map<string, TeamMemberOption>;
  readOnly: boolean;
  onOpenTask: (id: string) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: status, disabled: readOnly });
  return (
    <div
      ref={setNodeRef}
      className={`flex min-h-[200px] w-72 flex-shrink-0 flex-col gap-2 rounded-xl border p-3 ${
        isOver ? 'border-blue-500 bg-blue-500/5' : 'border-gray-800 bg-gray-900/40'
      }`}
    >
      <div className="flex items-center justify-between px-1">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-400">
          {PROJECT_TASK_STATUS_LABELS[status]}
        </h3>
        <span className="text-xs text-gray-500">{tasks.length}</span>
      </div>
      <div className="flex flex-col gap-2">
        {tasks.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            memberByClerkId={memberByClerkId}
            readOnly={readOnly}
            onOpen={() => onOpenTask(task.id)}
          />
        ))}
        {tasks.length === 0 && (
          <p className="rounded-md border border-dashed border-gray-800 p-3 text-center text-xs text-gray-600">
            {readOnly ? 'No tasks' : 'Drop tasks here'}
          </p>
        )}
      </div>
    </div>
  );
}

export default function ProjectBoardManager({
  eventId,
  slug,
  eventStartAt,
  readOnly,
  viewerClerkUserId,
  initialTaskId,
  project,
  tasks: initialTasks,
  milestones,
  members,
}: {
  eventId: string;
  slug: string;
  eventStartAt: string;
  readOnly: boolean;
  viewerClerkUserId: string | null;
  /**
   * Deep-link target from the activity feed's `?taskId=` (see
   * `buildActivityHref`'s `'project'` case in `src/lib/activity-feed.ts`) —
   * opens that task's drawer on load instead of requiring the visitor to
   * find it themselves. `null` when the page loaded without one.
   */
  initialTaskId: string | null;
  project: { id: string; name: string; description: string | null; status: 'ACTIVE' | 'ARCHIVED' };
  tasks: TaskRow[];
  milestones: MilestoneRow[];
  members: TeamMemberOption[];
}) {
  const router = useRouter();
  const [tasks, setTasks] = useState(initialTasks);
  // Re-sync after every server refresh (revalidatePath following a save) —
  // useState only seeds from initialTasks on mount, and this component stays
  // mounted across the router.refresh() calls below.
  useEffect(() => {
    setTasks(initialTasks);
  }, [initialTasks]);
  const [view, setView] = useState<'board' | 'list'>('board');
  const [myTasksOnly, setMyTasksOnly] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(initialTaskId);
  const [creatingForStatus, setCreatingForStatus] = useState<ProjectTaskStatusValue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const memberByClerkId = useMemo(
    () => new Map(members.map((m) => [m.clerkUserId, m])),
    [members]
  );

  const visibleTasks = myTasksOnly ? filterMyProjectTasks(tasks, viewerClerkUserId) : tasks;
  const grouped = groupProjectTasksByStatus(visibleTasks);
  // ALWAYS grouped from the full, unfiltered task list — moveTaskAction's
  // server-side ground-truth check rejects any submitted column order that
  // doesn't match every task actually in that column, so an order built
  // from `grouped` (which is filtered when "My tasks" is on) would 400 on
  // every move while filtered. `grouped` above is display-only; this is
  // what every move actually persists against (cross-vendor review caught
  // the original version using the filtered list for both).
  const fullGrouped = groupProjectTasksByStatus(tasks);
  const selectedTask = tasks.find((t) => t.id === selectedTaskId) ?? null;

  function persistMove(taskId: string, destStatus: ProjectTaskStatusValue, orderedIds: string[]) {
    const previous = tasks;
    setTasks((prev) =>
      prev.map((t) => (t.id === taskId ? { ...t, status: destStatus } : t))
    );
    startTransition(async () => {
      const result = await moveTaskAction(slug, eventId, project.id, taskId, destStatus, orderedIds);
      if (!result.success) {
        setTasks(previous);
        setError(result.error || 'Failed to move task');
      } else {
        router.refresh();
      }
    });
  }

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over) return;
    const taskId = String(active.id);
    const destStatus = String(over.id) as ProjectTaskStatusValue;
    const task = tasks.find((t) => t.id === taskId);
    if (!task || task.status === destStatus) return;
    const destColumnIds = fullGrouped[destStatus].map((t) => t.id);
    persistMove(taskId, destStatus, [...destColumnIds, taskId]);
  }

  function moveWithinColumn(taskId: string, direction: 'up' | 'down') {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    const column = fullGrouped[task.status].map((t) => t.id);
    const idx = column.indexOf(taskId);
    const swapWith = direction === 'up' ? idx - 1 : idx + 1;
    if (swapWith < 0 || swapWith >= column.length) return;
    const reordered = [...column];
    [reordered[idx], reordered[swapWith]] = [reordered[swapWith], reordered[idx]];
    persistMove(taskId, task.status, reordered);
  }

  return (
    <div className="p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link
            href={`/organizer/events/${slug}/projects`}
            className="mb-1 flex items-center gap-1 text-xs text-gray-500 hover:text-gray-300"
          >
            <ArrowLeft className="h-3 w-3" aria-hidden={true} /> All projects
          </Link>
          <h1 className="text-2xl font-bold text-white">{project.name}</h1>
          {project.description && <p className="mt-1 text-sm text-gray-400">{project.description}</p>}
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-xs text-gray-400">
            <input
              type="checkbox"
              checked={myTasksOnly}
              onChange={(e) => setMyTasksOnly(e.target.checked)}
              className="rounded border-gray-600 bg-gray-900"
            />
            My tasks
          </label>
          <div className="flex rounded-lg border border-gray-700 p-0.5">
            <button
              type="button"
              onClick={() => setView('board')}
              aria-pressed={view === 'board'}
              className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs ${
                view === 'board' ? 'bg-gray-700 text-white' : 'text-gray-400'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" aria-hidden={true} /> Board
            </button>
            <button
              type="button"
              onClick={() => setView('list')}
              aria-pressed={view === 'list'}
              className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs ${
                view === 'list' ? 'bg-gray-700 text-white' : 'text-gray-400'
              }`}
            >
              <List className="h-3.5 w-3.5" aria-hidden={true} /> List
            </button>
          </div>
          {!readOnly && (
            <button
              type="button"
              onClick={() => setCreatingForStatus('TODO')}
              className="flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-500"
            >
              <Plus className="h-4 w-4" aria-hidden={true} /> New task
            </button>
          )}
        </div>
      </div>

      {milestones.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {milestones.map((m) => (
            <span
              key={m.id}
              className={`rounded-full border px-2.5 py-1 text-xs ${
                m.status === 'DONE'
                  ? 'border-emerald-700 text-emerald-400'
                  : 'border-gray-700 text-gray-400'
              }`}
            >
              {m.name}
              {formatMilestoneOffset(m.dueAt, eventStartAt) && (
                <span className="ml-1 text-gray-500">
                  ({formatMilestoneOffset(m.dueAt, eventStartAt)})
                </span>
              )}
            </span>
          ))}
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
            <X className="h-4 w-4" aria-hidden={true} />
          </button>
        </div>
      )}

      {view === 'board' ? (
        <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
          <div className="flex gap-3 overflow-x-auto pb-2">
            {PROJECT_TASK_STATUSES.map((status) => (
              <BoardColumn
                key={status}
                status={status}
                tasks={grouped[status]}
                memberByClerkId={memberByClerkId}
                readOnly={readOnly}
                onOpenTask={setSelectedTaskId}
              />
            ))}
          </div>
        </DndContext>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-gray-800">
          <table className="w-full text-sm">
            <thead className="bg-gray-900/60 text-left text-xs uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-4 py-2">Task</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2">Priority</th>
                <th className="px-4 py-2">Assignee</th>
                <th className="px-4 py-2">Due</th>
                {!readOnly && <th className="px-4 py-2 text-right">Reorder</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800">
              {visibleTasks.map((task) => {
                const assignee = task.assigneeClerkId
                  ? memberByClerkId.get(task.assigneeClerkId)
                  : null;
                return (
                  <tr key={task.id} className="hover:bg-gray-900/40">
                    <td className="px-4 py-2">
                      <button
                        type="button"
                        onClick={() => setSelectedTaskId(task.id)}
                        className="text-left font-medium text-white hover:underline"
                      >
                        {task.title}
                      </button>
                    </td>
                    <td className="px-4 py-2 text-gray-300">
                      {PROJECT_TASK_STATUS_LABELS[task.status]}
                    </td>
                    <td className="px-4 py-2 text-gray-300">
                      {PROJECT_TASK_PRIORITY_LABELS[task.priority]}
                    </td>
                    <td className="px-4 py-2 text-gray-400">{assignee?.email ?? '—'}</td>
                    <td className="px-4 py-2 text-gray-400">
                      {task.dueAt ? new Date(task.dueAt).toLocaleDateString() : '—'}
                    </td>
                    {!readOnly && (
                    <td className="px-4 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => moveWithinColumn(task.id, 'up')}
                        aria-label={`Move "${task.title}" up`}
                        className="px-1 text-gray-500 hover:text-gray-200"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        onClick={() => moveWithinColumn(task.id, 'down')}
                        aria-label={`Move "${task.title}" down`}
                        className="px-1 text-gray-500 hover:text-gray-200"
                      >
                        ↓
                      </button>
                    </td>
                    )}
                  </tr>
                );
              })}
              {visibleTasks.length === 0 && (
                <tr>
                  <td colSpan={readOnly ? 5 : 6} className="px-4 py-6 text-center text-gray-500">
                    No tasks.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {(selectedTask || creatingForStatus) && (
        <TaskDrawer
          slug={slug}
          eventId={eventId}
          projectId={project.id}
          task={selectedTask}
          defaultStatus={creatingForStatus ?? 'TODO'}
          readOnly={readOnly}
          members={members}
          milestones={milestones}
          onClose={() => {
            setSelectedTaskId(null);
            setCreatingForStatus(null);
          }}
          onSaved={() => {
            setSelectedTaskId(null);
            setCreatingForStatus(null);
            router.refresh();
          }}
          onDeleted={(taskId) => {
            setTasks((prev) => prev.filter((t) => t.id !== taskId));
            setSelectedTaskId(null);
            router.refresh();
          }}
        />
      )}
    </div>
  );
}
