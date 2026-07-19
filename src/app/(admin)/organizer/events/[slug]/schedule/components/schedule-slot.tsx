'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useDroppable } from '@dnd-kit/core';
import type { ScheduleGuardResult } from '@/lib/schedule-editor';
import { SLOT_HEIGHT, type ScheduleSlotData } from './schedule-board-dnd';

interface ScheduleSlotProps {
  roomId: string;
  startTime: Date;
  label: string;
  guard: ScheduleGuardResult | null;
}

export function ScheduleSlot({
  roomId,
  startTime,
  label,
  guard,
}: ScheduleSlotProps) {
  const id = `slot:${roomId}:${startTime.toISOString()}`;
  const { setNodeRef, isOver } = useDroppable({
    id,
    data: { roomId, startTime: startTime.toISOString() } satisfies ScheduleSlotData,
  });
  const state = isOver
    ? guard?.blocked
      ? 'border-red-500 bg-red-950/60'
      : guard?.warnings.length
        ? 'border-amber-400 bg-amber-950/50'
        : 'border-blue-400 bg-blue-950/50'
    : 'border-gray-700/70';
  return (
    <div
      ref={setNodeRef}
      role="gridcell"
      aria-label={label}
      className={`border-b border-r ${state}`}
      style={{ height: SLOT_HEIGHT }}
    />
  );
}
