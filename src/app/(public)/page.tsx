/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * Build homepage identity and section data through buildHomeRenderContext and the shared registry
 * plan, with missing data or unavailable tables degrading to omitted sections so fresh installs
 * still render. The marketing-first default puts the events directory eighth and runs the
 * SPEAKERS, TRACKS, PROGRAM_DAYS and TESTIMONIALS registered loaders. The public layout
 * owns the header, skip link, main#main-content, navigation, and attribution footer, so this page
 * must not duplicate those landmarks or IDs.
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

/** Set the homepage canonical URL to its own public URL. */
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
