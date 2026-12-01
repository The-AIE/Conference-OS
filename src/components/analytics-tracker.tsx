'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useEffect, useRef } from 'react';
import { useMarketingConsent } from '@/lib/hooks/use-marketing-consent';
import { isMarketingTrackingPath, readMarketingConsent } from '@/lib/marketing-consent';
import { useParams, usePathname } from 'next/navigation';
import {
  clickIdsFromSearchParams,
  hasClickIds,
  utmTouchFromSearchParams,
} from '@/lib/marketing-attribution';

export function AnalyticsTracker() {
  const consent = useMarketingConsent();
  const pathname = usePathname();
  const params = useParams();
  const lastTracked = useRef<string | null>(null);

  useEffect(() => {
    // Re-read the cookie before dispatch so a stale tab cannot track after withdrawal.
    if (!isMarketingTrackingPath(pathname) || consent !== 'granted' || readMarketingConsent() !== 'granted') {
      lastTracked.current = null;
      return;
    }
    if (!pathname || pathname === lastTracked.current) return;
    lastTracked.current = pathname;

    const eventSlug = (params?.eventSlug as string) || null;
    const clickIds = clickIdsFromSearchParams(
      new URLSearchParams(window.location.search),
    );
    const payload = JSON.stringify({
      path: pathname,
      eventSlug,
      referrer: document.referrer || null,
      ref: new URLSearchParams(window.location.search).get("ref"),
      utm: utmTouchFromSearchParams(new URLSearchParams(window.location.search)),
      ...(hasClickIds(clickIds) ? { clickIds } : {}),
    });

    fetch('/api/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    }).catch(() => { /* Tracking failures must not interrupt navigation. */ });
  }, [pathname, params, consent]);

  return null;
}
