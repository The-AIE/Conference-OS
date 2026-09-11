/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import type { ReactNode } from 'react';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import { PastSpeakers } from '@/components/past-speakers';
import { SpeakerFlipGrid } from '@/components/homepage/speaker-flip-grid';
import {
  normalizeHomepageGridSpeakers,
  normalizeHomepageFlipSpeakers,
  parseSpeakersConfig,
} from '@/lib/homepage-speakers';

export function renderSpeakers(
  ctx: HomeRenderContext,
  config: Record<string, unknown>,
): ReactNode {
  const speakerStyle = parseSpeakersConfig(config).style;
  const flipSpeakers =
    speakerStyle === 'flip'
      ? normalizeHomepageFlipSpeakers(ctx.pastSpeakers)
      : null;
  const gridSpeakers =
    speakerStyle === 'grid'
      ? normalizeHomepageGridSpeakers(ctx.pastSpeakers)
      : null;
  if ((flipSpeakers ?? gridSpeakers)?.length === 0) return null;

  return (
    <section className="bg-[#0d1a30] py-16 sm:py-20">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <div className="mb-10 text-center">
          <span className="text-xs uppercase tracking-widest text-white/55">
            Practitioners, not panelists
          </span>
          <h2 className="mt-3 text-balance text-4xl font-medium text-white sm:text-6xl">
            Past <span className="text-[#66AAFF]">Speakers</span>
          </h2>
        </div>
        {speakerStyle === 'flip' ? (
          <SpeakerFlipGrid speakers={flipSpeakers ?? []} />
        ) : (
          <PastSpeakers speakers={gridSpeakers ?? []} />
        )}
        <p className="mt-10 text-center">
          <Link
            href="/speakers"
            className="inline-flex items-center gap-2 rounded-full border border-[#66AAFF]/40 bg-[#66AAFF]/5 px-6 py-3 text-sm font-bold text-[#66AAFF] transition hover:bg-[#66AAFF]/15"
          >
            View all speakers
          </Link>
        </p>
      </div>
    </section>
  );
}
