'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useDraggable } from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import type { ScheduleSession } from '../schedule-types';
import {
  SLOT_HEIGHT,
  formatScheduleTime,
  type ScheduleDragData,
} from './schedule-board-dnd';
import { ScheduleResizeHandle } from './schedule-resize-handle';

interface ScheduleCardProps {
  session: ScheduleSession;
  top: number;
  height: number;
  timeZone: string;
  disabled: boolean;
}

export function ScheduleCard({
  session,
  top,
  height,
  timeZone,
  disabled,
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
      className={`absolute inset-x-1 overflow-hidden rounded-md border border-gray-500 border-l-4 bg-gray-800 p-2 pr-1 text-left shadow ${
        isDragging ? 'opacity-40' : ''
      }`}
    >
      <button
        type="button"
        style={{ touchAction: 'none' }}
        className="block w-full cursor-grab text-left focus:outline-none focus:ring-2 focus:ring-blue-400 active:cursor-grabbing"
        aria-label={`Move ${session.title}, ${formatScheduleTime(session.startTime, timeZone)} to ${formatScheduleTime(session.endTime, timeZone)}`}
        {...listeners}
        {...attributes}
      >
        <span className="block truncate text-xs font-semibold text-white">
          {session.title}
        </span>
        {height >= SLOT_HEIGHT * 2 && (
          <span className="mt-0.5 block truncate text-[11px] text-gray-300">
            {session.speakerName || session.sessionType}
          </span>
        )}
        {height >= SLOT_HEIGHT * 3 && (
          <span className="mt-0.5 block text-[10px] text-gray-400">
            {formatScheduleTime(session.startTime, timeZone)}–
            {formatScheduleTime(session.endTime, timeZone)}
          </span>
        )}
      </button>
      <ScheduleResizeHandle session={session} disabled={disabled} />
    </article>
  );
}
