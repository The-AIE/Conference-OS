/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import Link from 'next/link';
import { format } from 'date-fns';
import { ArrowUpRight, Calendar, MapPin } from 'lucide-react';
import type { ReactNode } from 'react';
import { CompanyMarquee } from '@/components/company-marquee';
import { CountdownTimer } from '@/components/countdown-timer';
import { heroHasStillMedia, renderHeroMedia } from '@/components/homepage/hero-media';
import { HeroSaveTheDateForm } from '@/components/homepage/hero-save-the-date-form';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import { SpaceHeroBg } from '@/components/space-hero-bg';
import type { ResolvedCampaignCta } from '@/lib/campaign-phase';
import { getEventTypeLabel } from '@/lib/event-type';
import { decideHeroPrimaryCta, heroCalendarLinks } from '@/lib/hero-save-the-date';
import { resolvePublicAppOrigin } from '@/lib/public-app-url';
import { isSchedulePublished } from '@/lib/schedule-visibility';

/** The composed hero's orange primary, shared with the inline submit button. */
const HERO_PRIMARY_BUTTON =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-[#b93700] px-7 py-3.5 text-sm font-bold text-white transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white';

const SCHEDULE_BUTTON =
  'inline-flex items-center gap-2 rounded-full border border-[#66AAFF]/40 bg-[#66AAFF]/5 px-7 py-3.5 text-sm font-bold text-[#66AAFF] transition hover:bg-[#66AAFF]/15';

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
    <a href={cta.href} target="_blank" rel="noopener noreferrer" className={className}>
      {content}
    </a>
  ) : (
    <Link href={cta.href} className={className}>
      {content}
    </Link>
  );
}

/** The primary control this hero paints: campaign phase wins, else the composed CTA. */
function renderedPrimary(ctx: HomeRenderContext): { href: string } | null {
  if (ctx.campaignPhase) return { href: ctx.campaignPhase.primaryCta.href };
  if (!ctx.featuredEventCta) return null;
  return { href: ctx.featuredEventCta.href };
}

function saveTheDateInline(ctx: HomeRenderContext): boolean {
  return (
    decideHeroPrimaryCta({
      cta: renderedPrimary(ctx),
      eventSlug: ctx.featured?.slug,
      publicOrigin: resolvePublicAppOrigin(),
    }) === 'inline'
  );
}

function InlineSaveTheDate({ ctx }: { ctx: HomeRenderContext }) {
  const event = ctx.featured;
  if (!event) return null;
  const updatedAt = event.updatedAt instanceof Date ? event.updatedAt : new Date(0);
  return (
    <HeroSaveTheDateForm
      eventSlug={event.slug}
      eventName={event.name}
      links={heroCalendarLinks(
        {
          slug: event.slug,
          name: event.name,
          description: event.description,
          startDate: event.startDate,
          endDate: event.endDate,
          timezone: event.timezone,
          status: event.status,
          updatedAt,
          venue: event.venue,
        },
        resolvePublicAppOrigin(),
      )}
      buttonClassName={HERO_PRIMARY_BUTTON}
    />
  );
}

function ScheduleCta({ ctx }: { ctx: HomeRenderContext }) {
  if (!ctx.featured) return null;
  if (!ctx.featuredCaps.showScheduleCta) return null;
  if (!isSchedulePublished(ctx.featured.scheduleStatus)) return null;
  return (
    <Link href={`/events/${ctx.featured.slug}/schedule`} className={SCHEDULE_BUTTON}>
      {ctx.featuredCaps.scheduleCtaLabel}
    </Link>
  );
}

function SecondaryCta({ ctx }: { ctx: HomeRenderContext }): ReactNode {
  if (ctx.campaignPhase) {
    return ctx.campaignPhase.secondaryCta ? (
      <CampaignCtaLink cta={ctx.campaignPhase.secondaryCta} primary={false} />
    ) : null;
  }
  return <ScheduleCta ctx={ctx} />;
}

/**
 * Place the composed event hero's primary button below the countdown. Replace it with the inline
 * signup when it targets this event's save-the-date page.
 */
export function renderFeaturedEventHero(
  ctx: HomeRenderContext,
  config: Record<string, unknown>,
): ReactNode {
  // The event page has already resolved capacity and purchasable inventory. Campaign copy may
  // decorate that destination, but cannot revive a suppressed registration action.
  if (ctx.onFeaturedEventPage && ctx.campaignPhase) ctx = { ...ctx, campaignPhase: ctx.featuredEventCta ? {
    ...ctx.campaignPhase, primaryCta: ctx.campaignPhase.primaryCta.href === `/events/${ctx.featured?.slug}/register`
      ? { ...ctx.campaignPhase.primaryCta, ...ctx.featuredEventCta } : ctx.campaignPhase.primaryCta,
  } : null };
  const inline = saveTheDateInline(ctx);
  const subhead = ctx.featured ? (ctx.org?.heroSubhead ?? ctx.featured.description) : null;

  const hero = (
      <section
        className="relative flex min-h-[calc(100vh-4rem)] items-center justify-center overflow-hidden"
        style={{ backgroundColor: '#0B1426' }}
        data-page-hero
      >
      {heroHasStillMedia(ctx, config) ? null : (
        <SpaceHeroBg seed={42} starCount={45} shootingStarCount={2} preload />
      )}
      {renderHeroMedia(ctx, config)}

      <div
        className={
          inline
            ? 'relative z-10 mx-auto w-full max-w-4xl px-4 pb-4 pt-5 text-center sm:px-6 sm:pb-10 sm:pt-12'
            : 'relative z-10 mx-auto max-w-4xl px-4 pb-12 pt-16 text-center sm:px-6 sm:pb-14 sm:pt-20'
        }
      >
        {ctx.featured ? (
          <>
            <div
              className={`${inline ? 'mb-2 sm:mb-4' : 'mb-4'} inline-flex items-center gap-2 font-mono-stat text-[11px] uppercase tracking-[0.16em] text-white/80`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-green-400 motion-safe:animate-pulse" />
              {getEventTypeLabel(ctx.featured.eventType)}
            </div>

            <h1
              className={
                inline
                  ? 'mx-auto max-w-3xl text-4xl font-bold leading-tight text-white sm:text-6xl lg:text-7xl mb-3 sm:mb-6'
                  : 'mx-auto mb-6 max-w-3xl text-4xl font-bold leading-tight text-white sm:text-6xl lg:text-7xl'
              }
            >
              {ctx.org?.heroHeadline ?? ctx.featured.name}
            </h1>

            {subhead ? (
              <p
                className={
                  inline
                    ? 'mx-auto mb-4 hidden max-w-xl text-base text-white/90 sm:mb-6 sm:block sm:text-lg'
                    : 'mx-auto mb-6 max-w-xl text-base text-white/90 sm:text-lg'
                }
              >
                {subhead}
              </p>
            ) : null}

            <div
              className={`${inline ? 'mb-4 sm:mb-7' : 'mb-7'} flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm text-white/90`}
            >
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

            <div
              className={
                inline
                  ? 'mb-4 flex min-h-[8.75rem] justify-center sm:mb-7 sm:min-h-[9.5rem]'
                  : 'mb-7 flex justify-center'
              }
            >
              <CountdownTimer
                targetDate={new Date(ctx.featured.startDate).toISOString()}
                eventName={ctx.featured.name}
                eventHref={ctx.onFeaturedEventPage ? null : `/events/${ctx.featured.slug}`}
              />
            </div>

            {inline ? (
              <div className="flex flex-col items-center gap-4">
                <InlineSaveTheDate ctx={ctx} />
                <SecondaryCta ctx={ctx} />
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-center gap-3">
                {ctx.campaignPhase ? (
                  <>
                    <CampaignCtaLink cta={ctx.campaignPhase.primaryCta} primary />
                    {ctx.campaignPhase.secondaryCta ? (
                      <CampaignCtaLink cta={ctx.campaignPhase.secondaryCta} primary={false} />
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
                    <ScheduleCta ctx={ctx} />
                  </>
                )}
              </div>
            )}
          </>
        ) : (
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

  if (!ctx.onFeaturedEventPage || !ctx.featured || ctx.attendeeOrganizations.length === 0) {
    return hero;
  }

  return (
    <>
      {hero}
      <section
        className="border-b border-white/10 bg-space-900 py-8"
        style={{ backgroundColor: '#0B1426' }}
        aria-label={`Organizations at ${ctx.featured.name}`}
        data-testid="attendee-orgs-marquee"
      >
        <p className="mb-4 text-center text-xs uppercase tracking-widest text-white/55">
          Organizations at {ctx.featured.name}
        </p>
        <CompanyMarquee items={ctx.attendeeOrganizations} tone="grayscale" tile={ctx.marqueeTile ?? 'standard'} />
      </section>
    </>
  );
}
