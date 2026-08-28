'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useId, type ChangeEvent } from 'react';
import type { SupportCasePriorityName } from '@/lib/support/workflow-config';

const SUPPORT_CASE_PRIORITIES: readonly SupportCasePriorityName[] = [
  'LOW',
  'NORMAL',
  'HIGH',
  'URGENT',
];

function parsePriority(value: string): SupportCasePriorityName {
  return SUPPORT_CASE_PRIORITIES.includes(value as SupportCasePriorityName)
    ? (value as SupportCasePriorityName)
    : 'NORMAL';
}

export default function SupportDefaultPrioritySelect({
  priority,
  ariaLabel,
  description,
  disabled = false,
  name,
  onPriorityChange,
}: {
  priority: SupportCasePriorityName;
  ariaLabel: string;
  description: string;
  disabled?: boolean;
  name?: string;
  onPriorityChange?: (priority: SupportCasePriorityName) => void;
}) {
  const descriptionId = useId();
  const selectionProps = onPriorityChange
    ? {
        value: priority,
        onChange: (event: ChangeEvent<HTMLSelectElement>) =>
          onPriorityChange(parsePriority(event.target.value)),
      }
    : { defaultValue: priority };

  return (
    <label className="flex flex-col text-xs text-gray-400">
      Default priority
      <select
        name={name}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-describedby={descriptionId}
        className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
        {...selectionProps}
      >
        {SUPPORT_CASE_PRIORITIES.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
      <span id={descriptionId} className="mt-0.5 text-[10px] text-gray-600">
        {description}
      </span>
    </label>
  );
}
