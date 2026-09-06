/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

'use client';

/*
 * HeroBackgroundMedia (#1182): a full-bleed, decorative hero BACKGROUND —
 * either a still image or an autoplaying muted/looped video — that fills its
 * nearest positioned ancestor and sits behind the hero content.
 *
 * Design posture (matches the existing sizzle-reel handling, extended to a
 * true background):
 *  - Progressive enhancement. The server and the first client paint render
 *    the STILL (poster ?? image) as a plain <img>, so a legible frame exists
 *    with no JavaScript, before hydration, and while the video is still
 *    fetching. The video is only mounted afterwards, on top, when it is safe.
 *  - Reduced motion wins. If the viewer requests `prefers-reduced-motion:
 *    reduce`, the video is never mounted — they keep the still. This is
 *    re-checked live, so toggling the OS setting updates the hero.
 *  - Mobile bandwidth. On narrow viewports, or when the browser advertises a
 *    data-saver / very slow connection, the video is not mounted either — a
 *    hero video is never forced down a phone's data plan. The still carries
 *    those viewers.
 *  - Decorative media, operable control. The moving region stays aria-hidden
 *    and non-focusable while its adjacent pause/resume button remains visible
 *    and keyboard-operable. A legibility scrim keeps hero text readable.
 *
 * Renders null when nothing is configured, so callers can drop it in
 * unconditionally and keep their own default background when it is empty.
 */

import { Pause, Play } from 'lucide-react';
import {
  useCallback,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

export type HeroBackgroundMediaProps = {
  /** Static background image (shown on its own, and as the video's still). */
  imageUrl?: string | null;
  /** Background video; autoplays muted/looped only when motion + network allow. */
  videoUrl?: string | null;
  /** Explicit video still; falls back to `imageUrl` when unset. */
  posterUrl?: string | null;
  /**
   * Below this viewport width (px) the video is suppressed and the still is
   * shown, so phones are never sent a hero-sized video. Default 768.
   */
  videoMinWidth?: number;
  /** Extra classes on the object-cover media elements. */
  className?: string;
  /**
   * Legibility scrim over the media. Override per surface; the default is a
   * dark top-and-bottom gradient tuned for white hero text on a dark ground.
   */
  overlayClassName?: string;
};

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function subscribeToReducedMotion(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => undefined;
  }
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  if (typeof query.addEventListener === 'function') {
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }
  query.addListener(onChange);
  return () => query.removeListener(onChange);
}

function reducedMotionSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/**
 * Shared live preference for every hero motion source. The server snapshot is
 * deliberately still so SSR/no-JS always exposes a stable poster/first slide.
 */
export function useHeroReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeToReducedMotion,
    reducedMotionSnapshot,
    () => true,
  );
}

export function HeroMotionControl({
  paused,
  controls,
  onToggle,
}: {
  paused: boolean;
  controls: string;
  onToggle: () => void;
}) {
  const action = paused ? 'Resume motion' : 'Pause motion';

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={paused}
      aria-controls={controls}
      title={action}
      className="absolute bottom-4 right-4 z-20 inline-flex h-9 items-center justify-center gap-2 rounded-full border border-white/20 bg-space-900/80 px-3 text-white/80 transition-colors hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
    >
      {paused ? (
        <Play className="h-4 w-4" aria-hidden="true" />
      ) : (
        <Pause className="h-4 w-4" aria-hidden="true" />
      )}
      <span className="text-xs font-semibold">{action}</span>
    </button>
  );
}

/** Conservative "don't autoplay a heavy video here" check for constrained links. */
function isConstrainedNetwork(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }
  ).connection;
  if (!conn) return false;
  if (conn.saveData) return true;
  return conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g';
}

/**
 * Whether the autoplay video may mount right now. Read from the browser via
 * useSyncExternalStore rather than an effect-driven setState, so it is correct
 * on the first client render, re-evaluates when the connection or viewport
 * changes, and renders the still (never the video) during SSR. Motion preference
 * is intentionally handled by the shared hero controller instead.
 */
function useVideoAllowed(hasVideo: boolean, minWidth: number): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    if (typeof window === 'undefined') return () => {};
    // Also react to the connection degrading mid-session (e.g. fast → 2g /
    // data-saver toggled on): getSnapshot re-reads navigator.connection, so we
    // must be woken when it fires 'change' or the video keeps downloading.
    const connection = (
      navigator as Navigator & {
        connection?: {
          addEventListener?: (t: string, l: () => void) => void;
          removeEventListener?: (t: string, l: () => void) => void;
        };
      }
    ).connection;
    window.addEventListener('resize', onChange);
    connection?.addEventListener?.('change', onChange);
    return () => {
      window.removeEventListener('resize', onChange);
      connection?.removeEventListener?.('change', onChange);
    };
  }, []);

  const getSnapshot = useCallback(() => {
    if (!hasVideo) return false;
    return (
      !isConstrainedNetwork() &&
      (typeof window === 'undefined' || window.innerWidth >= minWidth)
    );
  }, [hasVideo, minWidth]);

  // Server (and the hydration pass) always start on the still.
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

export function HeroBackgroundMedia({
  imageUrl,
  videoUrl,
  posterUrl,
  videoMinWidth = 768,
  className = '',
  overlayClassName = 'bg-gradient-to-b from-black/40 via-black/10 to-black/60',
}: HeroBackgroundMediaProps) {
  const still = (posterUrl?.trim() || imageUrl?.trim()) || null;
  const video = videoUrl?.trim() || null;

  const videoAllowed = useVideoAllowed(Boolean(video), videoMinWidth);
  const reducedMotion = useHeroReducedMotion();
  const [manuallyPaused, setManuallyPaused] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const motionRegionId = useId();
  const showVideo = videoAllowed && !reducedMotion;
  const setVideoRef = useCallback((element: HTMLVideoElement | null) => {
    videoRef.current = element;
    if (element) element.muted = true;
  }, []);

  const toggleVideo = () => {
    const element = videoRef.current;
    if (!element) return;

    if (!manuallyPaused) {
      element.pause();
      setManuallyPaused(true);
      return;
    }

    let playResult: Promise<void> | undefined;
    try {
      // Older browsers may return void even though the current DOM type is a
      // Promise. Keep the button paused until an async attempt actually wins.
      playResult = element.play() as Promise<void> | undefined;
    } catch {
      return;
    }

    if (!playResult || typeof playResult.then !== 'function') {
      setManuallyPaused(false);
      return;
    }

    void playResult.then(
      () => setManuallyPaused(false),
      () => setManuallyPaused(true),
    );
  };

  if (!still && !video) return null;

  const mediaClass =
    `absolute inset-0 h-full w-full object-cover ${className}`.trim();

  return (
    <div className="absolute inset-0 overflow-hidden">
      <div id={motionRegionId} className="absolute inset-0" aria-hidden="true">
        {still ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={still} alt="" className={mediaClass} />
        ) : null}
        {showVideo && video ? (
          <video
            className={mediaClass}
            autoPlay={!manuallyPaused}
            muted
            loop
            playsInline
            // preload metadata only: the file is not fully fetched until it plays,
            // and it is never mounted at all under reduced motion / small screens.
            preload="metadata"
            poster={still ?? undefined}
            tabIndex={-1}
            // Belt and braces for browsers that ignore the muted attribute.
            ref={setVideoRef}
          >
            <source src={video} />
          </video>
        ) : null}
        <div className={`absolute inset-0 ${overlayClassName}`.trim()} />
      </div>
      {showVideo ? (
        <HeroMotionControl
          paused={manuallyPaused}
          controls={motionRegionId}
          onToggle={toggleVideo}
        />
      ) : null}
    </div>
  );
}
