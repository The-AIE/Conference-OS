/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


/*
 * NEXT_UP: a spotlight for the nearest upcoming public event.
 *
 * The hero leads with the organizer's featured event, which is usually the
 * flagship conference months away. A lunch-and-learn next week then sits
 * several sections down. This section closes that gap without anyone editing
 * the page: it always shows whichever public event starts soonest, and puts
 * the featured event beside it when the two differ.
 *
 * It hides itself when there is nothing to add: no upcoming event, on the
 * featured event's own page, or when the nearest event is the featured event
 * and a hero section (HERO or HOME_HERO) already leads with it. That last rule
 * is also how the spotlight retires: once the near-term event ends, the query
 * falls through to the flagship, and the section steps aside until another
 * event is closer.
 */

import Link from 'next/link';
import { ArrowRight, Calendar, MapPin } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import {
  nextUpDateRange,
  nextUpTimingLabel,
  parseNextUpConfig,
  type NextUpConfig,
} from '@/components/homepage/next-up-config';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import {
  eventCardFeatureImageUrl,
  eventCardLocationLabel,
  eventCardPrimaryActionLabel,
  eventCardTypeChipLabel,
} from '@/lib/event-card-presentation';
import type {
  SectionData,
  SectionDataLoader,
} from '@/lib/homepage-section-data';

export {
  NEXT_UP_ACCEPTED_SHAPE,
  nextUpTimingLabel,
  parseNextUpConfig,
  type NextUpConfig,
} from '@/components/homepage/next-up-config';

/** Dates travel as ISO strings so the packet stays plain JSON. */
export interface HomepageNextUpEvent {
  slug: string;
  name: string;
  eventType: string | null;
  startDate: string;
  endDate: string;
  timezone: string | null;
  bannerUrl: string | null;
  venue: { name: string; city: string; state: string } | null;
}

declare module '@/lib/homepage-section-data' {
  interface SectionData {
    nextUpEvent?: Readonly<HomepageNextUpEvent>;
  }
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function readDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

interface UsableNextUpEvent {
  slug: string;
  name: string;
  eventType: string | null;
  start: Date;
  end: Date;
  timezone: string | null;
  bannerUrl: string | null;
  venue: { name: string; city: string; state: string } | null;
}

/** Re-validates the packet at the render boundary; anything unusable is absent. */
function readNextUpEvent(ctx: HomeRenderContext): UsableNextUpEvent | null {
  const raw: unknown = ctx.sectionData?.nextUpEvent;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const packet = raw as Record<string, unknown>;

  const slug = readString(packet.slug);
  const name = readString(packet.name);
  const start = readDate(packet.startDate);
  const end = readDate(packet.endDate);
  if (!slug || !name || !start || !end) return null;

  const rawVenue = packet.venue;
  const venue =
    rawVenue !== null && typeof rawVenue === 'object' && !Array.isArray(rawVenue)
      ? {
          name: readString((rawVenue as Record<string, unknown>).name) ?? '',
          city: readString((rawVenue as Record<string, unknown>).city) ?? '',
          state: readString((rawVenue as Record<string, unknown>).state) ?? '',
        }
      : null;

  return {
    slug,
    name: name.trim(),
    eventType: readString(packet.eventType),
    start,
    end,
    timezone: readString(packet.timezone),
    bannerUrl: readString(packet.bannerUrl),
    venue,
  };
}

interface FlagshipCard {
  slug: string;
  name: string;
  dateLabel: string;
  locationLabel: string | null;
  timingLabel: string | null;
}

function resolveFlagship(
  ctx: HomeRenderContext,
  config: NextUpConfig,
  spotlightSlug: string,
  now: Date,
): FlagshipCard | null {
  if (config.flagship === 'hide') return null;
  const featured = ctx.featured;
  if (!featured || featured.slug === spotlightSlug) return null;
  if (featured.status === 'DRAFT') return null;

  const start = new Date(featured.startDate);
  const end = new Date(featured.endDate);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) {
    return null;
  }
  if (end.getTime() < now.getTime()) return null;

  return {
    slug: featured.slug,
    name: featured.name,
    dateLabel: nextUpDateRange(start, end, featured.timezone),
    locationLabel: featured.venue
      ? [featured.venue.name, featured.venue.city, featured.venue.state]
          .map((part) => (typeof part === 'string' ? part.trim() : ''))
          .filter(Boolean)
          .join(', ') || null
      : null,
    timingLabel:
      config.countdown === 'show'
        ? nextUpTimingLabel(start, end, now, featured.timezone)
        : null,
  };
}

function NextUpSection({
  eyebrow,
  event,
  timingLabel,
  flagship,
}: {
  eyebrow: string;
  event: UsableNextUpEvent;
  timingLabel: string | null;
  flagship: FlagshipCard | null;
}) {
  const headingId = useId();
  const imageUrl = eventCardFeatureImageUrl({
    bannerUrl: event.bannerUrl,
    slug: event.slug,
  });
  const locationLabel = eventCardLocationLabel(event.venue);
  const ctaLabel = eventCardPrimaryActionLabel({
    isPreplatformImport: false,
    isUpcoming: true,
    eventType: event.eventType,
  });

  return (
    <section
      id="next-up"
      aria-labelledby={headingId}
      className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16 lg:px-8"
    >
      <div
        className={
          flagship ? 'grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]' : ''
        }
      >
        <div className="grid overflow-hidden rounded-xl border border-white/10 bg-space-800 sm:grid-cols-2">
          <div className="aspect-[16/9] w-full bg-space-700 sm:aspect-auto sm:min-h-64">
            {imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={imageUrl}
                alt=""
                loading="lazy"
                decoding="async"
                className="h-full w-full object-cover"
                data-testid="next-up-feature"
              />
            ) : (
              <div
                aria-hidden={true}
                className="flex h-full w-full items-center justify-center bg-[#0B1426] px-6 text-center"
              >
                <span className="line-clamp-3 text-sm font-semibold tracking-wide text-white/60 uppercase">
                  {event.name}
                </span>
              </div>
            )}
          </div>
          <div className="flex flex-col gap-3 p-6 sm:p-8">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
              <span className="rounded-full bg-white px-2.5 py-0.5 tracking-wide text-space-900 uppercase">
                {eyebrow}
                {timingLabel ? ` · ${timingLabel}` : ''}
              </span>
              <span className="rounded-full bg-rocket-400/15 px-2.5 py-0.5 text-rocket-300">
                {eventCardTypeChipLabel(event.eventType)}
              </span>
            </div>
            <h2
              id={headingId}
              className="text-balance text-2xl font-bold text-white sm:text-3xl"
            >
              {event.name}
            </h2>
            <p className="flex items-start gap-2 text-sm text-white/70">
              <Calendar className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <time dateTime={event.start.toISOString()}>
                {nextUpDateRange(event.start, event.end, event.timezone)}
              </time>
            </p>
            {locationLabel && (
              <p className="flex items-start gap-2 text-sm text-white/70">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                {locationLabel}
              </p>
            )}
            <p className="mt-auto pt-3">
              <Link
                href={`/events/${event.slug}`}
                className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-rocket-400 px-5 text-sm font-semibold text-space-900 hover:bg-rocket-300"
              >
                {ctaLabel}
                <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            </p>
          </div>
        </div>

        {flagship && (
          <Link
            href={`/events/${flagship.slug}`}
            data-testid="next-up-flagship"
            className="flex flex-col gap-2 rounded-xl border border-white/10 bg-space-800 p-6 hover:border-nebula-400/60"
          >
            <span className="text-xs font-semibold tracking-wide text-[#66AAFF] uppercase">
              Featured event
              {flagship.timingLabel ? ` · ${flagship.timingLabel}` : ''}
            </span>
            <span className="text-xl font-bold text-white">{flagship.name}</span>
            <span className="text-sm text-white/70">{flagship.dateLabel}</span>
            {flagship.locationLabel && (
              <span className="text-sm text-white/70">
                {flagship.locationLabel}
              </span>
            )}
            <span className="mt-auto inline-flex min-h-11 items-center gap-2 pt-3 text-sm font-semibold text-[#66AAFF]">
              See the event
              <ArrowRight className="h-4 w-4" aria-hidden />
            </span>
          </Link>
        )}
      </div>
    </section>
  );
}

export function renderNextUp(
  ctx: HomeRenderContext,
  config: Record<string, unknown>,
  now: Date = new Date(),
): ReactNode {
  // The featured event's own page is already about one event.
  if (ctx.onFeaturedEventPage) return null;

  const event = readNextUpEvent(ctx);
  if (!event || event.end.getTime() < now.getTime()) return null;

  // Both hero sections lead with ctx.featured (HOME_HERO through its next-event
  // strip). Repeating it one section later is the duplication this section
  // exists to remove.
  if (
    ctx.featured?.slug === event.slug &&
    (ctx.plannedSectionTypes.has('HERO') ||
      ctx.plannedSectionTypes.has('HOME_HERO'))
  ) {
    return null;
  }

  const parsed = parseNextUpConfig(config);
  return (
    <NextUpSection
      eyebrow={parsed.eyebrow}
      event={event}
      timingLabel={
        parsed.countdown === 'show'
          ? nextUpTimingLabel(event.start, event.end, now, event.timezone)
          : null
      }
      flagship={resolveFlagship(ctx, parsed, event.slug, now)}
    />
  );
}

/**
 * The nearest upcoming public event, by the same rule the events directory
 * uses for "upcoming": PUBLISHED, not private, and not yet ended, so an
 * in-progress multi-day event stays in the spotlight until it is over.
 */
export const loadNextUpData: SectionDataLoader = async () => {
  const { prisma } = await import('@/lib/db');
  const event = await prisma.event.findFirst({
    where: {
      status: 'PUBLISHED',
      endDate: { gte: new Date() },
      ...publicEventListingWhere(),
    },
    orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    select: {
      slug: true,
      name: true,
      eventType: true,
      startDate: true,
      endDate: true,
      timezone: true,
      bannerUrl: true,
      venue: { select: { name: true, city: true, state: true } },
    },
  });
  if (!event) return {};

  return {
    nextUpEvent: {
      slug: event.slug,
      name: event.name,
      eventType: event.eventType ?? null,
      startDate: event.startDate.toISOString(),
      endDate: event.endDate.toISOString(),
      timezone: event.timezone ?? null,
      bannerUrl: event.bannerUrl ?? null,
      venue: event.venue
        ? {
            name: event.venue.name,
            city: event.venue.city,
            state: event.venue.state,
          }
        : null,
    },
  } satisfies Partial<SectionData>;
};
