/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import Script from 'next/script';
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
import { EventPublicFooter } from '@/components/event-public-footer';
import { getEventFooterOverride } from '@/lib/nav-items-query';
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
import { getCachedOrgRootBranding } from '@/lib/organization-root-branding';
import { resolveOrganizationIcons, withLegacySiteIcon } from '@/lib/site-favicon';
import {
  safeGaMeasurementId,
  safeLinkedinPartnerId,
  safeMetaPixelId,
} from '@/lib/analytics-ids';

interface EventPublicLayoutProps {
  children: ReactNode;
  params: Promise<{ eventSlug: string }>;
}

/**
 * Private events are never indexable (#116).
 *
 * Explicitly set icons (#843), sharing the official ATA site kit when selected.
 * Otherwise preserve per-event icons: root layout injects Organization.faviconUrl
 * into metadata.icons, and Next only applies leaf `icon.tsx` when no ancestor
 * set icons — so without this override every event tab shows the site mark.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}): Promise<Metadata> {
  const { eventSlug } = await params;
  // Validate the slug for every brand before any lookup.
  const eventIcons = buildEventSegmentIcons(eventSlug);
  const [event, branding] = await Promise.all([
    prisma.event.findUnique({ where: { slug: eventSlug }, select: { visibility: true } }),
    getCachedOrgRootBranding(),
  ]);
  const selection = resolveOrganizationIcons(branding);
  const icons = selection.kind === 'atai-bundle'
    ? selection.icons
    : withLegacySiteIcon(eventIcons);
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
  // #1232: null → hardcoded flat links; array → organizer footer columns.
  const footerNav = await getEventFooterOverride(event.id);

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
  // Rendered inside inline script bodies — only vendor-shaped ids are emitted.
  const ga = safeGaMeasurementId(event.gaMeasurementId);
  const pixel = safeMetaPixelId(event.metaPixelId);
  const li = safeLinkedinPartnerId(event.linkedinPartnerId);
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

      {/* Google Analytics 4 */}
      {ga && (
        <>
          <Script
            src={`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(ga)}`}
            strategy="afterInteractive"
            nonce={nonce}
          />
          <Script id="ga4-init" strategy="afterInteractive" nonce={nonce}>
            {`window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
gtag('js', new Date());
gtag('config', '${ga}');`}
          </Script>
        </>
      )}

      {/* Meta Pixel */}
      {pixel && (
        <Script id="meta-pixel" strategy="afterInteractive" nonce={nonce}>
          {`!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
document,'script','https://connect.facebook.net/en_US/fbevents.js');
fbq('init', '${pixel}');
fbq('track', 'PageView');`}
        </Script>
      )}

      {/* LinkedIn Insight Tag */}
      {li && (
        <Script id="linkedin-insight" strategy="afterInteractive" nonce={nonce}>
          {`_linkedin_partner_id = '${li}';
window._linkedin_data_partner_ids = window._linkedin_data_partner_ids || [];
window._linkedin_data_partner_ids.push(_linkedin_partner_id);
(function(l){if(!l){window.lintrk=function(a,b){window.lintrk.q.push([a,b])};
window.lintrk.q=[]}var s=document.getElementsByTagName('script')[0];
var b=document.createElement('script');b.type='text/javascript';b.async=true;
b.src='https://snap.licdn.com/li.lms-analytics/insight.min.js';
s.parentNode.insertBefore(b,s)})(window.lintrk);`}
        </Script>
      )}

      {/* Custom snippets for other platforms (admin-provided). Only
          allowlisted <script src> hosts are rendered and nonce-stamped.
          Inline bodies, on*= handlers, javascript: URLs, and unknown hosts
          are dropped — including content saved before this sanitizer. */}
      {customHeadHtml && (
        <div
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: customHeadHtml }}
        />
      )}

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
    </div>
  );
}
