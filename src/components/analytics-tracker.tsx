'use client';

import { useEffect, useRef } from 'react';
import { useParams, usePathname } from 'next/navigation';

export function AnalyticsTracker() {
  const pathname = usePathname();
  const params = useParams();
  const lastTracked = useRef<string | null>(null);

  useEffect(() => {
    if (!pathname || pathname === lastTracked.current) return;
    lastTracked.current = pathname;

    const eventSlug = (params?.eventSlug as string) || null;
    const payload = JSON.stringify({
      path: pathname,
      eventSlug,
      referrer: document.referrer || null,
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
