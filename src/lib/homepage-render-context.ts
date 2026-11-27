/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';

import type { MarqueeEntry } from '@/components/company-marquee';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import type { PastSpeaker } from '@/components/past-speakers';
import { getEventTypeCapabilities } from '@/lib/event-type';
import type { ResolvedCampaignState } from '@/lib/homepage-campaign-server';
import { loadHomepageData } from '@/lib/homepage-data';
import { loadHomepageSectionData } from '@/lib/homepage-section-data';
import { shownSectionTypes } from '@/lib/homepage-compose';
import { homeHeroShowsFeaturedEvent } from '@/components/homepage/home-hero-config';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import { deduplicateParticipatingOrganizations, hasOrganizationLogo } from '@/lib/participating-organizations';
import {
  getSiteFooterEventsLinks,
  getSiteFooterLegalLinks,
} from '@/lib/nav-items-query';

/**
 * The one builder of `HomeRenderContext` (#1973). The root homepage and the
 * featured event's landing page both render the organization's composed
 * section plan; they must compute identical context values, so neither page
 * is allowed to assemble the context itself.
 *
 * `campaignState` is the request-cached state the public layout already
 * resolved; it carries the effective plan and the phase the sticky header is
 * on, so hero and header CTAs cannot land on opposite sides of a phase
 * boundary.
 */
export interface BuildHomeRenderContextOptions {
  /**
   * Override for the hero's no-campaign-phase primary CTA. `/` omits this and
   * links to the featured event's page; the featured event's own page passes
   * its registration destination (or null to omit) so the hero never links to
   * the page it is on (#1973).
   */
  readonly featuredEventCta?: {
    href: string;
    external: boolean;
    /** Button text override (the owner's pre-sale CTA); default is the register label. */
    label?: string | null;
  } | null;
  /** Set by the featured event's own page so nothing links back to itself. */
  readonly onFeaturedEventPage?: boolean;
  /** Curated attendee organizations shown only on the featured event page. */
  readonly attendeeOrganizations?: MarqueeEntry[];
  /** Vector-mark size from site chrome. Omitted keeps the product tile. */
  readonly marqueeTile?: 'standard' | 'compact';
  /** Place-map catalog. Omitted keeps organization names as text. */
  readonly orgMarks?: Readonly<Record<string, 'wordmark' | 'symbol'>>;
}

export async function buildHomeRenderContext(
  campaignState: ResolvedCampaignState,
  options: BuildHomeRenderContextOptions = {},
): Promise<HomeRenderContext> {
  // speakerCompanyRows is deliberately not destructured: it fed the marquee
  // with speaker employers, which came back out when the strip became a
  // sponsors-only wall. loadHomepageData still returns it for other callers.
  const {
    nextEvent,
    sponsors,
    organization,
    pastSpeakerSessions,
    posts,
  } = await loadHomepageData();

  // #832: organizer-configurable footer columns, falling back to the
  // shipped defaults (unchanged content) inside each getter itself.
  const [legalLinks, eventsColumnLinks] = await Promise.all([
    getSiteFooterLegalLinks(),
    getSiteFooterEventsLinks(),
  ]);

  // ─── Identity, with fallbacks so a fresh install still renders ───────
  const org = organization;
  const siteName = org?.name ?? 'ConferenceOS';
  const tagline = org?.tagline ?? null;

  // The hero leads with the explicitly featured event. If an organizer has not
  // chosen one, fall back to the next upcoming event: explicit choice beats
  // inference, but inference beats an empty hero.
  const featured = org?.featuredEvent ?? nextEvent ?? null;
  const featuredCaps = getEventTypeCapabilities(featured?.eventType);

  // ─── Marquee: sponsors only — current and past ──────────────────────
  // Speaker portraits rode this strip briefly and came back out on request:
  // this band is the sponsor wall, and the Past Speakers grid below already
  // gives the people their own surface. Speaker *employer* names are out too
  // — an employer is not a sponsor, and mixing them overstates the wall.
  //
  // Text wordmark fallbacks were dropped on request — a row of set type reads
  // as missing assets — so a sponsor without a real logo is simply not shown.
  const marqueeItems: MarqueeEntry[] = deduplicateParticipatingOrganizations(sponsors)
    .filter(hasOrganizationLogo)
    .map((s) => ({
      name: s.companyName.trim().replace(/\s+/g, ' '),
      // DiceBear URLs are seed placeholders, not marks — a database seeded
      // before #718/#822 may still carry them. Drop, never render.
      imageUrl: s.logoUrl && !s.logoUrl.includes('dicebear.com') ? s.logoUrl : null,
      kind: 'company' as const,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  // ─── Past speakers ──────────────────────────────────────────────────
  // Curated first: when an organizer has picked speakers, show exactly those,
  // in the order they chose. Otherwise fall back to whatever recent past
  // speakers exist, so a fresh install still has a populated grid.
  //
  // Speakers are denormalised onto Session, so the curated list is names.
  // loadPastSpeakerSessionsPreview is passed those names so a featured
  // speaker outside the alphabetical top-13 is still in this map.
  const curated = org?.featuredSpeakerNames ?? [];
  const byName = new Map(
    pastSpeakerSessions
      .filter((s) => s.speakerName)
      .map((s) => [s.speakerName as string, s])
  );

  const pastSpeakers: PastSpeaker[] = (
    curated.length > 0
      ? curated.map((n) => byName.get(n)).filter((s): s is NonNullable<typeof s> => Boolean(s))
      : pastSpeakerSessions.filter((s) => s.speakerName)
  ).map((s) => ({
    name: s.speakerName as string,
    title: s.speakerTitle,
    company: s.speakerCompany,
    blurb: s.speakerBlurb,
    photo: s.speakerPhoto,
    eventSlug: s.event?.slug ?? null,
    sessionId: s.id,
    // A draft schedule keeps its sessions private: no talk title (and so no
    // talk link) until the event's schedule is published. Legacy null counts
    // as published, matching the schedule page itself.
    talkTitle: isSchedulePublished(s.event?.scheduleStatus) ? (s.title ?? null) : null,
  }));

  const reelUrl = org?.sizzleVideoUrl ?? null;

  // #1182: optional organizer-configured hero BACKGROUND media. When set it
  // replaces the default animated starfield behind the hero content; when all
  // three are null the hero renders exactly as before (SpaceHeroBg).
  const heroBgImageUrl = org?.heroBackgroundImageUrl ?? null;
  const heroBgVideoUrl = org?.heroBackgroundVideoUrl ?? null;
  const heroBgPosterUrl = org?.heroBackgroundPosterUrl ?? null;
  const hasHeroBackgroundMedia = Boolean(
    heroBgImageUrl || heroBgVideoUrl || heroBgPosterUrl
  );

  // #1983: the featured event's page draws every row except the root's own
  // `home-` rows, and its section data must follow the same plan.
  const plan = options.onFeaturedEventPage ? campaignState.eventPlan : campaignState.plan;
  const sectionData = await loadHomepageSectionData(plan, {
    orgId: organization?.id ?? null,
    featuredEventId: featured?.id ?? null,
  });

  return {
    org,
    featured,
    featuredCaps,
    // The layout and hero consume the same request-cached phase. A secondary
    // homepage-data read must not make only one surface fall back at a phase
    // boundary; the resolver already fails the phase closed against its own
    // featured-event snapshot and effective registry plan.
    campaignPhase: campaignState.phase,
    featuredEventCta:
      options.featuredEventCta !== undefined
        ? options.featuredEventCta
        : featured
          ? { href: `/events/${featured.slug}`, external: false }
          : null,
    onFeaturedEventPage: options.onFeaturedEventPage ?? false,
    siteName,
    tagline,
    posts,
    pastSpeakers,
    marqueeItems,
    attendeeOrganizations: options.attendeeOrganizations ?? [],
    marqueeTile: options.marqueeTile ?? 'standard',
    orgMarks: options.orgMarks ?? {},
    reelUrl,
    heroBgImageUrl,
    heroBgVideoUrl,
    heroBgPosterUrl,
    hasHeroBackgroundMedia,
    sectionData,
    // NEXT_UP steps aside for a HOME_HERO only when that hero shows the
    // featured event: its config must parse (or it renders nothing) and keep
    // the next-event strip on. Erring toward showing NEXT_UP never hides the
    // featured event from the page.
    plannedSectionTypes: shownSectionTypes(plan, {
      HOME_HERO: homeHeroShowsFeaturedEvent,
    }),
    eventsColumnLinks,
    legalLinks,
  };
}
