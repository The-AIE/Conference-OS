/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

'use client';

import {
  Heart,
  Rocket,
  Sparkles,
  Star,
  ThumbsUp,
  type LucideIcon,
} from 'lucide-react';
import {
  clampRating,
  resolveReviewIconKey,
  type ReviewIconKey,
} from '@/lib/review-icons';
import { cn } from '@/lib/utils';

const ICON_BY_KEY: Record<ReviewIconKey, LucideIcon> = {
  star: Star,
  rocket: Rocket,
  heart: Heart,
  sparkle: Sparkles,
  thumb: ThumbsUp,
};

export type RatingProps = {
  /** Numeric rating 1–5. Null/undefined renders nothing. */
  value: number | null | undefined;
  /** Event.reviewIcon key (star/rocket/heart/sparkle/thumb). */
  icon?: string | null;
  /** Icon size class; default h-4 w-4. */
  sizeClassName?: string;
  className?: string;
  /**
   * Interactive mode for future submission UIs.
   * When set, icons become buttons that call onChange.
   */
  interactive?: boolean;
  onChange?: (next: number) => void;
  disabled?: boolean;
};

/**
 * Renders a 1–5 rating using the event's configured review icon.
 * Read-only by default; optional interactive mode for future forms.
 */
export function Rating({
  value,
  icon,
  sizeClassName = 'h-4 w-4',
  className,
  interactive = false,
  onChange,
  disabled = false,
}: RatingProps) {
  const clamped = clampRating(value);
  if (clamped == null && !interactive) return null;

  const display = clamped ?? 0;
  const iconKey = resolveReviewIconKey(icon);
  const Icon = ICON_BY_KEY[iconKey];
  const label = `${display} out of 5`;

  return (
    <div
      className={cn('inline-flex items-center gap-0.5', className)}
      role={interactive ? 'group' : 'img'}
      aria-label={label}
    >
      {Array.from({ length: 5 }, (_, i) => {
        const n = i + 1;
        const filled = n <= display;
        const iconEl = (
          <Icon
            className={cn(
              sizeClassName,
              filled
                ? 'fill-current text-rocket-500'
                : 'text-gray-300'
            )}
            aria-hidden="true"
            strokeWidth={filled ? 0 : 1.75}
          />
        );

        if (!interactive) {
          return <span key={n}>{iconEl}</span>;
        }

        return (
          <button
            key={n}
            type="button"
            disabled={disabled}
            aria-label={`Rate ${n} out of 5`}
            aria-pressed={n === display}
            onClick={() => onChange?.(n)}
            className={cn(
              'rounded p-0.5 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-nebula-600',
              disabled
                ? 'cursor-not-allowed opacity-50'
                : 'hover:bg-gray-100'
            )}
          >
            {iconEl}
          </button>
        );
      })}
    </div>
  );
}

/** Exported for tests / callers that need the Lucide component for a key. */
export function getReviewIconComponent(key: ReviewIconKey): LucideIcon {
  return ICON_BY_KEY[key];
}
