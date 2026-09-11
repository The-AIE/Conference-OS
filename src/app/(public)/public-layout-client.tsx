'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useEffect, useRef, type ReactNode } from 'react';
import Link from 'next/link';
import { ConditionalUserButton } from '@/components/clerk-provider-wrapper';
import { ContextualHelpPanel } from '@/components/contextual-help-panel';
import { SearchForm } from '@/components/search-form';
import { Menu, X, ChevronDown } from 'lucide-react';
import { useParams, usePathname } from 'next/navigation';
import { AnalyticsTracker } from '@/components/analytics-tracker';
import { SpaceBackground } from '@/components/space-background';
import { HomepageCampaignPhaseProvider } from './homepage-campaign-phase-client';
import {
  publicEventNav,
  isNavGroup,
  isNavItemActive,
  isNavGroupActive,
  type NavGroup,
} from '@/lib/public-event-nav';
import { DEFAULT_SITE_HEADER_LINKS } from '@/lib/nav-items';
import { CONFERENCEOS_PRODUCT_NAME } from '@/lib/product-brand';
import type { ResolvedCampaignPhase } from '@/lib/campaign-phase';
import type { PublicBrandPayload } from '@/lib/public-brand';
import { resolvePublicHeaderLogo } from '@/lib/public-header-logo';
import {
  DEFAULT_VISUAL_TEMPLATE,
  isVisualTemplateId,
  type VisualTemplateId,
} from '@/lib/visual-templates';

interface PublicLayoutClientProps {
  /**
   * Optional in the type so unit tests can pass children as the third
   * `createElement` argument (React's runtime API) without fighting
   * `react/no-children-prop` / TS required-prop checks.
   */
  children?: ReactNode;
  /**
   * Server-resolved brand for the request pathname. Seeded on first paint so
   * the header never flashes the product mark while waiting for a client
   * `/api/public/brand` fetch (#1127). Soft navigations re-run the server
   * layout and pass an updated payload; until that matches `useParams`, the
   * logo slot stays a same-size placeholder instead of the wrong mark.
   */
  initialBrand: PublicBrandPayload;
  /** Request-scoped root-homepage phase resolved by the server layout. */
  initialHomepageCampaignPhase?: ResolvedCampaignPhase | null;
}

/**
 * Header links for site-level pages (no event in context). The homepage
 * moved into this route group (#657) and gave up its own HomeNav header,
 * so the layout carries the site nav now. Deliberately short: Events IS
 * the root page, and Contact lives in the homepage's site directory.
 *
 * #832: this used to be a hardcoded literal here. It is now
 * `DEFAULT_SITE_HEADER_LINKS` (imported from `@/lib/nav-items`), the
 * fallback the `items` computation above uses whenever the organizer
 * hasn't configured any rows at `/organizer/admin/navigation` — same
 * shipped content, now data instead of a code literal.
 */

/**
 * Desktop "About" menu. A disclosure button rather than a hover menu: hover-only
 * menus are unreachable by keyboard and hostile on touch, and this same header
 * renders on tablets.
 */
function NavDropdown({
  group,
  pathname,
  template,
}: {
  group: NavGroup;
  pathname: string;
  template: VisualTemplateId;
}) {
  const isBroadside = template === 'broadside';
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
        className={`vt-nav-link inline-flex min-h-11 shrink-0 items-center gap-1 px-2 py-2 text-sm font-medium whitespace-nowrap transition-colors ${
          isBroadside
            ? active || open
              ? 'text-stone-900 underline decoration-stone-900 underline-offset-[0.35em]'
              : 'text-stone-600 hover:text-stone-900'
            : active || open
              ? 'rounded-md bg-white/10 text-white'
              : 'rounded-md text-gray-300 hover:bg-white/10 hover:text-white'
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
        className={`vt-nav-panel fixed z-50 min-w-[13rem] border p-1 shadow-lg ${
          isBroadside
            ? 'rounded-sm border-stone-200 bg-[#faf9f7]'
            : 'rounded-md border-white/10 bg-space-900'
        }`}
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
              className={`vt-nav-link flex min-h-11 items-center px-3 py-2 text-sm font-medium transition-colors ${
                isBroadside
                  ? childActive
                    ? 'text-stone-900 underline underline-offset-[0.35em]'
                    : 'text-stone-600 hover:text-stone-900'
                  : childActive
                    ? 'rounded-md bg-white/10 text-white'
                    : 'rounded-md text-gray-300 hover:bg-white/10 hover:text-white'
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

export default function PublicLayoutClient({
  children,
  initialBrand,
  initialHomepageCampaignPhase = null,
}: PublicLayoutClientProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [homepageCampaignPhase, setHomepageCampaignPhase] = useState(
    initialHomepageCampaignPhase,
  );
  const params = useParams();
  const pathname = usePathname() || '';
  const eventSlug = (params?.eventSlug as string) || '';

  // Brand is server-seeded (#1127). Match against live params so a soft-nav
  // that has not yet received the next RSC payload does not paint the prior
  // route's mark (or the product fallback). No client /api/public/brand fetch.
  const brandReady = initialBrand.eventSlug === eventSlug;
  const currentBrand = brandReady ? initialBrand : null;
  // #834: event mark on event surfaces, org mark on site pages, ConferenceOS
  // product mark when neither is configured — never a rocket + "Conference"
  // lockup. Only resolve once brandReady so first paint never flashes the
  // product mark while waiting for a client fetch that no longer runs.
  const brandLogoUrl = currentBrand
    ? resolvePublicHeaderLogo({
        eventLogo: eventSlug ? currentBrand.logoUrl : null,
        orgLogo: eventSlug ? null : currentBrand.logoUrl,
      })
    : null;
  const brandName =
    currentBrand?.name?.trim() || CONFERENCEOS_PRODUCT_NAME;
  // Default: show native Register until brand payload arrives (matches prior
  // always-on CTA). Brand then hides for closed/past/sold-out/already-
  // registered, rewrites to external, or labels native "Buy Tickets" (#1231).
  const showRegisterCta = currentBrand
    ? currentBrand.showRegisterCta !== false && currentBrand.registerCta != null
    : Boolean(eventSlug);
  const registerHref =
    currentBrand?.registerCta?.href ??
    (eventSlug ? `/events/${eventSlug}/register` : '/');
  const registerExternal = Boolean(currentBrand?.registerCta?.external);
  // Native open sales → "Buy Tickets"; external keeps "Register"; fallback
  // while brand is in flight still says "Register" (prior always-on label) —
  // showRegisterCta's brand-less default of Boolean(eventSlug) says nothing
  // about sale state, so it must not drive the label here (CodeRabbit, #1233).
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
  // #851: fail-closed — omit Submit a Talk until brand payload confirms CFP open.
  const cfpOpen = currentBrand?.cfpOpen === true;
  // #832: an organizer-configured override takes over the header nav for
  // its scope entirely (site or this one event) — falls back to the
  // computed/default set whenever the brand payload has none, including
  // while it's still in flight, so there is never a blank header.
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
      : `${CONFERENCEOS_PRODUCT_NAME} home`;

  // #661: template-aware shell. Default Orbit until brand payload arrives so
  // existing events keep the dark sticky nav without a flash of Broadside.
  const visualTemplate: VisualTemplateId =
    currentBrand?.visualTemplate && isVisualTemplateId(currentBrand.visualTemplate)
      ? currentBrand.visualTemplate
      : DEFAULT_VISUAL_TEMPLATE;
  const isBroadside = visualTemplate === 'broadside';
  const navLinkClass = (active: boolean) =>
    isBroadside
      ? `vt-nav-link shrink-0 px-2 py-2 text-sm font-medium whitespace-nowrap transition-colors ${
          active
            ? 'text-stone-900 underline decoration-stone-900 underline-offset-[0.35em]'
            : 'text-stone-600 hover:text-stone-900'
        }`
      : `vt-nav-link shrink-0 rounded-md px-2 py-2 text-sm font-medium whitespace-nowrap transition-colors ${
          active
            ? 'bg-white/10 text-white'
            : 'text-gray-300 hover:bg-white/10 hover:text-white'
        }`;
  const mobileNavLinkClass = (active: boolean) =>
    isBroadside
      ? `vt-nav-link flex min-h-11 items-center px-3 py-2 text-sm font-medium transition-colors ${
          active
            ? 'text-stone-900 underline underline-offset-[0.35em]'
            : 'text-stone-600 hover:text-stone-900'
        }`
      : `vt-nav-link flex min-h-11 items-center rounded-md px-3 py-2 text-sm font-medium transition-colors ${
          active
            ? 'bg-white/10 text-white'
            : 'text-gray-300 hover:bg-white/10 hover:text-white'
        }`;
  // Utility-row CTA (desktop header cluster). Mobile uses a full-width twin
  // inside the drawer so both breakpoints share the same label/href logic.
  const registerCtaClass = isBroadside
    ? 'vt-register-cta shrink-0 rounded-sm bg-nebula-700 px-3 py-2 text-sm font-semibold whitespace-nowrap text-white transition-colors hover:bg-nebula-800'
    : 'vt-register-cta shrink-0 rounded-full bg-[#0055FF] px-3 py-2 text-sm font-semibold whitespace-nowrap text-white transition-colors hover:bg-[#0044CC]';
  const mobileRegisterCtaClass = isBroadside
    ? 'vt-register-cta mt-2 flex min-h-11 items-center justify-center rounded-sm bg-nebula-700 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-nebula-800'
    : 'vt-register-cta mt-2 flex min-h-11 items-center justify-center rounded-full bg-[#0055FF] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#0044CC]';

  const registerCtaCurrent =
    !registerExternal &&
    eventSlug &&
    isNavItemActive(pathname, {
      href: `/events/${eventSlug}/register`,
    })
      ? ('page' as const)
      : undefined;

  return (
    <HomepageCampaignPhaseProvider setPhase={setHomepageCampaignPhase}>
      <div
        className={`ata-theme vt-public-shell flex min-h-screen flex-col ${
          isBroadside ? 'bg-[#faf9f7]' : 'bg-white'
        }`}
        data-visual-template={visualTemplate}
        data-testid="public-shell"
      >
      {/* Skip link — first focusable control for keyboard users (WCAG 2.4.1) */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-space-900 focus:shadow-lg focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-nebula-500"
      >
        Skip to main content
      </a>

      {/* Header — flex children use min-w-0 + overflow-x-auto so the 9-item
          event nav never expands document width (a11y overflow contract).
          Template-aware (#661): Orbit = compact dark sticky; Broadside =
          editorial light ink-on-paper.
          #1231: event pages use two rows — utility cluster (CTA/Search/Help/
          Avatar) above the primary nav links. Site pages stay single-row. */}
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
            {/* Logo/Title — stays left; utilities right-justified (#719 / #1231) */}
            {/* Site-level pages link the brand to `/` — the directory lives
                there now, and `/events` is a 308 back to it (#657). */}
            <Link
              href={eventSlug ? `/events/${eventSlug}` : '/'}
              className="vt-nav-brand flex min-h-11 min-w-0 shrink-0 items-center gap-2"
              aria-label={logoLabel}
            >
              {/* #837: 56px tall. max-w rises with it — at the old 8rem a
                  horizontal lockup hit the width cap first and never actually
                  got the extra height. #834: always an <img> once brand is
                  ready; product mark when event/org logo is missing.
                  #1127: while soft-nav brand is not yet ready, keep a same-
                  size invisible placeholder — never flash the product mark.
                  WCAG 1.4.10: below sm the cap is 35vw. Measured 2026-09-10 on
                  /events/all-things-ai-2027: the 240px logo pushed the page to
                  457px at 360–414px wide and hid the menu button; 35vw fits
                  brand + Sign in + help + menu at 360, 375, 390 and 414px. */}
              {brandLogoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={brandLogoUrl}
                  alt={brandName}
                  className="h-14 w-auto max-w-[35vw] object-contain sm:max-w-[15rem]"
                />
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
                  // #832: same NavAnchor-not-Link fix as the event nav
                  // block below — a top-level site nav item can now be
                  // organizer-configured as external.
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

            {/* Utility cluster — Register/Buy Tickets + Search + Help + Avatar
                (#1231). On event pages this is its own logical row above the
                primary nav; on site pages it still trails the Primary nav. */}
            <div className="flex shrink-0 items-center gap-2 sm:gap-3">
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
                type="button"
                onClick={() => setSidebarOpen(!sidebarOpen)}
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

          {/* Row 2 — event primary nav only (desktop). Separated from the
              utility cluster so Get Involved / Schedule / … never share a
              row with Register/Buy Tickets + Search + Help + Avatar (#1231). */}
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
                // #832: a top-level item can now be organizer-configured
                // as external (previously only a NESTED child ever was,
                // e.g. Get Involved's externalTicketUrl rewrite) — must
                // render via NavAnchor, not a plain next/link Link, or an
                // external top-level link silently opens same-tab with no
                // rel=noopener (#832 PR #990 round 1 finding).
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

          {/* Mobile site navigation — non-event pages. Same open/close state
              as the event menu; #home-mobile-navigation and "Primary mobile"
              are contract names for the responsive e2e gate. Always in DOM
              so the button's aria-controls target exists. */}
          {!eventSlug && (
            <div
              id="home-mobile-navigation"
              hidden={!sidebarOpen}
              className={`border-t px-2 py-4 md:hidden ${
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
                {items.map((item) => {
                  // Mirrors the event mobile nav's group treatment below: a
                  // labelled section rather than a nested disclosure.
                  if (isNavGroup(item)) {
                    const headingId = `site-nav-section-${item.label.toLowerCase().replace(/\W+/g, '-')}`;
                    return (
                      <section key={item.label} aria-labelledby={headingId} className="pt-2">
                        <h2
                          id={headingId}
                          className={`px-3 pb-1 text-xs font-semibold tracking-wide uppercase ${
                            isBroadside ? 'text-stone-500' : 'text-gray-400'
                          }`}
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
                              className={mobileNavLinkClass(childActive)}
                              onClick={() => setSidebarOpen(false)}
                            >
                              {child.label}
                            </NavAnchor>
                          );
                        })}
                      </section>
                    );
                  }
                  // #832: same NavAnchor-not-Link fix as the desktop blocks.
                  const active = !item.external && isNavItemActive(pathname, item);
                  return (
                    <NavAnchor
                      key={`${item.href}:${item.label}`}
                      href={item.href}
                      external={item.external}
                      aria-current={active ? 'page' : undefined}
                      className={mobileNavLinkClass(active)}
                      onClick={() => setSidebarOpen(false)}
                    >
                      {item.label}
                    </NavAnchor>
                  );
                })}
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
              id="event-mobile-navigation"
              aria-label="Event navigation mobile"
              hidden={!sidebarOpen}
              className={`space-y-1 border-t px-2 py-4 md:hidden ${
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
                        className={`px-3 pb-1 text-xs font-semibold tracking-wide uppercase ${
                          isBroadside ? 'text-stone-500' : 'text-gray-400'
                        }`}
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
                            className={mobileNavLinkClass(childActive)}
                            onClick={() => setSidebarOpen(false)}
                          >
                            {child.label}
                          </NavAnchor>
                        );
                      })}
                    </section>
                  );
                }
                // #832: same NavAnchor-not-Link fix as the other three
                // top-level render blocks above.
                const active = !item.external && isNavItemActive(pathname, item);
                return (
                  <NavAnchor
                    key={`${item.href}:${item.label}`}
                    href={item.href}
                    external={item.external}
                    aria-current={active ? 'page' : undefined}
                    className={mobileNavLinkClass(active)}
                    onClick={() => setSidebarOpen(false)}
                  >
                    {item.label}
                  </NavAnchor>
                );
              })}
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

      {/* Main content.
          #322 round-1 fix (Codex MEDIUM): event routes must NOT be wrapped
          in this <main> — the nested event layout
          (events/[eventSlug]/layout.tsx) renders its own <main> around just
          the page content and puts EventPublicFooter as a sibling after it,
          so the footer keeps its implicit `contentinfo` landmark instead of
          being buried inside <main>. Site-level pages (no eventSlug) still
          get their single <main> wrap here, same as before. */}
      <AnalyticsTracker />
      {eventSlug ? (
        children
      ) : (
        <main id="main-content" tabIndex={-1} className="flex-1 outline-none">
          {children}
        </main>
      )}

      {/* Footer — site-level pages only. Event routes render EventPublicFooter
          from the event layout (#322) so socials/branding/links are event-
          scoped and we do not double-foot. Orbit keeps star field; Broadside
          is ink-on-paper. */}
      {!eventSlug ? (
        <footer
          className={`vt-public-footer relative overflow-hidden border-t ${
            isBroadside
              ? 'border-stone-200 bg-[#f5f2eb] text-stone-600'
              : 'border-white/10 bg-space-900 text-gray-400'
          }`}
          data-testid="public-footer"
        >
          {!isBroadside ? (
            <div className="vt-footer-starfield">
              <SpaceBackground
                starCount={25}
                shootingStarCount={0}
                showConstellations={false}
                seed={512}
              />
            </div>
          ) : null}
          <div className="relative z-10 mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
            <div className="flex flex-col items-center gap-3 text-center text-sm">
              {/* Real anchor, not a JS-injected link: every public page is a
                  topically relevant backlink to the marketing site, and crawlers
                  need it in the server-rendered payload. Deliberately not
                  nofollowed — that would defeat the purpose. Destination is
                  conferenceos.io; we do not own the .com. */}
              <p>
                <a
                  href="https://conferenceos.io"
                  target="_blank"
                  rel="noopener"
                  className={
                    isBroadside
                      ? 'underline decoration-stone-400 underline-offset-2 transition-colors hover:text-stone-900'
                      : 'underline decoration-white/30 underline-offset-2 transition-colors hover:text-white'
                  }
                >
                  Powered by ConferenceOS
                </a>{' '}
                — the first AI-native, agent-run conference operating system.
              </p>
              <p>&copy; 2026 ConferenceOS. All rights reserved.</p>
            </div>
          </div>
        </footer>
      ) : null}
      </div>
    </HomepageCampaignPhaseProvider>
  );
}
