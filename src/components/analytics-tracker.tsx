'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useRef } from 'react';
import { useParams, usePathname } from 'next/navigation';

const UTM_SEARCH_PARAMS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
] as const;

export function AnalyticsTracker() {
  const pathname = usePathname();
  const params = useParams();
  const lastTracked = useRef<string | null>(null);

  useEffect(() => {
    if (!pathname) return;
    let cancelled = false;

    void (async () => {
      const searchParams = new URLSearchParams(window.location.search);
      const hasUtm = UTM_SEARCH_PARAMS.some((key) => searchParams.has(key));
      const utm = hasUtm
        ? (await import('@/lib/marketing-attribution')).utmTouchFromSearchParams(
            searchParams
          )
        : {};
      if (cancelled) return;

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
    })();

    return () => {
      cancelled = true;
    };
  }, [pathname, params]);

  return null;
}
