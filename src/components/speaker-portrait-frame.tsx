/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

"use client";

import { useCallback, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { personInitials } from "@/lib/person-avatar";

/**
 * Rectangular painted-portrait frame for Space Jam-quality speaker surfaces
 * (#918). Circles hide the trading-card art the brief pipeline produces;
 * this frame lets the painting bleed to the edges.
 */
export function SpeakerPortraitFrame({
  name,
  photo,
  className,
  imageClassName,
}: {
  name: string;
  photo?: string | null;
  className?: string;
  imageClassName?: string;
}) {
  const [failed, setFailed] = useState(false);

  // A photo that already 404'd during the server-rendered, pre-hydration
  // window never fires this img's onError - the browser resolved the
  // request before React attached the listener. A callback ref runs
  // synchronously as soon as the node is attached (including right after
  // hydration), so reading the native failed-image signature there catches
  // it without the cascading-render risk of setState inside a useEffect.
  const checkAlreadyFailed = useCallback((img: HTMLImageElement | null) => {
    if (img && img.complete && img.naturalWidth === 0) {
      setFailed(true);
    }
  }, []);

  if (photo && !failed) {
    return (
      // Event-managed photos can use arbitrary organizer hosts.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        ref={checkAlreadyFailed}
        src={photo}
        alt=""
        width={512}
        height={512}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={cn(
          "h-full w-full object-cover object-top",
          className,
          imageClassName,
        )}
      />
    );
  }

  return (
    <div
      role="img"
      aria-label={`${name} portrait placeholder`}
      className={cn(
        "flex h-full w-full items-center justify-center bg-[#0B1426] text-2xl font-bold tracking-wide text-[#66AAFF]",
        className,
      )}
    >
      {personInitials(name)}
    </div>
  );
}

/** Shared name-plate overlay used by trading-card speaker surfaces. */
export function SpeakerTradingCardFace({
  name,
  photo,
  subtitle,
  children,
  heading,
  className,
}: {
  name: string;
  photo?: string | null;
  subtitle?: string | null;
  children?: ReactNode;
  heading?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "relative aspect-[3/4] w-full overflow-hidden rounded-xl bg-[#0B1426] ring-1 ring-white/15",
        className,
      )}
      data-portrait="bleed"
    >
      <SpeakerPortraitFrame name={name} photo={photo} />
      <div
        aria-hidden
        className="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-[#307FE2] via-[#66AAFF] to-[#EF8B39]"
      />
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#0B1426] via-[#0B1426]/90 to-transparent px-3 pb-3 pt-16 sm:px-4 sm:pb-4">
        {heading ?? (
          <p className="text-sm font-semibold leading-tight text-white sm:text-base">
            {name}
          </p>
        )}
        {subtitle ? (
          <p className="mt-1 line-clamp-2 text-xs leading-snug text-white/70">
            {subtitle}
          </p>
        ) : null}
        {children}
      </div>
    </div>
  );
}
