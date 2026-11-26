/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// See src/app/(public)/page.tsx for why this changed from force-dynamic to ISR —
// same fix, same reasoning (this route is one of the two Lighthouse CI
// URLs that failed the performance budget on PR #19). Nothing here is
// per-request personalized.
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
import { buildEventMetadata } from '@/lib/event-metadata';
import {
  isEventRegistrationClosed,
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
  type TicketInventoryCount,
} from './register/inventory';
// #1973: the featured event's landing page renders the organization's
// composed homepage section plan (same builder, same renderers as `/`).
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

  // #246: count referral clicks when landing with ?ref=CODE (deduped lightly).
  // Only invoke when a ref is present — cookies() would force the whole page
  // into private no-store and bust public CDN/ISR caching (#399).
  const refParam = resolvedSearchParams?.ref;
  const hasRef =
    (typeof refParam === 'string' && refParam.trim().length > 0) ||
    (Array.isArray(refParam) && refParam.some((r) => r?.trim()));
  if (hasRef) {
    await captureReferralClickFromRequest({ refParam });
  }

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      venue: true,
      pageConfig: true,
      // #1213: per-section order + visibility (canonical when rows exist).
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
      // #322 fix: raw rows (not just a count) so the hero CTA can reuse the
      // same purchasable-ticket-type gate as /register (see availability.ts /
      // getRegistrationAvailability) instead of a naive `_count.ticketTypes`
      // that would count zero-quantity/comped/scholarship/sold-out tiers.
      ticketTypes: {
        where: publicCatalogTicketTypeWhere(),
        select: {
          id: true,
          quantity: true,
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
          registrations: true,
          volunteerNeeds: { where: { isPublished: true } },
        },
      },
    },
  });

  if (!event) {
    notFound();
  }

  const now = new Date();

  // #784: single predicate for public ticket CTAs (hero, tickets band).
  // Resolved before the inventory query below (round-3 review, #322): its
  // kind only depends on already-loaded `event` fields, and knowing it lets
  // the inventory query short-circuit for hidden/external events instead of
  // running two Registration.groupBy aggregates whose result would never be
  // used for CTA-gating in those cases (a real, if minor, wasted query pair
  // on any event that still has local ticket-type rows after switching to
  // external ticketing).
  const ticketCta = resolvePublicTicketCta({
    eventSlug,
    ticketSaleOpen: event.ticketSaleOpen,
    externalTicketUrl: event.externalTicketUrl,
    status: event.status,
    endDate: event.endDate,
  });

  const scheduleIsPublished = isSchedulePublished(event.scheduleStatus);

  // Demo Mode: role is validated server-side for landing-page projection.
  // The sticky Demo Mode bar is rendered by the event layout (site-wide).
  const validDemoRole = event.demoMode ? parseDemoRole(demoRole) : null;

  // #322: the /register purchasable-inventory gate (sold out / outside the
  // sale window never shows "Get Tickets"). Shared by both render paths.
  const loadHasPurchasableTicketTypes = async (): Promise<boolean> => {
    const ticketInventory =
      ticketCta.kind === 'native'
        ? await getTicketInventoryCounts(event.ticketTypes, { eventId: event.id }, now)
        : new Map<string, TicketInventoryCount>();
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
    ).some((ticket) => ticket.purchasable);
  };

  // #1973: the featured event IS the composed home. With an adopted registry
  // (explicit rows, not the zero-row default) and no demo projection, render
  // the plan `/` renders — before the standard page's queries. Metadata,
  // referral capture, the event layout and EventWrapper are shared.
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
    // Registration under the standard hero gate (#784/#322), else the owner's pre-sale CTA.
    const showRegister = shouldShowHeroGetTicketsCta({
      ticketCtaKind: ticketCta.kind,
      hasTicketTypes: await loadHasPurchasableTicketTypes(),
      customHeroCta: false,
    });
    const featuredEventCta = resolveComposedHeroCta({
      showRegister,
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
    hasPurchasableTicketTypes,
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
    loadHasPurchasableTicketTypes(),
    loadEventFeaturedSessions({
      eventId: event.id,
      startDate: event.startDate,
      endDate: event.endDate,
      scheduleStatus: event.scheduleStatus,
    }),
    loadEventFeaturedSpeakers({
      eventId: event.id,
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
  // TODO(#1698 follow-up): wire a load-more control on the attendee-orgs
  // marquee using attendeeOrgsPage.nextCursor.

  const eventStartDate = format(event.startDate, 'MMMM d, yyyy');
  const eventEndDate = format(event.endDate, 'MMMM d, yyyy');
  const typePresentation = getEventTypePresentation(event.eventType);
  const typeCapabilities = getEventTypeCapabilities(event.eventType);
  const hasPublishedVolunteerNeeds = event._count.volunteerNeeds > 0;
  // #745: one closed predicate for capacity label, ticket CTA, and hero share.
  const registrationClosed = isEventRegistrationClosed({
    status: event.status,
    endDate: event.endDate,
  });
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
  // #917 reviews section: APPROVED + isHighlighted EventTestimonial.
  const highlightedTestimonials = localTestimonials.filter(
    (t) => t.isHighlighted
  );
  // #917: per-event sizzle only — no Organization fallback (omit when empty).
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

  // Round-3 review (#322): `ticketCta.kind !== 'hidden'` alone let the lower
  // "Tickets" band render a live-looking CTA for a native event with zero
  // purchasable ticket types (sold out / outside sale window) — the same
  // dead-button bug the hero's own gate (shouldShowHeroGetTicketsCta) was
  // already fixed to avoid. Reuse that gate here too so both surfaces agree:
  // hidden stays hidden, external always shows, native requires purchasable
  // inventory. `customHeroCta` is irrelevant to this section (it has no
  // custom-CTA concept of its own), so pass `false`.
  const showTicketsBand = shouldShowHeroGetTicketsCta({
    ticketCtaKind: ticketCta.kind,
    hasTicketTypes: hasPurchasableTicketTypes,
    customHeroCta: false,
  });
  // #9: hotel/transit content; parking reused from Venue.parkingInfo (not duplicated).
  const travelContent = parseTravelContent(event.pageConfig?.travelContent);
  const venueParkingInfo = event.venue?.parkingInfo ?? null;
  const hasTravelInfo = hasTravelSectionData(travelContent, Boolean(venueParkingInfo?.trim()));
  const dataAvailability = buildEventPageDataAvailability({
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
    cfpOpen: typeCapabilities.showCfp && event.cfpOpen,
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
          calendarExportAvailable={event.status !== 'DRAFT'}
          scheduleIsPublished={scheduleIsPublished}
          ticketSaleOpen={showTicketsBand}
          ticketCtaHref={ticketCta.kind === 'hidden' ? null : ticketCta.href}
          ticketCtaExternal={ticketCta.kind === 'external'}
          ticketCtaKind={ticketCta.kind}
          hasTicketTypes={hasPurchasableTicketTypes}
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
          cfpOpen={typeCapabilities.showCfp && event.cfpOpen}
          scholarshipOpen={event.scholarshipOpen}
          hasPublishedVolunteerNeeds={hasPublishedVolunteerNeeds}
          showScheduleCta={
            typeCapabilities.showScheduleCta && scheduleIsPublished
          }
          emphasizeVenue={typeCapabilities.emphasizeVenue}
          scheduleSectionTitle={typeCapabilities.scheduleSectionTitle}
          scheduleCtaLabel={typeCapabilities.scheduleCtaLabel}
          registerCtaLabel={typeCapabilities.registerCtaLabel}
          ticketsSectionTitle={typeCapabilities.ticketsSectionTitle}
          ticketsSectionBody={typeCapabilities.ticketsSectionBody}
          featuredSpeakers={featuredSpeakers}
          featuredSessions={featuredSessions.map((s) => ({
            id: s.id,
            title: s.title,
            speakerName: s.speakerName,
            description: s.description,
            startTime: s.startTime,
            track: s.track
              ? { name: s.track.name, color: s.track.color }
              : null,
            room: s.room ? { name: s.room.name } : null,
            virtualSession: s.virtualSession,
          }))}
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
          tracks={
            typePresentation.showTracksSection
              ? event.tracks.map((t) => ({
                  id: t.id,
                  name: t.name,
                  description: t.description,
                  color: t.color,
                }))
              : []
          }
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
