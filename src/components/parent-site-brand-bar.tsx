'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Install-configured site bar. Colors, links, and the wordmark filter come
 * from the site-chrome file. A group is current from its activeWhen paths
 * and from an exact child path — the group label is not special.
 */

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ArrowUpRight, Bell, ChevronDown, Mail, Menu, X } from 'lucide-react';
import { preload } from 'react-dom';
import { ParentSiteChromeLink } from '@/components/parent-site-chrome-anchor';
import { ParentSiteWordmarkFilter } from '@/components/parent-site-wordmark-filter';
import {
  eventBarChromeStyle,
  headerChromeStyle,
  type ChromeGroup,
  type ChromeLink,
  type ChromeUtility,
  type SiteChromeConfig,
  type SiteChromeEventBar,
} from '@/lib/site-chrome-config';
import styles from './parent-site-brand-bar.module.css';
import eventBarStyles from './parent-site-event-bar.module.css';

export function chromeGroupIsCurrent(pathname: string, group: ChromeGroup): boolean {
  if (group.children.some((child) => child.href.startsWith('/') && pathname === child.href)) return true;
  if (group.activeWhen.pathEquals.includes(pathname)) return true;
  return group.activeWhen.pathPrefix.some((prefix) => pathname.startsWith(prefix));
}

function childIsCurrent(pathname: string, href: string): boolean {
  return href.startsWith('/') && pathname === href;
}

function panelId(label: string): string {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `site-chrome-menu-${slug || 'group'}`;
}

function DirectoryLink({
  chrome,
  pathname,
  variant,
  onClick,
}: {
  chrome: SiteChromeConfig;
  pathname: string;
  variant: 'desktop' | 'mobile';
  onClick?: () => void;
}) {
  const directory = chrome.header.directoryLink;
  if (!directory) return null;
  // The parser stores newTab. The header field's declared shape names label and href.
  const link: ChromeLink = {
    label: directory.label,
    href: directory.href,
    newTab: (directory as { newTab?: unknown }).newTab === true,
  };
  const current = childIsCurrent(pathname, link.href);
  const className =
    variant === 'desktop'
      ? `${styles.topLink} inline-flex min-h-11 items-center rounded-full border border-transparent px-3 text-[14px] font-medium whitespace-nowrap xl:text-[15px]`
      : `${current ? styles.menuLinkCurrent : styles.menuLink} flex min-h-11 items-center border-b py-3 text-base font-semibold`;
  return (
    <ParentSiteChromeLink link={link} current={current} onClick={onClick} className={className}>
      {link.label}
    </ParentSiteChromeLink>
  );
}

function UtilityIcon({ icon }: { icon: ChromeUtility['icon'] }) {
  if (icon === 'mail') return <Mail size={22} strokeWidth={1.75} aria-hidden="true" />;
  return <Bell size={22} strokeWidth={1.75} aria-hidden="true" />;
}

function DesktopGroup({
  group,
  pathname,
  open,
  onOpenChange,
}: {
  group: ChromeGroup;
  pathname: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const id = panelId(group.label);
  const active = chromeGroupIsCurrent(pathname, group);
  return (
    <div
      className="relative flex items-center"
      onMouseEnter={() => onOpenChange(true)}
      onMouseLeave={() => onOpenChange(false)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onOpenChange(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        event.stopPropagation();
        onOpenChange(false);
        buttonRef.current?.focus();
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className={`${styles.topLink} inline-flex min-h-11 items-center gap-1 rounded-full border border-transparent px-3 text-[14px] font-medium whitespace-nowrap xl:text-[15px]`}
        aria-expanded={open}
        aria-controls={id}
        aria-current={active ? 'true' : undefined}
        onClick={() => onOpenChange(!open)}
      >
        {group.label}
        <ChevronDown size={14} aria-hidden="true" className={open ? 'rotate-180' : ''} />
      </button>
      <div id={id} hidden={!open} className="absolute top-full left-0 z-50 pt-3">
        <div data-nav-panel="" className={`${styles.panel} min-w-[15rem] rounded-lg border py-2 shadow-lg`}>
          {group.children.map((child) => {
            const current = childIsCurrent(pathname, child.href);
            return (
              <ParentSiteChromeLink
                key={`${child.label}:${child.href}`}
                link={child}
                current={current}
                onClick={() => onOpenChange(false)}
                className={`${styles.panelLink} ${current ? styles.panelLinkCurrent : ''} flex items-center gap-1.5 px-4 py-2.5 text-sm`}
              >
                {child.label}
                {child.newTab ? <ArrowUpRight size={13} aria-hidden="true" /> : null}
              </ParentSiteChromeLink>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function ParentSiteMobileSiteMenu({
  chrome,
  pathname,
  onNavigate,
}: {
  chrome: SiteChromeConfig;
  pathname: string;
  onNavigate: () => void;
}) {
  return (
    <nav aria-label={`${chrome.header.logo.alt || 'Site'} mobile`} data-testid="site-chrome-mobile-menu">
      <DirectoryLink chrome={chrome} pathname={pathname} variant="mobile" onClick={onNavigate} />
      {chrome.header.groups.map((group) => (
        <div key={group.label} className="border-b py-3" style={{ borderColor: 'var(--psc-menu-border)' }}>
          <h2 className={`${styles.menuHeading} mb-1 block text-[11px] tracking-widest uppercase`}>{group.label}</h2>
          {group.children.map((child) => {
            const current = childIsCurrent(pathname, child.href);
            return (
              <ParentSiteChromeLink
                key={`${child.label}:${child.href}`}
                link={child}
                current={current}
                onClick={onNavigate}
                className={`${current ? styles.menuLinkCurrent : styles.menuLink} flex min-h-11 items-center gap-1.5 py-2.5 text-base font-medium`}
              >
                {child.label}
                {child.newTab ? <ArrowUpRight size={15} aria-hidden="true" /> : null}
              </ParentSiteChromeLink>
            );
          })}
        </div>
      ))}
      {chrome.header.utilities.filter((item) => item.presentation === 'text').map((item) => (
        <ParentSiteChromeLink
          key={`${item.label}:${item.href}`}
          link={item}
          onClick={onNavigate}
          className={`${styles.menuLink} flex min-h-11 items-center border-b py-3 text-base font-semibold`}
        >
          {item.label}
        </ParentSiteChromeLink>
      ))}
    </nav>
  );
}

/**
 * An omitted event bar has no install palette. These are the neutral header
 * colors (white on slate), so the row is opaque and its links stay legible.
 * `.bar` maps the variables onto the row and onto `.vt-nav-link`.
 */
const NEUTRAL_EVENT_BAR: SiteChromeEventBar = {
  background: '#ffffff',
  foreground: '#0f172a',
  muted: '#475569',
  hoverBackground: '#f1f5f9',
  border: '#e2e8f0',
  panelForeground: '#0f172a',
  panelMuted: '#475569',
  panelHoverBackground: '#f1f5f9',
  panelBorder: '#e2e8f0',
  panelBackground: '#ffffff',
  formForeground: '#0f172a',
  formBorder: '#e2e8f0',
  registerFocusOutline: '#1d4ed8',
};

export function ParentSiteBrandShell({
  chrome,
  homeHref,
  pathname,
  menuOpen,
  menuControls,
  menuButtonRef,
  onToggleMenu,
  onMenuKeyDown,
  onNavigate,
  showUpdatesCta,
  searchSlot,
  userSlot,
  helpSlot = null,
  desktopCta = null,
  eventBar,
  eventMobile,
  eventCta,
  menuPanelRef,
  menuScrollClass,
}: {
  chrome: SiteChromeConfig;
  homeHref: string;
  pathname: string;
  menuOpen: boolean;
  menuControls: string;
  menuButtonRef: RefObject<HTMLButtonElement | null>;
  onToggleMenu: () => void;
  onMenuKeyDown: (event: ReactKeyboardEvent) => void;
  onNavigate: () => void;
  showUpdatesCta: boolean;
  searchSlot: ReactNode;
  userSlot: ReactNode;
  /** Help control. Rendered in the top row, not only inside the phone menu. */
  helpSlot?: ReactNode;
  /** Homepage campaign CTA for the desktop action area, outside the event bar. */
  desktopCta?: ReactNode;
  eventBar: ReactNode;
  eventMobile: ReactNode;
  eventCta: ReactNode;
  menuPanelRef: (panel: HTMLElement | null) => void;
  menuScrollClass: string;
}) {
  const background = chrome.header.background.image;
  if (background) preload(background, { as: 'image', fetchPriority: 'high' });
  const [openMenu, setOpenMenu] = useState<{ label: string; at: string } | null>(null);
  const openLabel = openMenu?.at === pathname ? openMenu.label : null;
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!openLabel) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!navRef.current?.contains(event.target as Node)) setOpenMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [openLabel]);

  const textUtilities = chrome.header.utilities.filter((item) => item.presentation === 'text');
  const iconUtilities = chrome.header.utilities.filter((item) => item.presentation === 'icon');
  const logoSrc = chrome.header.logo.src;
  const homeLabel = chrome.header.homeAriaLabel ?? (chrome.header.logo.alt ? `${chrome.header.logo.alt} — Home` : 'Home');
  const headerStyle = headerChromeStyle(chrome);
  const eventStyle = eventBar ? eventBarChromeStyle(chrome.eventBar ?? NEUTRAL_EVENT_BAR) : undefined;

  return (
    <header
      className="vt-public-header sticky top-0 z-40"
      data-testid="public-header"
      data-header-layout="site-chrome"
      style={headerStyle}
    >
      <div className={styles.sky} data-testid="parent-site-bar">
        <ParentSiteWordmarkFilter filter={chrome.header.wordmarkFilter} />
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          {/* The phone row does not wrap. Search, help, sign-in, and the menu
              keep their widths, so the logo yields. A shrink-0 logo at h-7
              (the 160×32 example is 140px) overflows a 360px viewport. */}
          <div className="flex h-16 min-w-0 items-center justify-between" data-testid="site-chrome-top-row">
            <a href={homeHref} className="flex min-w-0 shrink items-center gap-2" aria-label={homeLabel} data-testid="site-chrome-logo">
              {logoSrc ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={logoSrc}
                  alt={chrome.header.logo.alt}
                  width={chrome.header.logo.width}
                  height={chrome.header.logo.height}
                  fetchPriority="high"
                  decoding="async"
                  className={`${styles.logo} h-7 w-auto min-w-0 max-w-full object-contain sm:h-8`}
                />
              ) : (
                <span className="min-w-0 truncate text-sm font-medium">{chrome.header.logo.alt || 'Home'}</span>
              )}
            </a>
            <nav ref={navRef} aria-label={chrome.header.logo.alt || 'Site'} className="ml-auto hidden items-center gap-2 lg:flex xl:gap-3 2xl:gap-6">
              <DirectoryLink chrome={chrome} pathname={pathname} variant="desktop" />
              {chrome.header.groups.map((group) => (
                <DesktopGroup
                  key={group.label}
                  group={group}
                  pathname={pathname}
                  open={openLabel === group.label}
                  onOpenChange={(open) =>
                    setOpenMenu((prev) => (open ? { label: group.label, at: pathname } : prev?.label === group.label ? null : prev))
                  }
                />
              ))}
            </nav>
            <div className="ml-3 hidden shrink-0 items-center gap-2 lg:flex xl:ml-4 xl:gap-3" data-testid="site-chrome-ctas">
              {textUtilities.map((item) => (
                <ParentSiteChromeLink
                  key={`${item.label}:${item.href}`}
                  link={item}
                  className={`${styles.utilityText} inline-flex min-h-11 items-center rounded px-1 text-[13px] font-medium whitespace-nowrap 2xl:text-sm`}
                >
                  {item.label}
                </ParentSiteChromeLink>
              ))}
              {desktopCta}
              {showUpdatesCta && chrome.header.updatesCta ? (
                <ParentSiteChromeLink
                  link={chrome.header.updatesCta}
                  current={pathname === chrome.header.updatesCta.href}
                  className={`${styles.pill} inline-flex items-center rounded-full px-5 py-2 text-sm font-semibold whitespace-nowrap`}
                >
                  {chrome.header.updatesCta.label}
                </ParentSiteChromeLink>
              ) : null}
            </div>
            <div className="ml-1 hidden shrink-0 items-center gap-1 lg:flex">
              {iconUtilities.map((item) => (
                <ParentSiteChromeLink
                  key={`${item.label}:${item.href}`}
                  link={item}
                  className={`${styles.iconButton} inline-flex h-11 w-11 items-center justify-center rounded-full border border-transparent`}
                >
                  <UtilityIcon icon={item.icon} />
                  <span className="sr-only">{item.label}</span>
                </ParentSiteChromeLink>
              ))}
            </div>
            {searchSlot}
            {helpSlot ? <div className="ml-1 shrink-0">{helpSlot}</div> : null}
            <div className="ml-4 shrink-0">{userSlot}</div>
            <button
              ref={menuButtonRef}
              type="button"
              onClick={onToggleMenu}
              onKeyDown={onMenuKeyDown}
              className={`${styles.menuButton} ${styles.topLink} -mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded lg:hidden`}
              aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={menuOpen}
              aria-controls={menuControls}
            >
              {menuOpen ? <X size={22} aria-hidden="true" /> : <Menu size={22} aria-hidden="true" />}
            </button>
          </div>
          {showUpdatesCta && chrome.header.updatesCta ? (
            <div className="flex items-center justify-end pb-3 lg:hidden" data-testid="site-chrome-ctas-mobile">
              <ParentSiteChromeLink
                link={chrome.header.updatesCta}
                current={pathname === chrome.header.updatesCta.href}
                className={`${styles.pill} inline-flex items-center rounded-full px-5 py-2 text-sm font-semibold whitespace-nowrap`}
              >
                {chrome.header.updatesCta.label}
              </ParentSiteChromeLink>
            </div>
          ) : null}
        </div>
      </div>
      {eventBar ? (
        <div
          className={`border-b ${eventBarStyles.bar}`}
          style={eventStyle}
          data-testid="events-bar"
        >
          {eventBar}
        </div>
      ) : null}
      <div
        ref={menuPanelRef}
        id={menuControls}
        hidden={!menuOpen}
        onKeyDown={onMenuKeyDown}
        className={`max-h-[calc(100vh_-_var(--events-menu-top,7rem))] px-4 py-3 shadow-lg supports-[height:100dvh]:max-h-[calc(100dvh_-_var(--events-menu-top,7rem))] lg:hidden ${menuScrollClass} ${styles.menu} ${menuOpen ? '' : 'hidden'}`}
      >
        <ParentSiteMobileSiteMenu chrome={chrome} pathname={pathname} onNavigate={onNavigate} />
        {eventMobile}
        <div className="space-y-3 pt-4 pb-1">
          {showUpdatesCta && chrome.header.updatesCta ? (
            <ParentSiteChromeLink
              link={chrome.header.updatesCta}
              current={pathname === chrome.header.updatesCta.href}
              onClick={onNavigate}
              className={`${styles.actionSolid} flex min-h-11 w-full items-center justify-center rounded-full px-5 py-3.5 text-sm font-semibold`}
            >
              {chrome.header.updatesCta.label}
            </ParentSiteChromeLink>
          ) : null}
          {eventCta}
          {chrome.header.mobileActions.map((action) => (
            <ParentSiteChromeLink
              key={`${action.label}:${action.href}`}
              link={action}
              onClick={onNavigate}
              className={`${action.presentation === 'icon' ? styles.actionQuiet : styles.actionOutline} flex min-h-11 w-full items-center justify-center gap-2 rounded-full border px-5 py-3.5 text-sm font-semibold`}
            >
              {action.icon === 'mail' ? <Mail size={16} aria-hidden="true" /> : null}
              {action.label}
            </ParentSiteChromeLink>
          ))}
        </div>
      </div>
    </header>
  );
}
