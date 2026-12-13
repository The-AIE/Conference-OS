/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { buildExploreCards, resolveLandingTicketCta } from '@/lib/event-explore';
// Use ISR for this public, non-personalized page to reduce rendering work and meet the same
// performance goals as src/app/(public)/page.tsx.
export const revalidate = 60;

import { prisma } from '@/lib/db';
import { loadSiteChrome } from '@/lib/site-chrome-load';
import { eventPageMarquee, placeSectionConfig } from '@/lib/site-chrome-marks';
import { notFound } from 'next/navigation';
import { format } from 'date-fns';
import { tzDateTime } from '@/lib/format-time';
import { EventWrapper } from './event-wrapper';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import { parseDemoRole, projectEventForDemoRole } from '@/lib/demo-mode';
import { getCapacityAvailabilityMessage } from '@/lib/public-availability-messaging';
import {
  getEventTypeCapabilities,
  getEventTypePresentation,
} from '@/lib/event-type';
import {
  loadCrossEventHighlightedTestimonials,
  loadEventApprovedTestimonials,
} from '@/lib/testimonials';
import { loadPublicEventReviewSocialProof } from '@/lib/event-reviews-data';
import { TestimonialsSection } from '@/components/testimonials-section';
import { ConferenceReviewsSection } from '@/components/conference-reviews-section';
import {
  buildEventPageDataAvailability,
  resolveEventPageConfig,
} from '@/lib/event-page-config';
import {
  hasTravelSectionData,
  parseTravelContent,
} from '@/lib/event-travel-content';
import { resolveHighlightVideoUrl } from '@/lib/featured-session';
import {
  countEventPublishedSessions,
  loadEventAttendeeOrganizationsPage,
  loadEventCommunityPartners,
  loadEventFeaturedKeynotes,
  loadEventFeaturedSessions,
  loadEventFeaturedSpeakers,
  loadEventPaidSponsors,
} from '@/lib/public-preview-queries';
import { EventLandingSections } from './components/event-landing-sections';
import { captureReferralClickFromRequest } from '@/lib/referral-click-server';
import { resolveCfpPublicPresentation } from '@/lib/cfp-public-copy';
import { buildEventMetadata } from '@/lib/event-metadata';
import {
  hasExternalTicketConfigured,
  isEventRegistrationClosed,
  isEventCapacityExhausted,
  resolvePublicTicketCta,
} from '@/lib/external-ticket';
import {
  formatEventFormatLabel,
  shouldShowHeroGetTicketsCta,
} from '@/lib/event-hero-ctas';
import { resolveVisualTemplate } from '@/lib/visual-templates';
import {
  annotatePublicTicketsWithLadders,
  publicCatalogTicketTypeWhere,
} from '@/lib/public-tickets';
import {
  getTicketInventoryCounts,
} from './register/inventory';
import { occupyingInventoryWhere } from './register/inventory-core';
// Use the organization's homepage builder and renderers for the featured event's composed landing
// page.
import { RENDERERS } from '@/components/homepage-renderers';
import { resolveComposedHeroCta, shouldRenderComposedFeaturedEvent } from '@/lib/featured-event-composition';
import { loadHomepageCampaignState } from '@/lib/homepage-campaign-server';
import { renderHomepage } from '@/lib/homepage-compose';
import { buildHomeRenderContext } from '@/lib/homepage-render-context';
import { HomepageCampaignPhaseBridge } from '../../homepage-campaign-phase-client';
import { JsonLdScript } from '@/components/json-ld-script';
import { buildEventJsonLd } from '@/lib/json-ld';
import { getOrganization } from '@/lib/organization';
import { resolvePublicAppOrigin } from '@/lib/public-app-url';
import { loadRecordingEventSession } from '@/lib/recording-event-server';
import { RecordingEventView } from '@/components/recording-event-view';

interface EventPageProps {
  params: Promise<{
    eventSlug: string;
  }>;
  searchParams?: Promise<{ demo?: string | string[]; ref?: string | string[] }>;
}

export async function generateMetadata({ params }: EventPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      name: true,
      slug: true,
      description: true,
      bannerUrl: true,
      logoUrl: true,
      startDate: true,
      endDate: true,
      websiteUrl: true,
      customDomain: true,
      venue: { select: { city: true, state: true, name: true } },
      pageConfig: { select: { heroImageUrl: true } },
    },
  });

  if (!event) {
    return {
      title: 'Event Not Found',
    };
  }

  return buildEventMetadata({
    ...event,
    heroImageUrl: event.pageConfig?.heroImageUrl ?? null,
  });
}

export default async function EventPage({ params, searchParams }: EventPageProps) {
  const { eventSlug } = await params;
  const resolvedSearchParams = await searchParams;
  const demoRoleParam = resolvedSearchParams?.demo;
  const demoRole =
    typeof demoRoleParam === 'string'
      ? demoRoleParam
      : Array.isArray(demoRoleParam)
        ? demoRoleParam[0]
        : null;

  // Capture referral clicks only when ?ref=CODE is present. Unconditional cookie access would make
  // ordinary visits private and disable public CDN/ISR caching.
  const refParam = resolvedSearchParams?.ref;
  const hasRef =
    (typeof refParam === 'string' && refParam.trim().length > 0) ||
    (Array.isArray(refParam) && refParam.some((r) => r?.trim()));
  if (hasRef) {
    await captureReferralClickFromRequest({ refParam });
  }

  const now = new Date();
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      venue: true,
      pageConfig: true,
      // Use persisted section rows as the authority for order and visibility when they exist.
      pageSections: {
        orderBy: [{ position: 'asc' }, { sectionKey: 'asc' }],
        select: { sectionKey: true, position: true, isVisible: true },
      },
      tracks: {
        where: { sessions: { some: { isPublished: true } } },
        include: {
          sessions: {
            where: { isPublished: true },
            take: 1,
          },
        },
      },
      // Load ticket rows so the hero can share /register's purchasable-inventory checks. A raw count
      // would include unavailable, comped, scholarship, or sold-out tiers.
      ticketTypes: {
        where: publicCatalogTicketTypeWhere(),
        select: {
          id: true,
          quantity: true,
          price: true,
          isComped: true,
          isScholarship: true,
          saleStartsAt: true,
          saleEndsAt: true,
          tierGroup: true,
          tierOrder: true,
          tierProgressionRule: true,
        },
      },
      _count: {
        select: {
          registrations: { where: occupyingInventoryWhere({}, now) },
          volunteerNeeds: { where: { isPublished: true } },
          faqItems: { where: { isPublished: true } },
        },
      },
    },
  });

  if (!event) {
    notFound();
  }

  // Share one registration-closed predicate across capacity copy, ticket actions, and hero sharing.
  const registrationClosed = isEventRegistrationClosed({ status: event.status, endDate: event.endDate, now });
  const capacityExhausted = isEventCapacityExhausted(event);

  // Resolve the common public ticket CTA before inventory loading. Hidden and external CTAs can then
  // skip registration aggregates whose results they do not use.
  const ticketCta = resolvePublicTicketCta({
    eventSlug,
    ticketSaleOpen: event.ticketSaleOpen,
    capacityExhausted, now,
    externalTicketUrl: event.externalTicketUrl,
    status: event.status,
    endDate: event.endDate,
  });

  const scheduleIsPublished = isSchedulePublished(event.scheduleStatus);

  // Demo Mode: role is validated server-side for landing-page projection.
  // The sticky Demo Mode bar is rendered by the event layout (site-wide).
  const validDemoRole = event.demoMode ? parseDemoRole(demoRole) : null;

  // Share /register's purchasable-inventory gate across both render paths so sold-out or
  // out-of-window tickets never expose a purchase action.
  const loadPurchasableTickets = async () => {
    if (ticketCta.kind !== 'native') return [];
    const ticketInventory = await getTicketInventoryCounts(event.ticketTypes, { eventId: event.id }, now);
    return annotatePublicTicketsWithLadders(
      event.ticketTypes.map((ticket) => ({
        ...ticket,
        remaining: ticketInventory.get(ticket.id)?.remaining ?? ticket.quantity,
      })),
      new Map(
        [...ticketInventory.entries()].map(([id, count]) => [
          id,
          { occupied: count.occupied, remaining: count.remaining },
        ])
      ),
      now
    ).filter((ticket) => ticket.purchasable);
  };

  // When the homepage registry is explicitly adopted and no demo projection applies, render its plan
  // for the featured event before loading standard-page data. Share metadata, referral capture,
  // layout, and EventWrapper with the normal path.
  const [campaignState, organization] = await Promise.all([
    loadHomepageCampaignState(),
    getOrganization(),
  ]);

  // Canonical URL is the same value generateMetadata already computes —
  // reuse it rather than reconstructing custom-domain rules here.
  const eventMetadata = buildEventMetadata({
    ...event,
    heroImageUrl: event.pageConfig?.heroImageUrl ?? null,
  });
  const canonical =
    typeof eventMetadata.alternates?.canonical === 'string'
      ? eventMetadata.alternates.canonical
      : '';
  const origin = resolvePublicAppOrigin();
  const eventJsonLd = buildEventJsonLd(
    {
      name: event.name,
      startDate: event.startDate,
      endDate: event.endDate,
      status: event.status,
      venue: event.venue,
      organizer: organization
        ? { name: organization.name, url: origin }
        : null,
    },
    canonical
  );

  // A past virtual event that is one YouTube recording (Meetup lunch and
  // learns ingested by /api/meetup/recordings-sync): the recording is the
  // page, so it gets the recording-first view instead of conference sections.
  const recording = await loadRecordingEventSession(event);
  if (recording) {
    return (
      <EventWrapper
        eventSlug={eventSlug}
        agentName={event.agentName}
        agentEnabled={event.agentEnabled}
        agentGreeting={event.agentGreeting}
        agentAvatarUrl={event.agentAvatarUrl}
        supportEmail={event.supportEmail}
      >
        <JsonLdScript data={eventJsonLd} />
        <RecordingEventView
          youtubeId={recording.youtubeId}
          event={{
            name: event.name,
            description: event.description,
            startDate: event.startDate,
            endDate: event.endDate,
            timezone: event.timezone,
            bannerUrl: event.bannerUrl,
            websiteUrl: event.websiteUrl,
          }}
          session={recording}
        />
      </EventWrapper>
    );
  }

  const siteChrome = loadSiteChrome();
  const placeMarks = placeSectionConfig(campaignState.eventPlan);

  if (
    shouldRenderComposedFeaturedEvent({
      adopted: campaignState.adopted,
      featuredEventId: campaignState.featuredEventId,
      eventId: event.id,
      demoRole: validDemoRole,
    })
  ) {
    // Apply the standard ticket availability gate, then fall back to the configured pre-sale action.
    const showRegister = shouldShowHeroGetTicketsCta({
      ticketCtaKind: ticketCta.kind,
      hasTicketTypes: (await loadPurchasableTickets()).length > 0,
      customHeroCta: false,
    });
    const featuredEventCta = capacityExhausted || registrationClosed ? null : resolveComposedHeroCta({
      showRegister,
      allowCustomFallback: !event.ticketSaleOpen && !hasExternalTicketConfigured(event.externalTicketUrl),
      ticketCta,
      heroCtaLabel: event.pageConfig?.heroCtaLabel,
      heroCtaHref: event.pageConfig?.heroCtaHref,
    });
    const attendeeOrgsPage = await loadEventAttendeeOrganizationsPage({
      eventId: event.id,
    });
    const ctx = await buildHomeRenderContext(campaignState, {
      featuredEventCta,
      onFeaturedEventPage: true,
      attendeeOrganizations: eventPageMarquee(
        'featured',
        attendeeOrgsPage.items.map((org) => ({
          name: org.name,
          imageUrl: org.logoUrl,
          kind: 'company' as const,
        })),
        placeMarks,
        siteChrome,
      ),
      marqueeTile: siteChrome.marquee.tile,
      orgMarks: siteChrome.marks,
    });
    return (
      <EventWrapper
        eventSlug={eventSlug}
        agentName={event.agentName}
        agentEnabled={event.agentEnabled}
        agentGreeting={event.agentGreeting}
        agentAvatarUrl={event.agentAvatarUrl}
        supportEmail={event.supportEmail}
      >
        <JsonLdScript data={eventJsonLd} />
        <div className="min-h-screen bg-space-900">
          <HomepageCampaignPhaseBridge phase={campaignState.phase} />
          {renderHomepage(campaignState.eventPlan, RENDERERS, ctx)}
        </div>
      </EventWrapper>
    );
  }

  const [
    localTestimonials,
    crossEventTestimonials,
    conferenceSocialProof,
    purchasableTickets,
    featuredSessions,
    featuredSpeakers,
    keynoteSessions,
    sponsorsByTier,
    communityPartnerRows,
    attendeeOrgsPage,
    demoPublishedSessionCount,
  ] = await Promise.all([
    loadEventApprovedTestimonials(event.id),
    loadCrossEventHighlightedTestimonials({ excludeEventId: event.id }),
    loadPublicEventReviewSocialProof(event.id),
    loadPurchasableTickets(),
    loadEventFeaturedSessions({
      eventId: event.id,
      startDate: event.startDate,
      endDate: event.endDate,
      scheduleStatus: event.scheduleStatus,
    }),
    loadEventFeaturedSpeakers({
      eventId: event.id,
      startDate: event.startDate,
      endDate: event.endDate,
      scheduleStatus: event.scheduleStatus,
    }),
    loadEventFeaturedKeynotes({
      eventId: event.id,
      scheduleStatus: event.scheduleStatus,
    }),
    loadEventPaidSponsors(event.id),
    loadEventCommunityPartners(event.id),
    loadEventAttendeeOrganizationsPage({ eventId: event.id }),
    validDemoRole
      ? countEventPublishedSessions(event.id)
      : Promise.resolve(0),
  ]);
  // TODO: connect an attendee-organization load-more control to attendeeOrgsPage.nextCursor.

  const eventStartDate = format(event.startDate, 'MMMM d, yyyy');
  const eventEndDate = format(event.endDate, 'MMMM d, yyyy');
  const typePresentation = getEventTypePresentation(event.eventType);
  const typeCapabilities = getEventTypeCapabilities(event.eventType);
  const cfpPresentation = resolveCfpPublicPresentation({ ...event, showCfp: typeCapabilities.showCfp, now });
  const hasPublishedVolunteerNeeds = event._count.volunteerNeeds > 0;
  // Always surface capacity copy when closed (including uncapped), so past
  // events never omit the closed state or fall through to "Registration open".
  const capacityAvailability =
    event.totalCapacity || registrationClosed
      ? getCapacityAvailabilityMessage({
          capacity: event.totalCapacity,
          occupied: event._count.registrations,
          registrationClosed,
        })
      : null;
  // Show highlighted testimonials from the approved event testimonial collection.
  const highlightedTestimonials = localTestimonials.filter(
    (t) => t.isHighlighted
  );
  // Use only this event's sizzle media; omit it when empty rather than inheriting organization media.
  const sizzle = {
    videoUrl: event.sizzleVideoUrl,
    posterUrl: event.sizzlePosterUrl,
  };

  const dateRange =
    eventStartDate === eventEndDate
      ? eventStartDate
      : `${eventStartDate} – ${eventEndDate}`;

  const hasTracks =
    typePresentation.showTracksSection &&
    scheduleIsPublished &&
    event.tracks.length > 0;

  // With capacity remaining, reuse the hero ticket gate for the lower band: hidden stays hidden, external
  // shows, and native requires purchasable inventory. Pass customHeroCta as false because this
  // section has no custom action.
  const showTicketsBand = shouldShowHeroGetTicketsCta({
    ticketCtaKind: ticketCta.kind,
    hasTicketTypes: purchasableTickets.length > 0,
    customHeroCta: false,
  });
  // Parse hotel and transit content while reusing parking information directly from
  // Venue.parkingInfo.
  const travelContent = parseTravelContent(event.pageConfig?.travelContent);
  const venueParkingInfo = event.venue?.parkingInfo ?? null;
  const hasTravelInfo = hasTravelSectionData(travelContent, Boolean(venueParkingInfo?.trim()));
  const resolvedTicketCta = resolveLandingTicketCta({ eventSlug, registrationClosed, capacityExhausted, ticketCtaKind: ticketCta.kind,
    ticketCtaHref: ticketCta.kind === 'hidden' ? null : ticketCta.href, ticketSaleOpen: event.ticketSaleOpen, externalTicketConfigured: hasExternalTicketConfigured(event.externalTicketUrl), hasTicketTypes: purchasableTickets.length > 0, resolved: event.pageConfig ?? undefined });
  const exploreCards = buildExploreCards({ eventSlug, eventType: event.eventType, scheduleIsPublished, hasPublicScheduleContent: featuredSessions.length > 0, hasPublicSpeakerContent: featuredSpeakers.length > 0,
    tracks: typePresentation.showTracksSection ? event.tracks : [], sponsorsByTier: typeCapabilities.showSponsors ? [...sponsorsByTier, ...communityPartnerRows] : [], venue: event.venue,
    hasFaq: event._count.faqItems > 0, scholarshipOpen: event.scholarshipOpen, cfpPresentation, showScheduleCta: typeCapabilities.showScheduleCta, ticketSaleOpen: showTicketsBand, resolvedTicketCta, venueParkingInfo, sessionSignupsEnabled: event.sessionSignupsEnabled === true,
    paidTicketSaleOpen: ticketCta.kind === 'native' && showTicketsBand && purchasableTickets.some(ticket => ticket.price > 0), registerCtaLabel: typeCapabilities.registerCtaLabel });
  const dataAvailability = buildEventPageDataAvailability({ exploreCards,
    hasAboutBody: Boolean(event.pageConfig?.aboutBody?.trim()),
    hasFeaturedSessions: scheduleIsPublished && featuredSessions.length > 0,
    hasFeaturedSpeakers: featuredSpeakers.length > 0,
    // Type gates still apply via section visibility defaults; data flags
    // remain truthful so an organizer can re-enable a section if wanted.
    hasSponsors:
      typeCapabilities.showSponsors &&
      (sponsorsByTier.length > 0 || communityPartnerRows.length > 0),
    // Show tickets band only when there's a real, purchasable destination.
    ticketSaleOpen: showTicketsBand,
    cfpOpen: !cfpPresentation.featureOff,
    scholarshipOpen: event.scholarshipOpen,
    hasTracks,
    hasSizzleVideo: Boolean(sizzle.videoUrl?.trim()),
    hasFeaturedKeynotes: keynoteSessions.length > 0,
    hasHighlightedReviews: highlightedTestimonials.length > 0,
    isCompleted: event.status === 'COMPLETED',
    hasTravelInfo,
  });

  const resolved = resolveEventPageConfig(
    event.pageConfig,
    {
      name: event.name,
      description: event.description,
      logoUrl: event.logoUrl,
      bannerUrl: event.bannerUrl,
      themeAccentColor: event.themeAccentColor,
      themePrimaryColor: event.themePrimaryColor,
    },
    dataAvailability,
    event.eventType,
    event.pageSections
  );

  // When a demo role is active, project the event through the allowlist.
  // This ensures only redacted, safe fields are used for demo rendering.
  // featuredSessions is the teaser array (unrelated to the banner count);
  // the published-session total comes from countEventPublishedSessions.
  const demoProjection = validDemoRole
    ? projectEventForDemoRole(
        { ...event, sessions: featuredSessions },
        validDemoRole
      )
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
      <JsonLdScript data={eventJsonLd} />
      <div className="public-theme flex flex-col">
        <EventLandingSections
          eventSlug={eventSlug}
          eventId={event.id}
          eventName={event.name}
          resolved={resolved}
          eventType={event.eventType}
          dateRange={dateRange}
          eventFormatLabel={formatEventFormatLabel(event.eventFormat)}
          venue={
            event.venue
              ? {
                  name: event.venue.name,
                  city: event.venue.city,
                  state: event.venue.state,
                }
              : null
          }
          capacityAvailability={capacityAvailability}
          registrationClosed={registrationClosed}
          capacityExhausted={capacityExhausted} resolvedTicketCta={resolvedTicketCta} exploreCards={exploreCards}
          calendarExportAvailable={event.status !== 'DRAFT'}
          scheduleIsPublished={scheduleIsPublished}
          hasPublicScheduleContent={featuredSessions.length > 0}
          hasPublicSpeakerContent={featuredSpeakers.length > 0}
          ticketSaleOpen={showTicketsBand}
          ticketCtaHref={ticketCta.kind === 'hidden' ? null : ticketCta.href}
          ticketCtaExternal={ticketCta.kind === 'external'}
          ticketCtaKind={ticketCta.kind}
          hasTicketTypes={purchasableTickets.length > 0}
          paidTicketSaleOpen={ticketCta.kind === 'native' && showTicketsBand && purchasableTickets.some((ticket) => ticket.price > 0)}
          attendeeOrganizations={eventPageMarquee(
            'landing',
            attendeeOrgsPage.items.map((org) => ({
              name: org.name,
              imageUrl: org.logoUrl,
              kind: 'company' as const,
            })),
            placeMarks,
            siteChrome,
          )}
          marqueeTile={siteChrome.marquee.tile}
          cfpPresentation={cfpPresentation}
          scholarshipOpen={event.scholarshipOpen}
          hasPublishedVolunteerNeeds={hasPublishedVolunteerNeeds}
          hasFaq={event._count.faqItems > 0}
          showScheduleCta={typeCapabilities.showScheduleCta && scheduleIsPublished}
          sessionSignupsEnabled={event.sessionSignupsEnabled === true}
          emphasizeVenue={typeCapabilities.emphasizeVenue}
          scheduleSectionTitle={typeCapabilities.scheduleSectionTitle}
          scheduleCtaLabel={typeCapabilities.scheduleCtaLabel}
          registerCtaLabel={typeCapabilities.registerCtaLabel}
          ticketsSectionTitle={typeCapabilities.ticketsSectionTitle}
          ticketsSectionBody={typeCapabilities.ticketsSectionBody}
          featuredSpeakers={featuredSpeakers}
          featuredSessions={featuredSessions}
          sponsorsByTier={
            typeCapabilities.showSponsors
              ? sponsorsByTier.map((es) => ({
                  id: es.id,
                  logoUrl: es.logoUrl,
                  sponsor: {
                    companyName: es.sponsor.companyName,
                    logoUrl: es.sponsor.logoUrl,
                  },
                }))
              : []
          }
          communityPartners={
            typeCapabilities.showSponsors
              ? communityPartnerRows.map((es) => ({
                  id: es.id,
                  companyName: es.sponsor.companyName,
                  logoUrl: es.logoUrl || es.sponsor.logoUrl || null,
                  website: es.sponsor.website ?? null,
                }))
              : []
          }
          tracks={typePresentation.showTracksSection ? event.tracks : []}
          tracksSectionTitle={typePresentation.tracksSectionTitle}
          formatSessionTime={(startTime) =>
            tzDateTime(startTime, event.timezone)
          }
          visualTemplate={resolveVisualTemplate(event.features)}
          sizzleVideoUrl={sizzle.videoUrl}
          sizzlePosterUrl={sizzle.posterUrl}
          keynotes={keynoteSessions.map((s) => ({
            id: s.id,
            title: s.title,
            speakerName: s.speakerName,
            speakerPhoto: s.speakerPhoto,
            speakerTitle: s.speakerTitle,
            speakerCompany: s.speakerCompany,
            description: s.description,
            // Prefer short highlight clip; fall back to full recording;
            // null → "Highlight coming soon" placeholder on the card.
            videoUrl: resolveHighlightVideoUrl(s),
          }))}
          highlightedTestimonials={highlightedTestimonials}
          reviewIcon={event.reviewIcon}
          travelContent={travelContent}
          venueParkingInfo={venueParkingInfo}
        />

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
              <div className="mb-4 flex items-center gap-2">
                <h3 className="text-lg font-semibold text-yellow-200">
                  Previewing as: <span className="capitalize">{validDemoRole}</span>
                </h3>
                <span className="rounded-full bg-yellow-500/20 px-2 py-0.5 text-xs text-yellow-300">
                  Read-Only
                </span>
              </div>
              <p className="mb-4 text-sm text-yellow-100/60">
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
                Showing {demoPublishedSessionCount} published sessions.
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
