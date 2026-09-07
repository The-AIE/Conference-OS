/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

"use client";

import { useEffect, useRef, type SyntheticEvent } from "react";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const TESTIMONIAL_VIDEO_SELECTOR = "video[data-testimonial-video]";

export interface TestimonialVideoProps {
  testimonialId: string;
  authorName: string;
  src: string;
  contentType: "video/mp4" | "video/webm" | "video/quicktime";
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
  contentType,
  captionsSrc,
  posterSrc,
}: TestimonialVideoProps) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }

    const query = window.matchMedia(REDUCED_MOTION_QUERY);
    const handleChange = (event: MediaQueryListEvent) => {
      if (event.matches) pauseVideo(videoRef.current);
    };

    if (typeof query.addEventListener === "function") {
      query.addEventListener("change", handleChange);
      return () => query.removeEventListener("change", handleChange);
    }
    query.addListener(handleChange);
    return () => query.removeListener(handleChange);
  }, []);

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
      className="aspect-video w-full rounded-[14px] bg-black object-cover"
    >
      <source src={src} type={contentType} />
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
