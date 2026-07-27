'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { ReactNode, useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { ConditionalUserButton } from '@/components/clerk-provider-wrapper';
import { ContextualHelpPanel } from '@/components/contextual-help-panel';
import { SearchForm } from '@/components/search-form';
import { Menu, X, Rocket, ChevronDown } from 'lucide-react';
import { useParams, usePathname } from 'next/navigation';
import { AnalyticsTracker } from '@/components/analytics-tracker';
import { SpaceBackground } from '@/components/space-background';
import {
  publicEventNav,
  isNavGroup,
  isNavItemActive,
  isNavGroupActive,
  type NavGroup,
} from '@/lib/public-event-nav';

interface PublicLayoutProps {
  children: ReactNode;
}

/**
 * Desktop "About" menu. A disclosure button rather than a hover menu: hover-only
 * menus are unreachable by keyboard and hostile on touch, and this same header
 * renders on tablets.
 */
function NavDropdown({
  group,
  pathname,
}: {
  group: NavGroup;
  pathname: string;
}) {
  // The pathname the panel was opened on, rather than a plain boolean. Openness
  // is then derived, so navigating away closes the panel for free — no effect
  // syncing state to a prop, which cascades an extra render on every nav.
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const open = openedAt === pathname;
  const close = () => setOpenedAt(null);

  /**
   * Viewport coordinates for the panel.
   *
   * The panel cannot be positioned absolutely against the button. The nav that
   * contains it sets `overflow-x-auto` for the a11y overflow contract, and
   * `overflow-x: auto` forces `overflow-y: auto` too, so the nav clips the panel
   * to its own 40px height — the panel gets a correct box and is simply never
   * visible. Fixed positioning escapes any clipping ancestor, and the panel
   * stays a DOM descendant so the handlers below still see it as "inside".
   *
   * Measured when opening. The header is `sticky top-0`, so page scroll cannot
   * move the button; only a resize or a scroll of the nav strip itself can, and
   * both re-measure.
   */
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const active = isNavGroupActive(pathname, group);
  const panelId = `nav-group-${group.label.toLowerCase().replace(/\W+/g, '-')}`;

  const measure = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) setPos({ left: rect.left, top: rect.bottom + 4 });
  };

  // Close when focus or a click leaves the menu, and on Escape.
  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) close();
    };
    const onFocusIn = (event: FocusEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      close();
      buttonRef.current?.focus();
    };

    const onReflow = () => measure();

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onReflow);
    // The nav strip scrolls horizontally on narrow desktops; if it moves under
    // an open panel, the panel has to follow.
    const strip = buttonRef.current?.closest('nav');
    strip?.addEventListener('scroll', onReflow);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onReflow);
      strip?.removeEventListener('scroll', onReflow);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => {
          measure();
          setOpenedAt(open ? null : pathname);
        }}
        aria-expanded={open}
        aria-controls={panelId}
        aria-current={active ? 'true' : undefined}
        className={`inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md px-2 py-2 text-sm font-medium whitespace-nowrap transition-colors hover:bg-white/10 hover:text-white ${
          active || open ? 'bg-white/10 text-white' : 'text-gray-300'
        }`}
      >
        {group.label}
        <ChevronDown
          aria-hidden="true"
          className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      <div
        id={panelId}
        hidden={!open}
        style={pos ? { left: pos.left, top: pos.top } : undefined}
        className="fixed z-50 min-w-[13rem] rounded-md border border-white/10 bg-space-900 p-1 shadow-lg"
      >
        {group.children.map((child) => {
          const childActive = !child.external && isNavItemActive(pathname, child);
          return (
            <NavAnchor
              key={`${child.href}:${child.label}`}
              href={child.href}
              external={child.external}
              aria-current={childActive ? 'page' : undefined}
              onClick={close}
              className={`flex min-h-11 items-center rounded-md px-3 py-2 text-sm font-medium transition-colors hover:bg-white/10 hover:text-white ${
                childActive ? 'bg-white/10 text-white' : 'text-gray-300'
              }`}
            >
              {child.label}
            </NavAnchor>
          );
        })}
      </div>
    </div>
  );
}

type BrandPayload = {
  eventSlug: string;
  name: string;
  logoUrl: string | null;
  registerCta?: { href: string; external: boolean } | null;
  externalTicketUrl?: string | null;
  showRegisterCta?: boolean;
};

function NavAnchor({
  href,
  external,
  className,
  children,
  onClick,
  'aria-label': ariaLabel,
  'aria-current': ariaCurrent,
  title,
}: {
  href: string;
  external?: boolean;
  className?: string;
  children: ReactNode;
  onClick?: () => void;
  'aria-label'?: string;
  'aria-current'?: 'page' | undefined;
  title?: string;
}) {
  if (external) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={className}
        onClick={onClick}
        aria-label={ariaLabel}
        title={title}
      >
        {children}
      </a>
    );
  }
  return (
    <Link
      href={href}
      className={className}
      onClick={onClick}
      aria-label={ariaLabel}
      aria-current={ariaCurrent}
      title={title}
    >
      {children}
    </Link>
  );
}

export default function PublicLayout({ children }: PublicLayoutProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [brand, setBrand] = useState<BrandPayload | null>(null);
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
  // Default: show native Register until brand payload arrives (matches prior
  // always-on CTA). Brand then hides for closed/past or rewrites to external.
  const showRegisterCta = currentBrand
    ? currentBrand.showRegisterCta !== false && currentBrand.registerCta != null
    : Boolean(eventSlug);
  const registerHref =
    currentBrand?.registerCta?.href ??
    (eventSlug ? `/events/${eventSlug}/register` : '/');
  const registerExternal = Boolean(currentBrand?.registerCta?.external);
  const items = eventSlug
    ? publicEventNav(eventSlug, {
        externalTicketUrl:
          showRegisterCta && registerExternal ? registerHref : null,
        showRegister: showRegisterCta,
      })
    : [];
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
          <div className="flex h-16 min-w-0 items-center gap-3 sm:gap-4">
            {/* Logo/Title — stays left; nav is right-justified so it clears the mark (#719) */}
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

            {/* Desktop Navigation — right-justified within flex-1 so items sit
                away from the logo; still scrolls inside the header on overflow
                (a11y overflow contract). */}
            {eventSlug && (
              <nav
                aria-label="Event navigation"
                className="hidden min-w-0 flex-1 items-center justify-end gap-0.5 overflow-x-auto overscroll-x-contain [-ms-overflow-style:none] [scrollbar-width:none] md:flex [&::-webkit-scrollbar]:hidden"
              >
                {items.map((item) => {
                  if (isNavGroup(item)) {
                    return (
                      <NavDropdown
                        key={item.label}
                        group={item}
                        pathname={pathname}
                      />
                    );
                  }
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
                {showRegisterCta ? (
                  <NavAnchor
                    href={registerHref}
                    external={registerExternal}
                    className="ml-1 shrink-0 rounded-full bg-[#0055FF] px-3 py-2 text-sm font-semibold whitespace-nowrap text-white transition-colors hover:bg-[#0044CC]"
                    aria-label="Register for this event"
                    aria-current={
                      !registerExternal &&
                      isNavItemActive(pathname, {
                        href: `/events/${eventSlug}/register`,
                      })
                        ? 'page'
                        : undefined
                    }
                  >
                    Register
                  </NavAnchor>
                ) : null}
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
                // On mobile the group becomes a labelled section rather than a
                // nested disclosure — there is vertical room, and one less tap
                // to reach anything inside it.
                if (isNavGroup(item)) {
                  const headingId = `nav-section-${item.label.toLowerCase().replace(/\W+/g, '-')}`;
                  return (
                    <section
                      key={item.label}
                      aria-labelledby={headingId}
                      className="pt-2"
                    >
                      <h2
                        id={headingId}
                        className="px-3 pb-1 text-xs font-semibold tracking-wide text-gray-400 uppercase"
                      >
                        {item.label}
                      </h2>
                      {item.children.map((child) => {
                        const childActive =
                          !child.external && isNavItemActive(pathname, child);
                        return (
                          <NavAnchor
                            key={`${child.href}:${child.label}`}
                            href={child.href}
                            external={child.external}
                            aria-current={childActive ? 'page' : undefined}
                            className={`flex min-h-11 items-center rounded-md px-3 py-2 text-sm font-medium transition-colors hover:bg-white/10 hover:text-white ${
                              childActive
                                ? 'bg-white/10 text-white'
                                : 'text-gray-300'
                            }`}
                            onClick={() => setSidebarOpen(false)}
                          >
                            {child.label}
                          </NavAnchor>
                        );
                      })}
                    </section>
                  );
                }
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
              {showRegisterCta ? (
                <NavAnchor
                  href={registerHref}
                  external={registerExternal}
                  className="mt-2 flex min-h-11 items-center justify-center rounded-full bg-[#0055FF] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#0044CC]"
                  aria-label="Register for this event"
                  aria-current={
                    !registerExternal &&
                    isNavItemActive(pathname, {
                      href: `/events/${eventSlug}/register`,
                    })
                      ? 'page'
                      : undefined
                  }
                  onClick={() => setSidebarOpen(false)}
                >
                  Register
                </NavAnchor>
              ) : null}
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
