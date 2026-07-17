/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * HomeNav: minimal public landing-page nav — Events, News, About, Contact,
 * plus "Log In" / "Sign Up" links to the Clerk-backed /sign-in and
 * /sign-up flows so registered and new attendees/speakers/organizers can
 * find their way in from the homepage.
 * No client JS needed: links wrap naturally on narrow viewports instead
 * of a hamburger menu, keeping the whole homepage server-renderable.
 */

import Link from 'next/link';

const navLinks = [
  { label: 'Events', href: '/events' },
  { label: 'News', href: 'https://news.allthingsai.org', external: true },
  { label: 'About', href: '#about' },
  { label: 'Contact', href: 'mailto:info@allthingsai.org', external: true },
];

export function HomeNav() {
  return (
    <header className="absolute inset-x-0 top-0 z-20">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-6 sm:px-6">
        <Link href="/" className="flex items-center" aria-label="All Things AI — Home">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="https://d2xsxph8kpxj0f.cloudfront.net/310419663031482000/bVqEMEcaoXvLyVkjNSdGTD/allthingsai_horizontal_9f35bb3f.png"
            alt="All Things AI"
            width={160}
            height={32}
            className="h-7 w-auto brightness-0 invert sm:h-8"
          />
        </Link>
        <div className="flex items-center gap-6">
          <nav className="flex items-center gap-6">
            {navLinks.map((link) =>
              link.external ? (
                <a
                  key={link.label}
                  href={link.href}
                  target={link.href.startsWith('mailto:') ? undefined : '_blank'}
                  rel={link.href.startsWith('mailto:') ? undefined : 'noopener noreferrer'}
                  className="text-sm font-medium text-white/70 transition-colors duration-150 hover:text-white"
                >
                  {link.label}
                </a>
              ) : (
                <Link
                  key={link.label}
                  href={link.href}
                  className="text-sm font-medium text-white/70 transition-colors duration-150 hover:text-white"
                >
                  {link.label}
                </Link>
              )
            )}
          </nav>
          <Link
            href="/sign-in"
            className="text-sm font-medium text-white/70 transition-colors duration-150 hover:text-white"
          >
            Log In
          </Link>
          <Link
            href="/sign-up"
            className="inline-flex items-center rounded-full border border-white/20 px-4 py-2 text-sm font-semibold text-white transition-colors duration-150 hover:bg-white/10"
          >
            Sign Up
          </Link>
          <a
            href="#subscribe"
            className="inline-flex items-center rounded-full bg-[#0055FF] px-4 py-2 text-sm font-semibold text-white transition-colors duration-150 hover:bg-[#0044CC]"
          >
            Get the Edge
          </a>
        </div>
      </div>
    </header>
  );
}
