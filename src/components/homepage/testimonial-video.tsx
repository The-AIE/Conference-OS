/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

"use client";

import { useEffect, useRef, type SyntheticEvent } from "react";

import { useReducedMotion } from "@/lib/hooks/use-reduced-motion";
const TESTIMONIAL_VIDEO_SELECTOR = "video[data-testimonial-video]";

export interface TestimonialVideoProps {
  testimonialId: string;
  authorName: string;
  src: string;
  captionsSrc: string;
  posterSrc: string | null;
}

function pauseVideo(video: HTMLVideoElement | null): void {
  try {
    video?.pause();
  } catch {
    // A failed media control must not break the rest of the homepage.
  }
}

export function TestimonialVideo({
  testimonialId,
  authorName,
  src,
  captionsSrc,
  posterSrc,
}: TestimonialVideoProps) {
  const videoRef = useRef<HTMLVideoElement>(null);

  const reduced = useReducedMotion();
  const previous = useRef(reduced);
  useEffect(() => {
    if (reduced && !previous.current) pauseVideo(videoRef.current);
    previous.current = reduced;
  }, [reduced]);

  const handlePlay = (event: SyntheticEvent<HTMLVideoElement>) => {
    const active = event.currentTarget;
    for (const candidate of document.querySelectorAll<HTMLVideoElement>(
      TESTIMONIAL_VIDEO_SELECTOR,
    )) {
      if (candidate !== active) pauseVideo(candidate);
    }
  };

  return (
    <video
      ref={videoRef}
      aria-label={`Video testimonial from ${authorName}`}
      controls
      crossOrigin="anonymous"
      data-testimonial-video={testimonialId}
      onPlay={handlePlay}
      playsInline
      poster={posterSrc ?? undefined}
      preload="none"
      src={src}
      className="aspect-video w-full rounded-[14px] bg-black object-cover"
    >
      <track
        default
        kind="captions"
        label="English captions"
        src={captionsSrc}
        srcLang="en"
      />
      Your browser does not support inline video.
    </video>
  );
}
