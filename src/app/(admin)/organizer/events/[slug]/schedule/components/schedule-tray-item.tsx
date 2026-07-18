'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useDraggable } from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import type { ScheduleDragData } from './schedule-board-dnd';

interface ScheduleTrayItemProps {
  id: string;
  data: ScheduleDragData;
  title: string;
  subtitle: string;
  disabled: boolean;
}

export function ScheduleTrayItem({
  id,
  data,
  title,
  subtitle,
  disabled,
}: ScheduleTrayItemProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id,
    data,
    disabled,
  });
  return (
    <button
      ref={setNodeRef}
      type="button"
      style={{ transform: CSS.Translate.toString(transform), touchAction: 'none' }}
      className={`w-full rounded-lg border border-gray-600 bg-gray-800 p-3 text-left shadow-sm transition focus:outline-none focus:ring-2 focus:ring-blue-400 ${
        isDragging ? 'opacity-40' : 'hover:border-gray-400'
      }`}
      {...listeners}
      {...attributes}
    >
      <span className="block text-sm font-semibold text-white">{title}</span>
      <span className="mt-1 block text-xs text-gray-400">{subtitle}</span>
    </button>
  );
}
