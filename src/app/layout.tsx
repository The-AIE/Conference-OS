/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { ClerkProviderWrapper } from "@/components/clerk-provider-wrapper";
import { StickyCountdownBar } from "@/components/sticky-countdown-bar";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const isStaging = process.env.NEXT_PUBLIC_APP_ENV === "staging";

export const metadata: Metadata = {
  title: "ConferenceOS — Conference Management Platform",
  description: "The complete platform for managing conferences, from CFP to check-in. Built with Next.js, Prisma, and Stripe.",
  // Staging must never be indexed (NEXT.md 1.7) — see also the
  // X-Robots-Tag header in next.config.ts for non-meta-reading crawlers.
  ...(isStaging ? { robots: { index: false, follow: false } } : {}),
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        {isStaging && (
          <div className="sticky top-0 z-50 bg-yellow-400 py-1.5 text-center text-sm font-semibold text-yellow-950">
            STAGING — test data, not production. Stripe/Twilio use TEST credentials only.
          </div>
        )}
        <ClerkProviderWrapper>
          {children}
          <StickyCountdownBar />
        </ClerkProviderWrapper>
      </body>
    </html>
  );
}
