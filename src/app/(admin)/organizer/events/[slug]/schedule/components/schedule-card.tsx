'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useDraggable } from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import { CalendarMinus } from 'lucide-react';
import type { ScheduleSession } from '../schedule-types';
import {
  SLOT_HEIGHT,
  formatScheduleTime,
  type ScheduleDragData,
} from './schedule-board-dnd';
import { ScheduleResizeHandle } from './schedule-resize-handle';
import { seededBadgeLabel } from '@/lib/seed-provenance';

interface ScheduleCardProps {
  session: ScheduleSession;
  top: number;
  height: number;
  timeZone: string;
  disabled: boolean;
  onUnassign: (session: ScheduleSession) => Promise<void>;
}

export function ScheduleCard({
  session,
  top,
  height,
  timeZone,
  disabled,
  onUnassign,
}: ScheduleCardProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: `session:${session.id}`,
    data: {
      kind: 'session',
      sessionId: session.id,
      title: session.title,
    } satisfies ScheduleDragData,
    disabled,
  });
  const hasSeededSpeaker = (session.speakers ?? []).some((speaker) =>
    seededBadgeLabel(speaker.seedBatch)
  );
  // Shown at every card height regardless of title length: a badge inside a
  // `truncate` span can be clipped by a long title, and the speaker line
  // (which used to carry the seeded-speaker indicator) only renders when
  // height >= 2 slots. #1425 requires seeded rows to be visibly marked, not
  // "marked when the title happens to be short and the card happens to be
  // tall".
  const isSeeded = Boolean(seededBadgeLabel(session.seedBatch)) || hasSeededSpeaker;
  return (
    <article
      ref={setNodeRef}
      style={{
        top,
        height,
        transform: CSS.Translate.toString(transform),
        borderLeftColor: session.track?.color ?? '#60a5fa',
        zIndex: isDragging ? 40 : 10,
      }}
      className={`absolute inset-x-1 min-h-11 rounded-md border border-gray-500 border-l-4 bg-gray-800 p-2 pr-1 text-left shadow ${
        isDragging ? 'opacity-40' : ''
      }`}
    >
      <button
        type="button"
        style={{ touchAction: 'none' }}
        className="block w-full cursor-grab pr-20 text-left focus:outline-none focus:ring-2 focus:ring-blue-400 active:cursor-grabbing"
        aria-label={`Move ${session.title}, ${formatScheduleTime(session.startTime, timeZone)} to ${formatScheduleTime(session.endTime, timeZone)}`}
        {...listeners}
        {...attributes}
      >
        <span className="flex items-baseline gap-1">
          <span className="min-w-0 truncate text-xs font-semibold text-white">
            {session.title}
          </span>
          {isSeeded ? (
            <span className="shrink-0 rounded bg-amber-900/60 px-1 text-[9px] font-medium leading-tight text-amber-300">
              Seeded
            </span>
          ) : null}
        </span>
        {height >= SLOT_HEIGHT * 2 && (
          <span className="mt-0.5 block truncate text-[11px] text-gray-300">
            {session.speakerName || session.sessionType}
            {hasSeededSpeaker ? ' · Seeded speaker' : ''}
          </span>
        )}
        {height >= SLOT_HEIGHT * 3 && (
          <span className="mt-0.5 block text-[10px] text-gray-400">
            {formatScheduleTime(session.startTime, timeZone)}–
            {formatScheduleTime(session.endTime, timeZone)}
          </span>
        )}
      </button>
      <button
        type="button"
        disabled={disabled}
        aria-label={`Remove ${session.title} from schedule`}
        title="Remove from schedule"
        onClick={() => void onUnassign(session)}
        className="absolute right-0 top-0 z-20 inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-bl-md rounded-tr-md border-b border-l border-gray-600 bg-gray-900/95 px-2 text-[11px] font-medium text-gray-200 transition hover:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <CalendarMinus className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>Remove</span>
      </button>
      <ScheduleResizeHandle session={session} disabled={disabled} />
    </article>
  );
}
