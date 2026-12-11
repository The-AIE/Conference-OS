'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  useState,
  type ReactNode,
} from 'react';
import Link from 'next/link';
import { ConditionalUserButton } from '@/components/clerk-provider-wrapper';
import { ContextualHelpPanel } from '@/components/contextual-help-panel';
import { SearchForm } from '@/components/search-form';
import { SearchToggle } from '@/components/search-toggle';
import { ParentSiteBar } from '@/components/parent-site-header';
import { ParentSiteBrandShell } from '@/components/parent-site-brand-bar';
import { ParentSiteFooter } from '@/components/parent-site-footer';
import { parentSiteChrome } from '@/lib/parent-site-chrome';
import { fontFaceCss, neutralSiteChrome, siteChromeFontStyle, type SiteChromeConfig } from '@/lib/site-chrome-config';
import { SiteAnnouncementBanner } from '@/components/site-announcement-banner';
import type { SiteAnnouncementView } from '@/lib/site-announcement';
import { Menu, X, Mail, BellPlus } from 'lucide-react';
import { useParams, usePathname } from 'next/navigation';
import { AnalyticsTracker } from '@/components/analytics-tracker';
import { MarketingTrackersProvider } from '@/components/analytics/marketing-trackers-context';
import { HomepageCampaignPhaseProvider } from './homepage-campaign-phase-client';
import {
  publicEventNav,
  isNavGroup,
  isNavItemActive,
  type NavEntry,
  type NavLink,
} from '@/lib/public-event-nav';
import {
  ALL_EVENTS_HREF,
  eventBarDetails,
  familyParentEntries,
  resolveEventsBar,
  splitParentBarIcons,
} from '@/lib/public-header-nav';
import { DEFAULT_SITE_HEADER_LINKS } from '@/lib/nav-items';
import type { ResolvedCampaignPhase } from '@/lib/campaign-phase';
import type { PublicBrandPayload } from '@/lib/public-brand';
import { resolvePublicHeaderLogo } from '@/lib/public-header-logo';
import {
  DEFAULT_VISUAL_TEMPLATE,
  isVisualTemplateId,
  type VisualTemplateId,
} from '@/lib/visual-templates';

import { NavAnchor, NavDropdown, MobileNavEntries, mobileMenuScrollClass, publicNavigationStyles, parentBarFocusClass, parentBarLinkClass } from './public-layout-navigation';
import { usePublicMobileMenu } from './use-public-mobile-menu';
import { PublicStandaloneHeader } from './public-standalone-header';

interface PublicLayoutClientProps {
  /**
   * Optional in the type so unit tests can pass children as the third
   * `createElement` argument (React's runtime API) without fighting
   * `react/no-children-prop` / TS required-prop checks.
   */
  children?: ReactNode;
  /**
   * Seed branding on the server so first paint does not wait for /api/public/brand. During soft
   * navigation, keep a same-size placeholder until the seed matches useParams rather than showing the
   * previous route's mark.
   */
  initialBrand: PublicBrandPayload;
  /** Request-scoped root-homepage phase resolved by the server layout. */
  initialHomepageCampaignPhase?: ResolvedCampaignPhase | null;
  /** Server-loaded site-wide announcement strip; null or omitted renders nothing. */
  announcement?: SiteAnnouncementView | null;
  /** Organizer-saved SITE footer columns; null or omitted renders the product footer only. */
  siteFooterColumns?: readonly NavEntry[] | null;
  /** Organizer-saved SITE legal links; null or omitted renders none. */
  siteFooterLegal?: readonly NavLink[] | null;
  /** Organization.blurb for the footer; blank renders nothing. */
  footerBlurb?: string | null;
  /** Organization.location for the footer region line; blank renders nothing. */
  footerRegionLine?: string | null;
  /** Install chrome. Omitted uses the neutral product palette. */
  siteChrome?: SiteChromeConfig | null;
}

export default function PublicLayoutClient({
  children,
  initialBrand,
  initialHomepageCampaignPhase = null,
  announcement = null,
  siteFooterColumns = null,
  siteFooterLegal = null,
  footerBlurb = null,
  footerRegionLine = null,
  siteChrome = null,
}: PublicLayoutClientProps) {
  const installChrome = siteChrome ?? neutralSiteChrome();
  const fontFaces = fontFaceCss(installChrome);
  const [homepageCampaignPhase, setHomepageCampaignPhase] = useState(
    initialHomepageCampaignPhase,
  );
  const params = useParams();
  const pathname = usePathname() || '';
  const eventSlug = (params?.eventSlug as string) || '';
  const mobileMenu = usePublicMobileMenu(pathname, eventSlug);
  const { sidebarOpen, setSidebarOpen, menuButtonRef, setMobileMenu, menuResetKey, toggleMenu, closeMenu, onMenuKeyDown } = mobileMenu;

  // Use the server-seeded brand only when its event slug matches live route params. Until the next
  // payload arrives, avoid showing the previous mark or fetching /api/public/brand on the client.
  const brandReady = initialBrand.eventSlug === eventSlug;
  const currentBrand = brandReady ? initialBrand : null;
  // Show the event mark on event pages and organization mark on site pages, with the corresponding
  // name as fallback text. Resolve only a ready brand so public pages never flash the backend product
  // mark.
  const brandLogoUrl = currentBrand
    ? resolvePublicHeaderLogo({
        eventLogo: eventSlug ? currentBrand.logoUrl : null,
        orgLogo: eventSlug ? null : currentBrand.logoUrl,
      })
    : null;
  const brandName = currentBrand?.name?.trim() || '';
  // Default to a native Register action while event branding loads. The resolved payload can hide it
  // for unavailable or already-held tickets, use an external link, or label native sales Buy Tickets.
  const showRegisterCta = currentBrand
    ? currentBrand.showRegisterCta !== false && currentBrand.registerCta != null
    : Boolean(eventSlug);
  const registerHref =
    currentBrand?.registerCta?.href ??
    (eventSlug ? `/events/${eventSlug}/register` : '/');
  const registerExternal = Boolean(currentBrand?.registerCta?.external);
  // Use the resolved CTA label, defaulting to Register while branding loads. The brand-less
  // visibility default does not establish whether native sales are open.
  const registerCtaLabel = currentBrand?.registerCta?.label ?? 'Register';
  const registerCtaAriaLabel =
    registerCtaLabel === 'Buy Tickets'
      ? 'Buy tickets for this event'
      : 'Register for this event';
  const homepageCampaignCta =
    brandReady && !eventSlug && pathname === '/'
      ? homepageCampaignPhase?.primaryCta ?? null
      : null;
  const showHeaderCta = eventSlug
    ? showRegisterCta
    : homepageCampaignCta !== null;
  const headerCtaHref = homepageCampaignCta?.href ?? registerHref;
  const headerCtaExternal = homepageCampaignCta?.external ?? registerExternal;
  const headerCtaLabel = homepageCampaignCta?.text ?? registerCtaLabel;
  const headerCtaAriaLabel = homepageCampaignCta?.text ?? registerCtaAriaLabel;
  // Omit Submit a Talk until the brand payload explicitly confirms that CFP is open.
  const cfpOpen = currentBrand?.cfpOpen === true;
  // A configured navigation override replaces its entire site or event scope. Fall back to computed
  // defaults when no override is available, including while branding loads.
  const items = eventSlug
    ? currentBrand?.eventNavOverride ??
      publicEventNav(eventSlug, {
        externalTicketUrl:
          showRegisterCta && registerExternal ? registerHref : null,
        showRegister: showRegisterCta,
        cfpOpen,
      })
    : currentBrand?.siteNav ?? DEFAULT_SITE_HEADER_LINKS;
  const logoLabel = currentBrand?.name?.trim()
    ? `${currentBrand.name.trim()} — home`
    : eventSlug
      ? 'Event home'
      : 'Home';

  // Use the default Orbit shell until a valid template arrives with the brand payload, avoiding a
  // flash of Broadside styling.
  const visualTemplate: VisualTemplateId =
    currentBrand?.visualTemplate && isVisualTemplateId(currentBrand.visualTemplate)
      ? currentBrand.visualTemplate
      : DEFAULT_VISUAL_TEMPLATE;
  const isBroadside = visualTemplate === 'broadside';
  const { navLinkClass, mobileNavLinkClass, registerCtaClass, mobileRegisterCtaClass } = publicNavigationStyles(isBroadside);
  const registerCtaCurrent =
    !registerExternal &&
    eventSlug &&
    isNavItemActive(pathname, {
      href: `/events/${eventSlug}/register`,
    })
      ? ('page' as const)
      : undefined;

  // Use the stable SSR family seed to decide whether parent and events bars exist, so soft navigation
  // cannot make them appear or disappear. Resolve the events bar from route-independent family data
  // until route branding matches; an absent or invalid parent URL uses the single header.
  const chrome = parentSiteChrome(initialBrand.family);
  const family = chrome && initialBrand.family ? { ...initialBrand.family, ...chrome } : null;
  const eventsBar = family
    ? resolveEventsBar(family, {
        slug: eventSlug,
        seedSlug: initialBrand.eventSlug,
        nav: items,
        cta: showRegisterCta
          ? { href: registerHref, external: registerExternal, label: registerCtaLabel, ariaLabel: registerCtaAriaLabel }
          : null,
      })
    : null;
  const barEvent = eventsBar?.event ?? null;
  const parentEntries = family
    ? familyParentEntries(family.parentNav, family.parentSiteUrl)
    : [];
  // Contact / Subscribe sit as icons beside search on wide screens; the phone
  // menu keeps every parent entry as a labelled link.
  const { links: parentTextEntries, icons: parentIconEntries } =
    splitParentBarIcons(parentEntries);
  const allEventsCurrent = pathname === ALL_EVENTS_HREF ? ('page' as const) : undefined;
  // Use the same defaults or organizer override as the single header and
  // Navigation editor. Never append archive links outside that configuration;
  // an intentionally empty override must stay empty on desktop and mobile.
  const barEntries = eventsBar?.eventNav ?? [];
  const registerBarCta = {
    href: registerHref,
    external: registerExternal,
    label: registerCtaLabel,
    ariaLabel: registerCtaAriaLabel,
  };
  const barCta =
    !eventSlug && homepageCampaignCta
      ? {
          href: homepageCampaignCta.href,
          external: Boolean(homepageCampaignCta.external),
          label: homepageCampaignCta.text,
          ariaLabel: homepageCampaignCta.text,
        }
      : family
        ? eventsBar?.cta ?? null
        : eventSlug && showRegisterCta
          ? registerBarCta
          : null;
  const barCtaCurrent =
    eventSlug && barCta && !barCta.external && isNavItemActive(pathname, { href: barCta.href })
      ? ('page' as const)
      : undefined;
  // No bold weights in the bars (500 max).
  const barCtaClass = registerCtaClass.replace('font-semibold', 'font-medium');
  const mobileBarCtaClass = mobileRegisterCtaClass.replace('font-semibold', 'font-medium');
  const barSectionHeadingClass = `px-3 pb-1 text-sm font-medium ${
    isBroadside ? 'text-stone-900' : 'text-white'
  }`;

  const renderBarEntry = (entry: NavEntry, prefix: 'parent' | 'event') => {
    if (isNavGroup(entry)) {
      return (
        <NavDropdown
          key={entry.label}
          group={entry}
          pathname={pathname}
          template={visualTemplate}
          idPrefix={`${prefix}-nav-group`}
          tone={prefix === 'parent' ? 'parent' : 'default'}
        />
      );
    }
    const active = !entry.external && isNavItemActive(pathname, entry);
    return (
      <NavAnchor
        key={`${entry.href}:${entry.label}`}
        href={entry.href}
        external={entry.external}
        aria-current={active ? 'page' : undefined}
        className={prefix === 'parent' ? parentBarLinkClass(active) : navLinkClass(active)}
      >
        {entry.label}
      </NavAnchor>
    );
  };


  const familyHeader = family ? (
    <>
      {/*
       * Reserve the non-sticky parent bar's h-11 height in server markup to avoid a hydration layout
       * shift.
       */}
      <ParentSiteBar
        parentSiteUrl={family.parentSiteUrl}
        parentSiteName={family.parentSiteName}
        parentLogoUrl={family.parentLogoUrl}
        eventsLinkCurrent={installChrome.header.directoryLink ? pathname === installChrome.header.directoryLink.href : false}
        eventsLinkActive={pathname === '/' || pathname === '/past-events' || Boolean(eventSlug)}
        directoryLink={installChrome.header.directoryLink}
        linkClassName={parentBarLinkClass}
        focusClassName={parentBarFocusClass}
        desktopEntries={parentTextEntries.map((entry) => renderBarEntry(entry, 'parent'))}
        utilities={
          <div className="public-parent-utilities ml-auto flex shrink-0 items-center gap-1 sm:gap-2 xl:ml-2" data-testid="parent-site-utilities">
            {parentIconEntries.map((entry) => {
              const Icon = entry.icon === 'contact' ? Mail : BellPlus;
              return (
                <NavAnchor
                  key={`${entry.href}:${entry.label}`}
                  href={entry.href}
                  external={entry.external}
                  aria-label={entry.label}
                  title={entry.label}
                  className={`hidden min-h-11 min-w-11 items-center justify-center rounded-md text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 sm:inline-flex ${parentBarFocusClass}`}
                >
                  <Icon className="size-5" aria-hidden="true" />
                </NavAnchor>
              );
            })}
            <SearchForm
              action="/search"
              placeholder="Search"
              variant="public"
              compact
              enableShortcut
              className="hidden w-48 xl:flex"
            />
            <SearchToggle
              action="/search"
              placeholder="Search"
              variant="public"
              headerTone="light"
              className="public-parent-search hidden sm:inline-flex xl:hidden"
            />
            <ContextualHelpPanel headerTone="light" iconOnly />
            <ConditionalUserButton
              signInClassName={`inline-flex min-h-11 items-center rounded-md px-2 text-sm font-medium whitespace-nowrap text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 ${parentBarFocusClass}`}
            />
          </div>
        }
      />

      {/* Keep the event identity in the sticky events header. */}
      <header
        className={`vt-public-header sticky top-0 z-40 border-b backdrop-blur ${
          isBroadside ? 'border-stone-200/80 bg-[#faf9f7]/96' : 'border-white/10 bg-space-900/95'
        }`}
        data-nav-variant={isBroadside ? 'editorial-light' : 'compact-dark'}
        data-testid="public-header"
        data-header-layout={eventSlug ? "events-bar" : "organization"}
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-14 min-w-0 items-center gap-3 sm:gap-4">
            {barEvent ? (
              <Link
                href={`/events/${barEvent.slug}`}
                aria-current={pathname === `/events/${barEvent.slug}` ? 'page' : undefined}
                className="vt-events-identity flex min-h-11 min-w-0 flex-1 flex-wrap content-center items-baseline gap-x-3 text-sm sm:text-base xl:max-w-sm xl:flex-none"
                data-testid="events-bar-identity"
              >
                {eventSlug && (barEvent.logoUrl || (brandReady && currentBrand?.logoUrl)) && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={barEvent.logoUrl || currentBrand?.logoUrl || undefined} alt="" className="h-8 w-auto max-w-24 object-contain" />
                )}
                <span className={`max-w-full truncate font-medium ${isBroadside ? 'text-stone-900' : 'text-white'}`}>
                  {barEvent.name}
                </span>
                {eventBarDetails(barEvent) ? (
                  <span
                    className={`max-w-full truncate text-xs ${
                      isBroadside ? 'text-stone-600' : 'text-[#66AAFF]'
                    }`}
                  >
                    {eventBarDetails(barEvent)}
                  </span>
                ) : null}
              </Link>
            ) : (
              <Link href={eventSlug ? `/events/${eventSlug}` : '/'} className="min-w-0 flex-1 truncate font-medium">{brandName || (eventSlug ? 'Event overview' : 'Events')}</Link>
            )}
            <nav
              aria-label={barEvent?.name ?? 'Events'}
              className="ml-auto hidden min-w-0 flex-1 overflow-x-auto overscroll-x-contain [-ms-overflow-style:none] [scrollbar-width:none] xl:block [&::-webkit-scrollbar]:hidden"
            >
              <div className="flex w-max min-w-full items-center justify-end gap-0.5">
                {(eventSlug ? barEntries : items).map((entry) => renderBarEntry(entry, 'event'))}
              </div>
            </nav>
            {barCta ? (
              <NavAnchor
                href={barCta.href}
                external={barCta.external}
                className={`${barCtaClass} hidden sm:inline-flex`}
                aria-label={barCta.ariaLabel}
                aria-current={barCtaCurrent}
              >
                {barCta.label}
              </NavAnchor>
            ) : null}
            <button
              ref={menuButtonRef}
              type="button"
              onClick={toggleMenu}
              onKeyDown={onMenuKeyDown}
              className={`vt-nav-menu-btn inline-flex min-h-11 min-w-11 items-center justify-center rounded-md xl:hidden ${
                isBroadside
                  ? 'text-stone-700 hover:bg-stone-900/5 hover:text-stone-900'
                  : 'text-gray-300 hover:bg-white/10 hover:text-white'
              }`}
              aria-label={sidebarOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={sidebarOpen}
              aria-controls={eventSlug ? 'event-mobile-navigation' : 'home-mobile-navigation'}
            >
              {sidebarOpen ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
            </button>
          </div>

          {/* Phone/tablet: one menu, two labelled sections in the same order as the bars.
              It scrolls itself, below the header, so the last links and the CTA
              stay reachable by touch; the fallback top (6.375rem = parent bar
              45px + events row 56px + border) is the unscrolled worst case. */}
          <div
            ref={setMobileMenu}
            id={eventSlug ? 'event-mobile-navigation' : 'home-mobile-navigation'}
            hidden={!sidebarOpen}
            onKeyDown={onMenuKeyDown}
            className={`max-h-[calc(100vh_-_var(--events-menu-top,6.375rem))] ${mobileMenuScrollClass} border-t px-2 py-4 supports-[height:100dvh]:max-h-[calc(100dvh_-_var(--events-menu-top,6.375rem))] xl:hidden ${
              isBroadside ? 'border-stone-200' : 'border-white/10'
            } ${sidebarOpen ? '' : 'hidden'}`}
          >
            <div className="mb-3 sm:hidden">
              <SearchForm action="/search" placeholder="Search" variant={isBroadside ? 'public' : 'public-dark'} />
            </div>
            <Link
              href={ALL_EVENTS_HREF}
              aria-current={allEventsCurrent}
              className={`${mobileNavLinkClass(allEventsCurrent === 'page')} mb-3`}
              onClick={closeMenu}
              data-testid="events-menu-all-events"
            >
              All Events
            </Link>
            {[
              { key: 'parent', label: family.parentSiteName, entries: parentEntries },
              { key: 'event', label: barEvent?.name ?? 'Events', entries: eventSlug ? barEntries : items },
            ].map((section, index) => (
              <nav
                key={section.key}
                aria-labelledby={`${section.key}-mobile-heading`}
                className={`space-y-1 pb-3 ${
                  index > 0 ? `mt-2 border-t pt-4 ${isBroadside ? 'border-stone-200' : 'border-white/10'}` : ''
                }`}
              >
                <h2 id={`${section.key}-mobile-heading`} className={barSectionHeadingClass}>
                  {section.label}
                </h2>
                <MobileNavEntries
                  entries={section.entries}
                  idPrefix={`${section.key}-mobile-group`}
                  key={menuResetKey}
                  pathname={pathname}
                  linkClassName={mobileNavLinkClass}
                  onNavigate={closeMenu}
                />
              </nav>
            ))}
            {barCta ? (
              <NavAnchor
                href={barCta.href}
                external={barCta.external}
                className={mobileBarCtaClass}
                aria-label={barCta.ariaLabel}
                aria-current={barCtaCurrent}
                onClick={() => setSidebarOpen(false)}
              >
                {barCta.label}
              </NavAnchor>
            ) : null}
          </div>
        </div>
      </header>
    </>
  ) : null;

  const showUpdatesCta = Boolean(
    installChrome.header.updatesCta && announcement?.linkHref !== installChrome.header.updatesCta.href,
  );
  const brandEventEntries = eventSlug ? (family ? barEntries : items) : [];
  const brandMobileLinkClass = () =>
    'flex min-h-11 w-full items-center py-2.5 text-base font-medium';
  const brandEventNav = brandEventEntries.map((entry) => renderBarEntry(entry, 'event'));
  const brandHeader = installChrome.presentation === 'brand' ? (
    <ParentSiteBrandShell
      chrome={installChrome}
      homeHref={family?.parentSiteUrl ?? '/'}
      pathname={pathname}
      menuOpen={sidebarOpen}
      menuControls="site-chrome-mobile-navigation"
      menuButtonRef={menuButtonRef}
      onToggleMenu={toggleMenu}
      onMenuKeyDown={onMenuKeyDown}
      onNavigate={closeMenu}
      showUpdatesCta={showUpdatesCta}
      menuPanelRef={setMobileMenu}
      menuScrollClass={mobileMenuScrollClass}
      searchSlot={
        <SearchToggle
          action="/search"
          placeholder={installChrome.header.search.placeholder}
          variant="public"
          label={installChrome.header.search.label}
          labelClassName="hidden lg:inline"
          className="site-chrome-search ml-auto shrink-0 lg:ml-3"
          buttonClassName="inline-flex h-11 w-11 shrink-0 items-center justify-center gap-2 rounded-full transition-colors duration-150 lg:w-auto lg:justify-start lg:border lg:px-4 lg:text-[15px] 2xl:min-w-[13rem]"
        />
      }
      userSlot={
        <ConditionalUserButton signInClassName="inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-sm font-medium whitespace-nowrap" />
      }
      helpSlot={<ContextualHelpPanel headerTone="light" iconOnly />}
      desktopCta={
        !eventSlug && homepageCampaignCta ? (
          <NavAnchor
            href={homepageCampaignCta.href}
            external={homepageCampaignCta.external}
            className={`${barCtaClass} shrink-0`}
            aria-label={homepageCampaignCta.text}
          >
            {homepageCampaignCta.text}
          </NavAnchor>
        ) : null
      }
      eventBar={eventSlug ? (
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex min-h-12 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-1 sm:gap-x-4">
            {barEvent ? (
              <Link
                href={`/events/${barEvent.slug}`}
                aria-current={pathname === `/events/${barEvent.slug}` ? 'page' : undefined}
                className="vt-events-identity flex min-h-11 min-w-0 flex-1 flex-wrap content-center items-baseline gap-x-3 text-sm lg:max-w-[14rem] lg:flex-none xl:max-w-sm"
                data-testid="events-bar-identity"
              >
                <span className="max-w-full truncate font-medium">{barEvent.name}</span>
                {eventBarDetails(barEvent) ? (
                  <span className="hidden max-w-full truncate text-xs xl:inline">{eventBarDetails(barEvent)}</span>
                ) : null}
              </Link>
            ) : (
              <Link href={`/events/${eventSlug}`} className="vt-events-identity min-w-0 flex-1 truncate font-medium">
                {brandName || 'Event overview'}
              </Link>
            )}
            <nav aria-label={barEvent?.name ?? 'Events'} className="hidden min-w-0 lg:block lg:flex-1">
              <div className="flex flex-wrap items-center justify-end gap-0.5">
                {brandEventNav}
              </div>
            </nav>
            {barCta ? (
              <NavAnchor
                href={barCta.href}
                external={barCta.external}
                className={`${barCtaClass} shrink-0`}
                aria-label={barCta.ariaLabel}
                aria-current={barCtaCurrent}
              >
                {barCta.label}
              </NavAnchor>
            ) : null}
          </div>
        </div>
      ) : null}
      eventMobile={eventSlug ? (
        <nav aria-label={barEvent?.name ?? 'Events'} className="border-b py-3">
          <h2 className="mb-1 block text-[11px] tracking-widest uppercase">{barEvent?.name ?? 'Events'}</h2>
          <Link href={`/events/${eventSlug}`} onClick={closeMenu} className="flex min-h-11 items-center py-2.5 text-base font-medium">
            Event overview
          </Link>
          <MobileNavEntries
            entries={brandEventEntries}
            idPrefix="event-mobile-group"
            key={menuResetKey}
            pathname={pathname}
            linkClassName={brandMobileLinkClass}
            onNavigate={closeMenu}
          />
        </nav>
      ) : null}
      eventCta={barCta ? (
        <NavAnchor
          href={barCta.href}
          external={barCta.external}
          aria-label={barCta.ariaLabel}
          onClick={closeMenu}
          className="flex min-h-11 w-full items-center justify-center rounded-full px-5 py-3.5 text-sm font-semibold"
        >
          {barCta.label}
        </NavAnchor>
      ) : null}
    />
  ) : null;


  return (
    <MarketingTrackersProvider>
    <HomepageCampaignPhaseProvider setPhase={setHomepageCampaignPhase}>
      <div
        className={`public-theme vt-public-shell flex min-h-screen flex-col ${
          isBroadside ? 'bg-[#faf9f7]' : 'bg-white'
        }`}
        style={siteChromeFontStyle(installChrome)}
        data-visual-template={visualTemplate}
        data-testid="public-shell"
      >
      {fontFaces ? <style dangerouslySetInnerHTML={{ __html: fontFaces }} /> : null}
      {/* Skip link — first focusable control for keyboard users (WCAG 2.4.1) */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-space-900 focus:shadow-lg focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-nebula-500"
      >
        Skip to main content
      </a>

      {announcement ? <SiteAnnouncementBanner announcement={announcement} /> : null}

      {/*
       * Use min-w-0 and overflow-x-auto so navigation cannot widen the document. Orbit uses dark styling
       * and Broadside light styling, with event utilities above navigation, site utilities inline, and
       * familyHeader taking over for parent-site tenants.
       */}
      {brandHeader ?? familyHeader ?? (
        <PublicStandaloneHeader
          eventSlug={eventSlug}
          pathname={pathname}
          isBroadside={isBroadside}
          visualTemplate={visualTemplate}
          brandLogoUrl={brandLogoUrl}
          brandName={brandName}
          logoLabel={logoLabel}
          currentBrand={currentBrand}
          items={items}
          navLinkClass={navLinkClass}
          mobileNavLinkClass={mobileNavLinkClass}
          showHeaderCta={showHeaderCta}
          headerCtaHref={headerCtaHref}
          headerCtaExternal={headerCtaExternal}
          headerCtaAriaLabel={headerCtaAriaLabel}
          headerCtaLabel={headerCtaLabel}
          registerCtaClass={registerCtaClass}
          mobileRegisterCtaClass={mobileRegisterCtaClass}
          registerCtaCurrent={registerCtaCurrent}
          homepageCampaignCta={homepageCampaignCta}
          showRegisterCta={showRegisterCta}
          registerHref={registerHref}
          registerExternal={registerExternal}
          registerCtaAriaLabel={registerCtaAriaLabel}
          registerCtaLabel={registerCtaLabel}
          mobileMenu={mobileMenu}
        />
      )}

      {/*
       * Wrap only site pages in this main landmark. The event layout owns its main so EventPublicFooter
       * can remain a sibling with its implicit contentinfo role.
       */}
      <AnalyticsTracker />
      {eventSlug ? (
        children
      ) : (
        <main id="main-content" tabIndex={-1} className="flex-1 outline-none">
          {children}
        </main>
      )}

      {/*
       * Render this footer only on site pages. Event layouts provide their own scoped social, branding,
       * and navigation footer.
       */}
      {!eventSlug ? <ParentSiteFooter isBroadside={isBroadside} columns={siteFooterColumns} legalLinks={siteFooterLegal} blurb={footerBlurb} regionLine={footerRegionLine} chrome={installChrome} /> : null}
      </div>
    </HomepageCampaignPhaseProvider>
    </MarketingTrackersProvider>
  );
}
