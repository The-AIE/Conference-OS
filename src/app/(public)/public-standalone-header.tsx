/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import Link from 'next/link';
import { Menu, X } from 'lucide-react';
import { ConditionalUserButton } from '@/components/clerk-provider-wrapper';
import { ContextualHelpPanel } from '@/components/contextual-help-panel';
import { SearchForm } from '@/components/search-form';
import { isNavGroup, isNavItemActive, type NavEntry } from '@/lib/public-event-nav';
import type { VisualTemplateId } from '@/lib/visual-templates';
import type { PublicBrandPayload } from '@/lib/public-brand';
import type { ResolvedCampaignPhase } from '@/lib/campaign-phase';
import type { usePublicMobileMenu } from './use-public-mobile-menu';
import { NavAnchor, NavDropdown, MobileNavEntries, mobileMenuScrollClass } from './public-layout-navigation';

interface PublicStandaloneHeaderProps {
  eventSlug: string;
  pathname: string;
  isBroadside: boolean;
  visualTemplate: VisualTemplateId;
  brandLogoUrl: string | null;
  brandName: string;
  logoLabel: string;
  currentBrand: PublicBrandPayload | null;
  items: readonly NavEntry[];
  navLinkClass: (active: boolean) => string;
  mobileNavLinkClass: (active: boolean) => string;
  showHeaderCta: boolean;
  headerCtaHref: string;
  headerCtaExternal: boolean;
  headerCtaAriaLabel: string;
  headerCtaLabel: string;
  registerCtaClass: string;
  mobileRegisterCtaClass: string;
  registerCtaCurrent: 'page' | undefined;
  homepageCampaignCta: ResolvedCampaignPhase['primaryCta'] | null;
  showRegisterCta: boolean;
  registerHref: string;
  registerExternal: boolean;
  registerCtaAriaLabel: string;
  registerCtaLabel: string;
  mobileMenu: ReturnType<typeof usePublicMobileMenu>;
}

export function PublicStandaloneHeader({
  eventSlug,
  pathname,
  isBroadside,
  visualTemplate,
  brandLogoUrl,
  brandName,
  logoLabel,
  currentBrand,
  items,
  navLinkClass,
  mobileNavLinkClass,
  showHeaderCta,
  headerCtaHref,
  headerCtaExternal,
  headerCtaAriaLabel,
  headerCtaLabel,
  registerCtaClass,
  mobileRegisterCtaClass,
  registerCtaCurrent,
  homepageCampaignCta,
  showRegisterCta,
  registerHref,
  registerExternal,
  registerCtaAriaLabel,
  registerCtaLabel,
  mobileMenu,
}: PublicStandaloneHeaderProps) {
  const { sidebarOpen, setSidebarOpen, menuButtonRef, setMobileMenu, menuResetKey, toggleMenu, closeMenu, onMenuKeyDown } = mobileMenu;
  return (
      <header
        className={`vt-public-header sticky top-0 z-40 border-b backdrop-blur ${
          isBroadside
            ? 'border-stone-200/80 bg-[#faf9f7]/96'
            : 'border-white/10 bg-space-900/95'
        }`}
        data-nav-variant={isBroadside ? 'editorial-light' : 'compact-dark'}
        data-testid="public-header"
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          {/* Row 1 — brand + utility cluster (and site primary nav when not
              on an event). Event primary links live in row 2 below. */}
          <div
            className={`flex min-w-0 items-center gap-3 sm:gap-4 ${
              isBroadside ? 'h-[5.25rem]' : 'h-20'
            }`}
          >
            {/* Keep the logo and title on the left with utilities aligned to the right. */}
            {/* Link site branding directly to `/`, the directory's canonical route; /events redirects there. */}
            <Link
              href={eventSlug ? `/events/${eventSlug}` : '/'}
              className="vt-nav-brand flex min-h-11 min-w-0 max-w-[35vw] shrink-0 items-center gap-2 sm:max-w-[22rem]"
              aria-label={logoLabel}
            >
              {/*
               * Allow wide logos enough width to reach their intended height while capping mobile width at 35vw
               * so sign-in, help, and menu controls remain visible. Show only the configured image or
               * event/organization name, using a same-size placeholder during unresolved soft navigation rather
               * than flashing the product mark.
               */}
              {brandLogoUrl ? (
                <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={brandLogoUrl}
                  alt={eventSlug ? '' : brandName}
                  className={eventSlug ? 'h-8 w-auto max-w-[40%] shrink-0 object-contain' : 'h-14 w-auto max-w-[35vw] object-contain sm:max-w-[15rem]'}
                />
                {eventSlug && <span className="min-w-0 truncate text-sm font-medium">{brandName}</span>}
                </>
              ) : currentBrand && brandName ? (
                <span
                  className={`flex h-14 max-w-[35vw] items-center truncate text-base font-medium sm:max-w-[15rem] ${
                    isBroadside ? 'text-stone-900' : 'text-white'
                  }`}
                  data-testid="public-header-brand-name"
                >
                  {brandName}
                </span>
              ) : (
                <span
                  aria-hidden="true"
                  className="inline-block h-14 w-14 max-w-[15rem] shrink-0"
                />
              )}
            </Link>

            {/* Site navigation — non-event pages (home, news, about, legal).
                The search box sits inline with these in the same header row
                (2026-07-27, Mark). "Primary" / "Primary mobile" are the
                accessible names the responsive e2e gate keys on for the
                org home (tests/e2e/responsive.spec.ts). */}
            {!eventSlug && (
              <nav
                aria-label="Primary"
                className="hidden min-w-0 flex-1 items-center justify-end gap-0.5 md:flex"
              >
                {items.map((item) => {
                  if (isNavGroup(item)) {
                    return (
                      <NavDropdown
                        key={item.label}
                        group={item}
                        pathname={pathname}
                        template={visualTemplate}
                      />
                    );
                  }
                  // Use NavAnchor for site navigation because top-level entries may be configured as external links.
                  const active = !item.external && isNavItemActive(pathname, item);
                  return (
                    <NavAnchor
                      key={`${item.href}:${item.label}`}
                      href={item.href}
                      external={item.external}
                      aria-current={active ? 'page' : undefined}
                      className={navLinkClass(active)}
                    >
                      {item.label}
                    </NavAnchor>
                  );
                })}
              </nav>
            )}

            {/* Event pages: flex-1 spacer so the utility cluster sits flush
                right above the primary nav row. */}
            {eventSlug ? <div className="min-w-0 flex-1" aria-hidden="true" /> : null}

            {/*
             * Place ticket, search, help, and account utilities above event navigation. On site pages they
             * remain inline after primary navigation.
             */}
            <div className="flex shrink-0 items-center gap-2 sm:gap-3">
              {eventSlug && <Link href="/" className={navLinkClass(false)}>Events</Link>}
              {showHeaderCta ? (
                <NavAnchor
                  href={headerCtaHref}
                  external={headerCtaExternal}
                  className={`${registerCtaClass} hidden md:inline-flex`}
                  aria-label={headerCtaAriaLabel}
                  aria-current={registerCtaCurrent}
                >
                  {headerCtaLabel}
                </NavAnchor>
              ) : null}
              <SearchForm
                action="/search"
                placeholder="Search"
                variant={isBroadside ? 'public' : 'public-dark'}
                compact
                enableShortcut
                className="hidden lg:flex"
              />
              <ContextualHelpPanel
                headerTone={isBroadside ? 'light' : 'dark'}
              />
              <ConditionalUserButton
                signInClassName={`inline-flex min-h-9 items-center rounded-md px-3 text-sm font-medium transition-colors ${
                  isBroadside
                    ? 'text-stone-700 hover:bg-stone-900/5 hover:text-stone-900'
                    : 'text-gray-200 hover:bg-white/10 hover:text-white'
                }`}
              />
              <button
                ref={menuButtonRef}
                type="button"
                onClick={toggleMenu}
                onKeyDown={onMenuKeyDown}
                className={`vt-nav-menu-btn inline-flex min-h-11 min-w-11 items-center justify-center rounded-md md:hidden ${
                  isBroadside
                    ? 'text-stone-700 hover:bg-stone-900/5 hover:text-stone-900'
                    : 'text-gray-300 hover:bg-white/10 hover:text-white'
                }`}
                aria-label={
                  sidebarOpen ? 'Close navigation menu' : 'Open navigation menu'
                }
                aria-expanded={sidebarOpen}
                aria-controls={
                  eventSlug ? 'event-mobile-navigation' : 'home-mobile-navigation'
                }
              >
                {sidebarOpen ? (
                  <X className="h-6 w-6" />
                ) : (
                  <Menu className="h-6 w-6" />
                )}
              </button>
            </div>
          </div>

          {/*
           * Give desktop event navigation its own row below utilities so section links do not compete with
           * ticket and account controls.
           */}
          {eventSlug ? (
            <nav
              aria-label="Event navigation"
              className={`hidden min-w-0 items-center justify-end gap-0.5 overflow-x-auto overscroll-x-contain border-t py-2 [-ms-overflow-style:none] [scrollbar-width:none] md:flex [&::-webkit-scrollbar]:hidden ${
                isBroadside ? 'border-stone-200/80' : 'border-white/10'
              }`}
            >
              {items.map((item) => {
                if (isNavGroup(item)) {
                  return (
                    <NavDropdown
                      key={item.label}
                      group={item}
                      pathname={pathname}
                      template={visualTemplate}
                    />
                  );
                }
                // Render external top-level items through NavAnchor so they open in a new tab with rel=noopener,
                // just like nested links.
                const active = !item.external && isNavItemActive(pathname, item);
                return (
                  <NavAnchor
                    key={`${item.href}:${item.label}`}
                    href={item.href}
                    external={item.external}
                    aria-current={active ? 'page' : undefined}
                    className={navLinkClass(active)}
                    title={
                      item.label === 'Tickets'
                        ? 'View ticket pricing and tiers'
                        : undefined
                    }
                  >
                    {item.label}
                  </NavAnchor>
                );
              })}
            </nav>
          ) : null}

          {/*
           * Keep #home-mobile-navigation and its Primary mobile name stable for accessibility and responsive
           * checks, and retain the panel in the DOM as the trigger's aria-controls target. Scroll within the
           * viewport below the header, using 5.3125rem as the fallback top for Broadside's 84px row plus
           * border.
           */}
          {!eventSlug && (
            <div
              ref={setMobileMenu}
              id="home-mobile-navigation"
              hidden={!sidebarOpen}
              onKeyDown={onMenuKeyDown}
              className={`max-h-[calc(100vh_-_var(--events-menu-top,5.3125rem))] ${mobileMenuScrollClass} border-t px-2 py-4 supports-[height:100dvh]:max-h-[calc(100dvh_-_var(--events-menu-top,5.3125rem))] md:hidden ${
                isBroadside ? 'border-stone-200' : 'border-white/10'
              } ${sidebarOpen ? '' : 'hidden'}`}
            >
              <div className="mb-3 sm:hidden">
                <SearchForm
                  action="/search"
                  placeholder="Search"
                  variant={isBroadside ? 'public' : 'public-dark'}
                />
              </div>
              <nav aria-label="Primary mobile" className="space-y-1">
                {/* Use disclosures for groups and NavAnchor for entries so external links open safely. */}
                <MobileNavEntries
                  entries={items}
                  idPrefix="site-mobile-group"
                  key={menuResetKey}
                  pathname={pathname}
                  linkClassName={mobileNavLinkClass}
                  onNavigate={closeMenu}
                />
                {homepageCampaignCta ? (
                  <NavAnchor
                    href={homepageCampaignCta.href}
                    external={homepageCampaignCta.external}
                    className={mobileRegisterCtaClass}
                    aria-label={homepageCampaignCta.text}
                    onClick={() => setSidebarOpen(false)}
                  >
                    {homepageCampaignCta.text}
                  </NavAnchor>
                ) : null}
              </nav>
            </div>
          )}

          {/* Mobile Navigation — always in DOM so aria-controls targets exist */}
          {eventSlug && (
            <nav
              ref={setMobileMenu}
              id="event-mobile-navigation"
              aria-label="Event navigation mobile"
              hidden={!sidebarOpen}
              onKeyDown={onMenuKeyDown}
              className={`max-h-[calc(100vh_-_var(--events-menu-top,5.3125rem))] ${mobileMenuScrollClass} space-y-1 border-t px-2 py-4 supports-[height:100dvh]:max-h-[calc(100dvh_-_var(--events-menu-top,5.3125rem))] md:hidden ${
                isBroadside ? 'border-stone-200' : 'border-white/10'
              } ${sidebarOpen ? '' : 'hidden'}`}
            >
              <div className="mb-3 sm:hidden">
                <SearchForm
                  action="/search"
                  placeholder="Search"
                  variant={isBroadside ? 'public' : 'public-dark'}
                />
              </div>
              {/* Place plain links before collapsed group disclosures, rendering every entry through NavAnchor. */}
              <MobileNavEntries
                entries={items}
                idPrefix="event-mobile-group"
                key={menuResetKey}
                pathname={pathname}
                linkClassName={mobileNavLinkClass}
                onNavigate={closeMenu}
              />
              {showRegisterCta ? (
                <NavAnchor
                  href={registerHref}
                  external={registerExternal}
                  className={mobileRegisterCtaClass}
                  aria-label={registerCtaAriaLabel}
                  aria-current={registerCtaCurrent}
                  onClick={() => setSidebarOpen(false)}
                >
                  {registerCtaLabel}
                </NavAnchor>
              ) : null}
            </nav>
          )}
        </div>
      </header>
  );
}
