/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { CSSProperties, ReactNode } from 'react';
import Link from 'next/link';
import { Calendar, MapPin, Users, Clock, Video, Ticket, Mic2, GraduationCap, Film, Play } from 'lucide-react';
import { SpaceHeroBg } from '@/components/space-hero-bg';
import { CompanyMarquee, type MarqueeEntry } from '@/components/company-marquee';
import { PersonAvatar } from '@/components/person-avatar';
import { ShareButtons } from '@/components/share-buttons';
import { NewsletterSignupForm } from '@/components/newsletter-signup-form';
import { SizzleReel } from '@/components/sizzle-reel';
import { TestimonialScroller } from '@/components/testimonial-scroller';
import type { TestimonialCard } from '@/lib/testimonials';
import { getReadableTextColor } from '@/lib/theme';
import {
  aboutBodyToSafeHtml,
  type EventPageSectionKey,
  type ResolvedEventPageConfig,
} from '@/lib/event-page-config';
import {
  shouldShowHeroGetTicketsCta,
  shouldShowHeroSubmitTalkCta,
} from '@/lib/event-hero-ctas';
import type { PublicTicketCta } from '@/lib/external-ticket';
import {
  getEventTypeBadgeClassName,
  getEventTypeLabel,
} from '@/lib/event-type';
import type { CapacityAvailabilityMessage } from '@/lib/public-availability-messaging';
import { publicSponsorPath } from '@/lib/sponsor-public-path';
import { resolvePublicSponsorLogoUrl } from '@/lib/sponsor-logo';

export type FeaturedSpeaker = {
  name: string;
  photo: string | null;
  title: string | null;
  company: string | null;
};

export type FeaturedSession = {
  id: string;
  title: string;
  speakerName: string | null;
  description: string | null;
  startTime: Date;
  track: { name: string; color: string | null } | null;
  room: { name: string } | null;
  virtualSession: { id: string } | null;
};

/** #917 keynotes section card (isFeatured sessions). */
export type KeynoteCard = {
  id: string;
  title: string;
  speakerName: string | null;
  speakerPhoto: string | null;
  speakerTitle: string | null;
  speakerCompany: string | null;
  description: string | null;
  /** highlightVideoUrl ?? recordingUrl, or null for placeholder. */
  videoUrl: string | null;
};

export type SponsorCard = {
  id: string;
  logoUrl: string | null;
  sponsor: { companyName: string; logoUrl: string | null };
};

/** Logo-only community partner card (free tier; no paid-tier benefits). */
export type CommunityPartnerCard = {
  id: string;
  companyName: string;
  logoUrl: string | null;
  website: string | null;
};

export type TrackCard = {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
};

export type LandingVenue = {
  name: string;
  city: string;
  state: string;
} | null;

export type EventLandingSectionsProps = {
  eventSlug: string;
  eventId: string;
  eventName: string;
  resolved: ResolvedEventPageConfig;
  eventType: string;
  dateRange: string;
  eventFormatLabel: string;
  venue: LandingVenue;
  capacityAvailability: CapacityAvailabilityMessage | null;
  /**
   * #745: past endDate / COMPLETED / CANCELLED — hide hero share and keep
   * capacity label consistent with ticket CTAs (`isEventRegistrationClosed`).
   */
  registrationClosed?: boolean;
  scheduleIsPublished: boolean;
  /**
   * #322: socials render in EventPublicFooter (event layout), not the hero.
   * Prop retained optional for callers that still pass it; ignored here.
   */
  social?: {
    xHandle: string | null;
    linkedinUrl: string | null;
    websiteUrl: string | null;
  };
  ticketSaleOpen: boolean;
  /**
   * #784: when external, public ticket CTAs open this HTTPS URL in a new tab.
   * When null/omitted with ticketSaleOpen, CTAs use native /register.
   * Parent should pass a CTA already gated for closed/past events.
   */
  ticketCtaHref?: string | null;
  ticketCtaExternal?: boolean;
  /**
   * #322: resolved ticket CTA kind from resolvePublicTicketCta. When omitted,
   * derived from ticketSaleOpen / ticketCtaHref for backward compatibility.
   */
  ticketCtaKind?: PublicTicketCta['kind'];
  /** #322: at least one TicketType exists for this event. */
  hasTicketTypes?: boolean;
  cfpOpen: boolean;
  scholarshipOpen: boolean;
  hasPublishedVolunteerNeeds: boolean;
  /**
   * #322: curated attendee organizations for the logo marquee under the hero.
   * Empty / omitted → marquee section is not rendered (no placeholders).
   */
  attendeeOrganizations?: MarqueeEntry[];
  /** Type-driven presentation (#117). */
  showScheduleCta?: boolean;
  emphasizeVenue?: boolean;
  scheduleSectionTitle?: string;
  scheduleCtaLabel?: string;
  registerCtaLabel?: string;
  ticketsSectionTitle?: string;
  ticketsSectionBody?: string;
  featuredSpeakers: FeaturedSpeaker[];
  featuredSessions: FeaturedSession[];
  sponsorsByTier: SponsorCard[];
  /** Free-tier community partners — logo-only, distinct from paid sponsors. */
  communityPartners?: CommunityPartnerCard[];
  tracks: TrackCard[];
  tracksSectionTitle: string;
  formatSessionTime: (startTime: Date) => string;
  /** #661 visual template — structural art direction for hero/speakers. */
  visualTemplate?: 'orbit' | 'broadside';
  /**
   * #917 sizzle reel. Event has no per-event sizzle fields yet — only pass
   * when a real URL is available (schema follow-up). Empty/omitted → section
   * omitted via data availability.
   */
  sizzleVideoUrl?: string | null;
  sizzlePosterUrl?: string | null;
  /** #917 curated isFeatured sessions (already ordered). */
  keynotes?: KeynoteCard[];
  /** #917 highlighted EventTestimonial cards. */
  highlightedTestimonials?: TestimonialCard[];
  /** Event.reviewIcon for the reviews scroller. */
  reviewIcon?: string | null;
};

function primaryButtonStyle(resolved: ResolvedEventPageConfig): CSSProperties | undefined {
  if (!resolved.accentColor) return undefined;
  return {
    backgroundColor: resolved.accentColor,
    color: resolved.accentTextColor,
  };
}

function PrimaryCta({
  href,
  children,
  resolved,
  className = '',
  external = false,
}: {
  href: string;
  children: ReactNode;
  resolved: ResolvedEventPageConfig;
  className?: string;
  /** #784: third-party ticket URLs open in a new tab with rel=noopener. */
  external?: boolean;
}) {
  const style = primaryButtonStyle(resolved);
  const classNameFull = `inline-flex items-center justify-center rounded-full px-6 py-3 font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-400 ${
    style
      ? 'hover:opacity-90'
      : 'bg-nebula-600 text-white hover:bg-nebula-700'
  } ${className}`;
  if (external) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={classNameFull}
        style={style}
      >
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={classNameFull} style={style}>
      {children}
    </Link>
  );
}

/** Secondary outline CTA (Submit a Talk, etc.) — never a dead button; parent gates. */
function SecondaryCta({
  href,
  children,
  className = '',
  variant = 'orbit',
}: {
  href: string;
  children: ReactNode;
  className?: string;
  variant?: 'orbit' | 'broadside';
}) {
  const base =
    variant === 'broadside'
      ? 'inline-flex items-center justify-center rounded-sm border border-stone-300 bg-white px-6 py-3 font-semibold text-stone-800 transition-colors hover:bg-stone-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-700'
      : 'inline-flex items-center justify-center rounded-full border border-[#66AAFF]/40 bg-[#66AAFF]/5 px-6 py-3 font-semibold text-[#66AAFF] transition-colors hover:bg-[#66AAFF]/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-400';
  return (
    <Link href={href} className={`${base} ${className}`}>
      {children}
    </Link>
  );
}

/** Supporting meta under the dominant headline: name · date · format. */
function HeroSupportingMeta({
  eventName,
  dateRange,
  eventFormatLabel,
  variant,
}: {
  eventName: string;
  dateRange: string;
  eventFormatLabel: string;
  variant: 'orbit' | 'broadside';
}) {
  const isBroadside = variant === 'broadside';
  const items = [eventName, dateRange, eventFormatLabel].filter((s) =>
    Boolean(s?.trim())
  );
  if (items.length === 0) return null;
  return (
    <p
      className={
        isBroadside
          ? 'mb-6 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-medium uppercase tracking-[0.12em] text-stone-500'
          : 'mb-6 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs font-medium uppercase tracking-[0.16em] text-white/60 sm:text-[13px] sm:justify-start'
      }
      data-testid="event-hero-meta"
    >
      {items.map((item, i) => (
        <span key={`${item}-${i}`} className="inline-flex items-center gap-3">
          {i > 0 ? (
            <span
              className={isBroadside ? 'text-stone-300' : 'text-white/30'}
              aria-hidden="true"
            >
              ·
            </span>
          ) : null}
          <span className="normal-case tracking-normal">{item}</span>
        </span>
      ))}
    </p>
  );
}

/** #322: attendee-org logo scroller under the hero; omitted when empty. */
function AttendeeOrganizationsMarquee({
  items,
  eventName,
  variant = 'orbit',
}: {
  items: MarqueeEntry[];
  eventName: string;
  variant?: 'orbit' | 'broadside';
}) {
  if (!items || items.length === 0) return null;
  const isBroadside = variant === 'broadside';
  return (
    <section
      className={
        isBroadside
          ? 'border-b border-stone-200 bg-[#faf9f7] py-8'
          : 'border-b border-white/10 bg-space-900 py-8'
      }
      style={isBroadside ? undefined : { backgroundColor: '#0B1426' }}
      aria-label={`Organizations at ${eventName}`}
      data-testid="attendee-orgs-marquee"
    >
      <p
        className={
          isBroadside
            ? 'mb-4 text-center text-xs uppercase tracking-widest text-stone-500'
            : 'mb-4 text-center text-xs uppercase tracking-widest text-white/55'
        }
      >
        Organizations at {eventName}
      </p>
      <CompanyMarquee items={items} variant={variant} />
    </section>
  );
}

function VenueHighlight({
  eventSlug,
  venue,
  emphasize,
}: {
  eventSlug: string;
  venue: NonNullable<LandingVenue>;
  emphasize: boolean;
}) {
  return (
    <div className={emphasize ? 'bg-nebula-50 py-12' : 'bg-white py-12'}>
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div
          className={`flex flex-col gap-4 rounded-xl border p-6 sm:flex-row sm:items-center sm:justify-between ${
            emphasize
              ? 'border-nebula-200 bg-white shadow-sm ring-1 ring-nebula-100'
              : 'border-gray-200 bg-gray-50'
          }`}
        >
          <div className="flex items-start gap-3">
            <MapPin
              className="mt-0.5 h-6 w-6 shrink-0 text-nebula-600"
              aria-hidden="true"
            />
            <div>
              {emphasize ? (
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-nebula-700">
                  Venue & travel
                </p>
              ) : null}
              <p className="text-xl font-semibold text-gray-900">{venue.name}</p>
              <p className="text-gray-600">
                {venue.city}, {venue.state}
              </p>
              {emphasize ? (
                <p className="mt-2 max-w-xl text-sm text-gray-600">
                  Plan travel and lodging around this location. Details and
                  floor maps are on the venue page.
                </p>
              ) : null}
            </div>
          </div>
          <Link
            href={`/events/${eventSlug}/venue`}
            className="inline-flex min-h-11 items-center justify-center rounded-full border border-nebula-600 px-5 py-2.5 text-sm font-semibold text-nebula-700 transition-colors hover:bg-nebula-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600"
          >
            {emphasize ? 'Venue, travel & lodging →' : 'View venue & floor maps →'}
          </Link>
        </div>
      </div>
    </div>
  );
}

function HeroMetaGrid({
  dateRange,
  venue,
  capacityAvailability,
  eventFormatLabel,
  emphasizeVenue,
  registerCtaLabel,
  variant,
}: {
  dateRange: string;
  venue: LandingVenue;
  capacityAvailability: EventLandingSectionsProps['capacityAvailability'];
  eventFormatLabel: string;
  emphasizeVenue: boolean;
  registerCtaLabel: string;
  variant: 'orbit' | 'broadside';
}) {
  const isBroadside = variant === 'broadside';
  const iconClass = isBroadside
    ? 'mt-1 h-5 w-5 flex-shrink-0 text-stone-500'
    : 'mt-1 h-6 w-6 flex-shrink-0 text-nebula-400';
  const labelClass = isBroadside
    ? 'vt-meta-label'
    : 'text-sm font-medium text-gray-400';
  const valueClass = isBroadside
    ? 'text-base font-semibold text-stone-900'
    : 'text-lg font-semibold text-white';
  const subClass = isBroadside ? 'text-sm text-stone-500' : 'text-sm text-gray-400';

  return (
    <div
      className={
        isBroadside
          ? 'mb-10 grid grid-cols-1 gap-6 border-y border-stone-200 py-6 sm:grid-cols-2'
          : 'mb-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4'
      }
      data-hero-meta={variant}
    >
      <div className="flex items-start gap-3">
        <Calendar className={iconClass} aria-hidden="true" />
        <div>
          <p className={labelClass}>Date</p>
          <p className={valueClass}>{dateRange}</p>
        </div>
      </div>
      {venue && (
        <div className="flex items-start gap-3">
          <MapPin className={iconClass} aria-hidden="true" />
          <div>
            <p className={labelClass}>
              {emphasizeVenue ? 'Destination' : 'Location'}
            </p>
            <p className={valueClass}>{venue.name}</p>
            <p className={subClass}>
              {venue.city}, {venue.state}
            </p>
          </div>
        </div>
      )}
      {capacityAvailability ? (
        <div className="flex items-start gap-3">
          <Users className={iconClass} aria-hidden="true" />
          <div>
            <p className={labelClass}>
              {registerCtaLabel === 'RSVP'
                ? 'Seats'
                : registerCtaLabel === 'Enroll'
                  ? 'Enrollment'
                  : 'Registration'}
            </p>
            <p className={valueClass}>{capacityAvailability.message}</p>
          </div>
        </div>
      ) : null}
      <div className="flex items-start gap-3">
        <Clock className={iconClass} aria-hidden="true" />
        <div>
          <p className={labelClass}>Format</p>
          <p className={`${valueClass} capitalize`}>{eventFormatLabel}</p>
        </div>
      </div>
    </div>
  );
}

function HeroSection(props: EventLandingSectionsProps) {
  const {
    eventSlug,
    eventId,
    eventName,
    resolved,
    eventType,
    dateRange,
    eventFormatLabel,
    venue,
    capacityAvailability,
    registrationClosed = false,
    ticketSaleOpen,
    ticketCtaHref = null,
    ticketCtaExternal = false,
    ticketCtaKind,
    hasTicketTypes = false,
    cfpOpen,
    attendeeOrganizations = [],
    emphasizeVenue = false,
    registerCtaLabel = 'Register',
    visualTemplate = 'orbit',
  } = props;

  // #322 / #784: availability-conditional CTAs — no dead buttons.
  // Organizer custom CTA (label + href) still wins when both are set;
  // label is forced to "Get Tickets" so the hero stays focused.
  const customHeroCta = Boolean(resolved.heroCtaLabel && resolved.heroCtaHref);
  const ticketsHref = customHeroCta
    ? resolved.heroCtaHref!
    : ticketCtaHref || `/events/${eventSlug}/register`;
  const ticketsExternal = customHeroCta
    ? /^https?:\/\//i.test(resolved.heroCtaHref || '')
    : ticketCtaExternal;

  const resolvedKind: PublicTicketCta['kind'] =
    ticketCtaKind ??
    (ticketCtaHref
      ? ticketCtaExternal
        ? 'external'
        : 'native'
      : ticketSaleOpen
        ? 'native'
        : 'hidden');

  const showTicketsCta = shouldShowHeroGetTicketsCta({
    ticketCtaKind: resolvedKind,
    hasTicketTypes,
    customHeroCta,
  });
  const showSubmitTalkCta = shouldShowHeroSubmitTalkCta({ cfpOpen });
  const isBroadside = visualTemplate === 'broadside';

  // Broadside: typographic / split magazine hero — no wallpaper, light ground.
  if (isBroadside) {
    return (
      <>
        <header
          className="vt-hero relative overflow-hidden bg-[#faf9f7]"
          aria-labelledby="event-hero-heading"
          data-hero-variant="typographic-split"
          data-testid="event-hero"
        >
          <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-24 lg:px-8">
            <div className="grid gap-12 lg:grid-cols-12 lg:gap-16">
              <div className="lg:col-span-7">
                {resolved.logoUrl && (
                  <div className="mb-8">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={resolved.logoUrl}
                      alt=""
                      width={200}
                      height={48}
                      decoding="async"
                      className="h-9 w-auto max-w-[180px] object-contain opacity-90"
                    />
                  </div>
                )}
                <p className="vt-meta-label mb-3">
                  {getEventTypeLabel(eventType)}
                </p>
                {/* #322: dominant headline; name/date/format as supporting meta. */}
                <h1
                  id="event-hero-heading"
                  className="vt-hero-display mb-4 text-4xl text-stone-950 sm:text-5xl lg:text-6xl"
                  data-testid="event-hero-headline"
                >
                  {resolved.heroHeadline}
                </h1>
                <HeroSupportingMeta
                  eventName={eventName}
                  dateRange={dateRange}
                  eventFormatLabel={eventFormatLabel}
                  variant="broadside"
                />
                {resolved.heroSubhead && (
                  <p className="vt-hero-sub mb-10 text-lg leading-relaxed text-stone-600">
                    {resolved.heroSubhead}
                  </p>
                )}
                <div className="mb-10 flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-center">
                  {showTicketsCta ? (
                    <PrimaryCta
                      href={ticketsHref}
                      resolved={resolved}
                      className="shrink-0 !rounded-sm"
                      external={ticketsExternal}
                    >
                      Get Tickets
                    </PrimaryCta>
                  ) : null}
                  {showSubmitTalkCta ? (
                    <SecondaryCta
                      href={`/events/${eventSlug}/cfp`}
                      variant="broadside"
                      className="shrink-0"
                    >
                      Submit a Talk
                    </SecondaryCta>
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <NewsletterSignupForm
                      eventSlug={eventSlug}
                      buttonLabel="Subscribe"
                      variant="default"
                    />
                  </div>
                </div>
                {!registrationClosed ? (
                  <ShareButtons
                    eventId={eventId}
                    eventSlug={eventSlug}
                    title={eventName}
                    path={`/events/${eventSlug}`}
                    variant="card"
                  />
                ) : null}
              </div>
              <div className="lg:col-span-5">
                <HeroMetaGrid
                  dateRange={dateRange}
                  venue={venue}
                  capacityAvailability={capacityAvailability}
                  eventFormatLabel={eventFormatLabel}
                  emphasizeVenue={emphasizeVenue}
                  registerCtaLabel={registerCtaLabel}
                  variant="broadside"
                />
              </div>
            </div>
          </div>
        </header>

        <AttendeeOrganizationsMarquee
          items={attendeeOrganizations}
          eventName={eventName}
          variant="broadside"
        />

        {venue && emphasizeVenue ? (
          <VenueHighlight eventSlug={eventSlug} venue={venue} emphasize />
        ) : venue ? (
          <VenueHighlight
            eventSlug={eventSlug}
            venue={venue}
            emphasize={false}
          />
        ) : null}
      </>
    );
  }

  // Orbit — full-bleed layered mission-control hero (allthingsai.org style).
  return (
    <>
      {resolved.heroImageUrl && (
        <div className="relative h-64 w-full overflow-hidden bg-gray-900 sm:h-80 md:h-96">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={resolved.heroImageUrl}
            alt=""
            className="h-full w-full object-cover"
          />
          <div className="absolute inset-0 bg-black/40" aria-hidden="true" />
        </div>
      )}

      <header
        className="vt-hero relative overflow-hidden"
        style={{ backgroundColor: '#0B1426' }}
        aria-labelledby="event-hero-heading"
        data-hero-variant="full-bleed-layered"
        data-testid="event-hero"
      >
        <SpaceHeroBg
          seed={100}
          starCount={90}
          shootingStarCount={2}
          imageOpacity={0.45}
          preload
        />
        <div className="relative z-10 mx-auto max-w-4xl px-4 py-16 text-center sm:px-6 sm:py-24 lg:px-8 lg:py-28">
          {resolved.logoUrl && (
            <div className="mb-6 flex justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={resolved.logoUrl}
                alt=""
                width={200}
                height={48}
                decoding="async"
                className="h-10 w-auto max-w-[200px] object-contain sm:h-12"
              />
            </div>
          )}
          <div className="mb-4 flex flex-wrap items-center justify-center gap-2">
            <span
              className={`inline-block rounded-full px-3 py-1 text-xs font-semibold tracking-wide ${getEventTypeBadgeClassName(
                eventType
              )}`}
            >
              {getEventTypeLabel(eventType)}
            </span>
          </div>
          {/* #322: dominant evocative headline (organizer-overridable). */}
          <h1
            id="event-hero-heading"
            className="vt-hero-display mx-auto mb-5 max-w-3xl text-4xl font-bold leading-tight text-white sm:text-5xl lg:text-6xl"
            data-testid="event-hero-headline"
          >
            {resolved.heroHeadline}
          </h1>
          <div className="flex justify-center">
            <HeroSupportingMeta
              eventName={eventName}
              dateRange={dateRange}
              eventFormatLabel={eventFormatLabel}
              variant="orbit"
            />
          </div>
          {resolved.heroSubhead && (
            <p className="vt-hero-sub mx-auto mb-8 max-w-2xl text-base leading-relaxed text-white/70 sm:text-lg">
              {resolved.heroSubhead}
            </p>
          )}

          {/* #322: Get Tickets (only when types exist + open) + Submit a Talk
              (only while CFP open) + subscribe. No dead buttons. Socials → footer. */}
          <div className="mb-8 flex flex-col items-center gap-4 sm:flex-row sm:flex-wrap sm:justify-center">
            {showTicketsCta ? (
              <PrimaryCta
                href={ticketsHref}
                resolved={resolved}
                className="shrink-0"
                external={ticketsExternal}
              >
                Get Tickets
              </PrimaryCta>
            ) : null}
            {showSubmitTalkCta ? (
              <SecondaryCta
                href={`/events/${eventSlug}/cfp`}
                variant="orbit"
                className="shrink-0"
              >
                Submit a Talk
              </SecondaryCta>
            ) : null}
          </div>
          <div className="mx-auto mb-8 max-w-xl">
            <NewsletterSignupForm
              eventSlug={eventSlug}
              buttonLabel="Subscribe to stay in the loop"
              variant="hero"
            />
            <p className="mt-2 text-xs text-white/50">
              Event news and speaker announcements. No spam.
            </p>
          </div>

          {/* Venue / capacity detail stays available but secondary to headline. */}
          {(venue || capacityAvailability) && (
            <div className="mx-auto max-w-3xl">
              <HeroMetaGrid
                dateRange={dateRange}
                venue={venue}
                capacityAvailability={capacityAvailability}
                eventFormatLabel={eventFormatLabel}
                emphasizeVenue={emphasizeVenue}
                registerCtaLabel={registerCtaLabel}
                variant="orbit"
              />
            </div>
          )}

          {/* #745: share only makes sense while the event is still open. */}
          {!registrationClosed ? (
            <div className="mb-2 flex justify-center">
              <ShareButtons
                eventId={eventId}
                eventSlug={eventSlug}
                title={eventName}
                path={`/events/${eventSlug}`}
                variant="hero"
              />
            </div>
          ) : null}
        </div>
      </header>

      <AttendeeOrganizationsMarquee
        items={attendeeOrganizations}
        eventName={eventName}
        variant="orbit"
      />

      {venue && emphasizeVenue ? (
        <VenueHighlight eventSlug={eventSlug} venue={venue} emphasize />
      ) : venue ? (
        <VenueHighlight eventSlug={eventSlug} venue={venue} emphasize={false} />
      ) : null}
    </>
  );
}

function AboutSection({ resolved }: { resolved: ResolvedEventPageConfig }) {
  if (!resolved.aboutBody) return null;
  const html = aboutBodyToSafeHtml(resolved.aboutBody);
  if (!html) return null;
  return (
    <section className="bg-white py-16" aria-labelledby="about-heading">
      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
        <h2 id="about-heading" className="mb-6 text-3xl font-bold text-gray-900">
          About
        </h2>
        <div
          className="prose prose-gray max-w-none space-y-4"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </section>
  );
}

function SpeakersSection(props: EventLandingSectionsProps) {
  const { eventSlug, featuredSpeakers, visualTemplate = 'orbit' } = props;
  if (featuredSpeakers.length === 0) return null;
  const isBroadside = visualTemplate === 'broadside';
  return (
    <section
      className={
        isBroadside ? 'bg-[#faf9f7] py-20' : 'bg-gray-50 py-16'
      }
      aria-labelledby="featured-speakers-heading"
      data-speaker-variant={
        isBroadside ? 'portrait-editorial' : 'flip-dense'
      }
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mb-10 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <h2
            id="featured-speakers-heading"
            className={
              isBroadside
                ? 'vt-hero-display text-3xl text-stone-950 sm:text-4xl'
                : 'text-3xl font-bold text-gray-900'
            }
          >
            Featured Speakers
          </h2>
          <Link
            href={`/events/${eventSlug}/speakers`}
            className={
              isBroadside
                ? 'inline-flex min-h-11 items-center text-sm font-medium text-stone-700 underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-700'
                : 'inline-flex min-h-11 items-center text-sm font-semibold text-nebula-600 hover:text-nebula-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600'
            }
          >
            See all speakers →
          </Link>
        </div>
        <ul
          className={
            isBroadside
              ? 'grid grid-cols-1 gap-10 sm:grid-cols-2 lg:grid-cols-3'
              : 'grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4'
          }
        >
          {featuredSpeakers.map((speaker) => {
            const subtitle = [speaker.title, speaker.company]
              .filter(Boolean)
              .join(' · ');
            return (
              <li key={speaker.name}>
                <article
                  className={
                    isBroadside
                      ? 'vt-speaker-card flex h-full flex-col gap-4 border-b border-stone-200 pb-8 sm:flex-row sm:items-start'
                      : 'vt-speaker-card flex h-full flex-col items-center rounded-xl border border-gray-200 bg-white p-5 text-center shadow-sm'
                  }
                >
                  <PersonAvatar
                    name={speaker.name}
                    uploadedAvatarUrl={speaker.photo}
                    className={
                      isBroadside
                        ? 'h-28 w-28 shrink-0 text-2xl ring-1 ring-stone-200 sm:h-32 sm:w-32 sm:text-3xl'
                        : 'mb-3 h-20 w-20 text-xl ring-2 ring-nebula-100 sm:h-24 sm:w-24 sm:text-2xl'
                    }
                  />
                  <div className={isBroadside ? 'min-w-0 flex-1' : ''}>
                    <h3
                      className={
                        isBroadside
                          ? 'vt-hero-display text-xl text-stone-950'
                          : 'text-sm font-semibold text-gray-900 sm:text-base'
                      }
                    >
                      {speaker.name}
                    </h3>
                    {subtitle ? (
                      <p
                        className={
                          isBroadside
                            ? 'mt-2 text-sm leading-relaxed text-stone-600'
                            : 'mt-1 line-clamp-2 text-xs text-gray-600 sm:text-sm'
                        }
                      >
                        {subtitle}
                      </p>
                    ) : null}
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

function SponsorsSection(props: EventLandingSectionsProps) {
  const { eventSlug, sponsorsByTier, communityPartners = [] } = props;
  if (sponsorsByTier.length === 0 && communityPartners.length === 0) return null;
  return (
    <>
      {sponsorsByTier.length > 0 && (
        <section className="bg-white py-16" aria-labelledby="sponsors-heading">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mb-8 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <h2 id="sponsors-heading" className="text-3xl font-bold text-gray-900">
                Our Sponsors
              </h2>
              <Link
                href={`/events/${eventSlug}/sponsors`}
                className="inline-flex min-h-11 items-center text-sm font-semibold text-nebula-600 hover:text-nebula-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600"
              >
                Our sponsors →
              </Link>
            </div>
            <div
              className="overflow-x-auto overscroll-x-contain pb-2 [-ms-overflow-style:none] [scrollbar-width:thin]"
              role="region"
              aria-label="Sponsor logos"
              tabIndex={0}
            >
              <ul className="flex w-max min-w-full items-center gap-6 px-1">
                {sponsorsByTier.map((es) => {
                  const logo = resolvePublicSponsorLogoUrl({
                    logoUrl: es.logoUrl || es.sponsor.logoUrl,
                    companyName: es.sponsor.companyName,
                  });
                  const href = publicSponsorPath(eventSlug, es.sponsor.companyName);
                  return (
                    <li key={es.id} className="shrink-0">
                      <Link
                        href={href}
                        className="flex h-24 w-40 items-center justify-center rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 transition-shadow hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600"
                        title={es.sponsor.companyName}
                      >
                        {logo ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={logo}
                            alt={es.sponsor.companyName}
                            width={160}
                            height={56}
                            loading="lazy"
                            decoding="async"
                            className="max-h-14 w-auto max-w-full object-contain"
                          />
                        ) : (
                          <span className="text-center text-sm font-semibold text-gray-700">
                            {es.sponsor.companyName}
                          </span>
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </section>
      )}

      {communityPartners.length > 0 && (
        <section
          className="bg-gray-50 py-12"
          aria-labelledby="community-partners-heading"
        >
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mb-6 text-center">
              <h2
                id="community-partners-heading"
                className="text-2xl font-bold text-gray-900"
              >
                Community Partners
              </h2>
              <p className="mt-1 text-sm text-gray-500">
                Community organizations supporting the event
              </p>
            </div>
            <ul className="flex flex-wrap items-center justify-center gap-4">
              {communityPartners.map((partner) => {
                const logo = resolvePublicSponsorLogoUrl({
                  logoUrl: partner.logoUrl,
                  companyName: partner.companyName,
                });
                const className =
                  'flex h-16 w-36 items-center justify-center rounded-lg border border-dashed border-gray-300 bg-white px-3 py-2';
                const content = logo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={logo}
                    alt={partner.companyName}
                    width={120}
                    height={40}
                    loading="lazy"
                    decoding="async"
                    className="max-h-10 w-auto max-w-full object-contain opacity-90"
                  />
                ) : (
                  <span className="text-center text-xs font-medium text-gray-600">
                    {partner.companyName}
                  </span>
                );
                return (
                  <li key={partner.id}>
                    {partner.website ? (
                      <a
                        href={partner.website}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`${className} transition-shadow hover:shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600`}
                        title={partner.companyName}
                      >
                        {content}
                      </a>
                    ) : (
                      <div className={className} title={partner.companyName}>
                        {content}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      )}
    </>
  );
}

function TracksSection(props: EventLandingSectionsProps) {
  const { tracks, tracksSectionTitle } = props;
  if (tracks.length === 0) return null;
  return (
    <section className="bg-gray-50 py-16" aria-labelledby="tracks-heading">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <h2 id="tracks-heading" className="mb-12 text-3xl font-bold text-gray-900">
          {tracksSectionTitle}
        </h2>
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
          {tracks.map((track) => (
            <div
              key={track.id}
              className="rounded-lg border border-gray-200 bg-white p-6"
            >
              <div
                className="mb-4 h-2 w-12 rounded-full"
                style={{ backgroundColor: track.color || '#3b82f6' }}
                aria-hidden="true"
              />
              <h3 className="mb-2 text-xl font-semibold text-gray-900">
                {track.name}
              </h3>
              {track.description && (
                <p className="text-gray-600">{track.description}</p>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function ScheduleSection(props: EventLandingSectionsProps) {
  const {
    eventSlug,
    featuredSessions,
    formatSessionTime,
    resolved,
    scheduleSectionTitle = 'Featured Sessions',
    scheduleCtaLabel = 'View Full Schedule',
  } = props;
  if (featuredSessions.length === 0) return null;
  return (
    <section className="py-16" aria-labelledby="featured-sessions-heading">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <h2
          id="featured-sessions-heading"
          className="mb-12 text-3xl font-bold text-gray-900"
        >
          {scheduleSectionTitle}
        </h2>
        <div className="space-y-4">
          {featuredSessions.map((session) => (
            <div
              key={session.id}
              className="rounded-lg border border-gray-200 bg-white p-6 transition-shadow hover:shadow-md"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1">
                  <h3 className="mb-2 text-xl font-semibold text-gray-900">
                    {session.title}
                  </h3>
                  {session.speakerName && (
                    <p className="mb-2 text-gray-600">by {session.speakerName}</p>
                  )}
                  {session.description && (
                    <p className="text-sm text-gray-600">{session.description}</p>
                  )}
                  {session.virtualSession && (
                    <Link
                      href={`/events/${eventSlug}/virtual/${session.id}`}
                      className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-rocket-600 hover:text-rocket-700"
                    >
                      <Video className="h-4 w-4" aria-hidden="true" />
                      Join virtually
                    </Link>
                  )}
                </div>
                <div className="text-right">
                  {session.track && (
                    <div
                      className="mb-2 inline-block rounded-full px-3 py-1 text-xs font-medium"
                      style={{
                        backgroundColor: session.track.color || '#3b82f6',
                        color: getReadableTextColor(
                          session.track.color || '#3b82f6'
                        ),
                      }}
                    >
                      {session.track.name}
                    </div>
                  )}
                  {session.room && (
                    <p className="text-sm text-gray-500">{session.room.name}</p>
                  )}
                  <p className="mt-1 text-sm text-gray-500">
                    {formatSessionTime(session.startTime)}
                  </p>
                </div>
              </div>
            </div>
          ))}
        </div>
        <div className="mt-8 text-center">
          <PrimaryCta href={`/events/${eventSlug}/schedule`} resolved={resolved}>
            {scheduleCtaLabel}
          </PrimaryCta>
        </div>
      </div>
    </section>
  );
}

function CtaBand({
  id,
  title,
  body,
  href,
  label,
  icon,
  resolved,
  tone = 'light',
  external = false,
}: {
  id: string;
  title: string;
  body: string;
  href: string;
  label: string;
  icon: ReactNode;
  resolved: ResolvedEventPageConfig;
  tone?: 'light' | 'dark';
  external?: boolean;
}) {
  const isDark = tone === 'dark';
  return (
    <section
      className={isDark ? 'bg-space-900 py-16 text-white' : 'bg-white py-16'}
      aria-labelledby={id}
      style={isDark ? { backgroundColor: '#0B1426' } : undefined}
    >
      <div className="mx-auto max-w-3xl px-4 text-center sm:px-6 lg:px-8">
        <div className="mb-4 flex justify-center" aria-hidden="true">
          {icon}
        </div>
        <h2
          id={id}
          className={`mb-3 text-3xl font-bold ${isDark ? 'text-white' : 'text-gray-900'}`}
        >
          {title}
        </h2>
        <p
          className={`mb-8 text-lg ${isDark ? 'text-gray-300' : 'text-gray-600'}`}
        >
          {body}
        </p>
        <PrimaryCta href={href} resolved={resolved} external={external}>
          {label}
        </PrimaryCta>
      </div>
    </section>
  );
}

function TicketsSection(props: EventLandingSectionsProps) {
  const title = props.ticketsSectionTitle || 'Tickets';
  const body =
    props.ticketsSectionBody ||
    'Secure your seat — registration is open now.';
  const label =
    props.resolved.heroCtaLabel || props.registerCtaLabel || 'Register';
  const href =
    props.ticketCtaHref || `/events/${props.eventSlug}/register`;
  return (
    <CtaBand
      id="tickets-heading"
      title={title}
      body={body}
      href={href}
      label={label}
      icon={<Ticket className="h-10 w-10 text-nebula-500" />}
      resolved={props.resolved}
      external={Boolean(props.ticketCtaExternal)}
    />
  );
}

function CfpSection(props: EventLandingSectionsProps) {
  return (
    <CtaBand
      id="cfp-heading"
      title="Call for Proposals"
      body="Share your talk idea with our community. Submissions are open."
      href={`/events/${props.eventSlug}/cfp`}
      label="Submit a Talk"
      icon={<Mic2 className="h-10 w-10 text-rocket-500" />}
      resolved={props.resolved}
      tone="dark"
    />
  );
}

function ScholarshipsSection(props: EventLandingSectionsProps) {
  return (
    <CtaBand
      id="scholarships-heading"
      title="Scholarships"
      body="Need support to attend? Apply for a scholarship."
      href={`/events/${props.eventSlug}/scholarships`}
      label="Apply for Scholarship"
      icon={<GraduationCap className="h-10 w-10 text-nebula-500" />}
      resolved={props.resolved}
    />
  );
}

function RecapSection(props: EventLandingSectionsProps) {
  return (
    <CtaBand
      id="recap-heading"
      title="Event Recap"
      body="Relive highlights, session recordings, and attendee reviews."
      href={`/events/${props.eventSlug}/recap`}
      label="View Recap"
      icon={<Film className="h-10 w-10 text-rocket-500" />}
      resolved={props.resolved}
      tone="dark"
    />
  );
}

/** #917: per-event sizzle — reuses homepage click-to-play pattern. */
function SizzleSection(props: EventLandingSectionsProps) {
  const videoUrl = props.sizzleVideoUrl?.trim();
  if (!videoUrl) return null;
  return (
    <SizzleReel
      videoUrl={videoUrl}
      posterUrl={props.sizzlePosterUrl}
      tone="light"
      eyebrow="Watch"
      heading="What it actually feels like"
    />
  );
}

/** #917: featured (isFeatured) talks grid with highlight/recording video. */
function KeynotesSection(props: EventLandingSectionsProps) {
  const keynotes = props.keynotes ?? [];
  if (keynotes.length === 0) return null;

  return (
    <section className="bg-gray-50 py-16" aria-labelledby="keynotes-heading">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <h2
          id="keynotes-heading"
          className="mb-3 text-3xl font-bold text-gray-900"
        >
          Featured keynotes
        </h2>
        <p className="mb-10 max-w-2xl text-sm text-gray-600">
          Curated talks from the program — short clips when available.
        </p>
        <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {keynotes.map((session) => {
            const meta = [
              session.speakerTitle,
              session.speakerCompany,
            ]
              .filter(Boolean)
              .join(' · ');
            return (
              <li key={session.id}>
                <article className="flex h-full flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
                  {session.videoUrl ? (
                    <a
                      href={session.videoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="group relative block aspect-video bg-gray-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600"
                      aria-label={`Watch highlight: ${session.title}`}
                    >
                      {session.speakerPhoto ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={session.speakerPhoto}
                          alt=""
                          className="absolute inset-0 h-full w-full object-cover opacity-50 transition group-hover:opacity-60"
                        />
                      ) : null}
                      <span className="absolute inset-0 flex items-center justify-center">
                        <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white/95 text-space-900 shadow-md transition group-hover:scale-105">
                          <Play
                            className="h-6 w-6 translate-x-0.5"
                            fill="currentColor"
                            aria-hidden="true"
                          />
                        </span>
                      </span>
                    </a>
                  ) : (
                    <div
                      className="flex aspect-video items-center justify-center bg-gray-100 text-sm text-gray-500"
                      aria-label="Video coming soon"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Video className="h-5 w-5" aria-hidden="true" />
                        Highlight coming soon
                      </span>
                    </div>
                  )}
                  <div className="flex flex-1 flex-col p-5">
                    <h3 className="text-lg font-semibold text-gray-900">
                      {session.title}
                    </h3>
                    {session.speakerName ? (
                      <div className="mt-3 flex items-center gap-3">
                        <PersonAvatar
                          name={session.speakerName}
                          uploadedAvatarUrl={session.speakerPhoto}
                          className="h-9 w-9 text-xs"
                        />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-gray-800">
                            {session.speakerName}
                          </p>
                          {meta ? (
                            <p className="truncate text-xs text-gray-500">
                              {meta}
                            </p>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                    {session.description ? (
                      <p className="mt-3 line-clamp-3 text-sm text-gray-600">
                        {session.description}
                      </p>
                    ) : null}
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

/** #917: highlighted EventTestimonial scroller (not SessionReview). */
function ReviewsSection(props: EventLandingSectionsProps) {
  const items = props.highlightedTestimonials ?? [];
  if (items.length === 0) return null;
  return (
    <TestimonialScroller
      items={items}
      reviewIcon={props.reviewIcon}
      heading="What people are saying"
      description="Highlighted attendee and partner testimonials."
    />
  );
}

const SECTION_RENDERERS: Record<
  EventPageSectionKey,
  (props: EventLandingSectionsProps) => ReactNode
> = {
  hero: (p) => <HeroSection {...p} />,
  about: (p) => <AboutSection resolved={p.resolved} />,
  schedule: (p) => <ScheduleSection {...p} />,
  speakers: (p) => <SpeakersSection {...p} />,
  sponsors: (p) => <SponsorsSection {...p} />,
  tickets: (p) => <TicketsSection {...p} />,
  cfp: (p) => <CfpSection {...p} />,
  scholarships: (p) => <ScholarshipsSection {...p} />,
  tracks: (p) => <TracksSection {...p} />,
  sizzle: (p) => <SizzleSection {...p} />,
  keynotes: (p) => <KeynotesSection {...p} />,
  reviews: (p) => <ReviewsSection {...p} />,
  recap: (p) => <RecapSection {...p} />,
};

export function EventLandingSections(props: EventLandingSectionsProps) {
  return (
    <>
      {props.resolved.sections.map((key) => {
        const render = SECTION_RENDERERS[key];
        return <div key={key}>{render(props)}</div>;
      })}
    </>
  );
}
