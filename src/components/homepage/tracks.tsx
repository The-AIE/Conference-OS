/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  Building2,
  Database,
  KeyRound,
  MonitorPlay,
  Network,
  Package,
  ShieldCheck,
  Store,
  TrendingUp,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import { useId, type ReactNode } from 'react';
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

export interface TracksConfig {
  eyebrow: string;
  title: string;
  intro: string | null;
  outroEyebrow: string | null;
  outroTitle: string | null;
  outroBody: string | null;
}

const DEFAULT_TRACKS_CONFIG = {
  eyebrow: 'Conference day · Tuesday 20 April',
  title: 'Ten tracks, so you never have to sit through the wrong one.',
  intro:
    'Twenty-five minute talks on a thirty-minute grid. More speakers, tighter talks, and a track for the job you actually do.',
  outroEyebrow: 'Whoever you are',
  outroTitle: 'Ten tracks, so nobody has to sit at the kids’ table.',
  outroBody:
    'A CFO, a state legislator, an NC State senior and a veteran retraining for a new career are in the same building on purpose. That only works if each of them can find a room where the level is right — technical depth for the people who want it, plain language for the people who need it, and no one made to feel tested. If you leave without the thing you came for, we got it wrong.',
} as const satisfies Readonly<TracksConfig>;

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
} as const satisfies Record<string, LucideIcon>;

type TrackIconToken = keyof typeof TRACK_ICON_COMPONENTS;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function optionalCopy(value: unknown, fallback: string): string | null {
  if (value === null) return null;
  return nonEmptyString(value) ?? fallback;
}

function freshTracksDefaults(): TracksConfig {
  return { ...DEFAULT_TRACKS_CONFIG };
}

export function parseTracksConfig(config: unknown): TracksConfig {
  try {
    const input = isRecord(config) ? config : {};
    const defaults = freshTracksDefaults();
    return {
      eyebrow: nonEmptyString(input.eyebrow) ?? defaults.eyebrow,
      title: nonEmptyString(input.title) ?? defaults.title,
      intro: optionalCopy(input.intro, DEFAULT_TRACKS_CONFIG.intro),
      outroEyebrow: optionalCopy(
        input.outroEyebrow,
        DEFAULT_TRACKS_CONFIG.outroEyebrow,
      ),
      outroTitle: optionalCopy(
        input.outroTitle,
        DEFAULT_TRACKS_CONFIG.outroTitle,
      ),
      outroBody: optionalCopy(
        input.outroBody,
        DEFAULT_TRACKS_CONFIG.outroBody,
      ),
    };
  } catch {
    return freshTracksDefaults();
  }
}

export const loadTracksData: SectionDataLoader = async ({
  featuredEventId,
}) => {
  if (!featuredEventId) return { tracks: [] };

  const tracks = await prisma.track.findMany({
    where: { eventId: featuredEventId },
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
  if (
    !token ||
    !Object.prototype.hasOwnProperty.call(TRACK_ICON_COMPONENTS, token)
  ) {
    return null;
  }
  return TRACK_ICON_COMPONENTS[token as TrackIconToken];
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

        {showOutro && (
          <div className="mt-16 max-w-4xl rounded-[18px] bg-white/[0.04] p-6 sm:p-8">
            {config.outroEyebrow !== null && (
              <p className="text-xs uppercase tracking-[0.18em] text-white/45">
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
  if (tracks.length === 0) return null;

  return <TracksSection config={parseTracksConfig(config)} tracks={tracks} />;
}
