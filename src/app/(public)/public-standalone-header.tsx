'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import Link from 'next/link';
import { ConditionalUserButton } from '@/components/clerk-provider-wrapper';
import { ContextualHelpPanel } from '@/components/contextual-help-panel';
import { SearchForm } from '@/components/search-form';
import { isNavItemActive, type NavEntry } from '@/lib/public-event-nav';
import type { VisualTemplateId } from '@/lib/visual-templates';
import type { EventBarCta } from '@/lib/public-header-nav';
import type { usePublicMobileMenu } from './use-public-mobile-menu';
import { DesktopNavEntries, MobileNavEntries, PublicHeaderCta, PublicMenuButton } from './public-layout-navigation';
import { mobileMenuScrollClass, publicNavigationStyles } from './public-navigation-styles';

interface PublicStandaloneHeaderProps {
  eventSlug: string;
  pathname: string;
  visualTemplate: VisualTemplateId;
  brandLogoUrl: string | null;
  brandName: string;
  logoLabel: string;
  items: readonly NavEntry[];
  cta: EventBarCta | null;
  mobileMenu: ReturnType<typeof usePublicMobileMenu>;
}

export function PublicStandaloneHeader({
  eventSlug,
  pathname,
  visualTemplate,
  brandLogoUrl,
  brandName,
  logoLabel,
  items,
  cta,
  mobileMenu,
}: PublicStandaloneHeaderProps) {
  const {
    sidebarOpen, setMobileMenu, menuResetKey, closeMenu, onMenuKeyDown,
  } = mobileMenu;
  const {
    isBroadside, navLinkClass, mobileNavLinkClass,
    registerCtaClass, mobileRegisterCtaClass,
  } = publicNavigationStyles(visualTemplate);
  const ctaCurrent = eventSlug && cta && !cta.external &&
    isNavItemActive(pathname, { href: `/events/${eventSlug}/register` }) ? 'page' : undefined;
  const MobilePanel = eventSlug ? 'nav' : 'div';
  const mobileEntries = (
    <>
      <MobileNavEntries
        entries={items}
        idPrefix={eventSlug ? 'event-mobile-group' : 'site-mobile-group'}
        key={menuResetKey}
        pathname={pathname}
        linkClassName={mobileNavLinkClass}
        onNavigate={closeMenu}
      />
      <PublicHeaderCta cta={cta} current={ctaCurrent} className={mobileRegisterCtaClass} onClick={closeMenu} />
    </>
  );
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
          <div
            className={`flex min-w-0 items-center gap-3 sm:gap-4 ${
              isBroadside ? 'h-[5.25rem]' : 'h-20'
            }`}
          >
            <Link
              href={eventSlug ? `/events/${eventSlug}` : '/'}
              className="vt-nav-brand flex min-h-11 min-w-0 max-w-[35vw] shrink-0 items-center gap-2 sm:max-w-[22rem]"
              aria-label={logoLabel}
            >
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
              ) : brandName ? (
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
            {!eventSlug && (
              <nav
                aria-label="Primary"
                className="hidden min-w-0 flex-1 items-center justify-end gap-0.5 md:flex"
              >
                <DesktopNavEntries entries={items} pathname={pathname} template={visualTemplate} />
              </nav>
            )}
            {eventSlug ? <div className="min-w-0 flex-1" aria-hidden="true" /> : null}
            <div className="flex shrink-0 items-center gap-2 sm:gap-3">
              {eventSlug && <Link href="/" className={navLinkClass(false)}>Events</Link>}
              <PublicHeaderCta cta={cta} current={ctaCurrent} className={`${registerCtaClass} hidden md:inline-flex`} />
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
              <PublicMenuButton
                menu={mobileMenu}
                controls={eventSlug ? 'event-mobile-navigation' : 'home-mobile-navigation'}
                isBroadside={isBroadside}
                className="md:hidden"
              />
            </div>
          </div>
          {eventSlug ? (
            <nav
              aria-label="Event navigation"
              className={`hidden min-w-0 items-center justify-end gap-0.5 overflow-x-auto overscroll-x-contain border-t py-2 [-ms-overflow-style:none] [scrollbar-width:none] md:flex [&::-webkit-scrollbar]:hidden ${
                isBroadside ? 'border-stone-200/80' : 'border-white/10'
              }`}
            >
              <DesktopNavEntries entries={items} pathname={pathname} template={visualTemplate} titleFor={(entry) => entry.label === 'Tickets' ? 'View ticket pricing and tiers' : undefined} />
            </nav>
          ) : null}
          <MobilePanel
            ref={setMobileMenu}
            id={eventSlug ? 'event-mobile-navigation' : 'home-mobile-navigation'}
            aria-label={eventSlug ? 'Event navigation mobile' : undefined}
            hidden={!sidebarOpen}
            onKeyDown={onMenuKeyDown}
            className={`max-h-[calc(100vh_-_var(--events-menu-top,5.3125rem))] ${mobileMenuScrollClass} border-t px-2 py-4 supports-[height:100dvh]:max-h-[calc(100dvh_-_var(--events-menu-top,5.3125rem))] md:hidden ${
              isBroadside ? 'border-stone-200' : 'border-white/10'
            } ${eventSlug ? 'space-y-1' : ''} ${sidebarOpen ? '' : 'hidden'}`}
          >
            <div className="mb-3 sm:hidden">
              <SearchForm action="/search" placeholder="Search" variant={isBroadside ? 'public' : 'public-dark'} />
            </div>
            {eventSlug ? mobileEntries : (
              <nav aria-label="Primary mobile" className="space-y-1">{mobileEntries}</nav>
            )}
          </MobilePanel>
        </div>
      </header>
  );
}
