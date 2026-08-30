'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReactNode } from 'react';
import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ConditionalUserButton } from '@/components/clerk-provider-wrapper';
import { ContextualHelpPanel } from '@/components/contextual-help-panel';
import { SearchForm } from '@/components/search-form';
import {
  isEventWorkspacePath,
  isSiteAdminWorkspacePath,
  isSiteNavItemActive,
  SITE_ADMIN_NAV,
} from '@/lib/admin-site-nav';
import {
  CONFERENCEOS_MARK_PATH,
  CONFERENCEOS_PRODUCT_NAME,
} from '@/lib/product-brand';
import {
  Activity,
  BookOpen,
  Bug,
  Calendar,
  MapPin,
  Menu,
  Settings,
  X,
} from 'lucide-react';

interface AdminLayoutProps {
  children: ReactNode;
}

const NAV_ICONS = {
  Events: Calendar,
  Venues: MapPin,
  'Bug reports': Bug,
  Health: Activity,
  'API Docs': BookOpen,
  'Site Admin': Settings,
} as const;

function eventSlugFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/organizer\/events\/([^/]+)/);
  if (!match) return null;
  const slug = match[1];
  // Reserved non-event segments under /organizer/events/
  if (slug === 'new') return null;
  return slug;
}

export default function AdminLayout({ children }: AdminLayoutProps) {
  const pathname = usePathname() ?? '';
  const [mobileOpen, setMobileOpen] = useState(false);
  const inEventWorkspace = isEventWorkspacePath(pathname);
  const inSiteAdminWorkspace = isSiteAdminWorkspacePath(pathname);
  const eventSlug = eventSlugFromPath(pathname);
  const searchAction = eventSlug
    ? `/organizer/events/${eventSlug}/search`
    : '/organizer/search';

  return (
    <div className="flex min-h-screen flex-col bg-gray-900 text-gray-100">
      {/* Skip link — first focusable control for keyboard users (WCAG 2.4.1) */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-gray-900 focus:shadow-lg focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-blue-500"
      >
        Skip to main content
      </a>

      {/*
        Sitewide horizontal top menu (#274), split into two rows (#654).
        Everything used to share one 56px row: brand, eight nav items, search,
        the workspace context label, help and the avatar. Below ~1500px they
        overlapped rather than reflowing. Utility controls now sit on their own
        row above, so the nav gets the full width.
      */}
      <header className="sticky top-0 z-40 border-b border-gray-700 bg-gray-800">
        {/* Row 1 — identity and utilities */}
        <div className="flex h-14 items-center gap-3 px-4 sm:px-6">
          <button
            type="button"
            className="flex min-h-11 min-w-11 items-center justify-center rounded-md text-gray-400 hover:text-gray-200 md:hidden"
            onClick={() => setMobileOpen((open) => !open)}
            aria-label={mobileOpen ? 'Close site navigation' : 'Open site navigation'}
            aria-expanded={mobileOpen}
            aria-controls="sitewide-admin-nav-mobile"
          >
            {mobileOpen ? (
              <X className="h-5 w-5" aria-hidden={true} />
            ) : (
              <Menu className="h-5 w-5" aria-hidden={true} />
            )}
          </button>

          <Link
            href="/organizer/events"
            aria-label={`${CONFERENCEOS_PRODUCT_NAME} home`}
            className="inline-flex shrink-0 items-center rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
          >
            {/*
              Product mark (#842): self-hosted under public/brand. Empty alt —
              the link aria-label is the accessible name. SITE ADMIN stays as
              the context label beside the mark.
            */}
            {/* eslint-disable-next-line @next/next/no-img-element -- static brand SVG from public/ */}
            <img
              src={CONFERENCEOS_MARK_PATH}
              alt=""
              width={28}
              height={28}
              className="h-7 w-7"
              decoding="async"
            />
          </Link>

          {/*
            The context label belongs with the brand, not wedged between search
            and help where it competed for the most contended space in the bar.
          */}
          <span className="hidden shrink-0 border-l border-gray-700 pl-3 text-xs font-medium uppercase tracking-wide text-gray-500 sm:inline">
            {inEventWorkspace ? 'Event workspace' : 'Site admin'}
          </span>

          <div className="ml-auto flex min-w-0 items-center gap-3">
            {eventSlug ? (
              <SearchForm
                action={searchAction}
                placeholder="Search event"
                variant="organizer"
                compact
                enableShortcut
                className="hidden md:flex"
              />
            ) : (
              <Link
                href="/organizer/search"
                className="hidden text-sm text-gray-300 hover:text-white sm:inline"
              >
                Search
              </Link>
            )}
            <ContextualHelpPanel />
            {/* Shared role-aware account menu from #307 */}
            <ConditionalUserButton />
          </div>
        </div>

        {/* Row 2 — the nav, with the whole width to itself */}
        <div className="hidden border-t border-gray-700/60 px-4 sm:px-6 md:block">
          <nav
            aria-label="Site administration"
            className="flex min-w-0 items-center gap-1 overflow-x-auto overscroll-x-contain py-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {SITE_ADMIN_NAV.map((item) => {
              const active = isSiteNavItemActive(pathname, item);
              const Icon = NAV_ICONS[item.label as keyof typeof NAV_ICONS];
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={`inline-flex min-h-11 items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                    active
                      ? 'bg-gray-700 text-white'
                      : 'text-gray-300 hover:bg-gray-700/70 hover:text-white'
                  }`}
                >
                  {Icon ? <Icon className="h-4 w-4 shrink-0" aria-hidden={true} /> : null}
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        {/* Mobile sitewide nav panel */}
        {mobileOpen ? (
          <nav
            id="sitewide-admin-nav-mobile"
            aria-label="Site administration"
            className="border-t border-gray-700 px-3 py-2 md:hidden"
          >
            <ul className="flex flex-col gap-1">
              {SITE_ADMIN_NAV.map((item) => {
                const active = isSiteNavItemActive(pathname, item);
                const Icon = NAV_ICONS[item.label as keyof typeof NAV_ICONS];
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => setMobileOpen(false)}
                      className={`flex min-h-11 items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                        active
                          ? 'bg-gray-700 text-white'
                          : 'text-gray-300 hover:bg-gray-700/70 hover:text-white'
                      }`}
                    >
                      {Icon ? (
                        <Icon className="h-4 w-4 shrink-0" aria-hidden={true} />
                      ) : null}
                      {item.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
        ) : null}
      </header>

      {/* Page content — event workspaces and Site Admin bring their own sidebar */}
      <main
        id="main-content"
        tabIndex={-1}
        className="flex min-h-0 flex-1 flex-col overflow-auto bg-gray-900 outline-none"
      >
        <div
          className={
            inEventWorkspace || inSiteAdminWorkspace
              ? 'flex min-h-full flex-1 flex-col'
              : 'flex-1 px-4 py-8 sm:px-6'
          }
        >
          {children}
        </div>
      </main>
    </div>
  );
}
