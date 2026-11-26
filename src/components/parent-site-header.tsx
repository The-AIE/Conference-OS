/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The one parent bar (#1983). Slots are the tenant fields documented in
 * `parent-site-chrome.ts`: URL, name, logo, and the rows passed in as
 * `desktopEntries`. There is no second bar and no compile-time menu.
 */

import type { ReactNode } from 'react';
import Link from 'next/link';
import { ParentSiteHomeLink } from '@/components/parent-site-chrome-anchor';

export function ParentSiteBar({
  parentSiteUrl,
  parentSiteName,
  parentLogoUrl,
  eventsLinkCurrent,
  eventsLinkActive,
  linkClassName,
  focusClassName,
  desktopEntries,
  utilities,
  directoryLink = { label: 'Events', href: '/' },
}: {
  parentSiteUrl: string;
  parentSiteName: string;
  parentLogoUrl: string | null;
  /** `aria-current` on the directory link: only the directory route itself. */
  eventsLinkCurrent: boolean;
  /** Visual active state: directory, past events, and any event route. */
  eventsLinkActive: boolean;
  linkClassName: (active: boolean) => string;
  focusClassName: string;
  desktopEntries: ReactNode;
  utilities: ReactNode;
  /** Null hides the directory link. Omitted keeps the product Events link. */
  directoryLink?: { label: string; href: string } | null;
}) {
  return (
    <div className="border-b border-slate-200 bg-white" data-parent-bar="" data-testid="parent-site-bar">
      <div className="mx-auto flex h-11 max-w-7xl min-w-0 items-center gap-2 px-4 sm:gap-3 sm:px-6 lg:px-8">
        <ParentSiteHomeLink
          href={parentSiteUrl}
          label={`${parentSiteName} home`}
          className={`public-parent-brand flex min-h-11 min-w-0 max-w-[35vw] shrink-0 items-center rounded-md sm:max-w-[10rem] ${focusClassName}`}
        >
          {parentLogoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={parentLogoUrl}
              alt=""
              className="public-parent-logo h-7 w-auto max-w-[35vw] object-contain sm:max-w-[10rem]"
            />
          ) : (
            <span className="truncate text-sm font-medium text-slate-900">{parentSiteName}</span>
          )}
        </ParentSiteHomeLink>
        <nav
          aria-label={parentSiteName}
          className="ml-auto hidden min-w-0 flex-1 overflow-x-auto overscroll-x-contain [-ms-overflow-style:none] [scrollbar-width:none] xl:block [&::-webkit-scrollbar]:hidden"
        >
          <div className="flex w-max min-w-full items-center justify-end gap-0.5">
            {directoryLink ? (
              <Link
                href={directoryLink.href}
                aria-current={eventsLinkCurrent ? 'page' : undefined}
                className={linkClassName(eventsLinkActive)}
              >
                {directoryLink.label}
              </Link>
            ) : null}
            {desktopEntries}
          </div>
        </nav>
        {utilities}
      </div>
    </div>
  );
}
