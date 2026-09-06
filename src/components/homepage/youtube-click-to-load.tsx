'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Play } from 'lucide-react';
import { useState } from 'react';

const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/u;

/**
 * Privacy-preserving YouTube player boundary.
 *
 * The initial server/client render contains only first-party HTML and CSS. A
 * privacy-enhanced YouTube iframe is created only after the visitor activates
 * the real button. The canonical link remains usable when JavaScript is off.
 */
export function YouTubeClickToLoad({
  videoId,
  title,
}: {
  videoId: string;
  title: string;
}) {
  const [playing, setPlaying] = useState(false);
  if (
    typeof videoId !== 'string' ||
    !YOUTUBE_VIDEO_ID.test(videoId) ||
    typeof title !== 'string' ||
    title.trim().length === 0
  ) {
    return null;
  }

  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

  return (
    <div className="space-y-3">
      {playing ? (
        <div className="aspect-video overflow-hidden rounded-[18px] bg-black">
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0`}
            title={`${title} recording`}
            className="h-full w-full"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
            loading="lazy"
            referrerPolicy="strict-origin-when-cross-origin"
          />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setPlaying(true)}
          aria-label={`Play recording: ${title}`}
          data-session-poster="true"
          className="group flex aspect-video w-full items-center justify-center rounded-[18px] bg-space-800 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#66AAFF] focus-visible:ring-offset-2 focus-visible:ring-offset-space-900"
        >
          <span className="inline-flex items-center gap-3 rounded-full bg-white px-5 py-3 text-sm font-medium text-space-900">
            <Play aria-hidden="true" className="h-5 w-5 fill-current" />
            Play recording
          </span>
        </button>
      )}

      <a
        href={watchUrl}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Watch on YouTube: ${title} (opens in a new tab)`}
        className="inline-flex text-sm font-medium text-[#66AAFF] underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#66AAFF]"
      >
        Watch on YouTube
      </a>
    </div>
  );
}
