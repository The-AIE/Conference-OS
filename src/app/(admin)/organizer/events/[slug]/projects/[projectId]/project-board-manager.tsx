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
import {
  ArrowLeft,
  BookMarked,
  CalendarRange,
  Flag,
  GripVertical,
  LayoutGrid,
  List,
  Plus,
  ScrollText,
  User,
  X,
} from 'lucide-react';
import { ErrorBanner } from '@/components/ui/error-banner';
import {
  filterTasksByMilestone,
  formatUtcCalendarDate,
} from '@/lib/project-milestone-core';
import { computeTaskDrawerKey } from '@/lib/project-collab-core';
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
import { filterOpenPlanTasks } from '@/lib/event-plan-core';
import type { EventPlanViewModel } from '@/lib/event-plan-core';
import { moveTaskAction } from '../actions';
import { saveProjectAsTemplateAction } from '../playbook-actions';
import EventPlanView from './event-plan-view';
import MilestoneModal from './milestone-modal';
import MilestoneSummaryStrip from './milestone-summary-strip';
import ProjectTimeline from './project-timeline';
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
  sectionId: string | null;
  sectionNumber: string | null;
  sectionTitle: string | null;
  supersededById: string | null;
  sourceNumber: number | null;
}

export interface MilestoneRow {
  id: string;
  name: string;
  dueAt: string | null;
  status: 'OPEN' | 'DONE';
  sortOrder?: number;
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
  milestone,
  memberByClerkId,
  readOnly,
  onOpen,
}: {
  task: TaskRow;
  milestone: MilestoneRow | null;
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
        {/* Read-only viewers get no drag affordance. requireAdmin() would reject
            the move too, but showing a handle that always fails is bad UX. */}
        {!readOnly && (
          // Mouse/touch drag only (PointerSensor). Do not spread dnd-kit's
          // keyboard attributes: there is no KeyboardSensor, so they would
          // advertise a Space-key interaction that does not work. List view's
          // Up/Down buttons remain the keyboard-accessible move path.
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
          {milestone && (
            <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-orange-700/50 bg-orange-500/10 px-1.5 py-0.5 text-[10px] text-orange-300">
              <Flag className="h-2.5 w-2.5" aria-hidden={true} />
              {milestone.name}
            </span>
          )}
          {task.sectionNumber && (
            <span className="mt-1 ml-1 inline-flex items-center rounded-full border border-blue-800/60 bg-blue-500/10 px-1.5 py-0.5 text-[10px] text-blue-300">
              §{task.sectionNumber}
            </span>
          )}
          {task.supersededById && (
            <span className="mt-1 ml-1 inline-flex items-center rounded-full border border-gray-700 px-1.5 py-0.5 text-[10px] text-gray-500">
              superseded
            </span>
          )}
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
  milestoneById,
  memberByClerkId,
  readOnly,
  onOpenTask,
}: {
  status: ProjectTaskStatusValue;
  tasks: TaskRow[];
  milestoneById: Map<string, MilestoneRow>;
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
            milestone={task.milestoneId ? milestoneById.get(task.milestoneId) ?? null : null}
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
  milestones: initialMilestones,
  members,
  plan,
}: {
  eventId: string;
  slug: string;
  eventStartAt: string;
  readOnly: boolean;
  viewerClerkUserId: string | null;
  /**
   * Deep-link target from the activity feed's `?taskId=`. Opens that task's
   * drawer on load; null when the page loaded without one.
   */
  initialTaskId: string | null;
  project: { id: string; name: string; description: string | null; status: 'ACTIVE' | 'ARCHIVED' };
  tasks: TaskRow[];
  milestones: MilestoneRow[];
  members: TeamMemberOption[];
  plan: EventPlanViewModel | null;
}) {
  const router = useRouter();
  const [tasks, setTasks] = useState(initialTasks);
  const [milestones, setMilestones] = useState(initialMilestones);
  // Re-sync after every server refresh. useState only seeds on mount, and this
  // component remains mounted across the router.refresh() calls below.
  useEffect(() => {
    setTasks(initialTasks);
  }, [initialTasks]);
  useEffect(() => {
    setMilestones(initialMilestones);
  }, [initialMilestones]);

  const [view, setView] = useState<'board' | 'list' | 'timeline' | 'plan'>('board');
  const [myTasksOnly, setMyTasksOnly] = useState(false);
  const [showSuperseded, setShowSuperseded] = useState(false);
  const [filterMilestoneId, setFilterMilestoneId] = useState<string | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(initialTaskId);
  const [creatingForStatus, setCreatingForStatus] = useState<ProjectTaskStatusValue | null>(null);
  const [milestoneModal, setMilestoneModal] = useState<
    { mode: 'create' } | { mode: 'edit'; milestone: MilestoneRow } | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  // #1443 Save-as-Playbook-template (reverse direction): capture a name, then
  // the server action derives T-offset template items from this project's
  // current tasks/milestones and persists a reusable ProjectTemplate.
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [templateSaving, setTemplateSaving] = useState(false);
  const [templateNotice, setTemplateNotice] = useState<string | null>(null);
  // Errors from the save flow are shown INSIDE the dialog (the shared
  // ErrorBanner renders behind the modal overlay, so a failure there would be
  // invisible while the dialog is open).
  const [templateError, setTemplateError] = useState<string | null>(null);

  function openTemplateModal() {
    setTemplateName(project.name);
    setTemplateError(null);
    setTemplateNotice(null);
    setTemplateModalOpen(true);
  }

  function saveAsTemplate() {
    const name = templateName.trim();
    if (!name || templateSaving) return;
    setTemplateSaving(true);
    setTemplateError(null);
    startTransition(async () => {
      // try/catch/finally: a rejected Server Action (network / RSC transport
      // failure) must still clear the busy flag, or the dialog stays disabled.
      try {
        const result = await saveProjectAsTemplateAction(slug, eventId, project.id, {
          name,
        });
        if (!result.success || !result.data) {
          setTemplateError(result.error || 'Failed to save project as template');
          return;
        }
        const { templateName: savedName, taskCount, skippedUndated } = result.data;
        const skippedNote =
          skippedUndated > 0
            ? ` (${skippedUndated} undated task${
                skippedUndated === 1 ? '' : 's'
              } skipped)`
            : '';
        setTemplateNotice(
          `Saved "${savedName}" as a Playbook template — ${taskCount} task${
            taskCount === 1 ? '' : 's'
          }${skippedNote}. It's now in New from Playbook.`
        );
        setTemplateModalOpen(false);
      } catch {
        setTemplateError('Failed to save project as template');
      } finally {
        setTemplateSaving(false);
      }
    });
  }

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const memberByClerkId = useMemo(
    () => new Map(members.map((m) => [m.clerkUserId, m])),
    [members]
  );
  const milestoneById = useMemo(
    () => new Map(milestones.map((m) => [m.id, m])),
    [milestones]
  );

  const openTasks = showSuperseded ? tasks : filterOpenPlanTasks(tasks);
  const afterMyFilter = myTasksOnly
    ? filterMyProjectTasks(openTasks, viewerClerkUserId)
    : openTasks;
  const visibleTasks =
    filterMilestoneId != null
      ? filterTasksByMilestone(afterMyFilter, filterMilestoneId)
      : afterMyFilter;

  const grouped = groupProjectTasksByStatus(visibleTasks);
  // Always group from the full, unfiltered list. moveTaskAction validates the
  // complete server-side column order, so persisting a filtered order would be
  // rejected whenever "My tasks" or a milestone filter is active.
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
    // The swap target must come from what the user can actually see — a
    // filter (superseded/"My tasks"/milestone) can put a hidden task
    // immediately adjacent in fullGrouped, and swapping with it would move
    // the task in the persisted order while looking like a no-op on screen.
    const visibleColumn = grouped[task.status].map((t) => t.id);
    const visibleIdx = visibleColumn.indexOf(taskId);
    if (visibleIdx === -1) return;
    const siblingVisibleIdx = direction === 'up' ? visibleIdx - 1 : visibleIdx + 1;
    if (siblingVisibleIdx < 0 || siblingVisibleIdx >= visibleColumn.length) return;
    const siblingId = visibleColumn[siblingVisibleIdx];

    // moveTaskAction validates the complete server-side column order, so the
    // persisted order still has to be the full list — reinsert the active
    // task next to its visible sibling within that full list.
    const fullColumn = fullGrouped[task.status].map((t) => t.id);
    const withoutActive = fullColumn.filter((id) => id !== taskId);
    const siblingFullIdx = withoutActive.indexOf(siblingId);
    const insertAt = direction === 'up' ? siblingFullIdx : siblingFullIdx + 1;
    const reordered = [
      ...withoutActive.slice(0, insertAt),
      taskId,
      ...withoutActive.slice(insertAt),
    ];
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
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs text-gray-400">
            <input
              type="checkbox"
              checked={myTasksOnly}
              onChange={(e) => setMyTasksOnly(e.target.checked)}
              className="rounded border-gray-600 bg-gray-900"
            />
            My tasks
          </label>
          <label className="flex items-center gap-2 text-xs text-gray-400">
            <input
              type="checkbox"
              checked={showSuperseded}
              onChange={(e) => setShowSuperseded(e.target.checked)}
              className="rounded border-gray-600 bg-gray-900"
            />
            Show superseded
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
            <button
              type="button"
              onClick={() => setView('timeline')}
              aria-pressed={view === 'timeline'}
              className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs ${
                view === 'timeline' ? 'bg-gray-700 text-white' : 'text-gray-400'
              }`}
            >
              <CalendarRange className="h-3.5 w-3.5" aria-hidden={true} /> Timeline
            </button>
            {plan && (
              <button
                type="button"
                onClick={() => setView('plan')}
                aria-pressed={view === 'plan'}
                className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs ${
                  view === 'plan' ? 'bg-gray-700 text-white' : 'text-gray-400'
                }`}
              >
                <ScrollText className="h-3.5 w-3.5" aria-hidden={true} /> Plan
              </button>
            )}
          </div>
          {!readOnly && (
            <>
              <button
                type="button"
                onClick={openTemplateModal}
                className="flex items-center gap-2 rounded-lg border border-gray-700 px-3 py-2 text-sm text-gray-200 hover:bg-gray-800"
                title="Save this project's tasks + milestones as a reusable Playbook template"
              >
                <BookMarked className="h-4 w-4" aria-hidden={true} /> Save as template
              </button>
              <button
                type="button"
                onClick={() => setMilestoneModal({ mode: 'create' })}
                className="flex items-center gap-2 rounded-lg border border-gray-700 px-3 py-2 text-sm text-gray-200 hover:bg-gray-800"
              >
                <Flag className="h-4 w-4" aria-hidden={true} /> Milestone
              </button>
              <button
                type="button"
                onClick={() => setCreatingForStatus('TODO')}
                className="flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-500"
              >
                <Plus className="h-4 w-4" aria-hidden={true} /> New task
              </button>
            </>
          )}
        </div>
      </div>

      {milestones.length > 0 && (
        <MilestoneSummaryStrip
          milestones={milestones}
          tasks={tasks}
          eventStartAt={eventStartAt}
          activeMilestoneId={filterMilestoneId}
          onSelectMilestone={setFilterMilestoneId}
        />
      )}

      {!readOnly && milestones.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {milestones.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMilestoneModal({ mode: 'edit', milestone: m })}
              className={`rounded-full border px-2.5 py-1 text-xs transition ${
                filterMilestoneId === m.id
                  ? 'border-blue-500 text-blue-300'
                  : m.status === 'DONE'
                    ? 'border-emerald-700 text-emerald-400 hover:border-emerald-500'
                    : 'border-gray-700 text-gray-400 hover:border-gray-500'
              }`}
              title="Edit milestone"
            >
              {m.name}
              {formatMilestoneOffset(m.dueAt, eventStartAt) && (
                <span className="ml-1 text-gray-500">
                  ({formatMilestoneOffset(m.dueAt, eventStartAt)})
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      <ErrorBanner error={error} onDismiss={() => setError(null)} />

      {templateNotice && (
        <div className="flex items-start justify-between gap-3 rounded-lg border border-emerald-700/50 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
          <span>{templateNotice}</span>
          <button
            type="button"
            onClick={() => setTemplateNotice(null)}
            aria-label="Dismiss"
            className="text-emerald-400 hover:text-emerald-200"
          >
            <X className="h-4 w-4" aria-hidden={true} />
          </button>
        </div>
      )}

      {view === 'board' && (
        <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
          <div className="flex gap-3 overflow-x-auto pb-2">
            {PROJECT_TASK_STATUSES.map((status) => (
              <BoardColumn
                key={status}
                status={status}
                tasks={grouped[status]}
                milestoneById={milestoneById}
                memberByClerkId={memberByClerkId}
                readOnly={readOnly}
                onOpenTask={setSelectedTaskId}
              />
            ))}
          </div>
        </DndContext>
      )}

      {view === 'list' && (
        <div className="overflow-x-auto rounded-xl border border-gray-800">
          <table className="w-full text-sm">
            <thead className="bg-gray-900/60 text-left text-xs uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-4 py-2">Task</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2">Priority</th>
                <th className="px-4 py-2">Milestone</th>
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
                const ms = task.milestoneId ? milestoneById.get(task.milestoneId) : null;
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
                    <td className="px-4 py-2 text-gray-400">{ms?.name ?? '—'}</td>
                    <td className="px-4 py-2 text-gray-400">{assignee?.email ?? '—'}</td>
                    <td className="px-4 py-2 text-gray-400">
                      {task.dueAt ? formatUtcCalendarDate(task.dueAt) : '—'}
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
                  <td colSpan={readOnly ? 6 : 7} className="px-4 py-6 text-center text-gray-500">
                    No tasks.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {view === 'timeline' && (
        <ProjectTimeline
          slug={slug}
          eventId={eventId}
          projectId={project.id}
          eventStartAt={eventStartAt}
          readOnly={readOnly}
          tasks={visibleTasks}
          milestones={milestones}
          onOpenTask={setSelectedTaskId}
        />
      )}

      {view === 'plan' && plan && (
        <EventPlanView
          slug={slug}
          eventId={eventId}
          plan={plan}
          readOnly={readOnly}
        />
      )}

      {(selectedTask || creatingForStatus) && (
        <TaskDrawer
          // #972 round 10 review, MEDIUM finding: without a key tied to the
          // selected task, switching from task A to task B (or from an
          // existing task to "create new") doesn't unmount TaskDrawer / its
          // child TaskCollabPanel — React just re-renders the same instance
          // with new props. TaskCollabPanel's own state (notes/attachments/
          // in-flight `reload()`) never resets on that path, so the OLD
          // task's collaboration data could stay visible after switching,
          // and an in-flight load for the OLD task could resolve AFTER the
          // switch and overwrite the panel with stale data for the WRONG
          // task. Keying by the selected task's id (or a dedicated "new-*"
          // key while creating) forces a fresh mount on every switch — the
          // standard, cheap fix for this class of bug — so TaskCollabPanel
          // always starts clean for whichever task is now selected.
          key={computeTaskDrawerKey(selectedTaskId, creatingForStatus)}
          slug={slug}
          eventId={eventId}
          projectId={project.id}
          task={selectedTask}
          defaultStatus={creatingForStatus ?? 'TODO'}
          readOnly={readOnly}
          members={members}
          milestones={milestones}
          siblingTasks={openTasks}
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

      {templateModalOpen && !readOnly && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="save-template-title"
        >
          <div className="w-full max-w-md rounded-xl border border-gray-700 bg-gray-900 p-5 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <h2
                id="save-template-title"
                className="flex items-center gap-2 text-lg font-semibold text-white"
              >
                <BookMarked className="h-4 w-4" aria-hidden={true} /> Save as Playbook template
              </h2>
              <button
                type="button"
                onClick={() => setTemplateModalOpen(false)}
                aria-label="Close"
                className="text-gray-500 hover:text-gray-300"
              >
                <X className="h-4 w-4" aria-hidden={true} />
              </button>
            </div>
            <p className="mb-3 text-xs text-gray-400">
              Captures each task&apos;s due date as a T-offset from the event start,
              plus milestones and priorities. Tasks without a due date are skipped.
              The template appears in New from Playbook for any event.
            </p>
            {templateError && (
              <div
                role="alert"
                className="mb-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300"
              >
                {templateError}
              </div>
            )}
            <label
              htmlFor="save-template-name"
              className="mb-1 block text-xs font-medium text-gray-300"
            >
              Template name
            </label>
            <input
              id="save-template-name"
              type="text"
              value={templateName}
              onChange={(e) => setTemplateName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') saveAsTemplate();
              }}
              maxLength={160}
              autoFocus
              className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white placeholder-gray-600 focus:border-blue-500 focus:outline-none"
              placeholder="e.g. Single-track conference · 200 attendees"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTemplateModalOpen(false)}
                className="rounded-lg border border-gray-700 px-3 py-2 text-sm text-gray-300 hover:bg-gray-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={saveAsTemplate}
                disabled={templateSaving || !templateName.trim()}
                className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {templateSaving ? 'Saving…' : 'Save template'}
              </button>
            </div>
          </div>
        </div>
      )}

      {milestoneModal && !readOnly && (
        <MilestoneModal
          slug={slug}
          eventId={eventId}
          projectId={project.id}
          milestone={milestoneModal.mode === 'edit' ? milestoneModal.milestone : null}
          eventStartAt={eventStartAt}
          onClose={() => setMilestoneModal(null)}
          onSaved={() => {
            setMilestoneModal(null);
            router.refresh();
          }}
          onDeleted={(id) => {
            setMilestones((prev) => prev.filter((m) => m.id !== id));
            if (filterMilestoneId === id) setFilterMilestoneId(null);
            setMilestoneModal(null);
            router.refresh();
          }}
        />
      )}
    </div>
  );
}
