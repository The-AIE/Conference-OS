/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { Metadata, Viewport } from "next";
import { unstable_cache } from "next/cache";
import { headers } from "next/headers";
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
import { isUsableFaviconSourceUrl } from "@/lib/event-favicon";
import { getOrganization } from "@/lib/organization";
import { TITLE_SEP } from "@/lib/page-title";
import { resolvePublicAppOrigin } from "@/lib/public-app-url";
import { CSP_NONCE_HEADER } from "@/lib/security-headers";
import { readDemoSessionCookies } from "@/lib/demo-mode-session-server";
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

const ataSans = Montserrat({
  variable: "--font-ata-sans",
  subsets: ["latin"],
  preload: false,
});

const ataMono = JetBrains_Mono({
  variable: "--font-ata-mono",
  subsets: ["latin"],
  preload: false,
});

const isStaging = process.env.NEXT_PUBLIC_APP_ENV === "staging";

/**
 * Default app icons when Organization.faviconUrl is unset (#746).
 * Event segments override these in events/[eventSlug]/layout (#843) — Next
 * skips leaf icon.tsx when any ancestor already set metadata.icons.
 */
const DEFAULT_ICONS: NonNullable<Metadata["icons"]> = {
  icon: [
    { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
    { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
  ],
  apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
};

/**
 * ConferenceOS product marketing copy — used only when no Organization is
 * resolved or when a given field is unset (#1162). Byte-stable for the
 * marketing domain so crawlers still see the product pitch there.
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

/** Branding fields the root layout needs from Organization (#746, #1162). */
export type OrgRootBranding = {
  faviconUrl: string | null;
  name: string | null;
  tagline: string | null;
  blurb: string | null;
};

const EMPTY_ORG_BRANDING: OrgRootBranding = {
  faviconUrl: null,
  name: null,
  tagline: null,
  blurb: null,
};

/**
 * Cached so root metadata does not force every page fully dynamic (#746).
 * Loads favicon + name/tagline/blurb in one round-trip; revalidated via the
 * existing `organization-favicon` tag on org save.
 */
const getCachedOrgRootBranding = unstable_cache(
  async (): Promise<OrgRootBranding> => {
    try {
      const org = await getOrganization();
      if (!org) return EMPTY_ORG_BRANDING;

      const rawFavicon = org.faviconUrl?.trim() ?? null;
      const faviconUrl =
        rawFavicon && isUsableFaviconSourceUrl(rawFavicon) ? rawFavicon : null;
      const name = org.name?.trim() || null;
      const tagline = org.tagline?.trim() || null;
      const blurb = org.blurb?.trim() || null;

      return { faviconUrl, name, tagline, blurb };
    } catch {
      // DB down / missing table: degrade to product defaults, never 500.
      return EMPTY_ORG_BRANDING;
    }
  },
  ["organization-root-branding"],
  { revalidate: 60, tags: ["organization-favicon"] }
);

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

  const icons: NonNullable<Metadata["icons"]> = branding.faviconUrl
    ? {
        icon: [{ url: branding.faviconUrl }],
        apple: [{ url: branding.faviconUrl }],
        shortcut: [{ url: branding.faviconUrl }],
      }
    : DEFAULT_ICONS;

  return {
    metadataBase: new URL(resolvePublicAppOrigin()),
    title: copy.title,
    description: copy.description,
    applicationName: copy.applicationName,
    creator: "Mark R. Hinkle",
    publisher: "ConferenceOS",
    // #74 B33: installable attendee PWA (distinct from booth-staff /scan).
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
  // Middleware mints a per-request CSP nonce on `x-nonce` (CSP_NONCE_HEADER).
  // ClerkProvider is client-side and cannot call headers(), so read here and
  // pass through so clerk-js gets a matching nonce under 'strict-dynamic'
  // (#1166). Absent during static generation / tests — leave undefined.
  const headerList = await headers();
  const rawNonce = headerList.get(CSP_NONCE_HEADER);
  const nonce =
    rawNonce && rawNonce.length > 0 ? rawNonce : undefined;

  // #1210: banner requires cookie AND Event.demoMode still on. Server-read
  // also invalidates stale cookies so client-only paths cannot disagree.
  // Root already reads headers() (dynamic); this does not newly force dynamic.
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
      className={`${geistSans.variable} ${geistMono.variable} ${ataSans.variable} ${ataMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        {isStaging && (
          <div className="sticky top-0 z-50 bg-yellow-400 py-1.5 text-center text-sm font-semibold text-yellow-950">
            STAGING — test data, not production. Stripe/Twilio use TEST credentials only.
          </div>
        )}
        {/* Admin-only Test Mode indicator (#742): cookie-driven, sitewide,
            client-read so it never breaks ISR. Above the demo/staging chrome
            (z-[60]) since a bypassed identity must never be mistaken for a
            real one. */}
        <TestModeBanner />
        {/* UI-only demo session chrome. Server-resolved so a stale cookie
            against a non-demo install never paints the banner (#1210).
            Scope split avoids double bars with the admin layout. */}
        <SitewideDemoIndicator
          scope="public"
          active={demoSession.active}
          eventSlug={demoSession.eventSlug}
        />
        <ClerkProviderWrapper {...(nonce ? { nonce } : {})}>
          <AppErrorBoundary source="root">
            {/* QA walkthrough top-drop panel (#1059 thin slice): cookie-gated,
                fail-closed. Suspense required for useSearchParams. z-[70]. */}
            <Suspense fallback={null}>
              <QaWalkthroughPanel />
            </Suspense>
            {children}
            <StickyCountdownBar />
            {/* In-app bug reporter (#291): demo session or signed-in users */}
            <BugReporter />
            {/* #74 B33: register attendee PWA service worker */}
            <PwaRegister />
            {/* Renders the sonner toasts that client components emit. */}
            <Toaster richColors closeButton position="top-right" />
          </AppErrorBoundary>
        </ClerkProviderWrapper>
      </body>
    </html>
  );
}
