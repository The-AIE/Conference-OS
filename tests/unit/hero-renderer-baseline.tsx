/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * The featured-event HERO as it rendered in homepage-renderers.tsx at
 * c87a80d7, before #2104 moved it. The byte-for-byte test renders this
 * beside renderFeaturedEventHero for every non-save-the-date primary.
 * Do not edit it to match a new hero; a mismatch is the finding.
 */
import Link from 'next/link';
import { format } from 'date-fns';
import { ArrowUpRight, Calendar, MapPin } from 'lucide-react';
import type { ReactNode } from 'react';
import { CountdownTimer } from '@/components/countdown-timer';
import { heroHasStillMedia, renderHeroMedia } from '@/components/homepage/hero-media';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import { SpaceHeroBg } from '@/components/space-hero-bg';
import type { ResolvedCampaignCta } from '@/lib/campaign-phase';
import { getEventTypeLabel } from '@/lib/event-type';
import { isSchedulePublished } from '@/lib/schedule-visibility';

function CampaignCtaLink({
  cta,
  primary,
}: {
  cta: ResolvedCampaignCta;
  primary: boolean;
}) {
  const className = primary
    ? 'inline-flex items-center gap-2 rounded-full bg-[#b93700] px-7 py-3.5 text-sm font-bold text-white transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white'
    : 'inline-flex items-center gap-2 rounded-full border border-[#66AAFF]/40 bg-[#66AAFF]/5 px-7 py-3.5 text-sm font-bold text-[#66AAFF] transition hover:bg-[#66AAFF]/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#66AAFF]';
  const content = (
    <>
      {cta.text}
      {cta.external ? <ArrowUpRight aria-hidden="true" size={14} /> : null}
    </>
  );

  return cta.external ? (
    <a
      href={cta.href}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
    >
      {content}
    </a>
  ) : (
    <Link href={cta.href} className={className}>
      {content}
    </Link>
  );
}

export function renderHeroBeforeInlineSaveTheDate(
  ctx: HomeRenderContext,
  config: Record<string, unknown>,
): ReactNode {
  return (
    <section
      className="relative flex min-h-[calc(100vh-4rem)] items-center justify-center overflow-hidden"
      style={{ backgroundColor: '#0B1426' }}
      data-page-hero
    >
      {/* The animated starfield is the base layer when nothing covers it, so
          the hero is never empty (a suppressed video with no still lets it
          show through). When a still covers the whole hero it would draw
          unseen and add a second pause control, so it is not mounted. */}
      {heroHasStillMedia(ctx, config) ? null : (
        <SpaceHeroBg seed={42} starCount={45} shootingStarCount={2} preload />
      )}
      {renderHeroMedia(ctx, config)}

      <div className="relative z-10 mx-auto max-w-4xl px-4 pb-12 pt-16 text-center sm:px-6 sm:pb-14 sm:pt-20">
        {ctx.featured ? (
          <>
            <div className="mb-4 inline-flex items-center gap-2 font-mono-stat text-[11px] uppercase tracking-[0.16em] text-white/80">
              <span className="h-1.5 w-1.5 rounded-full bg-green-400 motion-safe:animate-pulse" />
              {getEventTypeLabel(ctx.featured.eventType)}
            </div>

            <h1 className="mx-auto mb-6 max-w-3xl text-4xl font-bold leading-tight text-white sm:text-6xl lg:text-7xl">
              {ctx.org?.heroHeadline ?? ctx.featured.name}
            </h1>

            {(ctx.org?.heroSubhead ?? ctx.featured.description) && (
              <p className="mx-auto mb-6 max-w-xl text-base text-white/90 sm:text-lg">
                {ctx.org?.heroSubhead ?? ctx.featured.description}
              </p>
            )}

            <div className="mb-7 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm text-white/90">
              <span className="inline-flex items-center gap-2">
                <Calendar className="h-4 w-4 shrink-0 text-[#66AAFF]" />
                {format(new Date(ctx.featured.startDate), 'MMMM d')}
                {'–'}
                {format(new Date(ctx.featured.endDate), 'd, yyyy')}
              </span>
              {ctx.featured.venue && (
                <span className="inline-flex items-center gap-2">
                  <MapPin className="h-4 w-4 shrink-0 text-[#66AAFF]" />
                  {ctx.featured.venue.name}, {ctx.featured.venue.city}
                </span>
              )}
            </div>

            <div className="mb-7 flex justify-center">
              <CountdownTimer
                targetDate={new Date(ctx.featured.startDate).toISOString()}
                eventName={ctx.featured.name}
                eventHref={
                  ctx.onFeaturedEventPage ? null : `/events/${ctx.featured.slug}`
                }
              />
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3">
              {ctx.campaignPhase ? (
                <>
                  <CampaignCtaLink
                    cta={ctx.campaignPhase.primaryCta}
                    primary
                  />
                  {ctx.campaignPhase.secondaryCta ? (
                    <CampaignCtaLink
                      cta={ctx.campaignPhase.secondaryCta}
                      primary={false}
                    />
                  ) : null}
                </>
              ) : (
                <>
                  {ctx.featuredEventCta && ctx.featuredEventCta.external ? (
                    <a
                      href={ctx.featuredEventCta.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 rounded-full bg-[#b93700] px-7 py-3.5 text-sm font-bold text-white transition hover:brightness-110"
                    >
                      {ctx.featuredEventCta.label ?? ctx.featuredCaps.registerCtaLabel}
                      <ArrowUpRight aria-hidden="true" size={14} />
                    </a>
                  ) : ctx.featuredEventCta ? (
                    <Link
                      href={ctx.featuredEventCta.href}
                      className="inline-flex items-center gap-2 rounded-full bg-[#b93700] px-7 py-3.5 text-sm font-bold text-white transition hover:brightness-110"
                    >
                      {ctx.featuredEventCta.label ?? ctx.featuredCaps.registerCtaLabel}
                    </Link>
                  ) : null}
                  {ctx.featuredCaps.showScheduleCta &&
                    isSchedulePublished(ctx.featured.scheduleStatus) && (
                    <Link
                      href={`/events/${ctx.featured.slug}/schedule`}
                      className="inline-flex items-center gap-2 rounded-full border border-[#66AAFF]/40 bg-[#66AAFF]/5 px-7 py-3.5 text-sm font-bold text-[#66AAFF] transition hover:bg-[#66AAFF]/15"
                    >
                      {ctx.featuredCaps.scheduleCtaLabel}
                    </Link>
                  )}
                </>
              )}
            </div>
          </>
        ) : (
          /* No featured event and nothing upcoming. Say so plainly rather
             than rendering a hero full of empty slots. */
          <>
            <h1 className="mb-6 text-4xl font-bold leading-tight text-white sm:text-6xl">{ctx.siteName}</h1>
            {ctx.tagline && <p className="mx-auto mb-8 max-w-xl text-white/60 sm:text-lg">{ctx.tagline}</p>}
            <p className="text-white/50">No events are published yet. Check back soon.</p>
          </>
        )}
      </div>

      <div className="absolute bottom-0 left-0 right-0 h-32 bg-gradient-to-t from-[#0B1426] to-transparent" />
    </section>
  );
}
