'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  Children,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

/*
 * Horizontal showcase for cards (speakers, sessions, photos). The visitor drives it: swipe or
 * trackpad on the snap track, previous/next buttons, or arrow keys once the region has focus.
 * Nothing moves by itself, so there is no pause control to provide (WCAG 2.2.2) and reduced
 * motion only swaps smooth scrolling for an instant jump. When every card already fits, the
 * controls and edge fades disappear and the row reads as a plain list.
 */

export type ShowcaseTone = 'dark' | 'light';

type Edges = { atStart: boolean; atEnd: boolean; progress: number; overflow: boolean };

const INITIAL_EDGES: Edges = { atStart: true, atEnd: true, progress: 0, overflow: false };

function measure(el: HTMLElement): Edges {
  const max = el.scrollWidth - el.clientWidth;
  if (max <= 1) return INITIAL_EDGES;
  // RTL documents report a negative scrollLeft; the magnitude is what the bar shows.
  const left = Math.abs(el.scrollLeft);
  return {
    atStart: left <= 1,
    atEnd: left >= max - 1,
    progress: Math.min(1, Math.max(0, left / max)),
    overflow: true,
  };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

const BUTTON_TONE: Record<ShowcaseTone, string> = {
  dark: 'border-white/20 bg-white/5 text-white hover:bg-white/15 focus-visible:outline-white disabled:text-white/30',
  light:
    'border-stone-300 bg-white text-stone-800 hover:bg-stone-100 focus-visible:outline-stone-700 disabled:text-stone-300',
};

const BAR_TONE: Record<ShowcaseTone, { rail: string; thumb: string }> = {
  dark: { rail: 'bg-white/10', thumb: 'bg-white/70' },
  light: { rail: 'bg-stone-200', thumb: 'bg-stone-700' },
};

export function ShowcaseScroller({
  children,
  label,
  tone = 'dark',
  itemClassName = 'w-44 sm:w-52 lg:w-60',
}: {
  children?: ReactNode;
  /** Accessible name for the scroll region, e.g. "Featured speakers". */
  label: string;
  tone?: ShowcaseTone;
  /** Width classes for each card. Cards never shrink, so set a width. */
  itemClassName?: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const frame = useRef<number | null>(null);
  const [edges, setEdges] = useState<Edges>(INITIAL_EDGES);
  const items = Children.toArray(children);

  const sync = useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    const next = measure(el);
    setEdges((prev) =>
      prev.atStart === next.atStart &&
      prev.atEnd === next.atEnd &&
      prev.overflow === next.overflow &&
      Math.abs(prev.progress - next.progress) < 0.005
        ? prev
        : next,
    );
  }, []);

  const scheduleSync = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = window.requestAnimationFrame(() => {
      frame.current = null;
      sync();
    });
  }, [sync]);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    scheduleSync();
    const observer =
      typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleSync) : null;
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [scheduleSync, items.length]);

  const page = useCallback((direction: -1 | 1) => {
    const el = trackRef.current;
    if (!el) return;
    el.scrollBy({
      left: direction * Math.max(160, el.clientWidth * 0.85),
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }, []);

  if (items.length === 0) return null;

  // Fade only the edge that hides more cards, so the first card is never dimmed at rest.
  const fadeStart = edges.overflow && !edges.atStart ? 'transparent' : 'black';
  const fadeEnd = edges.overflow && !edges.atEnd ? 'transparent' : 'black';
  const bar = BAR_TONE[tone];
  const thumbWidth = 0.28;

  return (
    <div data-showcase-scroller data-overflow={edges.overflow ? 'true' : 'false'}>
      <div
        ref={trackRef}
        role="region"
        aria-label={label}
        tabIndex={0}
        onScroll={scheduleSync}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          page(event.key === 'ArrowLeft' ? -1 : 1);
        }}
        className="flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain scroll-smooth -m-4 p-4 scroll-p-4 [-ms-overflow-style:none] [scrollbar-width:none] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-nebula-400 [mask-image:var(--showcase-mask)] focus-within:[mask-image:none] motion-reduce:scroll-auto [&::-webkit-scrollbar]:hidden"
        style={{
          '--showcase-mask': `linear-gradient(90deg, ${fadeStart}, black 6%, black 94%, ${fadeEnd})`,
        } as React.CSSProperties}
      >
        <ul className="flex w-max gap-4 sm:gap-5">
          {items.map((child, index) => (
            <li key={index} className={`shrink-0 snap-start ${itemClassName}`}>
              {child}
            </li>
          ))}
        </ul>
      </div>
      {items.length > 1 ? (
        <div data-showcase-controls aria-hidden={!edges.overflow} style={{ visibility: edges.overflow ? 'visible' : 'hidden' }} className="mt-5 flex h-11 items-center gap-4">
          <div
            aria-hidden="true"
            className={`relative h-1 flex-1 overflow-hidden rounded-full ${bar.rail}`}
          >
            <div
              className={`absolute inset-y-0 rounded-full ${bar.thumb}`}
              style={{
                width: `${thumbWidth * 100}%`,
                left: `${edges.progress * (1 - thumbWidth) * 100}%`,
              }}
            />
          </div>
          <div className="flex shrink-0 gap-2">
            {([-1, 1] as const).map((direction) => {
              const disabled = direction === -1 ? edges.atStart : edges.atEnd;
              const Icon = direction === -1 ? ChevronLeft : ChevronRight;
              return (
                <button
                  key={direction}
                  type="button"
                  onClick={() => page(direction)}
                  disabled={disabled}
                  aria-label={
                    direction === -1 ? `Previous ${label}` : `More ${label}`
                  }
                  className={`inline-flex h-11 w-11 items-center justify-center rounded-full border transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed ${BUTTON_TONE[tone]}`}
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
