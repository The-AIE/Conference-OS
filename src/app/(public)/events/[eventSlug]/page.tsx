/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
// See src/app/page.tsx for why this changed from force-dynamic to ISR —
// same fix, same reasoning (this route is one of the two Lighthouse CI
// URLs that failed the performance budget on PR #19). Nothing here is
// per-request personalized.
export const revalidate = 60;

import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { format } from 'date-fns';
import { tzDateTime } from '@/lib/format-time';
import { getReadableTextColor } from '@/lib/theme';
import { Calendar, MapPin, Users, Clock, Video } from 'lucide-react';
import { EventWrapper } from './event-wrapper';
import { SpaceHeroBg } from '@/components/space-hero-bg';
import { SocialIcon } from '@/components/social-icon';
import { PersonAvatar } from '@/components/person-avatar';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import { isSessionWithinEventWindow } from '@/lib/schedule-editor';
import { isDemoRole, parseDemoRole, projectEventForDemoRole, getDemoRoleNav } from '@/lib/demo-mode';
import { getCapacityAvailabilityMessage } from '@/lib/public-availability-messaging';
import {
  getEventTypeBadgeClassName,
  getEventTypeLabel,
  getEventTypePresentation,
} from '@/lib/event-type';
import {
  loadCrossEventHighlightedTestimonials,
  loadEventApprovedTestimonials,
} from '@/lib/testimonials';
import { loadPublicEventReviewSocialProof } from '@/lib/event-reviews-data';
import { TestimonialsSection } from '@/components/testimonials-section';
import { ConferenceReviewsSection } from '@/components/conference-reviews-section';

const FEATURED_SPEAKER_LIMIT = 8;
const NON_SPEAKER_SESSION_TYPES = new Set(['BREAK', 'LUNCH', 'NETWORKING']);

type SpeakerSourceSession = {
  speakerName: string | null;
  speakerPhoto: string | null;
  speakerTitle: string | null;
  speakerCompany: string | null;
  sessionType: string;
};

/** Prefer keynotes, dedupe by speaker name, fill to ~6–8 cards. */
function pickFeaturedSpeakers(
  sessions: SpeakerSourceSession[],
  limit = FEATURED_SPEAKER_LIMIT
) {
  const ranked = [...sessions].sort((a, b) => {
    const aKey = a.sessionType === 'KEYNOTE' ? 0 : 1;
    const bKey = b.sessionType === 'KEYNOTE' ? 0 : 1;
    return aKey - bKey;
  });

  const seen = new Set<string>();
  const featured: {
    name: string;
    photo: string | null;
    title: string | null;
    company: string | null;
  }[] = [];

  for (const session of ranked) {
    const name = session.speakerName?.trim();
    if (!name) continue;
    if (NON_SPEAKER_SESSION_TYPES.has(session.sessionType)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    featured.push({
      name,
      photo: session.speakerPhoto,
      title: session.speakerTitle,
      company: session.speakerCompany,
    });
    if (featured.length >= limit) break;
  }

  return featured;
}

interface EventPageProps {
  params: Promise<{
    eventSlug: string;
  }>;
  searchParams?: Promise<{ demo?: string | string[] }>;
}

export async function generateMetadata({ params }: EventPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
  });

  if (!event) {
    return {
      title: 'Event Not Found',
    };
  }

  return {
    title: event.name,
    description: event.description || 'Join us at this amazing conference',
  };
}

export default async function EventPage({ params, searchParams }: EventPageProps) {
  const { eventSlug } = await params;
  const resolvedSearchParams = await searchParams;
  const demoRoleParam = resolvedSearchParams?.demo;
  const demoRole = typeof demoRoleParam === 'string' ? demoRoleParam : Array.isArray(demoRoleParam) ? demoRoleParam[0] : null;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      venue: true,
      tracks: {
        where: { sessions: { some: { isPublished: true } } },
        include: {
          sessions: {
            where: { isPublished: true },
            take: 1,
          },
        },
      },
      sessions: {
        where: { isPublished: true },
        include: {
          track: true,
          room: true,
          virtualSession: { select: { id: true } },
        },
        orderBy: { startTime: 'asc' },
      },
      sponsors: {
        include: {
          sponsor: true,
          tier: true,
        },
      },
      _count: {
        select: {
          registrations: true,
          volunteerNeeds: { where: { isPublished: true } },
        },
      },
    },
  });

  if (!event) {
    notFound();
  }

  const [localTestimonials, crossEventTestimonials, conferenceSocialProof] =
    await Promise.all([
      loadEventApprovedTestimonials(event.id),
      loadCrossEventHighlightedTestimonials({ excludeEventId: event.id }),
      loadPublicEventReviewSocialProof(event.id),
    ]);

  const eventStartDate = format(event.startDate, 'MMMM d, yyyy');
  const eventEndDate = format(event.endDate, 'MMMM d, yyyy');
  const scheduleIsPublished = isSchedulePublished(event.scheduleStatus);
  const typePresentation = getEventTypePresentation(event.eventType);
  const hasPublishedVolunteerNeeds = event._count.volunteerNeeds > 0;
  const capacityAvailability = event.totalCapacity
    ? getCapacityAvailabilityMessage({
        capacity: event.totalCapacity,
        occupied: event._count.registrations,
      })
    : null;
  // Hide sessions that fall outside the event window so public visitors never
  // see a featured talk dated the day before (or after) the event.
  const featuredSessions = event.sessions
    .filter((session) =>
      isSessionWithinEventWindow(
        session.startTime,
        session.endTime,
        event.startDate,
        event.endDate
      )
    )
    .slice(0, 6);
  const featuredSpeakers = scheduleIsPublished
    ? pickFeaturedSpeakers(event.sessions)
    : [];

  // Sponsors ordered by tier (ORGANIZING first, then displayOrder), then company.
  const sponsorsByTier = [...event.sponsors].sort((a, b) => {
    if (a.tier.kind !== b.tier.kind) {
      return a.tier.kind === 'ORGANIZING' ? -1 : 1;
    }
    if (a.tier.displayOrder !== b.tier.displayOrder) {
      return a.tier.displayOrder - b.tier.displayOrder;
    }
    return a.sponsor.companyName.localeCompare(b.sponsor.companyName);
  });
  const dateRange =
    eventStartDate === eventEndDate
      ? eventStartDate
      : `${eventStartDate} – ${eventEndDate}`;

  // Demo Mode: role is validated server-side for landing-page projection.
  // The sticky Demo Mode bar is rendered by the event layout (site-wide).
  const validDemoRole = event.demoMode ? parseDemoRole(demoRole) : null;

  // When a demo role is active, project the event through the allowlist.
  // This ensures only redacted, safe fields are used for demo rendering.
  const demoProjection = validDemoRole
    ? projectEventForDemoRole(event, validDemoRole)
    : null;

  return (
    <EventWrapper
      eventSlug={eventSlug}
      agentName={event.agentName}
      agentEnabled={event.agentEnabled}
      agentGreeting={event.agentGreeting}
      agentAvatarUrl={event.agentAvatarUrl}
      supportEmail={event.supportEmail}
    >
      <div className="ata-theme flex flex-col">
      {/* Hero Section */}
      {event.bannerUrl && (
        <div className="relative h-64 sm:h-80 md:h-96 w-full overflow-hidden bg-gray-900">
          <img
            src={event.bannerUrl}
            alt={event.name}
            className="h-full w-full object-cover"
          />
          <div className="absolute inset-0 bg-black/40" />
        </div>
      )}

      {/* Event Header — allthingsai.org-matched space hero: animated stars,
          gradient overlays, Verdana headline (see .ata-theme). */}
      <div className="relative overflow-hidden" style={{ backgroundColor: '#0B1426' }}>
        <SpaceHeroBg seed={100} starCount={90} shootingStarCount={2} imageOpacity={0.45} />
        <div className="relative z-10 mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-16 sm:py-20">
          <div>
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <span
                className={`inline-block rounded-full px-3 py-1 text-xs font-semibold tracking-wide ${getEventTypeBadgeClassName(
                  event.eventType
                )}`}
              >
                {getEventTypeLabel(event.eventType)}
              </span>
            </div>
            <h1 className="text-4xl sm:text-5xl font-bold text-white mb-6">{event.name}</h1>

            {/* Event Info Grid */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-8">
              {/* Date */}
              <div className="flex items-start gap-3">
                <Calendar className="h-6 w-6 text-nebula-400 flex-shrink-0 mt-1" />
                <div>
                  <p className="text-sm font-medium text-gray-400">Date</p>
                  <p className="text-lg font-semibold text-white">{dateRange}</p>
                </div>
              </div>

              {/* Venue */}
              {event.venue && (
                <div className="flex items-start gap-3">
                  <MapPin className="h-6 w-6 text-nebula-400 flex-shrink-0 mt-1" />
                  <div>
                    <p className="text-sm font-medium text-gray-400">Location</p>
                    <p className="text-lg font-semibold text-white">{event.venue.name}</p>
                    <p className="text-sm text-gray-400">
                      {event.venue.city}, {event.venue.state}
                    </p>
                  </div>
                </div>
              )}

              {/* Availability — honest states only (no raw N of N / empty demand) */}
              {capacityAvailability ? (
                <div className="flex items-start gap-3">
                  <Users className="h-6 w-6 text-nebula-400 flex-shrink-0 mt-1" />
                  <div>
                    <p className="text-sm font-medium text-gray-400">Registration</p>
                    <p className="text-lg font-semibold text-white">
                      {capacityAvailability.message}
                    </p>
                  </div>
                </div>
              ) : null}

              {/* Format */}
              <div className="flex items-start gap-3">
                <Clock className="h-6 w-6 text-nebula-400 flex-shrink-0 mt-1" />
                <div>
                  <p className="text-sm font-medium text-gray-400">Format</p>
                  <p className="text-lg font-semibold text-white capitalize">
                    {event.eventFormat.replace(/_/g, ' ').toLowerCase()}
                  </p>
                </div>
              </div>
            </div>

            {/* Description */}
            {event.description && (
              <div className="mb-8">
                <p className="text-lg text-gray-300 leading-relaxed">{event.description}</p>
              </div>
            )}

            {/* CTA Buttons — primary action matches nav "Register" so visitors
                see one clear conversion path (start checkout). Nav "Tickets"
                remains the secondary pricing/tiers entry to the same page. */}
            <div className="flex flex-wrap gap-3 mb-8">
              {event.ticketSaleOpen && (
                <Link
                  href={`/events/${eventSlug}/register`}
                  className="inline-flex items-center justify-center rounded-full bg-nebula-600 px-6 py-3 font-semibold text-white hover:bg-nebula-700 transition-colors"
                >
                  Register
                </Link>
              )}
              {event.cfpOpen && (
                <Link
                  href={`/events/${eventSlug}/cfp`}
                  className="inline-flex items-center justify-center rounded-full bg-rocket-700 px-6 py-3 font-semibold text-white hover:bg-rocket-800 transition-colors"
                >
                  Submit a Talk
                </Link>
              )}
              {event.scholarshipOpen && (
                <Link
                  href={`/events/${eventSlug}/scholarships`}
                  className="inline-flex items-center justify-center rounded-full bg-rocket-700 px-6 py-3 font-semibold text-white hover:bg-rocket-800 transition-colors"
                >
                  Apply for Scholarship
                </Link>
              )}
              {hasPublishedVolunteerNeeds && (
                <Link
                  href={`/events/${eventSlug}/volunteers`}
                  className="inline-flex items-center justify-center rounded-full bg-rocket-700 px-6 py-3 font-semibold text-white hover:bg-rocket-800 transition-colors"
                >
                  Volunteer
                </Link>
              )}
              <Link
                href={`/events/${eventSlug}/schedule`}
                className="inline-flex items-center justify-center rounded-full border border-white/30 px-6 py-3 font-semibold text-white hover:bg-white/10 transition-colors"
              >
                {scheduleIsPublished ? 'View Schedule' : 'Schedule coming soon'}
              </Link>
              <Link
                href={`/events/${eventSlug}/review`}
                className="inline-flex items-center justify-center rounded-full border border-white/30 px-6 py-3 font-semibold text-white hover:bg-white/10 transition-colors"
              >
                Leave a review
              </Link>
            </div>

            {/* Social Links */}
            {(event.xHandle || event.linkedinUrl || event.websiteUrl) && (
              <div className="flex gap-4 pb-8 border-b border-gray-200">
                {event.xHandle && (
                  <a
                    href={`https://x.com/${event.xHandle.replace(/^@/, '')}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-nebula-600 hover:text-nebula-700"
                  >
                    <SocialIcon platform="x" className="h-4 w-4" /> X (Twitter)
                  </a>
                )}
                {event.linkedinUrl && (
                  <a
                    href={event.linkedinUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-nebula-600 hover:text-nebula-700"
                  >
                    <SocialIcon platform="linkedin" className="h-4 w-4" /> LinkedIn
                  </a>
                )}
                {event.websiteUrl && (
                  <a
                    href={event.websiteUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-nebula-600 hover:text-nebula-700"
                  >
                    <SocialIcon platform="website" className="h-4 w-4" /> Website
                  </a>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Venue summary → full details + floor maps on /venue */}
      {event.venue && (
        <div className="bg-white py-12">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="flex flex-col gap-4 rounded-xl border border-gray-200 bg-gray-50 p-6 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <MapPin
                  className="mt-0.5 h-6 w-6 shrink-0 text-nebula-600"
                  aria-hidden="true"
                />
                <div>
                  <h2 className="text-xl font-semibold text-gray-900">
                    {event.venue.name}
                  </h2>
                  <p className="text-gray-600">
                    {event.venue.city}, {event.venue.state}
                  </p>
                </div>
              </div>
              <Link
                href={`/events/${eventSlug}/venue`}
                className="inline-flex min-h-11 items-center justify-center rounded-full border border-nebula-600 px-5 py-2.5 text-sm font-semibold text-nebula-700 transition-colors hover:bg-nebula-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600"
              >
                View venue & floor maps →
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* Featured Speakers — keynotes first, deduped by name */}
      {scheduleIsPublished && featuredSpeakers.length > 0 && (
        <section
          className="bg-gray-50 py-16"
          aria-labelledby="featured-speakers-heading"
        >
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mb-10 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <h2
                id="featured-speakers-heading"
                className="text-3xl font-bold text-gray-900"
              >
                Featured Speakers
              </h2>
              <Link
                href={`/events/${eventSlug}/speakers`}
                className="inline-flex min-h-11 items-center text-sm font-semibold text-nebula-600 hover:text-nebula-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600"
              >
                See all speakers →
              </Link>
            </div>
            <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4">
              {featuredSpeakers.map((speaker) => {
                const subtitle = [speaker.title, speaker.company]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <li key={speaker.name}>
                    <article className="flex h-full flex-col items-center rounded-xl border border-gray-200 bg-white p-5 text-center shadow-sm">
                      <PersonAvatar
                        name={speaker.name}
                        uploadedAvatarUrl={speaker.photo}
                        className="mb-3 h-20 w-20 text-xl ring-2 ring-nebula-100 sm:h-24 sm:w-24 sm:text-2xl"
                      />
                      <h3 className="text-sm font-semibold text-gray-900 sm:text-base">
                        {speaker.name}
                      </h3>
                      {subtitle ? (
                        <p className="mt-1 line-clamp-2 text-xs text-gray-600 sm:text-sm">
                          {subtitle}
                        </p>
                      ) : null}
                    </article>
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      )}

      {/* Sponsor scroller — logos only; page itself must not overflow-x */}
      {sponsorsByTier.length > 0 && (
        <section
          className="bg-white py-16"
          aria-labelledby="sponsors-heading"
        >
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mb-8 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <h2
                id="sponsors-heading"
                className="text-3xl font-bold text-gray-900"
              >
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
                  const logo = es.logoUrl || es.sponsor.logoUrl;
                  const href = `/events/${eventSlug}/sponsors/${es.id}`;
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

      {/* Tracks Section — hidden for types that don't use multi-track agendas (#117) */}
      {typePresentation.showTracksSection &&
        scheduleIsPublished &&
        event.tracks.length > 0 && (
        <div className="bg-gray-50 py-16">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <h2 className="text-3xl font-bold text-gray-900 mb-12">
              {typePresentation.tracksSectionTitle}
            </h2>
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
              {event.tracks.map((track) => (
                <div key={track.id} className="rounded-lg border border-gray-200 bg-white p-6">
                  <div
                    className="h-2 w-12 rounded-full mb-4"
                    style={{ backgroundColor: track.color || '#3b82f6' }}
                  />
                  <h3 className="text-xl font-semibold text-gray-900 mb-2">{track.name}</h3>
                  {track.description && (
                    <p className="text-gray-600">{track.description}</p>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Featured Sessions */}
      {scheduleIsPublished && featuredSessions.length > 0 && (
        <div className="py-16">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <h2 className="text-3xl font-bold text-gray-900 mb-12">Featured Sessions</h2>
            <div className="space-y-4">
              {featuredSessions.map((session) => (
                <div
                  key={session.id}
                  className="rounded-lg border border-gray-200 bg-white p-6 hover:shadow-md transition-shadow"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1">
                      <h3 className="text-xl font-semibold text-gray-900 mb-2">
                        {session.title}
                      </h3>
                      {session.speakerName && (
                        <p className="text-gray-600 mb-2">by {session.speakerName}</p>
                      )}
                      {session.description && (
                        <p className="text-gray-600 text-sm">{session.description}</p>
                      )}
                      {session.virtualSession && (
                        <Link
                          href={`/events/${eventSlug}/virtual/${session.id}`}
                          className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-rocket-600 hover:text-rocket-700"
                        >
                          <Video className="h-4 w-4" />
                          Join virtually
                        </Link>
                      )}
                    </div>
                    <div className="text-right">
                      {session.track && (
                        <div
                          className="inline-block px-3 py-1 rounded-full text-xs font-medium mb-2"
                          style={{
                            backgroundColor: session.track.color || '#3b82f6',
                            color: getReadableTextColor(session.track.color || '#3b82f6'),
                          }}
                        >
                          {session.track.name}
                        </div>
                      )}
                      {session.room && (
                        <p className="text-sm text-gray-500">{session.room.name}</p>
                      )}
                      <p className="text-sm text-gray-500 mt-1">
                        {tzDateTime(session.startTime, event.timezone)}
                      </p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-8 text-center">
              <Link
                href={`/events/${eventSlug}/schedule`}
                className="inline-flex items-center justify-center rounded-lg bg-nebula-600 px-6 py-3 font-semibold text-white hover:bg-nebula-700 transition-colors"
              >
                View Full Schedule
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* Conference EventReviews — APPROVED only aggregate + featured quotes */}
      <ConferenceReviewsSection
        averageRating={conferenceSocialProof.averageRating}
        count={conferenceSocialProof.count}
        nps={conferenceSocialProof.nps}
        reviews={conferenceSocialProof.featured}
        reviewIcon={event.reviewIcon}
        eventSlug={eventSlug}
      />

      {/* Social proof — local APPROVED testimonials + cross-event highlights */}
      <TestimonialsSection
        local={localTestimonials}
        crossEvent={crossEventTestimonials}
        reviewIcon={event.reviewIcon}
        eventSlug={eventSlug}
      />

      {/* Demo Mode: role-specific read-only preview panel */}
      {demoProjection && (
        <section className="border-y border-yellow-500/20 bg-yellow-950/10">
          <div className="mx-auto max-w-7xl px-4 py-8">
            <div className="flex items-center gap-2 mb-4">
              <h3 className="text-lg font-semibold text-yellow-200">
                Previewing as: <span className="capitalize">{validDemoRole}</span>
              </h3>
              <span className="rounded-full bg-yellow-500/20 px-2 py-0.5 text-xs text-yellow-300">
                Read-Only
              </span>
            </div>
            <p className="text-sm text-yellow-100/60 mb-4">
              This is a persona simulation showing the navigation and views
              available to this role. All actions are disabled — mutations are
              rejected server-side.
            </p>
            <div className="flex flex-wrap gap-3">
              {demoProjection.roleNav.items.map((item) => (
                <span
                  key={item.href}
                  className="rounded-lg border border-yellow-500/30 bg-yellow-900/20 px-4 py-2 text-sm text-yellow-100"
                >
                  {item.label}
                </span>
              ))}
            </div>
            <div className="mt-4 text-xs text-yellow-100/40">
              Showing {demoProjection.sessions.length} published sessions.
              Sensitive data (PII, credentials, integrations, billing) is
              redacted from this preview.
            </div>
          </div>
        </section>
      )}
    </div>
    </EventWrapper>
  );
}
