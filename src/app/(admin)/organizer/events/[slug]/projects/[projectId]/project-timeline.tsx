'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  computeTimelineBar,
  computeTimelineRange,
  computeTodayMarkerPct,
  formatUtcCalendarDate,
  shiftTaskDatesByDays,
  timelineDragDeltaDays,
} from '@/lib/project-milestone-core';
import {
  PROJECT_TASK_STATUS_LABELS,
  formatMilestoneOffset,
  type ProjectTaskStatusValue,
} from '@/lib/project-task-core';
import { rescheduleTaskDatesAction } from '../milestone-actions';
import type { MilestoneRow, TaskRow } from './project-board-manager';

const STATUS_BAR: Record<ProjectTaskStatusValue, string> = {
  TODO: 'bg-gray-500',
  IN_PROGRESS: 'bg-blue-500',
  BLOCKED: 'bg-red-500',
  DONE: 'bg-emerald-500',
};

export default function ProjectTimeline({
  slug,
  eventId,
  projectId,
  eventStartAt,
  readOnly,
  tasks,
  milestones,
  onOpenTask,
}: {
  slug: string;
  eventId: string;
  projectId: string;
  eventStartAt: string;
  readOnly: boolean;
  tasks: TaskRow[];
  milestones: MilestoneRow[];
  onOpenTask: (id: string) => void;
}) {
  const router = useRouter();
  const trackRef = useRef<HTMLDivElement>(null);
  const suppressClickRef = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const range = useMemo(() => {
    const dates = [
      eventStartAt,
      ...tasks.flatMap((t) => [t.startAt, t.dueAt]),
      ...milestones.map((m) => m.dueAt),
    ];
    return computeTimelineRange(eventStartAt, dates);
  }, [eventStartAt, tasks, milestones]);

  const todayPct = computeTodayMarkerPct(range);

  const milestoneMarkers = useMemo(
    () =>
      milestones
        .filter((m) => m.dueAt)
        .map((m) => {
          const bar = computeTimelineBar(range, m.dueAt, m.dueAt);
          return bar
            ? {
                id: m.id,
                name: m.name,
                leftPct: bar.leftPct,
                offset: formatMilestoneOffset(m.dueAt, eventStartAt),
                status: m.status,
              }
            : null;
        })
        .filter(Boolean) as Array<{
        id: string;
        name: string;
        leftPct: number;
        offset: string | null;
        status: 'OPEN' | 'DONE';
      }>,
    [milestones, range, eventStartAt]
  );

  // Group tasks under milestones for the left rail; unassigned last.
  const groups = useMemo(() => {
    const ordered: Array<{ milestone: MilestoneRow | null; tasks: TaskRow[] }> = [];
    const milestoneIds = new Set(milestones.map((m) => m.id));
    for (const m of milestones) {
      ordered.push({
        milestone: m,
        tasks: tasks.filter((t) => t.milestoneId === m.id),
      });
    }
    // Include temporarily orphaned task rows while an optimistic milestone
    // delete waits for router.refresh(), so they never disappear from view.
    const unassigned = tasks.filter(
      (t) => !t.milestoneId || !milestoneIds.has(t.milestoneId)
    );
    if (unassigned.length > 0 || milestones.length === 0) {
      ordered.push({ milestone: null, tasks: unassigned });
    }
    return ordered;
  }, [milestones, tasks]);

  function onBarPointerDown(e: React.PointerEvent, task: TaskRow) {
    if (readOnly || (!task.startAt && !task.dueAt)) return;
    e.preventDefault();
    const track = trackRef.current;
    if (!track) return;
    const trackWidth = track.getBoundingClientRect().width;
    if (trackWidth <= 0) return;

    const originX = e.clientX;
    const pointerId = e.pointerId;
    const pointerTarget = e.currentTarget;
    pointerTarget.setPointerCapture(pointerId);
    setDraggingId(task.id);

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      // Visual-only feedback could go here; we commit on pointerup.
      void ev;
    };

    const teardown = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (pointerTarget.hasPointerCapture(pointerId)) {
        pointerTarget.releasePointerCapture(pointerId);
      }
      setDraggingId(null);
    };

    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      teardown();
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      teardown();

      const dx = ev.clientX - originX;
      const deltaDays = timelineDragDeltaDays(range, dx, trackWidth);
      if (Math.round(deltaDays) === 0) return; // no snapped move; preserve click

      // Pointer Events still synthesize a click after pointerup even when the
      // pointerdown was prevented. Suppress only that immediate post-drag click.
      suppressClickRef.current = task.id;
      window.setTimeout(() => {
        if (suppressClickRef.current === task.id) suppressClickRef.current = null;
      }, 0);

      const shifted = shiftTaskDatesByDays(task.startAt, task.dueAt, deltaDays);
      startTransition(async () => {
        const result = await rescheduleTaskDatesAction(
          slug,
          eventId,
          projectId,
          task.id,
          shifted.startAt,
          shifted.dueAt
        );
        if (!result.success) {
          setError(result.error || 'Failed to reschedule');
          return;
        }
        router.refresh();
      });
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  function onBarClick(taskId: string) {
    if (suppressClickRef.current === taskId) {
      suppressClickRef.current = null;
      return;
    }
    onOpenTask(taskId);
  }

  return (
    <div className="space-y-3">
      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-300">
          {error}
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-gray-800">
        <div className="min-w-[720px]">
          {/* Header scale */}
          <div className="flex border-b border-gray-800 bg-gray-900/60">
            <div className="w-48 flex-shrink-0 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
              Task
            </div>
            <div ref={trackRef} className="relative h-8 flex-1">
              {todayPct != null && (
                <div
                  className="absolute top-0 bottom-0 z-10 w-px bg-amber-400/80"
                  style={{ left: `${todayPct}%` }}
                  title="Today"
                />
              )}
              {milestoneMarkers.map((m) => (
                <div
                  key={m.id}
                  className="absolute top-1 z-20 -translate-x-1/2"
                  style={{ left: `${m.leftPct}%` }}
                  title={`${m.name}${m.offset ? ` (${m.offset})` : ''}`}
                >
                  <span
                    className={`block h-2.5 w-2.5 rotate-45 ${
                      m.status === 'DONE' ? 'bg-emerald-400' : 'bg-orange-400'
                    }`}
                  />
                </div>
              ))}
              <div className="absolute inset-x-2 top-1/2 -translate-y-1/2 text-[10px] text-gray-600">
                {formatUtcCalendarDate(range.start)} → {formatUtcCalendarDate(range.end)}
              </div>
            </div>
          </div>

          {groups.map(({ milestone, tasks: groupTasks }) => (
            <div key={milestone?.id ?? 'unassigned'}>
              {milestone && (
                <div className="flex border-b border-gray-900 bg-gray-950/80">
                  <div className="w-48 flex-shrink-0 px-3 py-1.5 text-xs font-medium text-gray-400">
                    {milestone.name}
                    {formatMilestoneOffset(milestone.dueAt, eventStartAt) && (
                      <span className="ml-1 text-gray-600">
                        ({formatMilestoneOffset(milestone.dueAt, eventStartAt)})
                      </span>
                    )}
                  </div>
                  <div className="relative flex-1">
                    {milestone.dueAt &&
                      (() => {
                        const bar = computeTimelineBar(range, milestone.dueAt, milestone.dueAt);
                        if (!bar) return null;
                        return (
                          <div
                            className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rotate-45 bg-orange-400/80"
                            style={{ left: `${bar.leftPct}%` }}
                          />
                        );
                      })()}
                  </div>
                </div>
              )}
              {groupTasks.length === 0 && (
                <div className="flex border-b border-gray-900/60">
                  <div className="w-48 flex-shrink-0 px-3 py-2 text-xs text-gray-600">
                    No tasks
                  </div>
                  <div className="flex-1" />
                </div>
              )}
              {groupTasks.map((task) => {
                const bar = computeTimelineBar(range, task.startAt, task.dueAt);
                return (
                  <div
                    key={task.id}
                    className="flex border-b border-gray-900/60 hover:bg-gray-900/30"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenTask(task.id)}
                      className="w-48 flex-shrink-0 truncate px-3 py-2 text-left text-sm text-white hover:underline"
                    >
                      {task.title}
                      <span className="ml-1 text-[10px] text-gray-500">
                        {PROJECT_TASK_STATUS_LABELS[task.status]}
                      </span>
                    </button>
                    <div className="relative h-9 flex-1">
                      {todayPct != null && (
                        <div
                          className="absolute top-0 bottom-0 w-px bg-amber-400/30"
                          style={{ left: `${todayPct}%` }}
                        />
                      )}
                      {bar ? (
                        <button
                          type="button"
                          onPointerDown={(e) => onBarPointerDown(e, task)}
                          onClick={() => onBarClick(task.id)}
                          aria-label={
                            readOnly
                              ? `Open ${task.title}`
                              : `Open ${task.title}; drag to reschedule`
                          }
                          className={`absolute top-1.5 h-6 touch-none rounded-md ${STATUS_BAR[task.status]} ${
                            readOnly ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing'
                          } ${draggingId === task.id ? 'opacity-70 ring-2 ring-white/40' : 'opacity-90'} text-left`}
                          style={{
                            left: `${bar.leftPct}%`,
                            width: `${bar.widthPct}%`,
                            minWidth: 8,
                          }}
                          title={
                            readOnly
                              ? task.title
                              : `${task.title} — drag to reschedule`
                          }
                        />
                      ) : (
                        <span className="absolute left-2 top-2 text-[10px] text-gray-600">
                          No dates
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}

          {tasks.length === 0 && (
            <div className="px-4 py-8 text-center text-sm text-gray-500">
              No tasks yet — add one from the Board or List view.
            </div>
          )}
        </div>
      </div>
      {!readOnly && (
        <p className="text-xs text-gray-600">
          Drag a task bar left or right to reschedule (preserves duration). Diamond markers are
          milestones; the amber line is today.
        </p>
      )}
    </div>
  );
}
