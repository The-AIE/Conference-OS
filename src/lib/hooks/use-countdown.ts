/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

import { useCallback, useRef, useSyncExternalStore } from 'react';

export type CountdownRemaining = {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
} | null;

function getRemaining(targetDate: string): CountdownRemaining {
  const diff = new Date(targetDate).getTime() - Date.now();
  if (diff <= 0) return null;
  return {
    days: Math.floor(diff / (1000 * 60 * 60 * 24)),
    hours: Math.floor((diff / (1000 * 60 * 60)) % 24),
    minutes: Math.floor((diff / (1000 * 60)) % 60),
    seconds: Math.floor((diff / 1000) % 60),
  };
}

function remainingEqual(a: CountdownRemaining, b: CountdownRemaining) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.days === b.days &&
    a.hours === b.hours &&
    a.minutes === b.minutes &&
    a.seconds === b.seconds
  );
}

// Ticks once a second; subscribing to a plain interval via
// useSyncExternalStore (rather than useEffect + setState) is the React-
// recommended pattern for an external, time-based data source like a clock.
function subscribe(callback: () => void) {
  const id = setInterval(callback, 1000);
  return () => clearInterval(id);
}

/**
 * Live remaining time until `targetDate`, or null once it has passed (and on
 * the server, so server-rendered HTML never contains a stale clock).
 *
 * useSyncExternalStore requires getSnapshot to return a referentially stable
 * value when nothing has actually changed — getRemaining() builds a fresh
 * object every call, which (without this cache) makes React think the store
 * changes on every single check and spin into an infinite render loop (React
 * error #185, "Maximum update depth exceeded"). This only surfaced in a real
 * browser (Playwright/CI), never in a plain curl check, since curl never
 * executes the client-side render.
 */
export function useCountdown(targetDate: string | null): CountdownRemaining {
  const cacheRef = useRef<CountdownRemaining>(null);
  const initializedRef = useRef(false);
  const getSnapshot = useCallback(() => {
    if (!targetDate) return null;
    const next = getRemaining(targetDate);
    if (initializedRef.current && remainingEqual(cacheRef.current, next)) {
      return cacheRef.current;
    }
    initializedRef.current = true;
    cacheRef.current = next;
    return next;
  }, [targetDate]);
  const getServerSnapshot = useCallback(() => null, []);
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
