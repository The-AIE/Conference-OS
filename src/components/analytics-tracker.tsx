'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useRef } from 'react';
import { useParams, usePathname } from 'next/navigation';
import { utmTouchFromSearchParams } from '@/lib/marketing-attribution';

export function AnalyticsTracker() {
  const pathname = usePathname();
  const params = useParams();
  const lastTracked = useRef<string | null>(null);

  useEffect(() => {
    if (!pathname) return;
    const utm = utmTouchFromSearchParams(
      new URLSearchParams(window.location.search)
    );
    const trackingKey = `${pathname}:${JSON.stringify(utm)}`;
    if (trackingKey === lastTracked.current) return;
    lastTracked.current = trackingKey;

    const eventSlug = (params?.eventSlug as string) || null;
    const payload = JSON.stringify({
      path: pathname,
      eventSlug,
      referrer: document.referrer || null,
      utm,
    });

    fetch('/api/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  }, [pathname, params]);

  return null;
}
