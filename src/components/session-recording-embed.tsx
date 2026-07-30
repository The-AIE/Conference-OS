/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared session recording surface (#915): YouTube/Vimeo embed with a
 * thumbnail/play affordance fallback for other hosts. Used on the public
 * recap page and the virtual-session "session ended" panel so both stay
 * consistent without inventing a new player.
 */

import { PlayCircle } from 'lucide-react';

// YouTube IDs are always 11 chars of [A-Za-z0-9_-]; Vimeo IDs are numeric.
// Validate after extraction so a malformed/hostile recordingUrl can never
// smuggle extra characters into the iframe `src` we build below.
const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_ID_PATTERN = /^\d+$/;

function youtubeVideoId(url: string): string | null {
  let raw: string | null = null;
  if (url.includes('youtu.be/')) {
    raw = url.split('youtu.be/')[1]?.split(/[?#]/)[0] || null;
  } else {
    raw = url.match(/[?&]v=([^&]+)/)?.[1] || null;
  }
  return raw && YOUTUBE_ID_PATTERN.test(raw) ? raw : null;
}

function vimeoVideoId(url: string): string | null {
  const raw = url.match(/vimeo\.com\/(\d+)/)?.[1] || null;
  return raw && VIMEO_ID_PATTERN.test(raw) ? raw : null;
}

function youtubeThumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

export function SessionRecordingEmbed({
  url,
  title = 'Session recording',
  platform = null,
  compact = false,
}: {
  url: string;
  title?: string;
  platform?: string | null;
  /** Compact play-card (virtual session panel) vs full embed (recap expand). */
  compact?: boolean;
}) {
  const isYoutube =
    platform === 'youtube' || url.includes('youtube.com') || url.includes('youtu.be');
  const isVimeo = platform === 'vimeo' || url.includes('vimeo.com');

  if (isYoutube) {
    const videoId = youtubeVideoId(url);
    if (!videoId) {
      return (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 font-medium text-nebula-600 underline hover:text-nebula-700"
        >
          <PlayCircle className="h-5 w-5 shrink-0" aria-hidden />
          Watch Recording
        </a>
      );
    }

    if (compact) {
      return (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="group relative block overflow-hidden rounded-lg border border-gray-200 bg-gray-900 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
          aria-label={`Watch recording: ${title}`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={youtubeThumbnailUrl(videoId)}
            alt=""
            className="aspect-video w-full object-cover opacity-90 transition-opacity group-hover:opacity-100"
          />
          <span className="absolute inset-0 flex items-center justify-center bg-black/30 transition-colors group-hover:bg-black/40">
            <span className="inline-flex items-center gap-2 rounded-full bg-white/95 px-4 py-2 text-sm font-semibold text-gray-900 shadow-md">
              <PlayCircle className="h-5 w-5 text-nebula-600" aria-hidden />
              Watch Recording
            </span>
          </span>
        </a>
      );
    }

    return (
      <div className="aspect-video overflow-hidden rounded-lg">
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${videoId}`}
          className="h-full w-full"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
          title={title}
        />
      </div>
    );
  }

  if (isVimeo) {
    const videoId = vimeoVideoId(url);
    if (!videoId) {
      return (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 font-medium text-nebula-600 underline hover:text-nebula-700"
        >
          <PlayCircle className="h-5 w-5 shrink-0" aria-hidden />
          Watch Recording
        </a>
      );
    }

    if (compact) {
      return (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="group flex aspect-video items-center justify-center overflow-hidden rounded-lg border border-gray-200 bg-gray-900 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
          aria-label={`Watch recording: ${title}`}
        >
          <span className="inline-flex items-center gap-2 rounded-full bg-white/95 px-4 py-2 text-sm font-semibold text-gray-900 shadow-md transition-transform group-hover:scale-[1.02]">
            <PlayCircle className="h-5 w-5 text-nebula-600" aria-hidden />
            Watch Recording
          </span>
        </a>
      );
    }

    return (
      <div className="aspect-video overflow-hidden rounded-lg">
        <iframe
          src={`https://player.vimeo.com/video/${videoId}?dnt=1`}
          className="h-full w-full"
          allow="autoplay; fullscreen; picture-in-picture"
          allowFullScreen
          title={title}
        />
      </div>
    );
  }

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-2 rounded-lg border border-nebula-200 bg-nebula-50 px-4 py-3 font-medium text-nebula-700 transition-colors hover:bg-nebula-100 hover:text-nebula-800"
      aria-label={`Watch recording: ${title}`}
    >
      <PlayCircle className="h-5 w-5 shrink-0" aria-hidden />
      Watch Recording
    </a>
  );
}
