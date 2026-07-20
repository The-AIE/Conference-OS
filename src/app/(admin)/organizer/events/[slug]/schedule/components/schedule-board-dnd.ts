/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { KeyboardCoordinateGetter } from '@dnd-kit/core';

export const SLOT_HEIGHT = 44;
export const ROOM_WIDTH = 232;

export type ScheduleDragData =
  | { kind: 'session'; sessionId: string; title: string }
  | { kind: 'accepted'; submissionId: string; title: string }
  | { kind: 'resize'; sessionId: string; title: string };

export interface ScheduleSlotData {
  roomId: string;
  startTime: string;
}

export const gridKeyboardCoordinates: KeyboardCoordinateGetter = (
  event,
  { currentCoordinates }
) => {
  const moves: Record<string, { x: number; y: number }> = {
    ArrowDown: { x: 0, y: SLOT_HEIGHT },
    ArrowUp: { x: 0, y: -SLOT_HEIGHT },
    ArrowRight: { x: ROOM_WIDTH, y: 0 },
    ArrowLeft: { x: -ROOM_WIDTH, y: 0 },
  };
  const move = moves[event.code];
  return move
    ? { x: currentCoordinates.x + move.x, y: currentCoordinates.y + move.y }
    : undefined;
};

export function formatScheduleTime(value: string | Date, timeZone: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value));
}
