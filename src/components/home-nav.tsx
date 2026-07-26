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
import { ATA_LOGO_URL } from '@/lib/brand';
import { HomeNavAuth } from './home-nav-auth';
import { HomeNavMobile } from './home-nav-mobile';
import { SearchForm } from './search-form';

interface NavLink {
  label: string;
  href: string;
  /** Renders as a plain anchor (new tab, or mailto) rather than a Link. */
  external?: boolean;
}

const BASE_NAV_LINKS: NavLink[] = [
  { label: 'Events', href: '/events' },
  { label: 'Speakers', href: '/speakers' },
  // News is served from this site now, not a third-party newsletter host.
  { label: 'News', href: '/news' },
  { label: 'About', href: '#about' },
];

export interface HomeNavProps {
  /** Site name from the Organization singleton. Falls back to the product name. */
  siteName?: string;
  /** Site logo. When absent the name is set as type rather than showing a broken image. */
  logoUrl?: string | null;
  /** mailto target for the Contact link. Omitted entirely when unset. */
  contactEmail?: string | null;
}

/**
 * Public site header.
 *
 * Branding is passed in from the Organization record rather than compiled in.
 * The previous version hardcoded an All Things AI wordmark on a CloudFront URL
 * and linked News/Contact at allthingsai.org, which meant every deployment of
 * this codebase advertised one specific conference.
 */
export function HomeNav({
  siteName = 'ConferenceOS',
  logoUrl = null,
  contactEmail = null,
}: HomeNavProps = {}) {
  // Contact only appears when the organization actually has an address —
  // a nav item that opens a blank mail draft is worse than no nav item.
  const navLinks: NavLink[] = contactEmail
    ? [...BASE_NAV_LINKS, { label: 'Contact', href: `mailto:${contactEmail}`, external: true }]
    : BASE_NAV_LINKS;

  return (
    <header className="absolute inset-x-0 top-0 z-20">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-6 sm:px-6">
        <div className="flex items-center gap-4">
          <div className="flex flex-col items-start">
            <Link href="/" className="flex min-h-11 items-center gap-2.5" aria-label={`${siteName} — Home`}>
              {logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={logoUrl}
                  alt={siteName}
                  width={36}
                  height={36}
                  className="h-8 w-auto sm:h-9"
                />
              ) : null}
              <span className="text-lg font-bold leading-none tracking-tight text-white sm:text-xl">
                {siteName}
              </span>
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
