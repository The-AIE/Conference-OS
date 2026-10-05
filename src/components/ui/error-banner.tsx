/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
'use client';

import { X } from 'lucide-react';

export interface ErrorBannerProps {
  error?: string | null;
  message?: string | null;
  onDismiss?: () => void;
}

/**
 * Shared inline error banner. Returns null when both `error` and `message`
 * are empty — call sites can pass the state value without an extra guard.
 */
export function ErrorBanner({ error, message, onDismiss }: ErrorBannerProps) {
  const text = error || message || null;
  if (!text) return null;

  return (
    <div
      role="alert"
      className="flex items-center justify-between rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300"
    >
      <span>{text}</span>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss error"
        >
          <X className="h-4 w-4" aria-hidden={true} />
        </button>
      ) : null}
    </div>
  );
}
