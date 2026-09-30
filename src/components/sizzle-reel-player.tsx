/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

'use client';

import { useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { Play } from 'lucide-react';

export type SizzleReelPlayerProps = {
  videoUrl: string;
  posterUrl?: string | null;
  /** Classes for the 16:9 frame (border, radius, background). */
  frameClassName: string;
  /** Computed on the server with `mediaSrcAllowsUrl(videoUrl)`. */
  playInline: boolean;
};

/**
 * Click-to-play sizzle reel that plays inline. Only the poster loads until
 * the visitor clicks, so the film never competes with LCP. The play control
 * is a real link to the file, so without JavaScript it still reaches the
 * video; with JavaScript the click swaps the poster for an embedded player.
 * When `playInline` is false (the server found the URL is not allowed by CSP
 * `media-src`, see `mediaSrcAllowsUrl`), it keeps the new-tab link instead.
 */
export function SizzleReelPlayer({
  videoUrl,
  posterUrl,
  frameClassName,
  playInline,
}: SizzleReelPlayerProps) {
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (playing) videoRef.current?.focus();
  }, [playing]);

  if (playing) {
    return (
      <div className={frameClassName}>
        <video
          ref={videoRef}
          src={videoUrl}
          poster={posterUrl ?? undefined}
          controls
          autoPlay
          playsInline
          preload="auto"
          aria-label="Sizzle reel"
          onError={() => setFailed(true)}
          className="absolute inset-0 h-full w-full bg-black object-contain"
        />
        {failed ? (
          // If the browser cannot load the file inline, keep a way to reach it.
          <a
            href={videoUrl}
            className="absolute inset-0 flex items-center justify-center bg-black/80 text-base font-semibold text-white underline"
          >
            Open the video
          </a>
        ) : null}
      </div>
    );
  }

  const inline = playInline;

  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    // Let modified clicks (new tab/window) behave like a normal link.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    setPlaying(true);
  };

  return (
    <a
      href={videoUrl}
      onClick={inline ? onClick : undefined}
      target={inline ? undefined : '_blank'}
      rel={inline ? undefined : 'noopener noreferrer'}
      className={frameClassName}
      aria-label={inline ? 'Play sizzle reel' : 'Play sizzle reel (opens in a new tab)'}
    >
      {posterUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={posterUrl}
          alt=""
          className="absolute inset-0 h-full w-full object-cover opacity-60 motion-safe:transition-opacity motion-safe:group-hover:opacity-75"
        />
      ) : null}
      <span className="absolute inset-0 flex items-center justify-center">
        <span className="flex h-20 w-20 items-center justify-center rounded-full bg-white/95 text-space-900 shadow-[0_0_0_12px_rgba(255,255,255,0.09)] motion-safe:transition-transform motion-safe:group-hover:scale-105">
          <Play className="h-8 w-8 translate-x-0.5" fill="currentColor" />
        </span>
      </span>
    </a>
  );
}
