/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Product footer for site-level pages. Event routes render EventPublicFooter
 * from the event layout instead, so a page never carries two footers.
 * Renders the organizer-saved SITE footer columns and legal links when present
 * (the footer override edited on the organizer navigation page and over MCP).
 */

import { ArrowUpRight } from 'lucide-react';
import { SpaceBackground } from '@/components/space-background';
import { CookiePreferencesButton } from '@/components/analytics/cookie-preferences-button';
import { ParentSiteChromeLink } from '@/components/parent-site-chrome-anchor';
import type { NavEntry, NavGroup, NavLink } from '@/lib/nav-items';
import type { ChromeGroup, ChromeLink, SiteChromeConfig } from '@/lib/site-chrome-config';

export interface ParentSiteFooterProps {
  isBroadside: boolean;
  /** Organizer-saved SITE footer tree. Null or omitted renders none. */
  columns?: readonly NavEntry[] | null;
  /** Organizer-saved SITE legal links. Null or omitted renders none. */
  legalLinks?: readonly NavLink[] | null;
  /** Organization.blurb. Blank renders nothing. */
  blurb?: string | null;
  /** Organization.location, the footer region line. Blank renders nothing. */
  regionLine?: string | null;
  /**
   * Install chrome. Omitted or `product` keeps the product footer.
   * `brand` uses the install's columns, legal links, blurb, and region
   * when the matching prop is null. An array, including an empty one,
   * is the organizer's list and does not fall back.
   */
  chrome?: SiteChromeConfig | null;
}

function toChromeLink(link: NavLink): ChromeLink {
  return { label: link.label, href: link.href, newTab: Boolean(link.external) };
}

function columnsFromNav(entries: readonly NavEntry[]): ChromeGroup[] {
  return entries.flatMap((entry): ChromeGroup[] => {
    if (isGroup(entry)) {
      if (entry.children.length === 0) return [];
      return [{ label: entry.label, children: entry.children.map(toChromeLink), activeWhen: { pathEquals: [], pathPrefix: [] } }];
    }
    return [{ label: entry.label, children: [toChromeLink(entry)], activeWhen: { pathEquals: [], pathPrefix: [] } }];
  });
}

function textOr(value: string | null | undefined, fallback: string): string {
  const trimmed = value?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : fallback;
}

function BrandSiteFooter({
  columns,
  legalLinks,
  blurb,
  regionLine,
  chrome,
}: ParentSiteFooterProps & { chrome: SiteChromeConfig }) {
  const footer = chrome.footer;
  const footerColumns = columns == null ? footer.defaultColumns : columnsFromNav(columns);
  const footerLegal = legalLinks == null ? footer.defaultLegal : legalLinks.map(toChromeLink);
  const footerBlurb = textOr(blurb, footer.defaultBlurb);
  const footerRegion = textOr(regionLine, footer.defaultRegion);
  const year = new Date().getFullYear();
  const columnLinkClass = 'inline-flex min-h-6 items-center gap-1 text-sm text-white/60 transition-colors duration-150 hover:text-white';
  const legalLinkClass = 'text-xs text-white/60 transition-colors duration-150 hover:text-white/85';
  return (
    <footer
      className="vt-public-footer relative overflow-hidden text-white"
      style={{ background: footer.background }}
      data-testid="public-footer"
      data-footer-variant="brand"
    >
      {footer.backgroundImage ? (
        <picture className="absolute inset-0 h-full w-full">
          <source type="image/webp" media="(max-width: 768px)" srcSet={footer.backgroundImage.mobileWebp} />
          <source type="image/webp" srcSet={footer.backgroundImage.desktopWebp} />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={footer.backgroundImage.fallback} alt="" aria-hidden="true" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover opacity-30" />
        </picture>
      ) : null}
      <div className="pointer-events-none absolute inset-0">
        <SpaceBackground starCount={30} shootingStarCount={0} showConstellations={false} seed={512} />
      </div>
      {footer.producedByLabel || footer.partners.length > 0 ? (
        <div className="relative z-10 border-b border-white/10">
          <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:px-8">
            <div className="text-center">
              {footer.producedByLabel ? (
                <p className="mb-5 text-xs tracking-[0.2em] text-white/60 uppercase">{footer.producedByLabel}</p>
              ) : null}
              <div className="flex flex-wrap items-center justify-center gap-6 sm:gap-10">
                {footer.partners.map((partner, index) => (
                  <span key={partner.href} className="contents">
                    {index > 0 ? <span className="text-2xl font-light text-white/15" aria-hidden="true">&amp;</span> : null}
                    <a href={partner.href} target="_blank" rel="noopener noreferrer" className="opacity-60 transition-opacity duration-200 hover:opacity-100">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={partner.src} alt={partner.alt} loading="lazy" className={partner.imageClass} />
                    </a>
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : null}
      <div className="relative z-10 mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:px-8">
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-4 lg:gap-8">
          <div className="sm:col-span-2 lg:col-span-1">
            {footer.logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={footer.logo.src} alt={footer.logo.alt} loading="lazy" decoding="async" className={footer.logo.imageClass || 'mb-4 h-7 w-auto'} />
            ) : null}
            {footerBlurb ? <p className="mb-4 max-w-xs text-sm leading-relaxed text-white/60" data-testid="site-footer-blurb">{footerBlurb}</p> : null}
            {footerRegion ? <p className="text-xs text-white/60" data-testid="site-footer-region">{footerRegion}</p> : null}
          </div>
          {footerColumns.map((column) => (
            <div key={column.label}>
              <h2 className="mb-4 text-sm font-bold tracking-wider text-white uppercase">{column.label}</h2>
              <ul className="space-y-3">
                {column.children.map((link) => (
                  <li key={`${link.label}:${link.href}`}>
                    <ParentSiteChromeLink link={link} className={columnLinkClass}>
                      {link.label}
                      {link.newTab ? <ArrowUpRight size={12} aria-hidden="true" /> : null}
                    </ParentSiteChromeLink>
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
              {footer.copyrightHolder ? <>&copy; {year} {footer.copyrightHolder}. {footer.copyrightSuffix} </> : null}
              <a href="https://conferenceos.io" target="_blank" rel="noopener" className="underline decoration-white/30 underline-offset-2 transition-colors hover:text-white/85">
                Powered by ConferenceOS
              </a>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              {footerLegal.map((link) => (
                <ParentSiteChromeLink key={`${link.label}:${link.href}`} link={link} className={legalLinkClass} />
              ))}
              <CookiePreferencesButton className={legalLinkClass} />
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}

function isGroup(entry: NavEntry): entry is NavGroup {
  return 'children' in entry;
}

function FooterLink({ link, className }: { link: NavLink; className: string }) {
  return (
    <a
      href={link.href}
      className={className}
      {...(link.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
    >
      {link.label}
    </a>
  );
}

export function ParentSiteFooter(props: ParentSiteFooterProps) {
  if (props.chrome?.footer.variant === 'brand') return <BrandSiteFooter {...props} chrome={props.chrome} />;
  const { isBroadside, columns, legalLinks, blurb, regionLine } = props;
  const blurbText = blurb?.trim() ?? '';
  const regionText = regionLine?.trim() ?? '';
  const linkClass = isBroadside
    ? 'underline decoration-stone-400 underline-offset-2 transition-colors hover:text-stone-900'
    : 'underline decoration-white/30 underline-offset-2 transition-colors hover:text-white';
  const groups = (columns ?? []).map((entry) =>
    isGroup(entry) ? entry : ({ label: entry.label, children: [entry] } as NavGroup),
  );
  return (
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
        {groups.length > 0 ? (
          <nav aria-label="Site" className="mb-6 grid gap-6 text-sm sm:grid-cols-2 lg:grid-cols-4" data-testid="site-footer-columns">
            {groups.map((group) => (
              <div key={group.label}>
                <p className="mb-2 font-medium">{group.label}</p>
                <ul className="space-y-1">
                  {group.children.map((link) => (
                    <li key={`${link.label}:${link.href}`}>
                      <FooterLink link={link} className={linkClass} />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        ) : null}
        <div className="flex flex-col items-center gap-3 text-center text-sm">
          {blurbText ? <p data-testid="site-footer-blurb">{blurbText}</p> : null}
          {regionText ? <p data-testid="site-footer-region">{regionText}</p> : null}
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
            &copy; 2026 Mark R. Hinkle. ConferenceOS is open source under the{' '}
            <a href="https://www.gnu.org/licenses/agpl-3.0.html" className="underline" rel="license noopener noreferrer" target="_blank">
              GNU AGPLv3
            </a>
            .
          </p>
          <CookiePreferencesButton className={linkClass} />
        </div>
        {legalLinks && legalLinks.length > 0 ? (
          <ul className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs" data-testid="site-footer-legal">
            {legalLinks.map((link) => (
              <li key={`${link.label}:${link.href}`}>
                <FooterLink link={link} className={linkClass} />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </footer>
  );
}
