'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * StickyCountdownBar: a slim bar pinned to the bottom of the viewport,
 * site-wide, counting down to the next published event. Separate from
 * <CountdownTimer /> (the big card version embedded in the homepage's
 * "Save the Date" section) — this one is compact, fixed-position, and
 * lives in the root layout so it persists across navigation.
 *
 * Hidden on /organizer (admin console), auth pages, and /setup* — a
 * marketing countdown has no place inside the admin app or auth flow.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';

const HIDDEN_PREFIXES = ['/organizer', '/sign-in', '/sign-up', '/setup', '/unauthorized'];

type NextEvent = { name: string; slug: string; startDate: string } | null;

type Remaining = { days: number; hours: number; minutes: number; seconds: number } | null;

function getRemaining(targetDate: string): Remaining {
  const diff = new Date(targetDate).getTime() - Date.now();
  if (diff <= 0) return null;
  return {
    days: Math.floor(diff / (1000 * 60 * 60 * 24)),
    hours: Math.floor((diff / (1000 * 60 * 60)) % 24),
    minutes: Math.floor((diff / (1000 * 60)) % 60),
    seconds: Math.floor((diff / 1000) % 60),
  };
}

function remainingEqual(a: Remaining, b: Remaining) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.days === b.days && a.hours === b.hours && a.minutes === b.minutes && a.seconds === b.seconds;
}

function subscribe(callback: () => void) {
  const id = setInterval(callback, 1000);
  return () => clearInterval(id);
}

function useCountdown(targetDate: string | null) {
  const cacheRef = useRef<Remaining>(null);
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

export function StickyCountdownBar() {
  const pathname = usePathname();
  const [nextEvent, setNextEvent] = useState<NextEvent>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/public/next-event')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled) setNextEvent(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const remaining = useCountdown(nextEvent?.startDate ?? null);

  const hidden = HIDDEN_PREFIXES.some((p) => pathname?.startsWith(p));
  if (hidden || !nextEvent || !remaining) return null;

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-[#0B1426]/95 backdrop-blur"
      role="complementary"
      aria-label={`Countdown to ${nextEvent.name}`}
    >
      <a
        href={`/events/${nextEvent.slug}`}
        className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 py-2 text-white transition-colors hover:bg-white/5 sm:justify-between sm:px-6"
      >
        <span className="text-xs font-medium text-white/60 sm:text-sm">
          Counting down to <span className="text-white">{nextEvent.name}</span>
        </span>
        <span className="flex items-center gap-2 font-mono-stat text-xs font-semibold text-[#66AAFF] sm:text-sm">
          <span>{remaining.days}d</span>
          <span>{String(remaining.hours).padStart(2, '0')}h</span>
          <span>{String(remaining.minutes).padStart(2, '0')}m</span>
          <span>{String(remaining.seconds).padStart(2, '0')}s</span>
        </span>
      </a>
    </div>
  );
}
