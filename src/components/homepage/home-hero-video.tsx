/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

'use client';

/*
 * HOME_HERO background video (#1983). The server renders the poster; this
 * mounts the video over it only after hydration, only when the viewer allows
 * motion and the viewport is wide enough, and starts playback from script
 * instead of the `autoplay` attribute. Under reduced motion nothing mounts.
 */

import { Pause, Play } from 'lucide-react';
import {
  useCallback,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useHeroReducedMotion } from '@/components/hero-background-media';

const WIDE_VIEWPORT_QUERY = '(min-width: 768px)';

function subscribeToViewport(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => undefined;
  }
  const query = window.matchMedia(WIDE_VIEWPORT_QUERY);
  query.addEventListener?.('change', onChange);
  return () => query.removeEventListener?.('change', onChange);
}

function wideViewportSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(WIDE_VIEWPORT_QUERY).matches;
}

export function HomeHeroVideo({
  videoUrl,
  posterUrl,
}: {
  videoUrl: string;
  posterUrl: string | null;
}) {
  const reducedMotion = useHeroReducedMotion();
  const wide = useSyncExternalStore(
    subscribeToViewport,
    wideViewportSnapshot,
    () => false,
  );
  const [paused, setPaused] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const regionId = useId();

  const attemptPlay = useCallback((element: HTMLVideoElement) => {
    try {
      const result = element.play() as Promise<void> | undefined;
      if (result && typeof result.then === 'function') {
        void result.then(
          () => setPaused(false),
          () => setPaused(true),
        );
      }
    } catch {
      setPaused(true);
    }
  }, []);

  const setVideoRef = useCallback(
    (element: HTMLVideoElement | null) => {
      videoRef.current = element;
      if (!element) return;
      element.muted = true;
      attemptPlay(element);
    },
    [attemptPlay],
  );

  if (reducedMotion || !wide) return null;

  const toggle = () => {
    const element = videoRef.current;
    if (!element) return;
    if (paused) {
      attemptPlay(element);
    } else {
      element.pause();
      setPaused(true);
    }
  };
  const action = paused ? 'Resume motion' : 'Pause motion';

  return (
    <>
      <div id={regionId} className="absolute inset-0" aria-hidden="true">
        <video
          ref={setVideoRef}
          className="absolute inset-0 h-full w-full object-cover"
          muted
          loop
          playsInline
          preload="metadata"
          poster={posterUrl ?? undefined}
          tabIndex={-1}
        >
          <source src={videoUrl} />
        </video>
      </div>
      <button
        type="button"
        onClick={toggle}
        aria-pressed={paused}
        aria-controls={regionId}
        className="absolute right-4 top-4 z-20 inline-flex min-h-11 items-center gap-2 rounded-full border border-white/20 bg-space-900/80 px-4 text-xs font-medium text-white/90 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
      >
        {paused ? (
          <Play className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Pause className="h-4 w-4" aria-hidden="true" />
        )}
        {action}
      </button>
    </>
  );
}
