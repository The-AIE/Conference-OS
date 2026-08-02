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

import { useCountdown } from '@/lib/hooks/use-countdown';

interface CountdownTimerProps {
  targetDate: string; // ISO string
  eventName: string;
  eventHref: string;
}

export function CountdownTimer({ targetDate, eventName, eventHref }: CountdownTimerProps) {
  const remaining = useCountdown(targetDate);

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
