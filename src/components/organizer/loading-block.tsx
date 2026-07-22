/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { cn } from '@/lib/utils';
import LoadingSpinner from '@/components/loading-spinner';

export interface LoadingBlockProps {
  /** Accessible label for screen readers. */
  label?: string;
  className?: string;
  /** Skeleton card grid instead of a centered spinner. */
  variant?: 'spinner' | 'skeleton-cards';
  /** Number of skeleton cards when variant is skeleton-cards. */
  count?: number;
}

/**
 * Loading feedback for organizer async regions (client fetches / pending actions).
 */
export function LoadingBlock({
  label = 'Loading…',
  className,
  variant = 'spinner',
  count = 4,
}: LoadingBlockProps) {
  if (variant === 'skeleton-cards') {
    return (
      <div
        role="status"
        aria-busy="true"
        aria-live="polite"
        className={cn('grid grid-cols-1 gap-4 md:grid-cols-4', className)}
      >
        <span className="sr-only">{label}</span>
        {Array.from({ length: count }).map((_, i) => (
          <div
            key={i}
            className="animate-pulse rounded-lg border border-gray-700 bg-gray-800 p-6"
          >
            <div className="mb-2 h-4 w-24 rounded bg-gray-700" />
            <div className="h-8 w-16 rounded bg-gray-700" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-busy="true"
      aria-live="polite"
      className={cn(
        'flex flex-col items-center justify-center gap-3 rounded-lg border border-gray-700 bg-gray-800/60 px-6 py-12 text-gray-400',
        className
      )}
    >
      <LoadingSpinner className="h-6 w-6 text-blue-400" />
      <p className="text-sm">{label}</p>
    </div>
  );
}
