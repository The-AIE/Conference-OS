/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { Metadata, Viewport } from "next";
import { unstable_cache } from "next/cache";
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
import { resolvePublicAppOrigin } from "@/lib/public-app-url";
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

/** Cached so root metadata does not force every page fully dynamic (#746). */
const getCachedOrgFaviconUrl = unstable_cache(
  async (): Promise<string | null> => {
    try {
      const org = await getOrganization();
      const raw = org?.faviconUrl?.trim() ?? null;
      if (raw && isUsableFaviconSourceUrl(raw)) return raw;
      return null;
    } catch {
      return null;
    }
  },
  ["organization-favicon-url"],
  { revalidate: 60, tags: ["organization-favicon"] }
);

export async function generateMetadata(): Promise<Metadata> {
  // Site-wide mark from organizer settings; empty → public/icons/* defaults.
  const orgFavicon = await getCachedOrgFaviconUrl();

  const icons: NonNullable<Metadata["icons"]> = orgFavicon
    ? {
        icon: [{ url: orgFavicon }],
        apple: [{ url: orgFavicon }],
        shortcut: [{ url: orgFavicon }],
      }
    : DEFAULT_ICONS;

  return {
    metadataBase: new URL(resolvePublicAppOrigin()),
    title: "ConferenceOS — The AI-Native Conference Operating System",
    description:
      "The first AI-native, agent-run conference operating system. Built from the ground up to help event teams move faster, make better decisions, and deliver better event experiences.",
    applicationName: "ConferenceOS",
    creator: "Mark R. Hinkle",
    publisher: "ConferenceOS",
    // #74 B33: installable attendee PWA (distinct from booth-staff /scan).
    manifest: "/manifest.webmanifest",
    appleWebApp: {
      capable: true,
      statusBarStyle: "black-translucent",
      title: "ConferenceOS",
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
      siteName: "ConferenceOS",
      title: "The first AI-native, agent-run conference operating system",
      description:
        "Built from the ground up to help event teams move faster, make better decisions, and deliver better event experiences.",
    },
    twitter: {
      card: "summary_large_image",
      title: "The first AI-native, agent-run conference operating system",
      description:
        "Built from the ground up to help event teams move faster and deliver better event experiences.",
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

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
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
        {/* UI-only demo session chrome (cookie-driven). Client cookie read
            preserves homepage ISR — admin layout also server-reads cookies
            for zero-flash on /organizer/* (scope split avoids double bars). */}
        <SitewideDemoIndicator scope="public" />
        <ClerkProviderWrapper>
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
