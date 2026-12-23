'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

type PostHogLike = {
  capture?: (event: string, properties?: Record<string, unknown>) => void;
};

declare global {
  interface Window {
    posthog?: PostHogLike;
  }
}

/**
 * Mount once on branded not-found pages to report 404s asynchronously to the first-party API and
 * optional PostHog.
 */
export function NotFoundReporter({
  eventSlug = null,
}: {
  eventSlug?: string | null;
}) {
  const pathname = usePathname();
  const reported = useRef<string | null>(null);

  useEffect(() => {
    if (!pathname || pathname === reported.current) return;
    reported.current = pathname;

    const payload = {
      path: pathname,
      eventSlug,
      referrer: typeof document !== 'undefined' ? document.referrer || null : null,
    };

    // PostHog-compatible funnel event when the browser has posthog.js.
    try {
      window.posthog?.capture?.('http_not_found', {
        path: payload.path,
        event_slug: payload.eventSlug,
        $referrer: payload.referrer,
      });
    } catch {
      // ignore
    }

    fetch('/api/public/not-found', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {});
  }, [pathname, eventSlug]);

  return null;
}
