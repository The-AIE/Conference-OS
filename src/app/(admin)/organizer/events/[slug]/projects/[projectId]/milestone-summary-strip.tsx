'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  computeMilestoneProgress,
  formatUtcCalendarDate,
  pickNextMilestone,
} from '@/lib/project-milestone-core';
import type { MilestoneRow, TaskRow } from './project-board-manager';

export default function MilestoneSummaryStrip({
  milestones,
  tasks,
  eventStartAt,
  activeMilestoneId,
  onSelectMilestone,
}: {
  milestones: MilestoneRow[];
  tasks: TaskRow[];
  eventStartAt: string;
  activeMilestoneId: string | null;
  onSelectMilestone: (id: string | null) => void;
}) {
  if (milestones.length === 0) return null;

  const progress = computeMilestoneProgress(milestones, tasks, eventStartAt);
  const next = pickNextMilestone(milestones);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
          Milestones
        </h2>
        {activeMilestoneId && (
          <button
            type="button"
            onClick={() => onSelectMilestone(null)}
            className="text-xs text-blue-400 hover:text-blue-300"
          >
            Clear filter
          </button>
        )}
      </div>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {progress.map((m) => {
          const isNext = next?.id === m.milestoneId;
          const isActive = activeMilestoneId === m.milestoneId;
          return (
            <button
              key={m.milestoneId}
              type="button"
              aria-pressed={isActive}
              onClick={() =>
                onSelectMilestone(isActive ? null : m.milestoneId)
              }
              className={`min-w-[160px] flex-shrink-0 rounded-xl border p-3 text-left transition ${
                isActive
                  ? 'border-blue-500 bg-blue-500/10'
                  : isNext
                    ? 'border-amber-600/60 bg-amber-500/5'
                    : 'border-gray-800 bg-gray-900/40 hover:border-gray-700'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <p className="truncate text-sm font-medium text-white">{m.name}</p>
                {isNext && (
                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-300">
                    Next
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-gray-500">
                {m.offsetLabel ?? 'No date'}
                {m.dueAt && (
                  <span className="ml-1">
                    · {formatUtcCalendarDate(m.dueAt)}
                  </span>
                )}
              </p>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-gray-800">
                <div
                  className={`h-full rounded-full ${
                    m.status === 'DONE' ? 'bg-emerald-500' : 'bg-blue-500'
                  }`}
                  style={{ width: `${m.percentComplete}%` }}
                />
              </div>
              <p className="mt-1 text-[11px] text-gray-500">
                {m.doneTasks}/{m.totalTasks} tasks · {m.percentComplete}%
                {m.status === 'DONE' ? ' · Done' : ''}
              </p>
            </button>
          );
        })}
      </div>
    </div>
  );
}
