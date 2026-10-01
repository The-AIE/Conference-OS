/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { SizzleReelPlayer } from '@/components/sizzle-reel-player';
import { mediaSrcAllowsUrl } from '@/lib/security-headers';

export type SizzleReelProps = {
  videoUrl: string;
  posterUrl?: string | null;
  /** Optional eyebrow above the heading. */
  eyebrow?: string;
  /** Full section heading text. */
  heading?: string;
  /** Dark (homepage) vs light (event landing) chrome. */
  tone?: 'dark' | 'light';
  className?: string;
};

/**
 * Click-to-play sizzle reel that plays inline — only the poster loads until
 * the click, so the film never competes with LCP. Matches the org homepage pattern in
 * `src/app/(public)/page.tsx`; reusable for per-event pages (#917).
 *
 * Returns null when videoUrl is empty so callers can pass optional data
 * without a separate guard.
 */
export function SizzleReel({
  videoUrl,
  posterUrl,
  eyebrow = 'Thirty seconds',
  heading = 'What it actually feels like',
  tone = 'dark',
  className = '',
}: SizzleReelProps) {
  const url = videoUrl.trim();
  if (!url) return null;

  const isDark = tone === 'dark';
  const sectionClass = isDark
    ? 'border-b border-white/10 bg-space-900 py-16 sm:py-20'
    : 'bg-white py-16 sm:py-20';
  const eyebrowClass = isDark
    ? 'text-xs uppercase tracking-widest text-white/55'
    : 'text-xs uppercase tracking-widest text-gray-500';
  const titleClass = isDark
    ? 'mt-3 text-3xl font-bold text-white sm:text-4xl'
    : 'mt-3 text-3xl font-bold text-gray-900 sm:text-4xl';
  const frameClass = isDark
    ? 'group relative block aspect-video overflow-hidden rounded-2xl border border-white/10 bg-space-800'
    : 'group relative block aspect-video overflow-hidden rounded-2xl border border-gray-200 bg-gray-900';

  return (
    <section
      className={`${sectionClass} ${className}`.trim()}
      aria-labelledby="sizzle-reel-heading"
    >
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <div className="mb-8 text-center">
          {eyebrow ? <span className={eyebrowClass}>{eyebrow}</span> : null}
          <h2 id="sizzle-reel-heading" className={titleClass}>
            {heading}
          </h2>
        </div>
        <SizzleReelPlayer
          videoUrl={url}
          posterUrl={posterUrl}
          frameClassName={frameClass}
          playInline={mediaSrcAllowsUrl(url)}
        />
      </div>
    </section>
  );
}
