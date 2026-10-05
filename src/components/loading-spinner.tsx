'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

export default function LoadingSpinner({
  className = '',
  label = 'Loading…',
}: {
  className?: string;
  /** Screen-reader label; defaults to "Loading…". */
  label?: string;
}) {
  return (
    <div
      className={`inline-block h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent ${className}`}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <span className="sr-only">{label}</span>
    </div>
  );
}
