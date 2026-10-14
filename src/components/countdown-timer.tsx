/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
'use client';

/*
 * CountdownTimer: ticks down to a real event's start date. Matches
 * allthingsai.org's ConferenceCountdownHero treatment — mono digits,
 * brand blue, dark space section.
 */

import { useSyncExternalStore } from 'react';
import { useCountdown } from '@/lib/hooks/use-countdown';

const noopSubscribe = () => () => {};

/** False on the server and during hydration, true after. */
function useHydrated(): boolean {
  return useSyncExternalStore(noopSubscribe, () => true, () => false);
}

const UNIT_LABELS = ['Days', 'Hours', 'Min', 'Sec'] as const;

interface CountdownTimerProps {
  targetDate: string; // ISO string
  eventName: string;
  /** null renders the event name as text (e.g. on the event's own page). */
  eventHref: string | null;
  /**
   * #2292: set by the server parent when the event had not started at render
   * time. The countdown then holds its space until hydration instead of
   * appearing late and shifting the layout. Left unset, nothing is reserved,
   * so an event that has already started never leaves space to collapse.
   */
  reserveSpace?: boolean;
}

export function CountdownTimer({
  targetDate,
  eventName,
  eventHref,
  reserveSpace = false,
}: CountdownTimerProps) {
  const remaining = useCountdown(targetDate);
  const hydrated = useHydrated();

  // #2292: the clock never renders on the server (no stale time in HTML), but
  // returning null there made the countdown pop in after hydration and shift
  // the hero. Until hydration, hold its space with invisible digits.
  if (!remaining && (hydrated || !reserveSpace)) return null;
  const pending = !remaining;
  const values = remaining
    ? [remaining.days, remaining.hours, remaining.minutes, remaining.seconds]
    : [0, 0, 0, 0];
  const units = UNIT_LABELS.map((label, i) => [label, values[i]] as const);

  return (
    <div className="text-center">
      <p className="mb-1 text-xs uppercase tracking-widest text-white/75">Counting down to</p>
      {eventHref ? (
        <a href={eventHref} className="mb-4 inline-block text-lg font-bold text-white hover:text-[#66AAFF] transition-colors">
          {eventName}
        </a>
      ) : (
        <p className="mb-4 text-lg font-bold text-white">{eventName}</p>
      )}
      <div
        className={`flex items-center justify-center gap-3 sm:gap-6${pending ? ' invisible' : ''}`}
        aria-hidden={pending || undefined}
        data-countdown-pending={pending || undefined}
      >
        {units.map(([label, value]) => (
          <div key={label} className="flex flex-col items-center">
            {/* Smaller than the hero's primary button on desktop: the reason to
                act, not the clock, leads (2026-09-10 review). */}
            <div className="font-mono-stat rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 text-2xl font-bold text-[#66AAFF] sm:px-4 sm:py-2 sm:text-3xl">
              {String(value).padStart(2, '0')}
            </div>
            <span className="mt-2 text-[10px] uppercase tracking-widest text-white/75 sm:text-xs">{label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
