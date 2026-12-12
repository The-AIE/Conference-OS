'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState, useEffect, useLayoutEffect, useRef, type ComponentProps } from 'react';
import Link from 'next/link';
import { ChevronDown, Menu, X } from 'lucide-react';
import { isNavGroup, isNavItemActive, isNavGroupActive, type NavEntry, type NavGroup, type NavLink } from '@/lib/public-event-nav';
import { parentBarLinkClass, parentBarPanelLinkClass, parentBarPanelClass, publicNavigationStyles, linkTone } from './public-navigation-styles';
import type { EventBarCta } from '@/lib/public-header-nav';
import type { VisualTemplateId } from '@/lib/visual-templates';
import type { usePublicMobileMenu } from './use-public-mobile-menu';

// Transforms, filters and backdrop-filter contain fixed descendants; subtract their viewport offset.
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
  idPrefix?: string;
  tone?: 'default' | 'parent';
}) {
  const isParent = tone === 'parent';
  const isBroadside = template === 'broadside' && !isParent;
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const open = openedAt === pathname;
  const close = () => setOpenedAt(null);
  // Horizontal overflow also clips vertically: use fixed, not absolute, panels inside the nav.
  // Keep them in the DOM subtree so outside-click and focus dismissal still work.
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
  // Measure after opening: a hidden panel has no width for viewport clamping.
  useLayoutEffect(() => {
    if (open) measure();
  }, [open]);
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
    // The parent bar is not sticky; window scroll moves its trigger as well as strip scroll/resize.
    const onReflow = () => measure();
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onReflow);
    window.addEventListener('scroll', onReflow, { passive: true });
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
        className={isParent ? `${parentBarLinkClass(active || open)} gap-1` : `${publicNavigationStyles(template).navLinkClass(active || open)} inline-flex min-h-11 items-center gap-1`}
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
                linkTone(template, childActive)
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

export function NavAnchor({ external, ...props }: {
  href: string;
  external?: boolean;
} & Pick<ComponentProps<'a'>,
  'className' | 'children' | 'onClick' | 'aria-label' | 'aria-current' | 'title'
>) {
  const Anchor = external ? 'a' : Link;
  return (
    <Anchor
      {...props}
      target={external ? '_blank' : undefined}
      rel={external ? 'noopener noreferrer' : undefined}
      aria-current={external ? undefined : props['aria-current']}
    />
  );
}

// One open group per section; the route/session key resets disclosures on navigation or reopening.
export function MobileNavEntries({
  entries,
  idPrefix,
  pathname,
  linkClassName,
  onNavigate,
}: {
  entries: readonly NavEntry[];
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
        const open = openId === id;
        const buttonId = `${id}-button`;
        return (
          <div
            key={`${index}:${entry.label}`}
            onKeyDown={(event) => {
              // Collapse this group before Escape reaches the outer menu.
              if (event.key !== 'Escape' || !open) return;
              event.stopPropagation();
              setOpenId(null);
              event.currentTarget.querySelector('button')?.focus();
            }}
          >
            <button
              id={buttonId}
              type="button"
              aria-expanded={open}
              aria-controls={id}
              aria-current={active ? 'true' : undefined}
              onClick={() => setOpenId(open ? null : id)}
              className={`${linkClassName(active)} w-full justify-between gap-2 text-left`}
            >
              <span className="min-w-0">{entry.label}</span>
              <ChevronDown
                aria-hidden="true"
                className={`h-4 w-4 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
              />
            </button>
            <div id={id} role="group" aria-labelledby={buttonId} hidden={!open} className="space-y-1 pt-1 pl-4">
              {entry.children.map(renderLink)}
            </div>
          </div>
        );
      })}
    </>
  );
}

export function DesktopNavEntries({
  entries,
  pathname,
  template,
  idPrefix = 'nav-group',
  tone = 'default',
  titleFor,
}: {
  entries: readonly NavEntry[];
  pathname: string;
  template: VisualTemplateId;
  titleFor?: (entry: NavLink) => string | undefined;
  idPrefix?: string;
  tone?: 'default' | 'parent';
}) {
  const { navLinkClass } = publicNavigationStyles(template);
  return entries.map((entry) => {
    if (isNavGroup(entry)) {
      return <NavDropdown key={entry.label} group={entry} pathname={pathname} template={template} idPrefix={idPrefix} tone={tone} />;
    }
    const active = !entry.external && isNavItemActive(pathname, entry);
    return (
      <NavAnchor
        key={`${entry.href}:${entry.label}`}
        href={entry.href}
        external={entry.external}
        aria-current={active ? 'page' : undefined}
        className={tone === 'parent' ? parentBarLinkClass(active) : navLinkClass(active)}
        title={titleFor?.(entry)}
      >
        {entry.label}
      </NavAnchor>
    );
  });
}

export function PublicHeaderCta({ cta, current, ...props }: {
  cta: EventBarCta | null;
  current: 'page' | undefined;
  className: string;
  onClick?: () => void;
}) {
  return cta ? (
    <NavAnchor
      href={cta.href}
      external={cta.external}
      aria-label={cta.ariaLabel}
      aria-current={current}
      {...props}
    >
      {cta.label}
    </NavAnchor>
  ) : null;
}

export function PublicMenuButton({ menu, controls, isBroadside, className }: {
  menu: ReturnType<typeof usePublicMobileMenu>;
  controls: string;
  isBroadside: boolean;
  className: string;
}) {
  const { menuButtonRef, toggleMenu, onMenuKeyDown, sidebarOpen } = menu;
  return (
    <button
      ref={menuButtonRef}
      type="button"
      onClick={toggleMenu}
      onKeyDown={onMenuKeyDown}
      className={`vt-nav-menu-btn inline-flex min-h-11 min-w-11 items-center justify-center rounded-md ${className} ${
        isBroadside
          ? 'text-stone-700 hover:bg-stone-900/5 hover:text-stone-900'
          : 'text-gray-300 hover:bg-white/10 hover:text-white'
      }`}
      aria-label={sidebarOpen ? 'Close navigation menu' : 'Open navigation menu'}
      aria-expanded={sidebarOpen}
      aria-controls={controls}
    >
      {sidebarOpen ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
    </button>
  );
}
