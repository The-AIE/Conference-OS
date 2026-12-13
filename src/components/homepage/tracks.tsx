/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publishedScheduleWhere } from '@/lib/schedule-visibility';
import { publicEventListingWhere } from '@/lib/public-event-listing';


import {
  Building2,
  Database,
  KeyRound,
  Lightbulb,
  MonitorPlay,
  Network,
  Package,
  ShieldCheck,
  Store,
  TrendingUp,
  UserRound,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { useId, type ReactNode } from 'react';
import {
  isTrackIconToken,
  type TrackIconToken,
} from '@/components/homepage/track-icon-tokens';
import {
  parseTracksConfig,
  type TracksConfig,
} from '@/components/homepage/tracks-config';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import { prisma } from '@/lib/db';
import type {
  SectionData,
  SectionDataLoader,
} from '@/lib/homepage-section-data';

export interface HomepageTrack {
  id: string;
  name: string;
  icon: string | null;
  orderIndex: number;
  marketingDescription: string | null;
}

declare module '@/lib/homepage-section-data' {
  interface SectionData {
    tracks?: readonly HomepageTrack[];
  }
}

export {
  parseTracksConfig,
  type TracksConfig,
} from '@/components/homepage/tracks-config';

const TRACK_ICON_COMPONENTS = {
  enterprise: Building2,
  users: UserRound,
  builders: Package,
  engineers: Network,
  executives: TrendingUp,
  governance: ShieldCheck,
  sovereignty: KeyRound,
  'demo-theater': MonitorPlay,
  'vector-memory': Database,
  'small-business': Store,
  'deep-thoughts': Lightbulb,
  workshop: Wrench,
} as const satisfies Record<TrackIconToken, LucideIcon>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export const loadTracksData: SectionDataLoader = async ({
  featuredEventId,
}) => {
  if (!featuredEventId) return { tracks: [] };

  const tracks = await prisma.track.findMany({
    // Select only listed tracks; keynotes and other session formats stay on the schedule without
    // becoming track choices.
    where: { eventId: featuredEventId, event: { AND: [publicEventListingWhere(), publishedScheduleWhere] }, listed: true },
    take: 16, // Database budget for both default and adopted homepage plans.
    orderBy: [{ orderIndex: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      icon: true,
      orderIndex: true,
      marketingDescription: true,
    },
  });
  return { tracks } satisfies Partial<SectionData>;
};

function normalizeTrack(value: unknown): HomepageTrack | null {
  try {
    if (!isRecord(value)) return null;
    const id = nonEmptyString(value.id);
    const name = nonEmptyString(value.name);
    const orderIndex = value.orderIndex;
    if (
      !id ||
      !name ||
      typeof orderIndex !== 'number' ||
      !Number.isInteger(orderIndex)
    ) {
      return null;
    }
    return {
      id,
      name,
      orderIndex,
      icon: nonEmptyString(value.icon),
      marketingDescription: nonEmptyString(value.marketingDescription),
    };
  } catch {
    return null;
  }
}

function iconComponent(token: string | null): LucideIcon | null {
  return isTrackIconToken(token) ? TRACK_ICON_COMPONENTS[token] : null;
}

function TracksSection({
  config,
  tracks,
}: {
  config: TracksConfig;
  tracks: readonly HomepageTrack[];
}) {
  const headingId = useId();
  const showOutro =
    config.outroEyebrow !== null ||
    config.outroTitle !== null ||
    config.outroBody !== null;

  return (
    <section aria-labelledby={headingId} className="bg-space-900 py-24 sm:py-32">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <p className="text-xs uppercase tracking-[0.18em] text-[#66AAFF]">
          {config.eyebrow}
        </p>
        <h2
          id={headingId}
          className="mt-4 max-w-4xl text-balance text-4xl font-medium leading-tight text-white sm:text-6xl"
        >
          {config.title}
        </h2>
        {config.intro !== null && (
          <p className="mt-6 max-w-prose text-lg leading-relaxed text-white/60">
            {config.intro}
          </p>
        )}

        {tracks.length > 0 && (
        <ul className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {tracks.map((track) => {
            const Icon = iconComponent(track.icon);
            return (
              <li
                key={track.id}
                className="rounded-[18px] bg-white/[0.04] p-6"
              >
                {Icon && (
                  <span className="mb-5 flex h-10 w-10 items-center justify-center rounded-full bg-white/[0.04] text-white/45">
                    <Icon
                      aria-hidden="true"
                      focusable="false"
                      className="h-5 w-5"
                    />
                  </span>
                )}
                <h3 className="text-lg font-medium text-white">{track.name}</h3>
                {track.marketingDescription && (
                  <p className="mt-3 max-w-prose leading-relaxed text-white/60">
                    {track.marketingDescription}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        )}

        {showOutro && (
          <div className="mt-16 max-w-4xl rounded-[18px] bg-white/[0.04] p-6 sm:p-8">
            {/* white/50, not /45: on bg-white/[0.04] over #0B1426, /45 composites to 4.40:1 — under the 4.5:1 AA floor. */}
            {config.outroEyebrow !== null && (
              <p className="text-xs uppercase tracking-[0.18em] text-white/50">
                {config.outroEyebrow}
              </p>
            )}
            {config.outroTitle !== null && (
              <h3 className="mt-3 text-balance text-2xl font-medium text-white sm:text-3xl">
                {config.outroTitle}
              </h3>
            )}
            {config.outroBody !== null && (
              <p className="mt-5 max-w-prose leading-relaxed text-white/60">
                {config.outroBody}
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export function renderTracks(
  ctx: HomeRenderContext,
  config: Record<string, unknown>,
): ReactNode {
  const rawTracks = ctx.sectionData.tracks;
  if (!Array.isArray(rawTracks)) return null;
  const tracks = rawTracks
    .map((track) => normalizeTrack(track))
    .filter((track): track is HomepageTrack => track !== null);
  const parsed = parseTracksConfig(config);
  // 'hide' renders the section copy without the list, so it does not need
  // track rows; 'show' keeps today's rule of no section without tracks.
  if (parsed.trackList === 'hide') {
    return <TracksSection config={parsed} tracks={[]} />;
  }
  if (tracks.length === 0) return null;

  return <TracksSection config={parsed} tracks={tracks} />;
}
