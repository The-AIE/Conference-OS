/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * All Things AI site footer for the events site: allthingsai.org's
 * FooterSection ("Produced by" band; brand column; Conference / Community /
 * Connect columns; legal bar), so every All Things AI property shares one
 * footer. Rendered only for the All Things AI parent tenant
 * (isAllThingsAiParent), on site pages and event pages alike.
 *
 * Columns, the legal bar, the brand blurb, and the region line are props
 * from the server layouts (#2282). Omitted or null props keep the built-in
 * copy in `atai-site-chrome.ts`. An empty array is an explicit organizer
 * configuration and does not fall back. "Powered by ConferenceOS" is fixed.
 */

import { ArrowUpRight } from 'lucide-react';
import { AtaiChromeAnchor } from '@/components/atai-chrome-anchor';
import { SpaceBackground } from '@/components/space-background';
import {
  ATAI_FOOTER_COLUMNS,
  ATAI_FOOTER_LEGAL_LINKS,
  type AtaiChromeGroup,
  type AtaiChromeLink,
} from '@/lib/atai-site-chrome';
import { type NavEntry, type NavGroup, type NavLink } from '@/lib/nav-items';

const columnLinkClass =
  'inline-flex min-h-6 items-center gap-1 text-sm text-white/60 transition-colors duration-150 hover:text-white';
const legalLinkClass = 'text-xs text-white/60 transition-colors duration-150 hover:text-white/85';

const DEFAULT_BLURB = 'The community that teaches AI and puts it to work.';
const DEFAULT_REGION = 'North Carolina\u2019s Research Triangle';

export interface AtaiSiteFooterProps {
  /**
   * SITE FOOTER tree from `getSiteFooterOverride`. Null or omitted →
   * `ATAI_FOOTER_COLUMNS`. An array (including empty) is what was saved.
   */
  columns?: readonly NavEntry[] | null;
  /**
   * SITE FOOTER_LEGAL links from `getSiteFooterLegalOverride`. Null or
   * omitted → `ATAI_FOOTER_LEGAL_LINKS`.
   */
  legalLinks?: readonly NavLink[] | null;
  /** Organization.blurb. Blank falls back to the built-in sentence. */
  blurb?: string | null;
  /** Organization.location. Blank falls back to the built-in region line. */
  regionLine?: string | null;
}

function toChromeLink(link: NavLink): AtaiChromeLink {
  return {
    label: link.label,
    href: link.href,
    ...(link.external ? { newTab: true } : {}),
  };
}

function isColumn(entry: NavEntry): entry is NavGroup {
  return 'children' in entry;
}

function columnsFromNav(entries: readonly NavEntry[]): AtaiChromeGroup[] {
  return entries.flatMap((entry): AtaiChromeGroup[] => {
    if (isColumn(entry)) {
      if (entry.children.length === 0) return [];
      return [{ label: entry.label, children: entry.children.map(toChromeLink) }];
    }
    return [{ label: entry.label, children: [toChromeLink(entry)] }];
  });
}

function textOr(value: string | null | undefined, fallback: string): string {
  const trimmed = value?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : fallback;
}

export function AtaiSiteFooter({
  columns,
  legalLinks,
  blurb,
  regionLine,
}: AtaiSiteFooterProps) {
  const footerColumns = columns == null ? ATAI_FOOTER_COLUMNS : columnsFromNav(columns);
  const footerLegal = legalLinks == null ? ATAI_FOOTER_LEGAL_LINKS : legalLinks.map(toChromeLink);
  const footerBlurb = textOr(blurb, DEFAULT_BLURB);
  const footerRegion = textOr(regionLine, DEFAULT_REGION);
  return (
    <footer
      className="vt-public-footer relative overflow-hidden bg-[#0B1426] text-white"
      data-testid="atai-site-footer"
      aria-label="All Things AI site footer"
    >
      <picture className="absolute inset-0 h-full w-full">
        <source type="image/webp" media="(max-width: 768px)" srcSet="/hero-space-bg-mobile.webp" />
        <source type="image/webp" srcSet="/hero-space-bg.webp" />
        <img
          src="/hero-space-bg-opt.webp"
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          className="absolute inset-0 h-full w-full object-cover opacity-30"
        />
      </picture>
      <div className="absolute inset-0 bg-gradient-to-b from-[#0B1426]/80 via-[#0B1426]/60 to-[#0B1426]/90" />
      <div className="pointer-events-none absolute inset-0">
        <SpaceBackground starCount={30} shootingStarCount={0} showConstellations={false} seed={512} />
      </div>

      <div className="relative z-10 border-b border-white/10">
        <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:px-8">
          <div className="text-center">
            <p className="mb-5 text-xs tracking-[0.2em] text-white/60 uppercase">Produced by</p>
            <div className="flex flex-wrap items-center justify-center gap-6 sm:gap-10">
              <a
                href="https://allthingsopen.org"
                target="_blank"
                rel="noopener noreferrer"
                className="opacity-60 transition-opacity duration-200 hover:opacity-100"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/sponsors/allthingsopen.svg"
                  alt="All Things Open"
                  loading="lazy"
                  className="h-10 brightness-0 invert sm:h-12"
                />
              </a>
              <span className="text-2xl font-light text-white/15" aria-hidden="true">&amp;</span>
              <a
                href="https://theaie.net"
                target="_blank"
                rel="noopener noreferrer"
                className="opacity-60 transition-opacity duration-200 hover:opacity-100"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/sponsors/aie-network-white.svg" alt="The AIE Network" loading="lazy" className="h-7 sm:h-9" />
              </a>
            </div>
          </div>
        </div>
      </div>

      <div className="relative z-10 mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:px-8">
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-4 lg:gap-8">
          <div className="sm:col-span-2 lg:col-span-1">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/brand/allthingsai-horizontal.png"
              alt="All Things AI"
              loading="lazy"
              decoding="async"
              width={218}
              height={28}
              className="mb-4 h-7 w-auto brightness-0 invert"
            />
            <p className="mb-4 max-w-xs text-sm leading-relaxed text-white/60">
              {footerBlurb}
            </p>
            <p className="text-xs text-white/60">{footerRegion}</p>
          </div>

          {footerColumns.map((column) => (
            <div key={column.label}>
              <h2 className="mb-4 text-sm font-bold tracking-wider text-white uppercase">{column.label}</h2>
              <ul className="space-y-3">
                {column.children.map((link) => (
                  <li key={link.label}>
                    <AtaiChromeAnchor link={link} className={columnLinkClass}>
                      {link.label}
                      {link.newTab ? <ArrowUpRight size={12} aria-hidden="true" /> : null}
                    </AtaiChromeAnchor>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>

      <div className="relative z-10 border-t border-white/10">
        <div className="mx-auto max-w-6xl px-4 py-5 sm:px-6 lg:px-8">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-xs text-white/60">
              &copy; {new Date().getFullYear()} All Things AI. All rights reserved.{' '}
              {/* Crawlable backlink to the product, kept from the previous footer. */}
              <a
                href="https://conferenceos.io"
                target="_blank"
                rel="noopener"
                className="underline decoration-white/30 underline-offset-2 transition-colors hover:text-white/85"
              >
                Powered by ConferenceOS
              </a>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              {footerLegal.map((link, index) => (
                <span key={link.label} className="flex items-center gap-4">
                  {index > 0 ? <span className="text-white/10" aria-hidden="true">|</span> : null}
                  <AtaiChromeAnchor link={link} className={legalLinkClass} />
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
