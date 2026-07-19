'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useDraggable } from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import type { ScheduleSession } from '../schedule-types';
import type { ScheduleDragData } from './schedule-board-dnd';

interface ScheduleResizeHandleProps {
  session: ScheduleSession;
  disabled: boolean;
}

export function ScheduleResizeHandle({
  session,
  disabled,
}: ScheduleResizeHandleProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: `resize:${session.id}`,
    data: {
      kind: 'resize',
      sessionId: session.id,
      title: session.title,
    } satisfies ScheduleDragData,
    disabled,
  });
  return (
    <button
      ref={setNodeRef}
      type="button"
      aria-label={`Resize ${session.title}. Drag or use arrow keys in 15 minute increments.`}
      title="Drag to resize in 15-minute increments"
      style={{ transform: CSS.Translate.toString(transform), touchAction: 'none' }}
      className={`absolute inset-x-1 bottom-0 h-3 cursor-ns-resize rounded-b border-t border-white/30 focus:outline-none focus:ring-2 focus:ring-white ${
        isDragging ? 'bg-white/30' : 'hover:bg-white/20'
      }`}
      {...listeners}
      {...attributes}
    >
      <span className="sr-only">Resize</span>
    </button>
  );
}
