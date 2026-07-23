/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { ReactNode } from 'react';
import Script from 'next/script';
import { prisma } from '@/lib/db';
import { buildThemeCss, THEME_FONTS } from '@/lib/theme';
import {
  DemoOptInBanner,
  DemoRoleSelector,
} from '@/components/demo-discovery';
import { readDemoSessionCookies } from '@/lib/demo-mode-session-server';

interface EventPublicLayoutProps {
  children: ReactNode;
  params: Promise<{ eventSlug: string }>;
}

export default async function EventPublicLayout({
  children,
  params,
}: EventPublicLayoutProps) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      demoMode: true,
      themePrimaryColor: true,
      themeAccentColor: true,
      themeDarkBg: true,
      themeFont: true,
      themeButtonStyle: true,
      gaMeasurementId: true,
      metaPixelId: true,
      linkedinPartnerId: true,
      customHeadScripts: true,
    },
  });

  if (!event) {
    return <>{children}</>;
  }

  // #387: default public view stays a clean attendee experience. Full Demo
  // Mode chrome (role selector + organizer deep links) only after explicit
  // opt-in via the UI-only demo session cookie (set from /?demo discovery
  // or the compact Explore banner below).
  const demoSession = event.demoMode
    ? await readDemoSessionCookies()
    : { active: false, eventSlug: null as string | null };
  const showFullDemoBar = event.demoMode === true && demoSession.active;

  const themeCss = buildThemeCss(event);
  const font = event.themeFont ? THEME_FONTS[event.themeFont] : null;
  const ga = event.gaMeasurementId?.trim();
  const pixel = event.metaPixelId?.trim();
  const li = event.linkedinPartnerId?.trim();

  return (
    <div data-event-theme="">
      {font?.googleCss && (
        // eslint-disable-next-line @next/next/no-page-custom-font
        <link rel="stylesheet" href={font.googleCss} />
      )}
      {themeCss && <style dangerouslySetInnerHTML={{ __html: themeCss }} />}

      {/* Google Analytics 4 */}
      {ga && (
        <>
          <Script
            src={`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(ga)}`}
            strategy="afterInteractive"
          />
          <Script id="ga4-init" strategy="afterInteractive">
            {`window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
gtag('js', new Date());
gtag('config', '${ga.replace(/'/g, '')}');`}
          </Script>
        </>
      )}

      {/* Meta Pixel */}
      {pixel && (
        <Script id="meta-pixel" strategy="afterInteractive">
          {`!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
document,'script','https://connect.facebook.net/en_US/fbevents.js');
fbq('init', '${pixel.replace(/'/g, '')}');
fbq('track', 'PageView');`}
        </Script>
      )}

      {/* LinkedIn Insight Tag */}
      {li && (
        <Script id="linkedin-insight" strategy="afterInteractive">
          {`_linkedin_partner_id = '${li.replace(/'/g, '')}';
window._linkedin_data_partner_ids = window._linkedin_data_partner_ids || [];
window._linkedin_data_partner_ids.push(_linkedin_partner_id);
(function(l){if(!l){window.lintrk=function(a,b){window.lintrk.q.push([a,b])};
window.lintrk.q=[]}var s=document.getElementsByTagName('script')[0];
var b=document.createElement('script');b.type='text/javascript';b.async=true;
b.src='https://snap.licdn.com/li.lms-analytics/insight.min.js';
s.parentNode.insertBefore(b,s)})(window.lintrk);`}
        </Script>
      )}

      {/* Custom snippets for other platforms (admin-provided) */}
      {event.customHeadScripts && (
        <div
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: event.customHeadScripts }}
        />
      )}

      {/* Demo chrome: full bar only after explicit opt-in; otherwise a
          compact non-organizer notice on demoMode events (#387). */}
      {showFullDemoBar ? (
        <DemoRoleSelector eventSlug={eventSlug} />
      ) : event.demoMode === true ? (
        <DemoOptInBanner eventSlug={eventSlug} />
      ) : null}

      {children}
    </div>
  );
}
