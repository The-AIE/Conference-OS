/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { ArrowUpRight, Calendar, MapPin } from 'lucide-react';
import type { ReactNode } from 'react';
import { CountdownTimer } from '@/components/countdown-timer';
import { HERO_MEDIA_SCRIM } from '@/components/homepage/hero-media';
import {
  parseHomeHeroConfig,
  type HomeHeroConfig,
  type HomeHeroCta,
} from '@/components/homepage/home-hero-config';
import { HomeHeroVideo } from '@/components/homepage/home-hero-video';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import { SpaceHeroBg } from '@/components/space-hero-bg';

export {
  parseHomeHeroConfig,
  HOME_HERO_ACCEPTED_SHAPE,
  type HomeHeroConfig,
  type HomeHeroCta,
  type HomeHeroMedia,
} from '@/components/homepage/home-hero-config';

const FOCUS_RING =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2';
const PRIMARY_CTA = `inline-flex min-h-11 items-center gap-2 rounded-full bg-[#b93700] px-7 py-3 text-sm font-medium text-white hover:brightness-110 ${FOCUS_RING} focus-visible:outline-white`;
const SECONDARY_CTA = `inline-flex min-h-11 items-center gap-2 rounded-full border border-[#66AAFF]/40 bg-[#66AAFF]/5 px-7 py-3 text-sm font-medium text-[#66AAFF] hover:bg-[#66AAFF]/15 ${FOCUS_RING} focus-visible:outline-[#66AAFF]`;

/** Site paths route client-side; https destinations are ordinary links. */
function HeroLink({ cta, className }: { cta: HomeHeroCta; className: string }) {
  if (cta.href.startsWith('/')) {
    return (
      <Link href={cta.href} className={className}>
        {cta.label}
      </Link>
    );
  }
  return (
    <a href={cta.href} className={className}>
      {cta.label}
      <ArrowUpRight aria-hidden="true" size={14} />
    </a>
  );
}

/** The Event.timezone column default, used when a row's zone is missing or unknown. */
const FALLBACK_EVENT_TIME_ZONE = 'America/New_York';

/** Calendar year, month name, and day of an instant in the given zone. */
function calendarParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).formatToParts(new Date(date));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((candidate) => candidate.type === type)?.value ?? '';
  return { year: part('year'), month: part('month'), day: part('day') };
}

function formatDateRangeIn(startDate: Date, endDate: Date, timeZone: string): string {
  const start = calendarParts(startDate, timeZone);
  const end = calendarParts(endDate, timeZone);
  if (start.year !== end.year) {
    return `${start.month} ${start.day}, ${start.year} – ${end.month} ${end.day}, ${end.year}`;
  }
  if (start.month !== end.month) {
    return `${start.month} ${start.day} – ${end.month} ${end.day}, ${end.year}`;
  }
  return start.day === end.day
    ? `${start.month} ${start.day}, ${start.year}`
    : `${start.month} ${start.day}–${end.day}, ${end.year}`;
}

/** Dates read in the event's own timezone, never the server's. */
function formatDateRange(startDate: Date, endDate: Date, timeZone?: string | null): string {
  try {
    return formatDateRangeIn(startDate, endDate, timeZone || FALLBACK_EVENT_TIME_ZONE);
  } catch {
    return formatDateRangeIn(startDate, endDate, FALLBACK_EVENT_TIME_ZONE);
  }
}

function NextEventStrip({ ctx }: { ctx: HomeRenderContext }) {
  const event = ctx.featured;
  if (!event) return null;
  const eventPath = `/events/${event.slug}`;
  const featuredCta = ctx.featuredEventCta;
  // Never link to the page this hero is on.
  const cta =
    featuredCta && !(ctx.onFeaturedEventPage && featuredCta.href === eventPath)
      ? {
          // Before tickets open the root CTA is just the event page, so an
          // unlabelled link says where it goes rather than promising "Register".
          label:
            featuredCta.label?.trim() ||
            (featuredCta.href === eventPath ? 'See the event' : ctx.featuredCaps.registerCtaLabel),
          href: featuredCta.href,
        }
      : null;

  return (
    <div
      data-home-hero-next-event
      className="relative z-10 border-t border-white/10 bg-[#0B1426]/85"
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-8 gap-y-4 px-4 py-5 sm:px-6 lg:justify-between lg:px-8">
        <p className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-sm text-white/90">
          <span className="font-medium text-white">{event.name}</span>
          <span className="inline-flex items-center gap-2">
            <Calendar aria-hidden="true" className="h-4 w-4 shrink-0 text-[#66AAFF]" />
            {formatDateRange(event.startDate, event.endDate, event.timezone)}
          </span>
          {event.venue ? (
            <span className="inline-flex items-center gap-2">
              <MapPin aria-hidden="true" className="h-4 w-4 shrink-0 text-[#66AAFF]" />
              {event.venue.name}, {event.venue.city}
            </span>
          ) : null}
        </p>
        {/* The strip names the event in server markup (the countdown only
            renders after mount) and carries its link, so the countdown's own
            title stays text. */}
        <CountdownTimer
          targetDate={new Date(event.startDate).toISOString()}
          eventName={event.name}
          eventHref={null}
        />
        {cta ? <HeroLink cta={cta} className={SECONDARY_CTA} /> : null}
      </div>
    </div>
  );
}

function HomeHero({
  ctx,
  config,
}: {
  ctx: HomeRenderContext;
  config: HomeHeroConfig;
}) {
  const poster = config.media?.posterUrl ?? null;
  const video = config.media?.videoUrl ?? null;

  return (
    <section
      data-page-hero
      className="relative flex min-h-[calc(100vh-4rem)] flex-col overflow-hidden"
      style={{ backgroundColor: '#0B1426' }}
    >
      {/* A poster covers the whole hero; without one the ambient starfield is
          the ground, so a suppressed video never leaves an empty hero. */}
      {poster ? null : <SpaceHeroBg seed={42} starCount={45} />}
      {config.media ? (
        <div className="absolute inset-0 overflow-hidden">
          {poster ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={poster}
              alt={config.media.alt ?? ''}
              className="absolute inset-0 h-full w-full object-cover"
            />
          ) : null}
          {video ? <HomeHeroVideo videoUrl={video} posterUrl={poster} /> : null}
          <div aria-hidden="true" className={`absolute inset-0 ${HERO_MEDIA_SCRIM}`} />
        </div>
      ) : null}

      <div className="relative z-10 flex flex-1 items-center">
        <div className="mx-auto w-full max-w-4xl px-4 py-20 text-center sm:px-6">
          {config.eyebrow ? (
            <p className="mb-5 text-xs uppercase tracking-[0.18em] text-white/80">
              {config.eyebrow}
            </p>
          ) : null}
          <h1 className="mx-auto max-w-4xl text-balance text-4xl font-medium leading-tight text-white sm:text-6xl lg:text-7xl">
            {config.headline}
          </h1>
          {config.subhead ? (
            <p className="mx-auto mt-6 max-w-2xl text-base text-white/90 sm:text-lg">
              {config.subhead}
            </p>
          ) : null}
          {config.primaryCta || config.secondaryCta ? (
            <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
              {config.primaryCta ? (
                <HeroLink cta={config.primaryCta} className={PRIMARY_CTA} />
              ) : null}
              {config.secondaryCta ? (
                <HeroLink cta={config.secondaryCta} className={SECONDARY_CTA} />
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {config.showNextEvent ? <NextEventStrip ctx={ctx} /> : null}
    </section>
  );
}

/** HOME_HERO renderer (#1983): the root page's hero about All Things AI. */
export function renderHomeHero(
  ctx: HomeRenderContext,
  config: Record<string, unknown>,
): ReactNode {
  const parsed = parseHomeHeroConfig(config);
  return parsed ? <HomeHero ctx={ctx} config={parsed} /> : null;
}
