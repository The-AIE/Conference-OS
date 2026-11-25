/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import Link from 'next/link';
import { CookiePreferencesButton } from '@/components/analytics/cookie-preferences-button';
import { SocialIcon } from '@/components/social-icon';
import { SpaceBackground } from '@/components/space-background';
import {
  defaultEventFooterFlatLinks,
  type NavEntry,
  type NavLink,
} from '@/lib/nav-items';
import { isNavGroup } from '@/lib/public-event-nav';
import { COPYRIGHT_NOTICE, LICENSE_NAME, LICENSE_URL, sourceCodeUrl } from '@/lib/legal/notices';
import {
  resolveVisualTemplate,
  type VisualTemplateId,
} from '@/lib/visual-templates';

export type EventPublicFooterProps = {
  eventSlug: string;
  eventName: string;
  logoUrl?: string | null;
  social?: {
    xHandle?: string | null;
    linkedinUrl?: string | null;
    websiteUrl?: string | null;
  } | null;
  /** Raw Event.features or already-resolved template id. */
  visualTemplate?: VisualTemplateId | 'orbit' | 'broadside' | null;
  features?: unknown;
  /**
   * #1232: organizer EVENT FOOTER override from `getEventFooterOverride`.
   * - `null` / omitted → hardcoded flat links (`defaultEventFooterFlatLinks`)
   * - array (possibly empty) → DB-driven columns; groups render as columns,
   *   top-level links fall into a flat list when no columns are present
   */
  footerNav?: NavEntry[] | null;
};

function LinkItem({
  link,
  className,
}: {
  link: NavLink;
  className: string;
}) {
  if (link.external) {
    return (
      <a
        href={link.href}
        target="_blank"
        rel="noopener noreferrer"
        className={className}
      >
        {link.label}
      </a>
    );
  }
  return (
    <Link href={link.href} className={className}>
      {link.label}
    </Link>
  );
}

/**
 * Site-wide footer for every public event page (#322 / #1232).
 * Rendered from the event layout so schedule/speakers/sponsors/etc. share it.
 * Socials live here (not the hero). Empty socials/logo degrade gracefully.
 *
 * Only the middle link-columns area is organizer-configurable. Branding,
 * socials, "Powered by ConferenceOS", and the copyright line stay fixed.
 */
export function EventPublicFooter({
  eventSlug,
  eventName,
  logoUrl,
  social,
  visualTemplate,
  features,
  footerNav = null,
}: EventPublicFooterProps) {
  const template: VisualTemplateId =
    visualTemplate && (visualTemplate === 'orbit' || visualTemplate === 'broadside')
      ? visualTemplate
      : resolveVisualTemplate(features);
  const isBroadside = template === 'broadside';

  const xHandle = social?.xHandle?.trim() || null;
  const linkedinUrl = social?.linkedinUrl?.trim() || null;
  const websiteUrl = social?.websiteUrl?.trim() || null;
  const hasSocials = Boolean(xHandle || linkedinUrl || websiteUrl);

  const linkClass = isBroadside
    ? 'inline-flex min-h-11 items-center text-sm text-stone-600 transition-colors hover:text-stone-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-700'
    : 'inline-flex min-h-11 items-center text-sm text-gray-400 transition-colors hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-400';

  const socialClass = isBroadside
    ? 'inline-flex min-h-11 items-center gap-2 text-sm font-medium text-stone-700 underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-700'
    : 'inline-flex min-h-11 items-center gap-2 text-sm font-medium text-nebula-300 hover:text-nebula-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-400';

  // gray-400, not gray-500: on bg-space-900 (#0b1426), gray-500
  // is 3.80:1 — under the 4.5:1 AA floor. gray-400 is 7.07:1 and matches this
  // footer's secondary/link text.
  // Broadside: stone-600, not stone-500: on bg-[#f5f2eb], stone-500 is 4.28:1
  // and stone-600 is 6.83:1, the footer's existing link and body text token.
  const headingClass = isBroadside
    ? 'mb-3 text-xs font-semibold uppercase tracking-wide text-stone-600'
    : 'mb-3 text-xs font-semibold uppercase tracking-wide text-gray-400';

  // null → hardcoded fallback; array → DB override (empty array = intentional empty).
  const usingOverride = footerNav !== null && footerNav !== undefined;
  const columns = usingOverride
    ? footerNav.filter(isNavGroup)
    : [];
  const flatOverrideLinks = usingOverride
    ? footerNav.filter((entry): entry is NavLink => !isNavGroup(entry))
    : [];
  const fallbackLinks = usingOverride
    ? null
    : defaultEventFooterFlatLinks(eventSlug);

  return (
    <footer
      className={`vt-event-footer relative overflow-hidden border-t ${
        isBroadside
          ? 'border-stone-200 bg-[#f5f2eb] text-stone-600'
          : 'border-white/10 bg-space-900 text-gray-400'
      }`}
      data-testid="event-public-footer"
      aria-label={`${eventName} site footer`}
    >
      {!isBroadside ? (
        <div className="vt-footer-starfield pointer-events-none absolute inset-0">
          <SpaceBackground
            starCount={25}
            shootingStarCount={0}
            showConstellations={false}
            seed={512}
          />
        </div>
      ) : null}

      <div className="relative z-10 mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="flex flex-col gap-8 lg:flex-row lg:items-start lg:justify-between">
          {/* Branding — not organizer-editable via the footer editor */}
          <div className="flex flex-col items-start gap-3">
            {logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={logoUrl}
                alt=""
                width={160}
                height={40}
                decoding="async"
                className="h-8 w-auto max-w-[160px] object-contain sm:h-9"
              />
            ) : null}
            <p
              className={
                isBroadside
                  ? 'text-base font-semibold text-stone-900'
                  : 'text-base font-semibold text-white'
              }
            >
              {eventName}
            </p>
            {hasSocials ? (
              <div className="flex flex-wrap gap-x-5 gap-y-2" aria-label="Social links">
                {xHandle ? (
                  <a
                    href={`https://x.com/${xHandle.replace(/^@/, '')}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={socialClass}
                  >
                    <SocialIcon platform="x" className="h-4 w-4" /> X
                  </a>
                ) : null}
                {linkedinUrl ? (
                  <a
                    href={linkedinUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={socialClass}
                  >
                    <SocialIcon platform="linkedin" className="h-4 w-4" /> LinkedIn
                  </a>
                ) : null}
                {websiteUrl ? (
                  <a
                    href={websiteUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={socialClass}
                  >
                    <SocialIcon platform="website" className="h-4 w-4" /> Website
                  </a>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Link area: multi-column override, flat override, or hardcoded fallback */}
          {usingOverride && columns.length > 0 ? (
            <nav
              aria-label="Event pages"
              className="grid flex-1 gap-8 sm:grid-cols-2 lg:grid-cols-3 lg:justify-items-end"
              data-testid="event-footer-columns"
            >
              {columns.map((column) => (
                <div key={column.label} className="min-w-[8rem]">
                  <p className={headingClass}>{column.label}</p>
                  <ul className="space-y-2">
                    {column.children.map((link) => (
                      <li key={`${column.label}:${link.href}:${link.label}`}>
                        <LinkItem link={link} className={linkClass} />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </nav>
          ) : usingOverride && flatOverrideLinks.length > 0 ? (
            <nav aria-label="Event pages" data-testid="event-footer-flat-override">
              <ul className="flex flex-wrap gap-x-6 gap-y-2">
                {flatOverrideLinks.map((link) => (
                  <li key={`${link.href}:${link.label}`}>
                    <LinkItem link={link} className={linkClass} />
                  </li>
                ))}
              </ul>
            </nav>
          ) : fallbackLinks ? (
            <nav aria-label="Event pages" data-testid="event-footer-default-links">
              <ul className="flex flex-wrap gap-x-6 gap-y-2">
                {fallbackLinks.map((link) => (
                  <li key={link.href}>
                    <LinkItem link={link} className={linkClass} />
                  </li>
                ))}
              </ul>
            </nav>
          ) : null}
        </div>

        <div
          className={`mt-8 flex flex-col items-center gap-2 border-t pt-6 text-center text-sm ${
            isBroadside ? 'border-stone-200' : 'border-white/10'
          }`}
        >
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
          <CookiePreferencesButton
            className={
              isBroadside
                ? 'underline decoration-stone-400 underline-offset-2 transition-colors hover:text-stone-900'
                : 'underline decoration-white/30 underline-offset-2 transition-colors hover:text-white'
            }
          />
        </div>
      </div>
    </footer>
  );
}
