'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { ReactNode, useState, useEffect } from 'react';
import Link from 'next/link';
import { ConditionalUserButton } from '@/components/clerk-provider-wrapper';
import { ContextualHelpPanel } from '@/components/contextual-help-panel';
import { SearchForm } from '@/components/search-form';
import { Menu, X, Rocket } from 'lucide-react';
import { useParams, usePathname } from 'next/navigation';
import { AnalyticsTracker } from '@/components/analytics-tracker';
import { SpaceBackground } from '@/components/space-background';

interface PublicLayoutProps {
  children: ReactNode;
}

// Primary conversion CTA is "Register" (styled button). "Tickets" remains a
// secondary nav item that lands on the same register page so visitors can
// review pricing/tiers without competing with the primary action label.
const navItems = (eventSlug: string) => [
  { href: `/events/${eventSlug}`, label: 'Home', exact: true },
  { href: `/events/${eventSlug}/schedule`, label: 'Schedule' },
  { href: `/events/${eventSlug}/sessions`, label: 'Sessions' },
  { href: `/events/${eventSlug}/speakers`, label: 'Speakers' },
  { href: `/events/${eventSlug}/sponsors`, label: 'Sponsors' },
  { href: `/events/${eventSlug}/cfp`, label: 'CFP' },
  { href: `/events/${eventSlug}/scholarships`, label: 'Scholarships' },
  // Volunteer is a first-class public surface (parity with Scholarships).
  { href: `/events/${eventSlug}/volunteers`, label: 'Volunteer' },
  { href: `/events/${eventSlug}/register`, label: 'Tickets' },
];

function isNavItemActive(
  pathname: string,
  item: { href: string; exact?: boolean }
): boolean {
  if (item.exact) {
    return pathname === item.href || pathname === `${item.href}/`;
  }
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}

export default function PublicLayout({ children }: PublicLayoutProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [brand, setBrand] = useState<{
    eventSlug: string;
    name: string;
    logoUrl: string | null;
  } | null>(null);
  const params = useParams();
  const pathname = usePathname() || '';
  const eventSlug = (params?.eventSlug as string) || '';

  useEffect(() => {
    if (!eventSlug) return;

    const controller = new AbortController();
    let ignore = false;

    fetch(`/api/public/brand?slug=${encodeURIComponent(eventSlug)}`, {
      signal: controller.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!ignore && d) setBrand({ ...d, eventSlug });
      })
      .catch(() => {});

    return () => {
      ignore = true;
      controller.abort();
    };
  }, [eventSlug]);

  const currentBrand = brand?.eventSlug === eventSlug ? brand : null;
  const items = eventSlug ? navItems(eventSlug) : [];
  const logoLabel = currentBrand?.name
    ? `${currentBrand.name} — home`
    : eventSlug
      ? 'Event home'
      : 'Conference home';

  return (
    <div className="ata-theme flex min-h-screen flex-col bg-white">
      {/* Skip link — first focusable control for keyboard users (WCAG 2.4.1) */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-space-900 focus:shadow-lg focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-nebula-500"
      >
        Skip to main content
      </a>

      {/* Header — flex children use min-w-0 + overflow-x-auto so the 9-item
          event nav never expands document width (a11y overflow contract). */}
      <header className="sticky top-0 z-40 border-b border-white/10 bg-space-900/95 backdrop-blur">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-16 min-w-0 items-center gap-2">
            {/* Logo/Title */}
            <Link
              href={eventSlug ? `/events/${eventSlug}` : '/events'}
              className="flex min-h-11 min-w-0 shrink-0 items-center gap-2"
              aria-label={logoLabel}
            >
              {currentBrand?.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={currentBrand.logoUrl}
                  alt={currentBrand.name}
                  className="h-8 w-auto max-w-[8rem] object-contain"
                />
              ) : (
                <>
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-nebula-500 to-rocket-400">
                    <Rocket className="h-4 w-4 text-white" />
                  </div>
                  <span className="hidden max-w-[9rem] truncate text-lg font-bold tracking-tight text-white lg:inline">
                    {currentBrand?.name || 'Conference'}
                  </span>
                </>
              )}
            </Link>

            {/* Desktop Navigation — scroll within the header instead of the page */}
            {eventSlug && (
              <nav
                aria-label="Event navigation"
                className="hidden min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overscroll-x-contain [-ms-overflow-style:none] [scrollbar-width:none] md:flex [&::-webkit-scrollbar]:hidden"
              >
                {items.map((item) => {
                  const active = isNavItemActive(pathname, item);
                  return (
                    <Link
                      key={`${item.href}:${item.label}`}
                      href={item.href}
                      aria-current={active ? 'page' : undefined}
                      className={`shrink-0 rounded-md px-2 py-2 text-sm font-medium whitespace-nowrap transition-colors hover:bg-white/10 hover:text-white ${
                        active ? 'bg-white/10 text-white' : 'text-gray-300'
                      }`}
                      title={
                        item.label === 'Tickets'
                          ? 'View ticket pricing and tiers'
                          : undefined
                      }
                    >
                      {item.label}
                    </Link>
                  );
                })}
                <Link
                  href={`/events/${eventSlug}/register`}
                  className="ml-1 shrink-0 rounded-full bg-[#0055FF] px-3 py-2 text-sm font-semibold whitespace-nowrap text-white transition-colors hover:bg-[#0044CC]"
                  aria-label="Register for this event"
                  aria-current={
                    isNavItemActive(pathname, {
                      href: `/events/${eventSlug}/register`,
                    })
                      ? 'page'
                      : undefined
                  }
                >
                  Register
                </Link>
              </nav>
            )}

            {/* Right side actions */}
            <div className="flex shrink-0 items-center gap-2 sm:gap-3">
              <SearchForm
                action="/search"
                placeholder="Search"
                variant="public-dark"
                compact
                enableShortcut
                className="hidden lg:flex"
              />
              <ContextualHelpPanel />
              <ConditionalUserButton />
              {eventSlug && (
                <button
                  type="button"
                  onClick={() => setSidebarOpen(!sidebarOpen)}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-gray-300 hover:bg-white/10 hover:text-white md:hidden"
                  aria-label={
                    sidebarOpen ? 'Close navigation menu' : 'Open navigation menu'
                  }
                  aria-expanded={sidebarOpen}
                  aria-controls="event-mobile-navigation"
                >
                  {sidebarOpen ? (
                    <X className="h-6 w-6" />
                  ) : (
                    <Menu className="h-6 w-6" />
                  )}
                </button>
              )}
            </div>
          </div>

          {/* Mobile Navigation — always in DOM so aria-controls targets exist */}
          {eventSlug && (
            <nav
              id="event-mobile-navigation"
              aria-label="Event navigation mobile"
              hidden={!sidebarOpen}
              className={`space-y-1 border-t border-white/10 px-2 py-4 md:hidden ${
                sidebarOpen ? '' : 'hidden'
              }`}
            >
              <div className="mb-3 sm:hidden">
                <SearchForm
                  action="/search"
                  placeholder="Search"
                  variant="public-dark"
                />
              </div>
              {items.map((item) => {
                const active = isNavItemActive(pathname, item);
                return (
                  <Link
                    key={`${item.href}:${item.label}`}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={`flex min-h-11 items-center rounded-md px-3 py-2 text-sm font-medium transition-colors hover:bg-white/10 hover:text-white ${
                      active ? 'bg-white/10 text-white' : 'text-gray-300'
                    }`}
                    onClick={() => setSidebarOpen(false)}
                  >
                    {item.label}
                  </Link>
                );
              })}
              <Link
                href={`/events/${eventSlug}/register`}
                className="mt-2 flex min-h-11 items-center justify-center rounded-full bg-[#0055FF] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#0044CC]"
                aria-label="Register for this event"
                aria-current={
                  isNavItemActive(pathname, {
                    href: `/events/${eventSlug}/register`,
                  })
                    ? 'page'
                    : undefined
                }
                onClick={() => setSidebarOpen(false)}
              >
                Register
              </Link>
            </nav>
          )}
        </div>
      </header>

      {/* Main content */}
      <AnalyticsTracker />
      <main id="main-content" tabIndex={-1} className="flex-1 outline-none">
        {children}
      </main>

      {/* Footer — subtle star field for continuity with the hero, matching
          allthingsai.org's FooterSection treatment. */}
      <footer className="relative overflow-hidden border-t border-white/10 bg-space-900">
        <SpaceBackground starCount={25} shootingStarCount={0} showConstellations={false} seed={512} />
        <div className="relative z-10 mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
          <div className="flex flex-col items-center gap-3 text-center text-sm text-gray-400">
            {eventSlug && (
              <div className="flex flex-wrap justify-center gap-x-6 gap-y-2">
                <Link href={`/events/${eventSlug}/policies`} className="hover:text-white">
                  Event Policies
                </Link>
              </div>
            )}
            {/* Real anchor, not a JS-injected link: every public event page is a
                topically relevant backlink to the marketing site, and crawlers
                need it in the server-rendered payload. Deliberately not
                nofollowed — that would defeat the purpose. Destination is
                conferenceos.io; we do not own the .com. */}
            <p>
              <a
                href="https://conferenceos.io"
                target="_blank"
                rel="noopener"
                className="underline decoration-white/30 underline-offset-2 transition-colors hover:text-white"
              >
                Powered by ConferenceOS
              </a>{' '}
              — the first AI-native, agent-run conference operating system.
            </p>
            <p>&copy; 2026 ConferenceOS. All rights reserved.</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
