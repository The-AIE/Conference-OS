"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Children, isValidElement, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useReducedMotion } from "@/lib/hooks/use-reduced-motion";

type Axis = { sign: number; fromEnd: boolean; rtl: boolean };
type Edges = { start: boolean; end: boolean; progress: number; overflow: boolean; };
const INITIAL: Edges = { start: true, end: true, progress: 0, overflow: false };

// RTL engines expose negative, positive descending, or positive ascending offsets.
// Probe a detached-from-layout box, never the user's scroll position.
function scrollAxis(element: HTMLElement): Axis {
  if (getComputedStyle(element).direction !== "rtl") return { sign: 1, fromEnd: false, rtl: false };
  const probe = document.createElement("div");
  probe.dir = "rtl";
  probe.style.cssText = "position:absolute;visibility:hidden;width:1px;height:1px;overflow:scroll;top:-9999px";
  const content = document.createElement("div");
  content.style.cssText = "width:2px;height:2px";
  probe.append(content);
  document.body.append(probe);
  const fromEnd = probe.scrollLeft > 0;
  probe.scrollLeft = 1;
  const sign = fromEnd || probe.scrollLeft === 0 ? -1 : 1;
  probe.remove();
  return { sign, fromEnd, rtl: true };
}

export function ShowcaseScroller({
  children,
  label,
}: {
  children?: ReactNode;
  label: string;
}) {
  const reduced = useReducedMotion();
  const items = Children.toArray(children);
  const track = useRef<HTMLDivElement>(null);
  const pointerFocus = useRef(false);
  const frame = useRef<number | null>(null);
  const axis = useRef<Axis>({ sign: 1, fromEnd: false, rtl: false });
  const [edges, setEdges] = useState(INITIAL);
  const state = useCallback((element: HTMLElement) => {
    if ((getComputedStyle(element).direction === "rtl") !== axis.current.rtl) axis.current = scrollAxis(element);
    const max = element.scrollWidth - element.clientWidth;
    const offset = (element.scrollLeft - (axis.current.fromEnd ? max : 0)) * axis.current.sign;
    return { max, offset, edges: max <= 1 ? INITIAL : { start: offset <= 1, end: offset >= max - 1, progress: Math.min(1, Math.max(0, offset / max)), overflow: true, } };
  }, []);
  const sync = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const element = track.current;
      if (!element) return;
      const { edges: next } = state(element);
      setEdges((previous) => Object.keys(next).every( (key) => previous[key as keyof Edges] === next[key as keyof Edges], ) ? previous : next, );
    });
  }, [state]);

  useEffect(() => {
    const element = track.current;
    if (!element) return;
    axis.current = scrollAxis(element);
    sync();
    const direction = new MutationObserver(sync);
    for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement)
      direction.observe(ancestor, { attributes: true, attributeFilter: ["dir", "class", "style"] });
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(sync) : null;
    observer?.observe(element);
    if (element.firstElementChild) observer?.observe(element.firstElementChild);
    if (!observer) window.addEventListener("resize", sync);
    return () => { direction.disconnect(); observer?.disconnect(); if (!observer) window.removeEventListener("resize", sync); if (frame.current !== null) cancelAnimationFrame(frame.current); frame.current = null; };
  }, [sync, items.length]);

  function page(direction: -1 | 1) {
    const element = track.current;
    if (!element) return;
    const { max, offset } = state(element);
    if (max <= 1 || (direction === -1 ? offset <= 1 : offset >= max - 1)) return;
    const list = element.firstElementChild;
    const first = list?.children[0]?.getBoundingClientRect();
    const second = list?.children[1]?.getBoundingClientRect();
    // Advance at most one card so snapping cannot skip a partially visible card.
    const stride = first && second ? Math.abs(second.left - first.left) : 0;
    const distance = Math.min( stride || Infinity, Math.max(160, element.clientWidth * 0.85), );
    element.scrollBy({ left: direction * axis.current.sign * distance, behavior: reduced ? "instant" : "smooth", });
  }

  if (items.length === 0) return null;
  return (
    <div data-showcase-scroller className="min-w-0">
      <div
        ref={track}
        role="region"
        aria-label={label}
        tabIndex={0}
        onScroll={sync}
        onPointerDownCapture={() => {
          pointerFocus.current = true;
        }}
        onClickCapture={() => { pointerFocus.current = false; }}
        onPointerCancelCapture={() => { pointerFocus.current = false; }}
        onKeyDownCapture={() => { pointerFocus.current = false; }}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) pointerFocus.current = false;
        }}
        onFocus={(event) => {
          if (pointerFocus.current || event.target === event.currentTarget) return;
          event.target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant", });
        }}
        onKeyDown={(event) => {
          if ( event.target !== event.currentTarget || !["ArrowLeft", "ArrowRight"].includes(event.key) ) return;
          event.preventDefault();
          state(event.currentTarget);
          const forward = axis.current.rtl ? event.key === "ArrowLeft" : event.key === "ArrowRight";
          page(forward ? 1 : -1);
        }}
        className="overflow-x-auto overscroll-x-contain snap-x snap-mandatory p-6 scroll-p-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white"
      >
        <ul className="flex w-max gap-4 sm:gap-5">
          {items.map((child, index) => (
            <li
              key={isValidElement(child) ? child.key : index}
              className="w-44 shrink-0 snap-start sm:w-52 lg:w-60"
            >
              {child}
            </li>
          ))}
        </ul>
      </div>
      <div
        data-showcase-controls
        aria-hidden={!edges.overflow}
        style={{ visibility: edges.overflow ? "visible" : "hidden" }}
        className="mt-2 flex h-11 items-center gap-4 px-1"
      >
        <div
          data-scroll-position
          aria-hidden="true"
          className="relative h-1 flex-1 rounded-full bg-white/10"
        >
          <div
            className="absolute inset-y-0 w-[28%] rounded-full bg-white/70"
            style={{ insetInlineStart: `${edges.progress * 72}%` }}
          />
        </div>
        {([-1, 1] as const).map((direction) => {
          const Icon = direction === -1 ? ChevronLeft : ChevronRight;
          return (
            <button
              key={direction}
              type="button"
              aria-label={`${direction === -1 ? "Previous" : "Next"} ${label}`}
              aria-disabled={direction === -1 ? edges.start : edges.end}
              onClick={() => page(direction)}
              className="inline-flex h-11 w-11 min-h-[45px] min-w-[45px] shrink-0 items-center justify-center rounded-full border border-white/20 text-white hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white aria-disabled:cursor-not-allowed aria-disabled:text-white/30"
            >
              <Icon className="h-5 w-5 rtl:rotate-180" aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </div>
  );
}
