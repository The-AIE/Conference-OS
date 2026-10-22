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
import {
  AtaiMobileSiteMenu,
  AtaiSiteBar,
  ataiMenuClassName,
} from '@/components/atai-site-header';
import { SiteAnnouncementBanner } from '@/components/site-announcement-banner';
import type { SiteAnnouncementView } from '@/lib/site-announcement';
import { AtaiSiteFooter, type AtaiSiteFooterProps } from '@/components/atai-site-footer';
import eventBarStyles from '@/components/atai-event-bar.module.css';
import {
  ATAI_2027_EVENT_HREF,
  ATAI_CONTACT_URL,
  ATAI_NEWSLETTER_URL,
} from '@/lib/atai-site-chrome';
import { isAllThingsAiParent } from '@/lib/parent-site-appearance';
import { Menu, X, ChevronDown, Mail, BellPlus } from 'lucide-react';
import { useParams, usePathname } from 'next/navigation';
import { AnalyticsTracker } from '@/components/analytics-tracker';
import { SpaceBackground } from '@/components/space-background';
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
import { COPYRIGHT_NOTICE, LICENSE_NAME, LICENSE_URL, sourceCodeUrl } from '@/lib/legal/notices';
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
  /**
   * #2282: server-loaded All Things AI footer. Omitted in tests, which then
   * render the built-in columns. Only the ATA parent tenant reads this.
   */
  ataiFooter?: AtaiSiteFooterProps;
  /** Server-loaded site-wide announcement strip; null or omitted renders nothing. */
  announcement?: SiteAnnouncementView | null;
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
 * #1983: parent-site links sit on white, above the event's themed navigation.
 * Keep their colors independent of the event template, including dropdowns,
 * so the parent brand has the same treatment across events.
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
 * #1983: the nearest ancestor that is the containing block for `position:
 * fixed` descendants (a transform, filter or backdrop-filter makes one). The
 * sticky header's backdrop blur is one: with a parent bar above it, raw
 * viewport coordinates would drop its menus a bar's height too low.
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
  /** #1983: the parent bar and the events bar can both hold a same-named menu. */
  idPrefix?: string;
  /** #1983: the parent-site bar has its own white background and dark text. */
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
    // #1983: the parent-site bar is not sticky, so page scroll moves its button.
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
 * #2039: every hamburger panel scrolls itself within the viewport without
 * visible scrollbar chrome. Only the chrome is hidden: overflow-y stays auto,
 * so touch, wheel and keyboard (focus scrolls into view) still reach the last
 * link on a short screen, and long labels wrap rather than scroll sideways.
 */
const mobileMenuScrollClass =
  'overflow-x-hidden overflow-y-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden';

/**
 * #2039: a hamburger-menu group as a disclosure. The child links are
 * server-rendered but `hidden` until opened, so they stay in the HTML without
 * being tabbable or announced while collapsed.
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
 * #2039: one hamburger-menu section, in configured order. Plain entries stay
 * links; groups are disclosures, at most one open per section. Callers key it
 * by route and menu session, so a new route or a reopened menu remounts it with
 * every group collapsed. A remount discards the old state: returning to an
 * earlier route cannot bring back a group opened there.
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
  ataiFooter,
  announcement = null,
}: PublicLayoutClientProps) {
  // The 2027 pill yields only to an announcement that carries the same link;
  // a text-only notice or a link elsewhere keeps the pill in place.
  const announcementReplacesUpdatesCta = announcement?.linkHref === ATAI_2027_EVENT_HREF;
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // #2039: bumped on every open, so a reopened menu starts with its groups collapsed.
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
   * #1983: the expanded phone menu scrolls inside the viewport. The parent bar
   * above the sticky events bar is not sticky, so the panel's top moves with
   * page scroll. Measure it on open, resize and scroll, as NavDropdown does,
   * into a CSS variable the panel's max-height reads (no re-render). +1px is
   * the header's bottom border, which sits below the panel.
   * #2039: the single header's panels are measured the same way. Site and
   * event pages render different panels, hence eventSlug.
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
  // #2039: an Escape no open group handled closes the menu, back on its button.
  const onMenuKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== 'Escape' || !sidebarOpen) return;
    setSidebarOpen(false);
    menuButtonRef.current?.focus();
  };

  // Brand is server-seeded (#1127). Match against live params so a soft-nav
  // that has not yet received the next RSC payload does not paint the prior
  // route's mark (or the product fallback). No client /api/public/brand fetch.
  const brandReady = initialBrand.eventSlug === eventSlug;
  const currentBrand = brandReady ? initialBrand : null;
  // #834: event mark on event surfaces, org mark on site pages. The
  // ConferenceOS product mark is backend-only: with neither configured the
  // header shows the event/org name as text. Only resolve once brandReady so first paint never flashes the
  // product mark while waiting for a client fetch that no longer runs.
  const brandLogoUrl = currentBrand
    ? resolvePublicHeaderLogo({
        eventLogo: eventSlug ? currentBrand.logoUrl : null,
        orgLogo: eventSlug ? null : currentBrand.logoUrl,
      })
    : null;
  const brandName = currentBrand?.name?.trim() || '';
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
      : 'Home';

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

  // #1983 "Two bars, one family": a tenant with a parent site gets a thin
  // parent bar above an events bar. Whether the bars exist comes from the SSR
  // seed, not brandReady, so they never appear or vanish mid-navigation. A
  // tenant without a parent site renders the single header below, unchanged.
  // Next keeps this layout's seed across soft navigations, so the events bar
  // comes from the route-independent family payload (the featured event's bar
  // ships on every route); the route brand is used only while it matches.
  const family = initialBrand.family ?? null;
  const isAtaiParent = isAllThingsAiParent(family?.parentSiteUrl);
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
  const barCta =
    !eventSlug && homepageCampaignCta
      ? {
          href: homepageCampaignCta.href,
          external: Boolean(homepageCampaignCta.external),
          label: homepageCampaignCta.text,
          ariaLabel: homepageCampaignCta.text,
        }
      : eventsBar?.cta ?? null;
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

  // All Things AI: the allthingsai.org header (site bar) above the event's own
  // bar, both sticky, so every All Things AI property shares one header. The
  // phone menu lists the site menus the way allthingsai.org does, then the event.
  const ataiMobileLinkClass = (active: boolean) =>
    `flex min-h-11 w-full items-center py-2.5 text-base font-medium wrap-anywhere ${
      active ? 'text-[#0055FF]' : 'text-[#0F172A]/80 hover:text-[#0055FF]'
    }`;
  const ataiHeader = family && isAtaiParent ? (
    <header
      className="vt-public-header sticky top-0 z-40"
      data-nav-variant={isBroadside ? 'editorial-light' : 'compact-dark'}
      data-testid="public-header"
      data-header-layout="atai-site"
    >
      <AtaiSiteBar
        pathname={pathname}
        homeHref={family.parentSiteUrl}
        menuOpen={sidebarOpen}
        menuControls="atai-mobile-navigation"
        menuButtonRef={menuButtonRef}
        onToggleMenu={toggleMenu}
        onMenuKeyDown={onMenuKeyDown}
        showUpdatesCta={!announcementReplacesUpdatesCta}
      />
      {eventSlug && <div className={`border-b ${eventBarStyles.bar}`} data-testid="events-bar">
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
              <div className="min-w-0 flex-1" aria-hidden="true" />
            )}
            <nav
              aria-label={barEvent?.name ?? 'Events'}
              className="hidden min-w-0 lg:block lg:flex-1"
            >
              <div className="flex flex-wrap items-center justify-end gap-0.5">
                {barEntries.map((entry) => renderBarEntry(entry, 'event'))}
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
      </div>}

      {/* Phone/tablet menu, below both rows. It scrolls itself; the fallback
          top (7rem = 64px site bar + 48px events bar) is the unscrolled case. */}
      <div
        ref={setMobileMenu}
        id="atai-mobile-navigation"
        hidden={!sidebarOpen}
        onKeyDown={onMenuKeyDown}
        className={`max-h-[calc(100vh_-_var(--events-menu-top,7rem))] ${mobileMenuScrollClass} px-4 py-3 shadow-lg supports-[height:100dvh]:max-h-[calc(100dvh_-_var(--events-menu-top,7rem))] lg:hidden ${ataiMenuClassName} ${sidebarOpen ? '' : 'hidden'}`}
      >
        <AtaiMobileSiteMenu pathname={pathname} onNavigate={closeMenu} />
        {eventSlug && <nav aria-labelledby="atai-event-mobile-heading" className="border-b border-[#0F172A]/5 py-3">
          <h2 id="atai-event-mobile-heading" className="mb-1 block text-[11px] tracking-widest text-[#0F172A]/65 uppercase">
            {barEvent?.name ?? 'Events'}
          </h2>
          <Link href={`/events/${eventSlug}`} onClick={closeMenu} className={ataiMobileLinkClass(pathname === `/events/${eventSlug}`)}>Event overview</Link>
          <MobileNavEntries
            entries={barEntries}
            idPrefix="event-mobile-group"
            key={menuResetKey}
            pathname={pathname}
            linkClassName={(active) => `${ataiMobileLinkClass(active)} justify-between`}
            onNavigate={closeMenu}
          />
        </nav>}
        <div className="space-y-3 pt-4 pb-1">
          {!announcementReplacesUpdatesCta && (
            <Link
              href={ATAI_2027_EVENT_HREF}
              onClick={closeMenu}
              aria-current={pathname === ATAI_2027_EVENT_HREF ? 'page' : undefined}
              className="flex min-h-11 w-full items-center justify-center rounded-full bg-[#0055FF] px-5 py-3.5 text-sm font-semibold text-white hover:bg-[#0044CC]"
            >
              Get 2027 updates
            </Link>
          )}
          {barCta && <NavAnchor
            href={barCta.href}
            external={barCta?.external}
            aria-label={barCta?.ariaLabel}
            onClick={closeMenu}
            className="flex min-h-11 w-full items-center justify-center rounded-full bg-[#0055FF] px-5 py-3.5 text-sm font-semibold text-white"
          >
            {barCta.label}
          </NavAnchor>}
          <a
            href={ATAI_NEWSLETTER_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={closeMenu}
            className="flex min-h-11 w-full items-center justify-center rounded-full border border-[#0055FF]/40 px-5 py-3.5 text-sm font-semibold text-[#0055FF]"
          >
            Subscribe
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
          <a
            href={ATAI_CONTACT_URL}
            onClick={closeMenu}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-full border border-[#0F172A]/15 px-5 py-3.5 text-sm font-semibold text-[#0F172A]"
          >
            <Mail size={16} aria-hidden="true" />
            Contact us
          </a>
        </div>
      </div>
    </header>
  ) : null;

  const familyHeader = family && !isAtaiParent ? (
    <>
      {/* #1983 parent-site bar: thin, not sticky, with optional parent branding. Its fixed h-11
          is in the server-rendered markup, so no layout shift on hydration. */}
      <div className="border-b border-slate-200 bg-white" data-parent-bar="" data-testid="parent-site-bar">
        <div className="mx-auto flex h-11 max-w-7xl min-w-0 items-center gap-2 px-4 sm:gap-3 sm:px-6 lg:px-8">
          {/* The brand logo links to the parent site, same tab, on every page. */}
          <a
            href={family.parentSiteUrl}
            aria-label={`${family.parentSiteName} home`}
            className={`public-parent-brand flex min-h-11 min-w-0 max-w-[35vw] shrink-0 items-center rounded-md sm:max-w-[10rem] ${parentBarFocusClass}`}
          >
            {family.parentLogoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={family.parentLogoUrl}
                alt=""
                className="public-parent-logo h-7 w-auto max-w-[35vw] object-contain sm:max-w-[10rem]"
              />
            ) : (
              <span className="truncate text-sm font-medium text-slate-900">{family.parentSiteName}</span>
            )}
          </a>
          <nav
            aria-label={family.parentSiteName}
            className="ml-auto hidden min-w-0 flex-1 overflow-x-auto overscroll-x-contain [-ms-overflow-style:none] [scrollbar-width:none] xl:block [&::-webkit-scrollbar]:hidden"
          >
            <div className="flex w-max min-w-full items-center justify-end gap-0.5">
              <Link href="/" aria-current={pathname === '/' ? 'page' : undefined} className={parentBarLinkClass(pathname === '/' || pathname === '/past-events' || Boolean(eventSlug))}>Events</Link>
              {parentTextEntries.map((entry) => renderBarEntry(entry, 'parent'))}
            </div>
          </nav>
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
        </div>
      </div>

      {/* #1983 events bar: the sticky header, led by the event identity. */}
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

      {announcement ? <SiteAnnouncementBanner announcement={announcement} /> : null}

      {/* Header — flex children use min-w-0 + overflow-x-auto so the 9-item
          event nav never expands document width (a11y overflow contract).
          Template-aware (#661): Orbit = compact dark sticky; Broadside =
          editorial light ink-on-paper.
          #1231: event pages use two rows — utility cluster (CTA/Search/Help/
          Avatar) above the primary nav links. Site pages stay single-row.
          #1983: tenants with a parent site render familyHeader instead. */}
      {ataiHeader ?? familyHeader ?? (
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
              className="vt-nav-brand flex min-h-11 min-w-0 max-w-[35vw] shrink-0 items-center gap-2 sm:max-w-[22rem]"
              aria-label={logoLabel}
            >
              {/* #837: 56px tall. max-w rises with it — at the old 8rem a
                  horizontal lockup hit the width cap first and never actually
                  got the extra height. #834: always an <img> once brand is
                  ready; the event/org name as text when no logo is set
                  (never the ConferenceOS product mark on public pages).
                  #1127: while soft-nav brand is not yet ready, keep a same-
                  size invisible placeholder — never flash the product mark.
                  WCAG 1.4.10: below sm the cap is 35vw. Measured 2026-09-10 on
                  /events/all-things-ai-2027: the 240px logo pushed the page to
                  457px at 360–414px wide and hid the menu button; 35vw fits
                  brand + Sign in + help + menu at 360, 375, 390 and 414px. */}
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

          {/* Row 2 — event primary nav only (desktop). Separated from the
              utility cluster so Participate / Schedule / … never share a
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
                // e.g. Participate's externalTicketUrl rewrite) — must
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
              so the button's aria-controls target exists. #2039: it scrolls
              itself below the header; the fallback top (5.3125rem = Broadside's
              84px row + border) is the unscrolled worst case. */}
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
                {/* #2039: groups are disclosures, as in the event menu below. #832:
                    entries render via NavAnchor, so external items open safely. */}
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
              {/* #2039: top-level links first; each group is a collapsed
                  disclosure. #832: every entry renders via NavAnchor. */}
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
      {!eventSlug && isAtaiParent ? <AtaiSiteFooter {...ataiFooter} /> : null}
      {!eventSlug && !isAtaiParent ? (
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
              <p>
                {COPYRIGHT_NOTICE}. ConferenceOS is open source under the{' '}
                <a href={LICENSE_URL} className="underline" rel="license noopener noreferrer" target="_blank">
                  {LICENSE_NAME}
                </a>
                {' '}·{' '}
                <a href={sourceCodeUrl()} className="underline" rel="noopener noreferrer" target="_blank">
                  Source code
                </a>
                . ConferenceOS is a trademark of Mark R. Hinkle.
              </p>
            </div>
          </div>
        </footer>
      ) : null}
      </div>
    </HomepageCampaignPhaseProvider>
  );
}
