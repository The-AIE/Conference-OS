'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Mail, BellPlus } from 'lucide-react';
import { ParentSiteBar } from '@/components/parent-site-header';
import { ConditionalUserButton } from '@/components/clerk-provider-wrapper';
import { ContextualHelpPanel } from '@/components/contextual-help-panel';
import { SearchForm } from '@/components/search-form';
import { SearchToggle } from '@/components/search-toggle';
import { splitParentBarIcons, type PublicFamilyNav } from '@/lib/public-header-nav';
import type { NavEntry } from '@/lib/public-event-nav';
import type { VisualTemplateId } from '@/lib/visual-templates';
import type { SiteChromeConfig } from '@/lib/site-chrome-config';
import { NavAnchor, DesktopNavEntries } from './public-layout-navigation';
import { parentBarFocusClass, parentBarLinkClass } from './public-navigation-styles';

export function PublicFamilySiteBar({
  family, pathname, eventSlug, directoryLink, entries, visualTemplate,
}: {
  family: PublicFamilyNav;
  pathname: string;
  eventSlug: string;
  directoryLink: SiteChromeConfig['header']['directoryLink'];
  entries: readonly NavEntry[];
  visualTemplate: VisualTemplateId;
}) {
  // Desktop contact/subscribe icons retain labelled links in the mobile menu.
  const { links: parentTextEntries, icons: parentIconEntries } = splitParentBarIcons(entries);
  return (
  <ParentSiteBar
    parentSiteUrl={family.parentSiteUrl}
    parentSiteName={family.parentSiteName}
    parentLogoUrl={family.parentLogoUrl}
    eventsLinkCurrent={directoryLink ? pathname === directoryLink.href : false}
    eventsLinkActive={pathname === '/' || pathname === '/past-events' || Boolean(eventSlug)}
    directoryLink={directoryLink}
    linkClassName={parentBarLinkClass}
    focusClassName={parentBarFocusClass}
    desktopEntries={<DesktopNavEntries entries={parentTextEntries} pathname={pathname} template={visualTemplate} idPrefix="parent-nav-group" tone="parent" />}
    utilities={
      <div className="public-parent-utilities ml-auto flex shrink-0 items-center gap-1 sm:gap-2 xl:ml-2" data-testid="parent-site-utilities">
        {parentIconEntries.map((entry) => {
          const Icon = entry.icon === 'contact' ? Mail : BellPlus;
          return (
            <NavAnchor
              key={`${entry.href}:${entry.label}`}
              href={entry.href}
              external={entry.external}
              aria-label={entry.label}
              title={entry.label}
              className={`hidden min-h-11 min-w-11 items-center justify-center rounded-md text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 sm:inline-flex ${parentBarFocusClass}`}
            >
              <Icon className="size-5" aria-hidden="true" />
            </NavAnchor>
          );
        })}
        <SearchForm
          action="/search"
          placeholder="Search"
          variant="public"
          compact
          enableShortcut
          className="hidden w-48 xl:flex"
        />
        <SearchToggle
          action="/search"
          placeholder="Search"
          variant="public"
          headerTone="light"
          className="public-parent-search hidden sm:inline-flex xl:hidden"
        />
        <ContextualHelpPanel headerTone="light" iconOnly />
        <ConditionalUserButton
          signInClassName={`inline-flex min-h-11 items-center rounded-md px-2 text-sm font-medium whitespace-nowrap text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 ${parentBarFocusClass}`}
        />
      </div>
    }
  />
  );
}
