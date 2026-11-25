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

import { SpaceBackground } from '@/components/space-background';
import { CookiePreferencesButton } from '@/components/analytics/cookie-preferences-button';
import type { NavEntry, NavGroup, NavLink } from '@/lib/nav-items';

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

export function ParentSiteFooter({
  isBroadside,
  columns,
  legalLinks,
  blurb,
  regionLine,
}: ParentSiteFooterProps) {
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
