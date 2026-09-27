'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Play } from 'lucide-react';
import { useState } from 'react';
import { isYoutubeId, youtubeThumbnailUrl } from '@/lib/recording-event';

/**
 * Click-to-play YouTube player for recording-backed event pages. The first
 * render is the thumbnail plus a real button; the privacy-enhanced
 * youtube-nocookie iframe (already in the CSP frame-src) is created only when
 * the visitor presses Play, so the video never competes with LCP.
 */
export function RecordingPlayer({
  videoId,
  title,
  posterUrl,
}: {
  videoId: string;
  title: string;
  /** Defaults to the YouTube hqdefault thumbnail. */
  posterUrl?: string | null;
}) {
  const [playing, setPlaying] = useState(false);
  if (!isYoutubeId(videoId)) return null;

  if (playing) {
    return (
      <div className="aspect-video overflow-hidden rounded-2xl bg-black">
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0`}
          title={`${title} (recording)`}
          className="h-full w-full"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
        />
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => setPlaying(true)}
      aria-label={`Play recording: ${title}`}
      data-testid="recording-player-poster"
      className="group relative block aspect-video w-full overflow-hidden rounded-2xl border border-white/10 bg-space-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-300 focus-visible:ring-offset-2 focus-visible:ring-offset-space-900"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={posterUrl?.trim() || youtubeThumbnailUrl(videoId)}
        alt=""
        className="absolute inset-0 h-full w-full object-cover opacity-80 motion-safe:transition-opacity motion-safe:group-hover:opacity-95"
      />
      <span className="absolute inset-0 flex items-center justify-center bg-black/30">
        <span className="inline-flex items-center gap-3 rounded-full bg-white px-6 py-3 text-base font-semibold text-space-900 shadow-lg motion-safe:transition-transform motion-safe:group-hover:scale-105">
          <Play aria-hidden="true" className="h-5 w-5 fill-current" />
          Play recording
        </span>
      </span>
    </button>
  );
}
