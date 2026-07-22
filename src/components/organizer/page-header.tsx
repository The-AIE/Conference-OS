/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface PageHeaderProps {
  title: string;
  description?: ReactNode;
  /** Right-aligned actions (buttons / links). */
  actions?: ReactNode;
  className?: string;
  /** Optional eyebrow above the title (e.g. event name). */
  eyebrow?: ReactNode;
}

/**
 * Shared page title block for organizer event tabs.
 * Keeps heading hierarchy, spacing, and action alignment consistent.
 */
export function PageHeader({
  title,
  description,
  actions,
  className,
  eyebrow,
}: PageHeaderProps) {
  return (
    <header
      className={cn(
        'mb-8 flex flex-wrap items-start justify-between gap-4',
        className
      )}
    >
      <div className="min-w-0">
        {eyebrow ? (
          <p className="mb-1 text-sm font-medium text-gray-400">{eyebrow}</p>
        ) : null}
        <h1 className="text-3xl font-bold tracking-tight text-white">{title}</h1>
        {description ? (
          <div className="mt-2 text-sm text-gray-400 sm:text-base">{description}</div>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
      ) : null}
    </header>
  );
}
