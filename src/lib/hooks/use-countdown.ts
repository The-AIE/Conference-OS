/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
 * Return live countdown values or null after expiry and during SSR to avoid stale server clocks.
 * Cache unchanged snapshots by reference because fresh objects would repeatedly notify
 * useSyncExternalStore and cause React error #185, Maximum update depth exceeded.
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
