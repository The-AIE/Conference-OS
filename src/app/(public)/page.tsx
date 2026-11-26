/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * Public homepage — the ConferenceOS default template.
 *
 * Identity used to be string literals compiled into this page, so the
 * codebase served one conference and only one. Everything identity-shaped
 * now comes from the `Organization` singleton and the database, so standing
 * up a second site is a data change, not a fork.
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
 *
 * #1973: the render context is built by `buildHomeRenderContext`, shared with
 * the featured event's landing page, which renders this same registry plan.
 * Nothing identity- or data-shaped is assembled in this file.
 */
export const revalidate = 60;

import { DemoDiscovery } from '@/components/demo-discovery';
import { JsonLdScript } from '@/components/json-ld-script';
import { RENDERERS } from '@/components/homepage-renderers';
import { isDemoFlagActive } from '@/lib/demo-mode';
import { getDemoEnabledEvents } from '@/lib/demo-mode-server';
import { renderHomepage } from '@/lib/homepage-compose';
import { loadHomepageCampaignState } from '@/lib/homepage-campaign-server';
import { buildHomeRenderContext } from '@/lib/homepage-render-context';
import { loadSiteChrome } from '@/lib/site-chrome-load';
import {
  buildOrganizationJsonLd,
  buildWebSiteJsonLd,
} from '@/lib/json-ld';
import { publicAppUrl, resolvePublicAppOrigin } from '@/lib/public-app-url';
import { HomepageCampaignPhaseBridge } from './homepage-campaign-phase-client';

/** Self-referencing canonical for the site home (#2187). */
export const metadata = { alternates: { canonical: publicAppUrl('/') } };

export default async function Home({
  searchParams,
}: {
  searchParams?: Promise<{ demo?: string | string[] }>;
}) {
  const resolvedSearchParams = await searchParams;
  const demoActive = isDemoFlagActive(resolvedSearchParams ?? null);
  const demoEvents = demoActive ? await getDemoEnabledEvents() : [];

  // Shared with the public layout through React's request cache. Hero and
  // sticky-header CTAs cannot resolve on opposite sides of a phase boundary,
  // and the phase visibility overlay is applied to the same registry snapshot
  // used to validate homepage-anchor destinations.
  const campaignState = await loadHomepageCampaignState();
  const plan = campaignState.plan;
  const siteChrome = loadSiteChrome();
  const ctx = await buildHomeRenderContext(campaignState, {
    marqueeTile: siteChrome.marquee.tile,
    orgMarks: siteChrome.marks,
  });
  // Identity JSON-LD is sourced from the Organization singleton already
  // loaded into the render context — no second query, and no schema when
  // the row is absent (fresh install).
  const origin = resolvePublicAppOrigin();
  const organizationJsonLd = ctx.org
    ? buildOrganizationJsonLd(
        {
          name: ctx.siteName,
          logoUrl: ctx.org.logoUrl,
          blurb: ctx.org.blurb,
        },
        origin
      )
    : null;
  const webSiteJsonLd = ctx.org
    ? buildWebSiteJsonLd({ name: ctx.siteName }, origin)
    : null;

  return (
    <div className="min-h-screen bg-space-900">
      {/* No skip link and no <main> here — the (public) layout owns both
          (WCAG 2.4.1). A second #main-content would be a duplicate id. */}
      <JsonLdScript data={organizationJsonLd} />
      <JsonLdScript data={webSiteJsonLd} />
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
