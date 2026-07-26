/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * HomeNav: minimal public landing-page nav — Events, News, About, Contact, with
 * search on its own row above the nav, and an auth slot (HomeNavAuth) that
 * shows "Sign Up" / "Log In" links to the Clerk-backed /sign-up and /sign-in
 * flows when signed out, or a profile button (with Sign Out built in) when
 * signed in. The auth slot is the only client-rendered piece — everything else
 * here stays server rendered, so the ISR-cached homepage around it is
 * unaffected.
 *
 * Deliberately NOT in this header (#676): a text wordmark next to the logo, the
 * "Powered by ConferenceOS / AI-native, agent-run events" attribution, a
 * Speakers link, and the "Get the Edge" CTA. The logo already spells the site
 * name, and the old left-hand block ate roughly a third of the header on its
 * own. Product attribution still belongs in the footer (#646), not here.
 */

import Link from 'next/link';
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
  // News is served from this site now, not a third-party newsletter host.
  { label: 'News', href: '/news' },
  { label: 'About', href: '/about' },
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
 * An earlier version hardcoded an All Things AI wordmark on a CloudFront URL
 * and linked News/Contact at allthingsai.org, which meant every deployment of
 * this codebase advertised one specific conference.
 *
 * The left side is the logo lockup alone. `siteName` renders as type only when
 * there is no logo to render instead — showing both duplicated the name.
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
          ) : (
            // Without a logo the name must still render, or removing the
            // wordmark would leave a link with no visible content at all.
            <span className="text-lg font-bold leading-none tracking-tight text-white sm:text-xl">
              {siteName}
            </span>
          )}
        </Link>
        {/* Search gets its own row above the nav so neither has to compete for
            horizontal space with the other (#676). */}
        <div className="hidden flex-col items-end gap-3 md:flex">
          <SearchForm
            action="/search"
            placeholder="Search"
            variant="public-dark"
            compact
            enableShortcut
            className="w-full max-w-xs"
          />
          <div className="flex items-center gap-4 lg:gap-6">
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
          </div>
        </div>
        <HomeNavMobile links={navLinks} />
      </div>
    </header>
  );
}
