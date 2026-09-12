'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * The track record ribbon (#1983): the last 52 weeks, one cell each, and the
 * home page's one narrative motion moment. The first time it comes into view
 * the week slots assemble, the conference week lands, and the weeks with a
 * Meetup event light up; then it stays. The server markup is the final state,
 * so with reduced motion, or without IntersectionObserver or Web Animations,
 * nothing moves.
 */

import { useEffect, useRef } from 'react';
import { monthYear, type TrackRecordWeek } from '@/components/homepage/track-record-data';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const EASE = 'cubic-bezier(0.2, 0.7, 0.2, 1)';
const SLOT_MS = 240;
const SLOT_STAGGER_MS = 14;
const LAND_MS = 420;
const LIGHT_MS = 320;
const LIGHT_STAGGER_MS = 12;

const SLOT: Keyframe[] = [
  { transform: 'scaleY(0)', opacity: 0 },
  { transform: 'scaleY(1)', opacity: 1 },
];
const LAND: Keyframe[] = [
  { transform: 'scale(1.6)', opacity: 0 },
  { transform: 'scale(1)', opacity: 1 },
];
const LIGHT: Keyframe[] = [{ opacity: 0 }, { opacity: 1 }];

/** The assembly, paused on its first frame so the ribbon waits until it is seen. */
function prepareAssembly(ribbon: HTMLElement): Animation[] {
  const cells = Array.from(ribbon.querySelectorAll<HTMLElement>('[data-ribbon-cell]'));
  if (cells.length === 0 || typeof cells[0].animate !== 'function') return [];
  const animations: Animation[] = [];
  const add = (element: Element, keyframes: Keyframe[], duration: number, delay: number) => {
    const animation = element.animate(keyframes, { duration, delay, easing: EASE, fill: 'backwards' });
    animation.pause();
    animations.push(animation);
  };
  const landAt = cells.length * SLOT_STAGGER_MS + SLOT_MS;
  const lightAt = landAt + LAND_MS;
  cells.forEach((cell, index) => {
    if (cell.dataset.weekState === 'conference') add(cell, LAND, LAND_MS, landAt);
    else add(cell, SLOT, SLOT_MS, index * SLOT_STAGGER_MS);
    const light = cell.querySelector('[data-ribbon-light]');
    if (light) add(light, LIGHT, LIGHT_MS, lightAt + index * LIGHT_STAGGER_MS);
  });
  return animations;
}

function weekSummary(week: TrackRecordWeek): string {
  const parts = [
    week.conference ? 'conference week' : null,
    week.meetupCount > 0 ? `${week.meetupCount} ${week.meetupCount === 1 ? 'event' : 'events'}` : null,
  ].filter(Boolean);
  return `Week of ${week.label}: ${parts.join(', ')}`;
}

export function TrackRecordRibbon({
  weeks,
  sentence,
}: {
  weeks: readonly TrackRecordWeek[];
  sentence: string;
}) {
  const ribbonRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const ribbon = ribbonRef.current;
    if (!ribbon || typeof IntersectionObserver === 'undefined') return undefined;
    const motion =
      typeof window.matchMedia === 'function' ? window.matchMedia(REDUCED_MOTION_QUERY) : null;
    if (motion?.matches) return undefined;
    const animations = prepareAssembly(ribbon);
    if (animations.length === 0) return undefined;

    const settle = () => {
      for (const animation of animations) animation.cancel();
    };
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        for (const animation of animations) animation.play();
      },
      { threshold: 0.35 },
    );
    const onMotionChange = (event: MediaQueryListEvent) => {
      if (!event.matches) return;
      observer.disconnect();
      settle();
    };
    observer.observe(ribbon);
    motion?.addEventListener('change', onMotionChange);
    return () => {
      observer.disconnect();
      motion?.removeEventListener('change', onMotionChange);
      settle();
    };
  }, []);

  const first = weeks[0];
  const last = weeks[weeks.length - 1];
  return (
    <div className="mt-12">
      <p className="sr-only">{sentence}</p>
      <ul className="sr-only">
        {weeks
          .filter((week) => week.conference || week.meetupCount > 0)
          .map((week) => (
            <li key={week.start}>{weekSummary(week)}</li>
          ))}
      </ul>
      <div
        ref={ribbonRef}
        aria-hidden="true"
        data-track-record-ribbon
        className="grid grid-cols-[repeat(26,minmax(0,1fr))] items-end gap-[3px] sm:grid-cols-[repeat(52,minmax(0,1fr))]"
      >
        {weeks.map((week) =>
          week.conference ? (
            <div
              key={week.start}
              data-ribbon-cell
              data-week-state="conference"
              className="h-10 origin-bottom rounded-[2px] bg-rocket-400"
            />
          ) : (
            <div
              key={week.start}
              data-ribbon-cell
              data-week-state={week.meetupCount > 0 ? 'meetup' : 'empty'}
              className="relative h-6 origin-bottom overflow-hidden rounded-[2px] bg-white/10"
            >
              {week.meetupCount > 0 ? (
                <span data-ribbon-light className="absolute inset-0 bg-[#66AAFF]" />
              ) : null}
            </div>
          ),
        )}
      </div>
      <div
        aria-hidden="true"
        className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-xs text-white/60"
      >
        <span>{first ? monthYear(first.start) : null}</span>
        <span className="flex flex-wrap gap-x-5 gap-y-1">
          <span className="inline-flex items-center gap-2">
            <span className="h-3 w-2 rounded-[2px] bg-rocket-400" />
            Conference week
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="h-3 w-2 rounded-[2px] bg-[#66AAFF]" />
            Meetup event
          </span>
        </span>
        <span>{last ? monthYear(last.start) : null}</span>
      </div>
    </div>
  );
}
