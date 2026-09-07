/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * Public homepage — the ConferenceOS default template.
 *
 * This file used to BE allthingsai.org: the name, FAQ, stats, news links and
 * speaker roster were string literals compiled into the page. That is exactly
 * why the codebase served one conference and only one. Everything
 * identity-shaped now comes from the `Organization` singleton and the
 * database, so standing up a second site is a data change, not a fork.
 *
 * Absence is a first-class state. On a fresh install there is no Organization
 * row, no events, no posts and no sizzle reel — every section below hides
 * itself rather than rendering an empty shell, and the page still returns 200.
 * `loadHomepageData()` swallows database errors for the same reason: a missing
 * table must degrade, not 500.
 *
 * Section order (2026-07-27, revised for #657):
 *   hero → events directory → sizzle reel → sponsor marquee →
 *   past speakers → news → newsletter → contact → site directory
 *
 * The directory leads because `/` is the site home and its job is to get
 * people to an event; the marketing sections support that rather than gating
 * it. It replaces the separate upcoming-events and past-events sections that
 * used to sit mid-page — `<EventsDirectory />` renders upcoming, the archive
 * and the community Meetup feed from one shared implementation, so `/` and
 * any future listing surface cannot drift apart.
 *
 * Chrome comes from the (public) layout (#657): this page moved INTO the
 * route group, so the sticky header (brand, inline search, help, account),
 * the skip link, `main#main-content` and the attribution footer are all
 * layout-owned. The page must NOT render its own skip link, `<main>`, nav
 * or copyright bar — that would duplicate landmarks and ids. The old
 * HomeNav header and footer bottom bar were deleted with this move.
 */
export const revalidate = 60;

import type { MarqueeEntry } from '@/components/company-marquee';
import { DemoDiscovery } from '@/components/demo-discovery';
import {
  RENDERERS,
  type HomeRenderContext,
} from '@/components/homepage-renderers';
import type { PastSpeaker } from '@/components/past-speakers';
import { isDemoFlagActive } from '@/lib/demo-mode';
import { getDemoEnabledEvents } from '@/lib/demo-mode-server';
import { getEventTypeCapabilities } from '@/lib/event-type';
import { renderHomepage } from '@/lib/homepage-compose';
import { loadHomepageCampaignState } from '@/lib/homepage-campaign-server';
import { loadHomepageData } from '@/lib/homepage-data';
import { loadHomepageSectionData } from '@/lib/homepage-section-data';
import {
  getSiteFooterEventsLinks,
  getSiteFooterLegalLinks,
} from '@/lib/nav-items-query';
import { HomepageCampaignPhaseBridge } from './homepage-campaign-phase-client';

/** Literal non-company strings that appear in real speakerCompany data. */
const NON_COMPANY_STRINGS = new Set([
  'Independent',
  'Author & Speaker',
  'Independent Researcher',
  '',
]);

export default async function Home({
  searchParams,
}: {
  searchParams?: Promise<{ demo?: string | string[] }>;
}) {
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

  const resolvedSearchParams = await searchParams;
  const demoActive = isDemoFlagActive(resolvedSearchParams ?? null);
  const demoEvents = demoActive ? await getDemoEnabledEvents() : [];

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
  const marqueeItems: MarqueeEntry[] = sponsors
    .filter((s) => !NON_COMPANY_STRINGS.has(s.companyName.trim()))
    .map((s) => ({
      name: s.companyName,
      // DiceBear URLs are seed placeholders, not marks — a database seeded
      // before #718/#822 may still carry them. Drop, never render.
      imageUrl: s.logoUrl && !s.logoUrl.includes('dicebear.com') ? s.logoUrl : null,
      kind: 'company' as const,
    }))
    .filter((c) => Boolean(c.imageUrl))
    // Dedupe by name: a company sponsoring more than one event has a row per
    // event and would otherwise repeat inside a single loop of the strip.
    .filter((c, i, all) => all.findIndex((o) => o.name === c.name) === i)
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

  // Shared with the public layout through React's request cache. Hero and
  // sticky-header CTAs cannot resolve on opposite sides of a phase boundary,
  // and the phase visibility overlay is applied to the same registry snapshot
  // used to validate homepage-anchor destinations.
  const campaignState = await loadHomepageCampaignState();
  const plan = campaignState.plan;
  const sectionData = await loadHomepageSectionData(plan, {
    orgId: organization?.id ?? null,
    featuredEventId: featured?.id ?? null,
  });
  const ctx: HomeRenderContext = {
    org,
    featured,
    featuredCaps,
    // The layout and hero consume the same request-cached phase. A secondary
    // homepage-data read must not make only one surface fall back at a phase
    // boundary; the resolver already fails the phase closed against its own
    // featured-event snapshot and effective registry plan.
    campaignPhase: campaignState.phase,
    siteName,
    tagline,
    posts,
    pastSpeakers,
    marqueeItems,
    reelUrl,
    heroBgImageUrl,
    heroBgVideoUrl,
    heroBgPosterUrl,
    hasHeroBackgroundMedia,
    sectionData,
    plannedSectionTypes: new Set(plan.map((section) => section.type)),
    eventsColumnLinks,
    legalLinks,
  };

  return (
    <div className="min-h-screen bg-space-900">
      {/* No skip link and no <main> here — the (public) layout owns both
          (WCAG 2.4.1). A second #main-content would be a duplicate id. */}
      <HomepageCampaignPhaseBridge phase={campaignState.phase} />
      {demoActive && (
        <DemoDiscovery
          events={demoEvents.map((e: { id: string; slug: string; name: string; description: string | null; startDate: Date; endDate: Date }) => ({
            id: e.id,
            slug: e.slug,
            name: e.name,
            description: e.description,
            startDate: e.startDate.toISOString(),
            endDate: e.endDate.toISOString(),
          }))}
        />
      )}

      {renderHomepage(plan, RENDERERS, ctx)}
    </div>
  );
}
