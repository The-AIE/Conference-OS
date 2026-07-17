/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

/*
 * CountdownTimer: ticks down to a real event's start date. Matches
 * allthingsai.org's ConferenceCountdownHero treatment — mono digits,
 * brand blue, dark space section.
 */

import { useCallback, useRef, useSyncExternalStore } from 'react';

interface CountdownTimerProps {
  targetDate: string; // ISO string
  eventName: string;
  eventHref: string;
}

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

// Ticks once a second; subscribing to a plain interval via
// useSyncExternalStore (rather than useEffect + setState) is the React-
// recommended pattern for an external, time-based data source like a clock.
function subscribe(callback: () => void) {
  const id = setInterval(callback, 1000);
  return () => clearInterval(id);
}

export function CountdownTimer({ targetDate, eventName, eventHref }: CountdownTimerProps) {
  // useSyncExternalStore requires getSnapshot to return a referentially
  // stable value when nothing has actually changed — getRemaining() builds a
  // fresh object every call, which (without this cache) makes React think
  // the store changes on every single check and spin into an infinite
  // render loop (React error #185, "Maximum update depth exceeded"). This
  // only surfaced in a real browser (Playwright/CI), never in a plain curl
  // check, since curl never executes the client-side render.
  const cacheRef = useRef<Remaining>(null);
  const initializedRef = useRef(false);
  const getSnapshot = useCallback(() => {
    const next = getRemaining(targetDate);
    if (initializedRef.current && remainingEqual(cacheRef.current, next)) {
      return cacheRef.current;
    }
    initializedRef.current = true;
    cacheRef.current = next;
    return next;
  }, [targetDate]);
  // Server snapshot is always null so the server-rendered HTML has no live
  // clock in it; the real countdown fills in after the client subscribes.
  const getServerSnapshot = useCallback(() => null, []);
  const remaining = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  if (!remaining) return null;

  const units: Array<[string, number]> = [
    ['Days', remaining.days],
    ['Hours', remaining.hours],
    ['Min', remaining.minutes],
    ['Sec', remaining.seconds],
  ];

  return (
    <div className="text-center">
      <p className="mb-1 text-xs uppercase tracking-widest text-white/55">Counting down to</p>
      <a href={eventHref} className="mb-6 inline-block text-lg font-bold text-white hover:text-[#66AAFF] transition-colors">
        {eventName}
      </a>
      <div className="flex items-center justify-center gap-3 sm:gap-6">
        {units.map(([label, value]) => (
          <div key={label} className="flex flex-col items-center">
            <div className="font-mono-stat rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 text-2xl font-bold text-[#66AAFF] sm:px-5 sm:py-3 sm:text-4xl">
              {String(value).padStart(2, '0')}
            </div>
            <span className="mt-2 text-[10px] uppercase tracking-widest text-white/55 sm:text-xs">{label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
