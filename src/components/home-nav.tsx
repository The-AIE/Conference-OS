/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * HomeNav: minimal public landing-page nav — Events, Speakers, News, About, Contact,
 * plus restrained ConferenceOS product attribution and an auth slot
 * (HomeNavAuth) that shows "Log In" / "Sign Up" links to
 * the Clerk-backed /sign-in and /sign-up flows when signed out, or a
 * profile button (with Sign Out built in) when signed in. The auth slot is
 * the only client-rendered piece — everything else here stays server
 * rendered, so the ISR-cached homepage around it is unaffected.
 */

import Link from 'next/link';
import { HomeNavAuth } from './home-nav-auth';
import { HomeNavMobile } from './home-nav-mobile';
import { SearchForm } from './search-form';

const navLinks = [
  { label: 'Events', href: '/events' },
  { label: 'Speakers', href: '/speakers' },
  { label: 'News', href: 'https://news.allthingsai.org', external: true },
  { label: 'About', href: '#about' },
  { label: 'Contact', href: 'mailto:info@allthingsai.org', external: true },
];

export function HomeNav() {
  return (
    <header className="absolute inset-x-0 top-0 z-20">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-6 sm:px-6">
        <div className="flex items-center gap-4">
          <div className="flex flex-col items-start">
            <Link href="/" className="flex min-h-11 items-center" aria-label="All Things AI — Home">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="https://d2xsxph8kpxj0f.cloudfront.net/310419663031482000/bVqEMEcaoXvLyVkjNSdGTD/allthingsai_horizontal_9f35bb3f.png"
                alt="All Things AI"
                width={160}
                height={32}
                className="h-7 w-auto brightness-0 invert sm:h-8"
              />
            </Link>
            <p className="-mt-1 text-[8px] uppercase tracking-[0.12em] text-white/50 xl:hidden">
              Powered by ConferenceOS · AI-native, agent-run
            </p>
          </div>
          <p className="hidden border-l border-white/15 pl-4 text-[10px] uppercase leading-relaxed tracking-wider text-white/50 xl:block">
            <span className="block text-white/65">Powered by ConferenceOS</span>
            <span className="block">AI-native, agent-run events</span>
          </p>
        </div>
        <div className="hidden items-center gap-4 lg:gap-6 md:flex">
          <SearchForm
            action="/search"
            placeholder="Search"
            variant="public-dark"
            compact
            enableShortcut
            className="hidden lg:flex"
          />
          <nav aria-label="Primary" className="flex items-center gap-6">
            {navLinks.map((link) =>
              link.external ? (
                <a
                  key={link.label}
                  href={link.href}
                  target={link.href.startsWith('mailto:') ? undefined : '_blank'}
                  rel={link.href.startsWith('mailto:') ? undefined : 'noopener noreferrer'}
                  className="inline-flex min-h-11 items-center text-sm font-medium text-white/70 transition-colors duration-150 hover:text-white"
                >
                  {link.label}
                </a>
              ) : (
                <Link
                  key={link.label}
                  href={link.href}
                  className="inline-flex min-h-11 items-center text-sm font-medium text-white/70 transition-colors duration-150 hover:text-white"
                >
                  {link.label}
                </Link>
              )
            )}
          </nav>
          <HomeNavAuth />
          <a
            href="#subscribe"
            className="inline-flex min-h-11 items-center rounded-full bg-[#0055FF] px-4 py-2 text-sm font-semibold text-white transition-colors duration-150 hover:bg-[#0044CC]"
          >
            Get the Edge
          </a>
        </div>
        <HomeNavMobile links={navLinks} />
      </div>
    </header>
  );
}
