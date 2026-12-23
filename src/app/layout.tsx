/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { LimitedEventShell } from "@/components/limited-event-shell";
import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import { Suspense } from "react";
import { Geist, Geist_Mono, JetBrains_Mono, Montserrat } from "next/font/google";
import { Toaster } from "sonner";
import { BugReporter } from "@/components/bug-reporter";
import { ClerkProviderWrapper } from "@/components/clerk-provider-wrapper";
import { SitewideDemoIndicator } from "@/components/demo-discovery";
import { TestModeBanner } from "@/components/test-mode-banner";
import { AppErrorBoundary } from "@/components/error-boundary";
import { PwaRegister } from "@/components/pwa-register";
import { StickyCountdownBar } from "@/components/sticky-countdown-bar";
import { QaWalkthroughPanel } from "@/components/qa-walkthrough-panel";
import { TITLE_SEP } from "@/lib/page-title";
import { TEST_MODE_UI_COOKIE } from "@/lib/test-mode";
import { resolvePublicAppOrigin } from "@/lib/public-app-url";
import { CSP_NONCE_HEADER } from "@/lib/security-headers";
import { readDemoSessionCookies } from "@/lib/demo-mode-session-server";
import { getCachedOrgRootBranding, type OrgRootBranding } from "@/lib/organization-root-branding";
import { resolveOrganizationIcons, withLegacySiteIcon, type SiteIcons } from "@/lib/site-favicon";
import { loadSiteChrome } from "@/lib/site-chrome-load";
import { resolveChromeIcons } from "@/lib/site-chrome-config";
export type { OrgRootBranding } from "@/lib/organization-root-branding";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  preload: false,
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  preload: false,
});

const publicSans = Montserrat({
  variable: "--font-public-sans",
  subsets: ["latin"],
  preload: true,
});

const publicMono = JetBrains_Mono({
  variable: "--font-public-mono",
  subsets: ["latin"],
  preload: true,
});

const isStaging = process.env.NEXT_PUBLIC_APP_ENV === "staging";

/**
 * Use these defaults when Organization.faviconUrl is unset. Event layouts must explicitly override
 * metadata.icons because ancestor icon metadata prevents Next from selecting the leaf icon.tsx.
 */
const DEFAULT_ICONS: SiteIcons = {
  icon: [
    { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
    { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
  ],
  apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
};

/**
 * Use stable ConferenceOS marketing copy when the organization or an individual field is absent so
 * crawlers still receive the product defaults.
 */
export const ROOT_METADATA_DEFAULTS = {
  siteName: "ConferenceOS",
  title: "ConferenceOS — The AI-Native Conference Operating System",
  description:
    "The first AI-native, agent-run conference operating system. Built from the ground up to help event teams move faster, make better decisions, and deliver better event experiences.",
  ogTitle: "The first AI-native, agent-run conference operating system",
  ogDescription:
    "Built from the ground up to help event teams move faster, make better decisions, and deliver better event experiences.",
  twitterDescription:
    "Built from the ground up to help event teams move faster and deliver better event experiences.",
} as const;

/**
 * Resolve document title / description / OG strings from org branding.
 * Exported for unit tests — keep fallbacks identical to ROOT_METADATA_DEFAULTS.
 */
export function resolveRootMetadataCopy(branding: OrgRootBranding): {
  title: string;
  description: string;
  siteName: string;
  ogTitle: string;
  ogDescription: string;
  twitterTitle: string;
  twitterDescription: string;
  applicationName: string;
  appleWebAppTitle: string;
} {
  const name = branding.name;
  const tagline = branding.tagline;
  const blurb = branding.blurb;

  // title / og:title ← name (+ tagline when set); site_name ← name
  const title = name
    ? tagline
      ? `${name}${TITLE_SEP}${tagline}`
      : name
    : ROOT_METADATA_DEFAULTS.title;

  const siteName = name ?? ROOT_METADATA_DEFAULTS.siteName;

  // description ← blurb (Organization "social card" copy), else product defaults
  const description = blurb ?? ROOT_METADATA_DEFAULTS.description;
  const ogDescription = blurb ?? ROOT_METADATA_DEFAULTS.ogDescription;
  const twitterDescription = blurb
    ? blurb
    : ROOT_METADATA_DEFAULTS.twitterDescription;

  // When a tenant name is present, OG/Twitter titles match the document title
  // (tenant branding). With no name, keep the historical product OG pitch
  // (different from the document title) for byte-identical marketing output.
  const ogTitle = name ? title : ROOT_METADATA_DEFAULTS.ogTitle;
  const twitterTitle = name ? title : ROOT_METADATA_DEFAULTS.ogTitle;

  return {
    title,
    description,
    siteName,
    ogTitle,
    ogDescription,
    twitterTitle,
    twitterDescription,
    applicationName: siteName,
    appleWebAppTitle: siteName,
  };
}

export async function generateMetadata(): Promise<Metadata> {
  // Site-wide mark + branding from organizer settings; empty → product defaults.
  const branding = await getCachedOrgRootBranding();
  const copy = resolveRootMetadataCopy(branding);

  const selection = resolveOrganizationIcons(branding);
  const bundle = resolveChromeIcons(branding, loadSiteChrome());
  const icons = bundle
    ? bundle.icons
    : withLegacySiteIcon(selection.kind === 'custom' ? selection.icons : DEFAULT_ICONS);

  return {
    metadataBase: new URL(resolvePublicAppOrigin()),
    title: copy.title,
    description: copy.description,
    applicationName: copy.applicationName,
    creator: "Mark R. Hinkle",
    publisher: "ConferenceOS",
    // Expose the attendee PWA manifest separately from the booth-staff /scan application.
    manifest: "/manifest.webmanifest",
    appleWebApp: {
      capable: true,
      statusBarStyle: "black-translucent",
      title: copy.appleWebAppTitle,
    },
    icons,
    keywords: [
      "AI-native conference platform",
      "agent-run conference operations",
      "conference management",
      "event management",
    ],
    openGraph: {
      type: "website",
      siteName: copy.siteName,
      title: copy.ogTitle,
      description: copy.ogDescription,
    },
    twitter: {
      card: "summary_large_image",
      title: copy.twitterTitle,
      description: copy.twitterDescription,
    },
    // Staging must never be indexed (NEXT.md 1.7) — see also the
    // X-Robots-Tag header in next.config.ts for non-meta-reading crawlers.
    ...(isStaging ? { robots: { index: false, follow: false } } : {}),
  };
}

export const viewport: Viewport = {
  themeColor: "#0f172a",
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Read the middleware's CSP nonce on the server and pass it to ClerkProvider because client
  // components cannot call headers(). Leave it undefined during static generation or tests so
  // clerk-js receives a matching nonce only when available.
  const headerList = await headers();
  const rawNonce = headerList.get(CSP_NONCE_HEADER);
  const nonce =
    rawNonce && rawNonce.length > 0 ? rawNonce : undefined;
  if (headerList.get('x-event-shell') === 'minimal') {
    // Reload when leaving this limited tree so all persistent layouts are restored.
    return <html lang="en" className={`${geistSans.variable} ${geistMono.variable} ${publicSans.variable} ${publicMono.variable}`}><body className="min-h-screen bg-space-900 antialiased"><ClerkProviderWrapper {...(nonce ? { nonce } : {})}><Suspense fallback={null}><LimitedEventShell>{children}</LimitedEventShell></Suspense></ClerkProviderWrapper></body></html>;
  }

  // This display-only value is a refresh signal, never authorization. TestModeBanner independently
  // re-reads and validates document.cookie after hydration and each refreshed server value.
  const testModeUiCookie =
    (await cookies()).get(TEST_MODE_UI_COOKIE)?.value ?? null;

  // Require both the demo cookie and Event.demoMode and invalidate stale cookies on the server so
  // client-only paths agree. The existing headers() read already makes this layout dynamic.
  let demoSession: { active: boolean; eventSlug: string | null } = {
    active: false,
    eventSlug: null,
  };
  try {
    demoSession = await readDemoSessionCookies();
  } catch {
    demoSession = { active: false, eventSlug: null };
  }

  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} ${publicSans.variable} ${publicMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        {isStaging && (
          <div className="sticky top-0 z-50 bg-yellow-400 py-1.5 text-center text-sm font-semibold text-yellow-950">
            STAGING — test data, not production. Stripe/Twilio use TEST credentials only.
          </div>
        )}
        {/*
         * Read the admin Test Mode display cookie on the client. The server value only synchronizes the
         * refresh-preserved component. Display its indicator above demo and staging banners so an
         * overridden identity cannot be mistaken for a real one.
         */}
        <TestModeBanner serverCookieValue={testModeUiCookie} />
        {/*
         * Resolve this UI-only banner on the server so stale cookies cannot display demo mode after it is
         * disabled. Public scope avoids duplicating the admin layout's banner.
         */}
        <SitewideDemoIndicator
          scope="public"
          active={demoSession.active}
          eventSlug={demoSession.eventSlug}
        />
        <ClerkProviderWrapper {...(nonce ? { nonce } : {})}>
          <AppErrorBoundary source="root">
            {/*
             * Keep the QA panel cookie-gated and fail closed. Suspense is required by useSearchParams, and
             * z-[70] places it above the site chrome.
             */}
            <Suspense fallback={null}>
              <QaWalkthroughPanel />
            </Suspense>
            {children}
            <StickyCountdownBar />
            {/*
             * Show the reporter to every visitor while reserving screenshot uploads for signed-in or demo
             * users.
             */}
            <BugReporter />
            {/* Register the service worker for the installable attendee application. */}
            <PwaRegister />
            {/* Renders the sonner toasts that client components emit. */}
            <Toaster richColors closeButton position="top-right" />
          </AppErrorBoundary>
        </ClerkProviderWrapper>
      </body>
    </html>
  );
}
