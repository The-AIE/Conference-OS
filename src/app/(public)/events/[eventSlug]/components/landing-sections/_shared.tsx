/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import { Calendar, MapPin, Users, Clock } from "lucide-react";
import { CompanyMarquee, type MarqueeEntry } from "@/components/company-marquee";
import type { TestimonialCard } from "@/lib/testimonials";
import { type ResolvedEventPageConfig } from "@/lib/event-page-config";
import type { PublicTicketCta } from "@/lib/external-ticket";
import type { CapacityAvailabilityMessage } from "@/lib/public-availability-messaging";
import type { EventTravelContent } from "@/lib/event-travel-content";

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
  /**
   * The event has a public calendar export (/calendar.ics; not DRAFT). Gates
   * the hero "Add to calendar" link. Omitted/false → link hidden.
   */
  calendarExportAvailable?: boolean;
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
  /** Vector-mark size from site chrome. Omitted keeps the product tile. */
  marqueeTile?: 'standard' | 'compact';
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
   * #917 sizzle reel from Event.sizzleVideoUrl / sizzlePosterUrl.
   * Empty/omitted → section omitted via data availability (no org fallback).
   */
  sizzleVideoUrl?: string | null;
  sizzlePosterUrl?: string | null;
  /** #917 curated isFeatured sessions (already ordered). */
  keynotes?: KeynoteCard[];
  /** #917 highlighted EventTestimonial cards. */
  highlightedTestimonials?: TestimonialCard[];
  /** Event.reviewIcon for the reviews scroller. */
  reviewIcon?: string | null;
  /** #9: hotel blocks + transit info for the Travel section. */
  travelContent?: EventTravelContent;
  /**
   * #9: read directly from Venue.parkingInfo — reused, not duplicated, on
   * the Travel page. Null/omitted when there is no venue or no parking note.
   */
  venueParkingInfo?: string | null;
};

function primaryButtonStyle(resolved: ResolvedEventPageConfig): CSSProperties | undefined {
  if (!resolved.accentColor) return undefined;
  return {
    backgroundColor: resolved.accentColor,
    color: resolved.accentTextColor,
  };
}

export function PrimaryCta({
  href,
  children,
  resolved,
  className = '',
  external = false,
  ariaLabel,
}: {
  href: string;
  children: ReactNode;
  resolved: ResolvedEventPageConfig;
  className?: string;
  /** #784: third-party ticket URLs open in a new tab with rel=noopener. */
  external?: boolean;
  /**
   * #9 round 2 review: override the accessible name when `children` alone
   * would be ambiguous — e.g. a repeated "Book now" across several hotel
   * cards. Leaves the visible label untouched.
   */
  ariaLabel?: string;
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
        aria-label={ariaLabel}
      >
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={classNameFull} style={style} aria-label={ariaLabel}>
      {children}
    </Link>
  );
}

/** Secondary outline CTA (Submit a Talk, etc.) — never a dead button; parent gates. */

export function SecondaryCta({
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

export function HeroSupportingMeta({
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

export function AttendeeOrganizationsMarquee({
  items,
  eventName,
  variant = 'orbit',
  tile = 'standard',
}: {
  items: MarqueeEntry[];
  eventName: string;
  variant?: 'orbit' | 'broadside';
  tile?: 'standard' | 'compact';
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
      <CompanyMarquee items={items} variant={variant} tone="grayscale" tile={tile} />
    </section>
  );
}

export function VenueHighlight({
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

export function HeroMetaGrid({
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

export function CtaBand({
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
