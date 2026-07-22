/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

export type StatusBannerVariant = 'error' | 'success' | 'info';

export interface StatusBannerProps {
  message: ReactNode;
  variant?: StatusBannerVariant;
  onDismiss?: () => void;
  className?: string;
  /** Optional action (e.g. Retry) rendered after the message. */
  action?: ReactNode;
}

const variantClasses: Record<StatusBannerVariant, string> = {
  error: 'border-red-700 bg-red-900/40 text-red-100',
  success: 'border-green-700 bg-green-900/30 text-green-100',
  info: 'border-blue-700 bg-blue-900/30 text-blue-100',
};

/**
 * Inline status banner for async forms and list actions in the organizer console.
 * Prefer pairing with toasts for transient feedback; use this when the error
 * should stay visible until the user acts or dismisses.
 */
export function StatusBanner({
  message,
  variant = 'error',
  onDismiss,
  className,
  action,
}: StatusBannerProps) {
  return (
    <div
      role="alert"
      className={cn(
        'mb-4 flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm',
        variantClasses[variant],
        className
      )}
    >
      <div className="min-w-0 flex-1">
        <div>{message}</div>
        {action ? <div className="mt-2">{action}</div> : null}
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 rounded p-1 opacity-80 transition hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
          aria-label="Dismiss"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

/** Back-compat alias used by older call sites. */
export function ErrorBanner(props: Omit<StatusBannerProps, 'variant'>) {
  return <StatusBanner {...props} variant="error" />;
}
