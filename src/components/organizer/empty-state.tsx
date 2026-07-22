/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface EmptyStateProps {
  title: string;
  description?: string;
  /** Primary call-to-action (button or link). */
  action?: ReactNode;
  className?: string;
  /** Compact for nested list cells vs full-width page empty. */
  size?: 'default' | 'sm';
}

/**
 * Consistent empty list / empty section pattern for the organizer console.
 * Friendly copy + optional primary action; no logic of its own.
 */
export function EmptyState({
  title,
  description,
  action,
  className,
  size = 'default',
}: EmptyStateProps) {
  return (
    <div
      role="status"
      className={cn(
        'rounded-xl border border-dashed border-gray-700 bg-gray-800/40 text-center',
        size === 'sm' ? 'px-4 py-6' : 'px-6 py-10',
        className
      )}
    >
      <p
        className={cn(
          'font-medium text-white',
          size === 'sm' ? 'text-sm' : 'text-base'
        )}
      >
        {title}
      </p>
      {description ? (
        <p
          className={cn(
            'mx-auto mt-1 max-w-md text-gray-400',
            size === 'sm' ? 'text-xs' : 'text-sm'
          )}
        >
          {description}
        </p>
      ) : null}
      {action ? (
        <div className={cn('flex justify-center', size === 'sm' ? 'mt-3' : 'mt-4')}>
          {action}
        </div>
      ) : null}
    </div>
  );
}
