/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { prisma } from '@/lib/db';
import { THEME_FONTS } from '@/lib/theme';
import { getOrganization } from '@/lib/organization';
import { resolveEventThemeCss } from '@/lib/event-theme-css';
import {
  resolveVisualTemplate,
  visualTemplateDataAttr,
} from '@/lib/visual-templates';
import {
  DemoOptInBanner,
  DemoRoleSelector,
} from '@/components/demo-discovery';
import {
  AnalyticsSnippets,
  publicAnalyticsInputForEvent,
  siteHasTrackers,
} from '@/components/analytics/site-analytics';
import { ConsentGatedMarkup } from '@/components/analytics/consent-gated-snippets';
import { MarketingConsentBanner } from '@/components/analytics/marketing-consent-banner';
import { MarketingTrackersProvider } from '@/components/analytics/marketing-trackers-context';
import { EventPublicFooter } from '@/components/event-public-footer';
import { ParentSiteFooter } from '@/components/parent-site-footer';
import { getEventFooterOverride, getSiteFooterOverride } from '@/lib/nav-items-query';
import { resolveSiteFooterLegalLinks } from '@/lib/site-footer-legal';
import { loadSiteChrome } from '@/lib/site-chrome-load';
import { resolveChromeIcons } from '@/lib/site-chrome-config';
import { getCachedOrgRootBranding } from '@/lib/organization-root-branding';
import { readDemoSessionCookies } from '@/lib/demo-mode-session-server';
import { logWarn } from '@/lib/logger';
import {
  CSP_NONCE_HEADER,
  sanitizeAndNonceCustomHeadScripts,
} from '@/lib/security-headers';
import { isPrivateVisibility } from '@/lib/event-access';
import {
  isEventAccessPath,
  resolveEventAccessGate,
} from '@/lib/event-access-server';
import { buildEventSegmentIcons } from '@/lib/event-favicon';
import { withLegacySiteIcon } from '@/lib/site-favicon';
import { buildPublicAnalyticsPlan } from '@/lib/analytics-tags';
import { splitCustomHeadByConsent } from '@/lib/tracker-hosts';

interface EventPublicLayoutProps {
  children: ReactNode;
  params: Promise<{ eventSlug: string }>;
}

/**
 * Private events are never indexable (#116).
 *
 * Explicitly set icons (#843). Preserve per-event icons: root layout injects
 * Organization.faviconUrl into metadata.icons, and Next only applies leaf
 * `icon.tsx` when no ancestor set icons — so without this override every
 * event tab shows the site mark.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}): Promise<Metadata> {
  const { eventSlug } = await params;
  // Validate the slug for every brand before any lookup.
  const eventIcons = buildEventSegmentIcons(eventSlug);
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { visibility: true },
  });
  const chrome = loadSiteChrome();
  let icons = withLegacySiteIcon(eventIcons);
  if (chrome.icons) {
    const bundle = resolveChromeIcons(await getCachedOrgRootBranding(), chrome);
    if (bundle) icons = bundle.icons;
  }
  if (isPrivateVisibility(event?.visibility)) {
    return { robots: { index: false, follow: false }, icons };
  }
  return { icons };
}

export default async function EventPublicLayout({
  children,
  params,
}: EventPublicLayoutProps) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      logoUrl: true,
      xHandle: true,
      linkedinUrl: true,
      websiteUrl: true,
      demoMode: true,
      visibility: true,
      accessPasswordHash: true,
      themePrimaryColor: true,
      themeAccentColor: true,
      themeDarkBg: true,
      themeFont: true,
      themeButtonStyle: true,
      features: true,
      gaMeasurementId: true,
      metaPixelId: true,
      linkedinPartnerId: true,
      customHeadScripts: true,
      pageConfig: { select: { logoUrl: true } },
    },
  });

  if (!event) {
    // #322 round-1 fix: the parent (public)/layout.tsx no longer wraps event
    // routes in <main> (see comment there) — this layout owns that landmark
    // for every event-route response, including this early-exit path (e.g.
    // an unknown slug that page.tsx will resolve via notFound()).
    return (
      <main id="main-content" tabIndex={-1} className="flex-1 outline-none">
        {children}
      </main>
    );
  }

  const visualTemplate = resolveVisualTemplate(event.features);
  const chrome = loadSiteChrome();
  // #1232: null → hardcoded flat links; array → organizer footer columns.
  const footerNav = chrome.footer.useOnEventPages ? null : await getEventFooterOverride(event.id);
  const siteFooter = chrome.footer.useOnEventPages
    ? await Promise.all([
        getSiteFooterOverride(),
        resolveSiteFooterLegalLinks(chrome.footer.variant),
        getCachedOrgRootBranding(),
      ])
    : null;

  // #116: PRIVATE + password → gate all public event pages behind unlock cookie.
  const onAccessPath = await isEventAccessPath(eventSlug);
  const gate = await resolveEventAccessGate({
    visibility: event.visibility,
    accessPasswordHash: event.accessPasswordHash,
    eventSlug,
    isAccessPath: onAccessPath,
  });
  if (!gate.allowed) {
    redirect(`/events/${eventSlug}/access`);
  }

  // #387: default public view stays a clean attendee experience. Full Demo
  // Mode chrome (role selector + organizer deep links) only after explicit
  // opt-in via the UI-only demo session cookie (set from /?demo discovery
  // or the compact Explore banner below).
  const demoSession = event.demoMode
    ? await readDemoSessionCookies()
    : { active: false, eventSlug: null as string | null };
  const showFullDemoBar = event.demoMode === true && demoSession.active;

  // #1451: resolve the event → organization → fallback identity cascade so an
  // org-level brand reaches public event pages even when the Event row itself
  // sets nothing. `resolveEventThemeCss` wraps the single resolver (#1049); the
  // layout never reads raw Event theme columns for styling any more.
  const organization = await getOrganization();
  const { css: themeCss, fontKey } = resolveEventThemeCss(organization, event);
  const font = THEME_FONTS[fontKey] ?? null;
  // GA4 / Meta / LinkedIn: only vendors this install enabled, and only ids
  // the site layer did not already configure. LinkedIn stays on the event plan.
  const eventAnalytics = buildPublicAnalyticsPlan(
    publicAnalyticsInputForEvent(event),
  );
  // Middleware-issued CSP nonce (#505) so analytics next/script tags match
  // script-src 'nonce-…' (Next also stamps its own boot scripts from the
  // request CSP header).
  const nonce = (await headers()).get(CSP_NONCE_HEADER) ?? undefined;
  // Always sanitize: pre-fix DB rows may contain arbitrary HTML, and a
  // missing nonce must not passthrough untrusted markup (the previous
  // injectScriptNonces path did). Dedicated GA4 / Meta / LinkedIn fields
  // below are unaffected — they never go through customHeadScripts.
  let customHeadHtml: string | null = null;
  if (event.customHeadScripts) {
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      event.customHeadScripts,
      nonce ?? '',
    );
    if (droppedCount > 0) {
      logWarn('Dropped untrusted custom head scripts', {
        scope: 'csp-custom-head',
        eventSlug,
        droppedCount,
      });
    }
    customHeadHtml = safe.length > 0 ? safe : null;
  }
  const customHeadParts = splitCustomHeadByConsent(customHeadHtml ?? "");
  // Banner and footer preferences must see every held source, including a
  // tracker that exists only in customHeadScripts (no event-plan snippet).
  const eventHoldsTrackers =
    eventAnalytics.event.length > 0 || customHeadParts.gated.length > 0;
  const eventNeedsConsentBanner = eventHoldsTrackers && !siteHasTrackers();

  // Broadside prefers a serif display face when no organizer font is in effect.
  // #1451: keyed off the RESOLVED font, so an org-level font (inherited by an
  // event that sets none) suppresses the Lora substitution just as an
  // event-level font does — the resolver's cascade wins over the template
  // default. `geist` is the product fallback (launchpad preset), i.e. "unset".
  const broadsideNeedsLora =
    visualTemplate === 'broadside' && fontKey === 'geist';
  const loraCss =
    'https://fonts.googleapis.com/css2?family=Lora:wght@400;500;600;700&display=swap';

  return (
    <MarketingTrackersProvider present={eventHoldsTrackers}>
    <div
      data-event-theme=""
      data-visual-template={visualTemplateDataAttr(visualTemplate)}
    >
      {font?.googleCss && (
        <link rel="stylesheet" href={font.googleCss} />
      )}
      {broadsideNeedsLora && (
        <link rel="stylesheet" href={loraCss} />
      )}
      {themeCss && <style dangerouslySetInnerHTML={{ __html: themeCss }} />}

      <AnalyticsSnippets snippets={eventAnalytics.event} nonce={nonce} />
      {eventNeedsConsentBanner ? <MarketingConsentBanner /> : null}

      {/* Custom snippets for other platforms (admin-provided). Only
          allowlisted <script src> hosts are rendered and nonce-stamped.
          Inline bodies, on*= handlers, javascript: URLs, and unknown hosts
          are dropped — including content saved before this sanitizer.
          Tracker hosts in that allowlist wait for consent. */}
      {customHeadParts.immediate ? (
        <div
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: customHeadParts.immediate }}
        />
      ) : null}
      {customHeadParts.gated ? (
        <ConsentGatedMarkup html={customHeadParts.gated} />
      ) : null}

      {/* Demo chrome: full bar only after explicit opt-in; otherwise a
          compact non-organizer notice on demoMode events (#387). */}
      {showFullDemoBar ? (
        <DemoRoleSelector eventSlug={eventSlug} />
      ) : event.demoMode === true ? (
        <DemoOptInBanner eventSlug={eventSlug} />
      ) : null}

      {/* #322 round-1 fix: <main> now lives here (not in the parent
          (public)/layout.tsx) and wraps only the page content, so
          EventPublicFooter below is a true sibling of <main> and keeps its
          implicit `contentinfo` landmark instead of being nested inside
          `main`. */}
      <main id="main-content" tabIndex={-1} className="flex-1 outline-none">
        {children}
      </main>

      {/* #322: site-wide event footer on every public event page (socials,
          branding, standard links). Replaces the minimal public-layout
          footer for event routes (see (public)/layout.tsx). */}
      {siteFooter ? (
        <ParentSiteFooter
          isBroadside={visualTemplate === 'broadside'}
          columns={siteFooter[0]}
          legalLinks={siteFooter[1]}
          blurb={siteFooter[2].blurb}
          regionLine={siteFooter[2].location ?? null}
          chrome={chrome}
        />
      ) : (
        <EventPublicFooter
          eventSlug={eventSlug}
          eventName={event.name}
          logoUrl={event.pageConfig?.logoUrl || event.logoUrl}
          social={{
            xHandle: event.xHandle,
            linkedinUrl: event.linkedinUrl,
            websiteUrl: event.websiteUrl,
          }}
          visualTemplate={visualTemplate}
          footerNav={footerNav}
        />
      )}
    </div>
    </MarketingTrackersProvider>
  );
}
