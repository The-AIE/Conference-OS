/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { SocialIcon } from '@/components/social-icon';
import { SpaceBackground } from '@/components/space-background';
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
};

/**
 * Site-wide footer for every public event page (#322).
 * Rendered from the event layout so schedule/speakers/sponsors/etc. share it.
 * Socials live here (not the hero). Empty socials/logo degrade gracefully.
 */
export function EventPublicFooter({
  eventSlug,
  eventName,
  logoUrl,
  social,
  visualTemplate,
  features,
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

  const standardLinks: { href: string; label: string }[] = [
    { href: `/events/${eventSlug}`, label: 'Overview' },
    { href: `/events/${eventSlug}/schedule`, label: 'Schedule' },
    { href: `/events/${eventSlug}/speakers`, label: 'Speakers' },
    { href: `/events/${eventSlug}/sponsors`, label: 'Sponsors' },
    { href: `/events/${eventSlug}/policies`, label: 'Policies' },
  ];

  const linkClass = isBroadside
    ? 'text-sm text-stone-600 transition-colors hover:text-stone-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-700'
    : 'text-sm text-gray-400 transition-colors hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-400';

  const socialClass = isBroadside
    ? 'inline-flex min-h-11 items-center gap-2 text-sm font-medium text-stone-700 underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-700'
    : 'inline-flex min-h-11 items-center gap-2 text-sm font-medium text-nebula-300 hover:text-nebula-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-400';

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
          {/* Branding */}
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

          {/* Standard event links */}
          <nav aria-label="Event pages">
            <ul className="flex flex-wrap gap-x-6 gap-y-2">
              {standardLinks.map((link) => (
                <li key={link.href}>
                  <Link href={link.href} className={linkClass}>
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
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
          <p>&copy; {new Date().getFullYear()} ConferenceOS. All rights reserved.</p>
        </div>
      </div>
    </footer>
  );
}
