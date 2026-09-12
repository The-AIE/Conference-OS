/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import type { ReactNode } from 'react';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import { isUsableSpeakerPhoto, PastSpeakers } from '@/components/past-speakers';
import { SpeakerFlipGrid } from '@/components/homepage/speaker-flip-grid';
import { SpeakerWall } from '@/components/homepage/speaker-wall';
import { prisma } from '@/lib/db';
import {
  buildSpeakerWallTiles,
  normalizeHomepageGridSpeakers,
  normalizeHomepageFlipSpeakers,
  normalizeSpeakerWallPacket,
  parseSpeakersConfig,
  speakerWallLoadLimit,
  type HomepageWallSpeaker,
} from '@/lib/homepage-speakers';
import type { SectionDataLoader } from '@/lib/homepage-section-data';
import { createLogger } from '@/lib/logger';
import { loadSpeakerWallSessions } from '@/lib/public-preview-queries';

declare module '@/lib/homepage-section-data' {
  interface SectionData {
    speakerWall?: readonly HomepageWallSpeaker[];
  }
}

const log = createLogger('homepage-speakers');

function sectionSpeakerWall(ctx: HomeRenderContext): unknown {
  try {
    const data: unknown = ctx.sectionData;
    return data !== null && typeof data === 'object' && Object.hasOwn(data, 'speakerWall')
      ? Reflect.get(data, 'speakerWall')
      : null;
  } catch {
    return null;
  }
}

/**
 * Loads wall tiles only when a planned SPEAKERS row is a wall, at the largest
 * limit any wall row asks for; each row slices its own limit when it renders.
 */
export const loadSpeakersData: SectionDataLoader = async ({ orgId }, configs = []) => {
  const limit = speakerWallLoadLimit(configs);
  if (limit === null) return {};

  try {
    const org = orgId
      ? await prisma.organization.findUnique({
          where: { id: orgId },
          select: { featuredSpeakerNames: true },
        })
      : null;
    const curatedNames = org?.featuredSpeakerNames ?? [];
    const years = await loadSpeakerWallSessions(curatedNames, limit);
    return {
      speakerWall: buildSpeakerWallTiles(years, curatedNames, limit, isUsableSpeakerPhoto),
    };
  } catch (error) {
    const code =
      error !== null && typeof error === 'object' && 'code' in error ? error.code : null;
    if (code === 'P2021' || code === 'P2022') {
      log.warn('speaker wall storage unavailable', { code });
      return {};
    }
    throw error;
  }
};

export function renderSpeakers(
  ctx: HomeRenderContext,
  config: Record<string, unknown>,
): ReactNode {
  const parsed = parseSpeakersConfig(config);
  const speakerStyle = parsed.style;
  const flipSpeakers =
    speakerStyle === 'flip'
      ? normalizeHomepageFlipSpeakers(ctx.pastSpeakers)
      : null;
  const gridSpeakers =
    speakerStyle === 'grid'
      ? normalizeHomepageGridSpeakers(ctx.pastSpeakers)
      : null;
  const wallSpeakers =
    parsed.style === 'wall'
      ? normalizeSpeakerWallPacket(sectionSpeakerWall(ctx))
      : null;
  if ((flipSpeakers ?? gridSpeakers ?? wallSpeakers)?.length === 0) return null;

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
        {parsed.style === 'wall' ? (
          <SpeakerWall
            speakers={wallSpeakers ?? []}
            limit={parsed.limit}
            yearFilter={parsed.yearFilter}
          />
        ) : speakerStyle === 'flip' ? (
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
