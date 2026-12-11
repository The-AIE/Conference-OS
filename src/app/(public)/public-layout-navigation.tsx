/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { isNavGroup, isNavItemActive, isNavGroupActive, type NavEntry, type NavGroup, type NavLink } from '@/lib/public-event-nav';
import type { VisualTemplateId } from '@/lib/visual-templates';

/**
 * Keep parent-site links and dropdowns on their own white background above the themed event
 * navigation. Their colors must remain independent of the event template.
 */
export const parentBarFocusClass =
  'focus-visible:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-700';
export const parentBarLinkClass = (active: boolean) =>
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
export function NavDropdown({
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

export function NavAnchor({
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
export const mobileMenuScrollClass =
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
export function MobileNavEntries({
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

export function publicNavigationStyles(isBroadside: boolean) {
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

  return { navLinkClass, mobileNavLinkClass, registerCtaClass, mobileRegisterCtaClass };
}
