'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * All Things AI site bar for the events site: the allthingsai.org header
 * (logo; Events / Get Involved / About menus; News, Subscribe, and
 * Get 2027 updates; contact and updates icons; the "Search (⌘K)" pill),
 * so every All Things AI property shares one header.
 * Rendered only for the All Things AI parent tenant (isAllThingsAiParent);
 * the event's own bar sits below it. Links come from `atai-site-chrome.ts`.
 */

import { useEffect, useRef, useState, type RefObject, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowUpRight, BellPlus, ChevronDown, Mail, Menu, X } from 'lucide-react';
import { AtaiChromeAnchor } from '@/components/atai-chrome-anchor';
import { AtaiWordmarkFilter } from '@/components/atai-wordmark-filter';
import { ConditionalUserButton } from '@/components/clerk-provider-wrapper';
import { SearchToggle } from '@/components/search-toggle';
import {
  ATAI_2027_EVENT_HREF,
  ATAI_CONTACT_URL,
  ATAI_HEADER_GROUPS,
  ATAI_NEWS_HREF,
  ATAI_NEWSLETTER_URL,
  isAtaiLinkCurrent,
  type AtaiChromeGroup,
} from '@/lib/atai-site-chrome';
import styles from './atai-site-header.module.css';

export const ATAI_HEADER_LOGO_SRC = '/brand/allthingsai-horizontal.png';

const topLinkClass = (active: boolean) =>
  `inline-flex min-h-11 items-center gap-1 rounded-full border px-3 text-[14px] xl:text-[15px] font-medium whitespace-nowrap text-white transition-colors duration-150 hover:bg-[#104fc8] focus-visible:outline-2 focus-visible:outline-offset-2 ${
    active ? 'border-[#8bbcff]' : 'border-transparent'
  }`;

const iconButtonClass =
  'inline-flex h-11 w-11 items-center justify-center rounded-full border border-transparent text-white transition-colors duration-150 hover:bg-[#104fc8]';

/** allthingsai.org's top-level "News" text link, to the right of the menus. */
const newsLinkClass =
  'inline-flex min-h-11 items-center gap-1 rounded px-1 text-[13px] font-medium whitespace-nowrap text-white transition-colors duration-150 hover:bg-[#104fc8] 2xl:text-sm';

/** Outline pill. White text on the blue bar, transparent fill, #8bbcff border. */
const subscribePillClass =
  'inline-flex items-center rounded-full border border-[#8bbcff] bg-transparent px-4 py-2 text-sm font-semibold whitespace-nowrap text-white transition-colors duration-150 hover:bg-white/10';

/** Solid white pill with the dark blue label, matching allthingsai.org. */
const updatesPillClass =
  'inline-flex items-center rounded-full bg-white px-5 py-2 text-sm font-semibold whitespace-nowrap text-[#0B3A99] transition-colors duration-150 hover:bg-[#E6F0FF]';

/** News, Subscribe, and Get 2027 updates. Desktop sits beside the menus; the phone row is the same controls, visible without opening the menu. */
function AtaiParentActions({ pathname }: { pathname: string }) {
  return (
    <>
      <AtaiChromeAnchor link={{ label: 'News', href: ATAI_NEWS_HREF }} className={newsLinkClass}>
        News
      </AtaiChromeAnchor>
      <AtaiChromeAnchor
        link={{ label: 'Subscribe', href: ATAI_NEWSLETTER_URL, newTab: true }}
        className={subscribePillClass}
      >
        Subscribe
      </AtaiChromeAnchor>
      <AtaiChromeAnchor
        link={{ label: 'Get 2027 updates', href: ATAI_2027_EVENT_HREF }}
        current={pathname === ATAI_2027_EVENT_HREF}
        className={updatesPillClass}
      >
        Get 2027 updates
      </AtaiChromeAnchor>
    </>
  );
}

function DesktopGroup({
  group,
  pathname,
  open,
  onOpenChange,
}: {
  group: AtaiChromeGroup;
  pathname: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = `atai-site-menu-${group.label.toLowerCase().replace(/\W+/g, '-')}`;
  // One control per group (label + chevron), matching allthingsai.org Navbar —
  // never a separate link pill beside a chevron-only "Browse …" button.
  const active =
    group.children.some((child) => isAtaiLinkCurrent(pathname, child)) ||
    (group.label === 'Events' &&
      (pathname === '/' ||
        pathname.startsWith('/events/') ||
        pathname === '/past-events' ||
        pathname === '/upcoming-events'));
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
        className={topLinkClass(active)}
        aria-expanded={open}
        aria-controls={panelId}
        aria-current={active ? 'true' : undefined}
        onClick={() => onOpenChange(!open)}
      >
        {group.label}
        <ChevronDown
          size={14}
          aria-hidden="true"
          className={`transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
        />
      </button>
      <div id={panelId} hidden={!open} className="absolute top-full left-0 z-50 pt-3">
        <div
          data-nav-panel=""
          className="min-w-[15rem] rounded-lg border border-[#0F172A]/5 bg-white py-2 shadow-[0_8px_30px_rgba(15,23,42,0.12)]"
        >
          {group.children.map((child) => {
            const current = isAtaiLinkCurrent(pathname, child);
            return (
              <AtaiChromeAnchor
                key={child.label}
                link={child}
                current={current}
                onClick={() => onOpenChange(false)}
                className={`flex items-center gap-1.5 px-4 py-2.5 text-sm hover:bg-[#0055FF]/5 hover:text-[#0055FF] ${
                  current ? 'font-medium text-[#0055FF]' : 'text-[#0F172A]/75'
                }`}
              >
                {child.label}
                {child.newTab ? <ArrowUpRight size={13} aria-hidden="true" /> : null}
              </AtaiChromeAnchor>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function AtaiSiteBar({
  pathname,
  homeHref,
  menuOpen,
  menuControls,
  menuButtonRef,
  onToggleMenu,
  onMenuKeyDown,
}: {
  pathname: string;
  /** The parent site URL; the logo returns there, same tab. */
  homeHref: string;
  menuOpen: boolean;
  menuControls: string;
  menuButtonRef: RefObject<HTMLButtonElement | null>;
  onToggleMenu: () => void;
  onMenuKeyDown: (event: ReactKeyboardEvent) => void;
}) {
  // The pathname a menu was opened on, so navigating closes it without an effect.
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

  return (
    <div className={styles.sky} data-testid="atai-site-bar">
      <AtaiWordmarkFilter />
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="flex h-16 min-w-0 items-center justify-between">
          <a href={homeHref} className="flex shrink-0 items-center gap-2" aria-label="All Things AI — Home">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={ATAI_HEADER_LOGO_SRC}
              alt="All Things AI"
              width={160}
              height={32}
              fetchPriority="high"
              decoding="async"
              className={`${styles.logo} h-7 w-auto max-w-[45vw] object-contain sm:h-8`}
            />
          </a>

          <nav ref={navRef} aria-label="All Things AI" className="ml-auto hidden items-center gap-2 lg:flex xl:gap-3 2xl:gap-6">
            {ATAI_HEADER_GROUPS.map((group) => (
              <DesktopGroup
                key={group.label}
                group={group}
                pathname={pathname}
                open={openLabel === group.label}
                onOpenChange={(open) =>
                  setOpenMenu((prev) =>
                    open ? { label: group.label, at: pathname } : prev?.label === group.label ? null : prev
                  )
                }
              />
            ))}
          </nav>

          <div className="ml-3 hidden shrink-0 items-center gap-2 lg:flex xl:ml-4 xl:gap-3" data-testid="atai-parent-ctas">
            <AtaiParentActions pathname={pathname} />
          </div>

          <div className="ml-1 hidden shrink-0 items-center gap-1 lg:flex">
            <a href={ATAI_CONTACT_URL} aria-label="Contact us" title="Contact us" className={iconButtonClass}>
              <Mail size={22} strokeWidth={1.75} aria-hidden="true" />
            </a>
            <a
              href={ATAI_NEWSLETTER_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Get updates: subscribe to the newsletter (opens in a new tab)"
              title="Get updates"
              className={iconButtonClass}
            >
              <BellPlus size={22} strokeWidth={1.75} aria-hidden="true" />
            </a>
          </div>

          {/* One instance for every width, so only one control answers ⌘K. */}
          <SearchToggle
            action="/search"
            placeholder="Search events, sessions, speakers…"
            variant="public"
            label="Search (⌘K)"
            labelClassName="hidden lg:inline"
            className="atai-site-search ml-auto shrink-0 lg:ml-3"
            buttonClassName="inline-flex h-11 w-11 shrink-0 items-center justify-center gap-2 rounded-full text-white transition-colors duration-150 hover:bg-[#104fc8] lg:w-auto lg:justify-start lg:border lg:border-white/70 lg:px-4 lg:text-[15px] 2xl:min-w-[13rem]"
          />

          <ConditionalUserButton signInClassName="ml-1 inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-sm font-medium whitespace-nowrap text-white transition-colors hover:bg-[#104fc8]" />

          <button
            ref={menuButtonRef}
            type="button"
            onClick={onToggleMenu}
            onKeyDown={onMenuKeyDown}
            className="-mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded text-white hover:bg-[#104fc8] lg:hidden"
            aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={menuOpen}
            aria-controls={menuControls}
          >
            {menuOpen ? <X size={22} aria-hidden="true" /> : <Menu size={22} aria-hidden="true" />}
          </button>
        </div>
        <div
          className="flex items-center justify-end gap-2 overflow-x-auto pb-3 lg:hidden [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          data-testid="atai-parent-ctas-mobile"
        >
          <AtaiParentActions pathname={pathname} />
        </div>
      </div>
    </div>
  );
}

/** Phone menu section: allthingsai.org's groups as headings with every link listed. */
export function AtaiMobileSiteMenu({ pathname, onNavigate }: { pathname: string; onNavigate: () => void }) {
  return (
    <nav aria-label="All Things AI mobile" data-testid="atai-mobile-site-menu">
      {ATAI_HEADER_GROUPS.map((group) => (
        <div key={group.label} className="border-b border-[#0F172A]/5 py-3">
          <h2 className="mb-1 block text-[11px] tracking-widest text-[#0F172A]/65 uppercase">{group.label}</h2>
          {group.children.map((child) => {
            const current = isAtaiLinkCurrent(pathname, child);
            return (
              <AtaiChromeAnchor
                key={child.label}
                link={child}
                current={current}
                onClick={onNavigate}
                className={`flex min-h-11 items-center gap-1.5 py-2.5 text-base font-medium wrap-anywhere ${
                  current ? 'text-[#0055FF]' : 'text-[#0F172A]/80'
                }`}
              >
                {child.label}
                {child.newTab ? <ArrowUpRight size={15} aria-hidden="true" /> : null}
              </AtaiChromeAnchor>
            );
          })}
        </div>
      ))}
      <AtaiChromeAnchor
        link={{ label: 'News', href: ATAI_NEWS_HREF }}
        onClick={onNavigate}
        className="flex min-h-11 items-center border-b border-[#0F172A]/5 py-3 text-base font-semibold text-[#0F172A]"
      >
        News
      </AtaiChromeAnchor>
    </nav>
  );
}

export const ataiMenuClassName = styles.menu;
