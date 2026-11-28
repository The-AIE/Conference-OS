'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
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
import { Menu, X, ChevronDown, Mail, BellPlus } from 'lucide-react';
import { useParams, usePathname } from 'next/navigation';
import { AnalyticsTracker } from '@/components/analytics-tracker';
import { MarketingTrackersProvider } from '@/components/analytics/marketing-trackers-context';
import { HomepageCampaignPhaseProvider } from './homepage-campaign-phase-client';
import {
  publicEventNav,
  isNavGroup,
  isNavItemActive,
  isNavGroupActive,
  type NavEntry,
  type NavGroup,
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
  /**
   * True when the site-level analytics plan has a tracker configured.
   * Event pages OR their own provider when only the event has trackers.
   */
  marketingTrackersPresent?: boolean;
  /** Install chrome. Omitted uses the neutral product palette. */
  siteChrome?: SiteChromeConfig | null;
}

/**
 * Use DEFAULT_SITE_HEADER_LINKS from @/lib/nav-items when no site navigation is configured at
 * /organizer/admin/navigation. Keep the default concise because Events is the root page and Contact
 * appears in the homepage directory.
 */

/**
 * Keep parent-site links and dropdowns on their own white background above the themed event
 * navigation. Their colors must remain independent of the event template.
 */
const parentBarFocusClass =
  'focus-visible:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-700';
const parentBarLinkClass = (active: boolean) =>
  `public-parent-link inline-flex min-h-11 shrink-0 items-center rounded-md px-2 py-2 text-[0.8125rem] whitespace-nowrap transition-colors ${parentBarFocusClass} ${
    active ? 'bg-slate-100 text-slate-900' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
  }`;
const parentBarPanelLinkClass = (active: boolean) =>
  `flex min-h-11 items-center rounded-md px-3 py-2 text-[0.8125rem] transition-colors ${parentBarFocusClass} ${
    active ? 'bg-slate-100 text-slate-900' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
  }`;
const parentBarPanelClass =
  'fixed z-50 w-max min-w-[13rem] max-w-[calc(100vw-1rem)] rounded-md border border-slate-200 bg-white p-1 wrap-anywhere shadow-lg';

/**
 * Find the nearest ancestor whose transform, filter, or backdrop-filter contains fixed descendants.
 * Account for the sticky header's blur so viewport coordinates do not place menus a parent-bar
 * height too low.
 */
function fixedContainingBlock(el: HTMLElement | null): HTMLElement | null {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    const backdrop =
      style.backdropFilter ||
      (style as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter;
    if (
      (style.transform && style.transform !== 'none') ||
      (style.filter && style.filter !== 'none') ||
      (backdrop && backdrop !== 'none')
    ) {
      return node;
    }
  }
  return null;
}

/**
 * Desktop dropdown menu (e.g. the event bar's "Event Info"). A disclosure
 * button rather than a hover menu: hover-only menus are unreachable by
 * keyboard and hostile on touch, and this same header renders on tablets.
 */
function NavDropdown({
  group,
  pathname,
  template,
  idPrefix = 'nav-group',
  tone = 'default',
}: {
  group: NavGroup;
  pathname: string;
  template: VisualTemplateId;
  /** Prefix IDs so identically named menus in the parent and events bars remain distinct. */
  idPrefix?: string;
  /** Give the parent-site bar its own white background and dark text. */
  tone?: 'default' | 'parent';
}) {
  const isParent = tone === 'parent';
  const isBroadside = template === 'broadside' && !isParent;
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
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const active = isNavGroupActive(pathname, group);
  const panelId = `${idPrefix}-${group.label.toLowerCase().replace(/\W+/g, '-')}`;

  const measure = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    const panel = panelRef.current;
    if (!rect || !panel) return;
    const block = fixedContainingBlock(buttonRef.current)?.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
    panel.style.maxWidth = `${Math.max(0, viewportWidth - 16)}px`;
    const width = panel.getBoundingClientRect().width;
    const left = Math.max(8, Math.min(rect.left, viewportWidth - width - 8));
    panel.style.left = `${left - (block?.left ?? 0)}px`;
    panel.style.top = `${rect.bottom + 4 - (block?.top ?? 0)}px`;
  };

  // A hidden panel has no width. Clamp after it opens, before paint, so a
  // right-aligned final menu stays inside the viewport in either header.
  useLayoutEffect(() => {
    if (open) measure();
  }, [open]);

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
    // Reposition on page scroll because the non-sticky parent bar's button moves with the page.
    window.addEventListener('scroll', onReflow, { passive: true });
    // The nav strip scrolls horizontally on narrow desktops; if it moves under
    // an open panel, the panel has to follow.
    const strip = buttonRef.current?.closest('nav');
    strip?.addEventListener('scroll', onReflow);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onReflow);
      window.removeEventListener('scroll', onReflow);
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
        className={isParent ? `${parentBarLinkClass(active || open)} gap-1` : `vt-nav-link inline-flex min-h-11 shrink-0 items-center gap-1 px-2 py-2 text-sm font-medium whitespace-nowrap transition-colors ${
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
        ref={panelRef}
        id={panelId}
        hidden={!open}
        className={isParent ? parentBarPanelClass : `vt-nav-panel fixed z-50 w-max min-w-[13rem] max-w-[calc(100vw-1rem)] border p-1 wrap-anywhere shadow-lg ${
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
              className={isParent ? parentBarPanelLinkClass(childActive) : `vt-nav-link flex min-h-11 items-center px-3 py-2 text-sm font-medium transition-colors ${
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

/**
 * Keep mobile menus vertically scrollable within the viewport while hiding scrollbar chrome. Touch,
 * wheel, and keyboard users must still reach the last link, and long labels should wrap instead of
 * scrolling sideways.
 */
const mobileMenuScrollClass =
  'overflow-x-hidden overflow-y-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden';

/**
 * Render group links on the server but keep them hidden until their disclosure opens. Collapsed
 * links must be neither tabbable nor announced.
 */
function MobileNavGroup({
  group,
  id,
  open,
  active,
  triggerClassName,
  onToggle,
  children,
}: {
  group: NavGroup;
  id: string;
  open: boolean;
  active: boolean;
  triggerClassName: string;
  onToggle: (open: boolean) => void;
  children: ReactNode;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const buttonId = `${id}-button`;
  return (
    <div
      onKeyDown={(event) => {
        // Escape inside an open group collapses just the group, back on its
        // button. Otherwise it reaches the panel, which closes the whole menu.
        if (event.key !== 'Escape' || !open) return;
        event.stopPropagation();
        onToggle(false);
        buttonRef.current?.focus();
      }}
    >
      <button
        ref={buttonRef}
        id={buttonId}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-current={active ? 'true' : undefined}
        onClick={() => onToggle(!open)}
        className={`${triggerClassName} w-full justify-between gap-2 text-left`}
      >
        <span className="min-w-0">{group.label}</span>
        <ChevronDown
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      <div id={id} role="group" aria-labelledby={buttonId} hidden={!open} className="space-y-1 pt-1 pl-4">
        {children}
      </div>
    </div>
  );
}

/**
 * Render configured entries in order with at most one open disclosure per section. Key by route and
 * menu session so reopening or revisiting a route resets all groups to collapsed.
 */
function MobileNavEntries({
  entries,
  idPrefix,
  pathname,
  linkClassName,
  onNavigate,
}: {
  entries: readonly NavEntry[];
  /** Keeps same-named groups in different sections on distinct ids. */
  idPrefix: string;
  pathname: string;
  linkClassName: (active: boolean) => string;
  onNavigate: () => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);

  const renderLink = (link: NavLink) => {
    const active = !link.external && isNavItemActive(pathname, link);
    return (
      <NavAnchor
        key={`${link.href}:${link.label}`}
        href={link.href}
        external={link.external}
        aria-current={active ? 'page' : undefined}
        className={linkClassName(active)}
        onClick={onNavigate}
      >
        {link.label}
      </NavAnchor>
    );
  };

  return (
    <>
      {entries.map((entry, index) => {
        if (!isNavGroup(entry)) return renderLink(entry);
        const id = `${idPrefix}-${index}-${entry.label.toLowerCase().replace(/\W+/g, '-')}`;
        const active = isNavGroupActive(pathname, entry);
        return (
          <MobileNavGroup
            key={`${index}:${entry.label}`}
            group={entry}
            id={id}
            open={openId === id}
            active={active}
            triggerClassName={linkClassName(active)}
            onToggle={(open) => setOpenId(open ? id : null)}
          >
            {entry.children.map(renderLink)}
          </MobileNavGroup>
        );
      })}
    </>
  );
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
  marketingTrackersPresent = false,
  siteChrome = null,
}: PublicLayoutClientProps) {
  const installChrome = siteChrome ?? neutralSiteChrome();
  const fontFaces = fontFaceCss(installChrome);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Increment the session on every open so a reopened menu starts with collapsed groups.
  const [menuSession, setMenuSession] = useState(0);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const mobileMenuRef = useRef<HTMLElement | null>(null);
  const [homepageCampaignPhase, setHomepageCampaignPhase] = useState(
    initialHomepageCampaignPhase,
  );
  const params = useParams();
  const pathname = usePathname() || '';
  const eventSlug = (params?.eventSlug as string) || '';
  /**
   * Measure the panel when it opens, when the event slug changes while open, and on window resize or
   * scroll because the non-sticky parent bar changes its viewport position. Store that top position
   * plus the one-pixel border in a CSS variable for max-height without triggering React renders.
   */
  useLayoutEffect(() => {
    if (!sidebarOpen || !mobileMenuRef.current) return;
    const measure = () => {
      const panel = mobileMenuRef.current;
      if (!panel) return;
      const top = Math.ceil(Math.max(0, panel.getBoundingClientRect().top)) + 1;
      panel.style.setProperty('--events-menu-top', `${top}px`);
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, { passive: true });
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure);
    };
  }, [sidebarOpen, eventSlug]);
  // The panel is a <div> in some headers and the <nav> itself in another.
  const setMobileMenu = (panel: HTMLElement | null) => {
    mobileMenuRef.current = panel;
  };
  const menuResetKey = `${pathname}#${menuSession}`;
  const toggleMenu = () => {
    if (!sidebarOpen) setMenuSession((session) => session + 1);
    setSidebarOpen(!sidebarOpen);
  };
  const closeMenu = () => setSidebarOpen(false);
  // If no open group handles Escape, close the whole menu and return focus to its trigger.
  const onMenuKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== 'Escape' || !sidebarOpen) return;
    setSidebarOpen(false);
    menuButtonRef.current?.focus();
  };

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
      ? `vt-nav-link flex min-h-11 items-center px-3 py-2 text-sm font-medium wrap-anywhere transition-colors ${
          active
            ? 'text-stone-900 underline underline-offset-[0.35em]'
            : 'text-stone-600 hover:text-stone-900'
        }`
      : `vt-nav-link flex min-h-11 items-center rounded-md px-3 py-2 text-sm font-medium wrap-anywhere transition-colors ${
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
    <MarketingTrackersProvider present={marketingTrackersPresent}>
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
