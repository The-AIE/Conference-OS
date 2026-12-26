'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * Share role-aware account actions across homepage, admin, and event navigation so users find the
 * same profile, events, help, and role portals everywhere. Partner links are intentionally
 * excluded.
 */

import { UserButton, useUser } from '@clerk/nextjs';
import {
  ArrowLeftRight,
  Mic2,
  Building2,
  CalendarDays,
  ClipboardList,
  HelpCircle,
  LayoutDashboard,
  UserRound,
} from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { readAccountPortalsAction } from '@/app/(public)/profile/portal-actions';
import { getAccountMenuItems, type PortalDestination } from '@/lib/account-menu';

const ICONS: Record<string, ReactNode> = {
  profile: <UserRound className="h-4 w-4" />,
  dashboard: <CalendarDays className="h-4 w-4" />,
  help: <HelpCircle className="h-4 w-4" />,
  organizer: <LayoutDashboard className="h-4 w-4" />,
  speaker: <Mic2 className="h-4 w-4" />,
  sponsor: <Building2 className="h-4 w-4" />,
  reviewer: <ClipboardList className="h-4 w-4" />,
};

function AccountControls({ accountId, role }: { accountId: string; role?: string }) {
  const [links, setLinks] = useState<PortalDestination[]>([]);
  const switcher = useId();
  const pathname = usePathname();
  const request = useRef(0);
  const refresh = useCallback(() => {
    const current = ++request.current;
    void readAccountPortalsAction(accountId).catch(() => []).then(result => {
      if (request.current === current) setLinks(result);
    });
  }, [accountId]);

  useEffect(() => {
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    return () => {
      ++request.current;
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', refresh);
    };
  }, [refresh, pathname]);

  const items = getAccountMenuItems(role, links);
  return (
    <div className="flex items-center gap-2" onClickCapture={refresh}>
      {links.length > 1 && (
        <>
          <button
            type="button"
            popoverTarget={switcher}
            title="Switch portal"
            aria-label="Switch portal"
            className="inline-flex min-h-10 min-w-10 items-center justify-center gap-2 rounded-lg px-2 text-sm font-medium hover:bg-gray-500/10"
          >
            <ArrowLeftRight size={17} aria-hidden="true" />
            <span className="hidden lg:inline">Switch portal</span>
          </button>
          <nav id={switcher} popover="auto" aria-label="Portals"
            className="fixed inset-auto top-16 right-3 m-0 max-h-[75dvh] w-[min(22rem,calc(100vw-1.5rem))] overflow-y-auto rounded-xl border border-gray-200 bg-white p-2 text-gray-900 shadow-xl">
            <p className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-gray-600">Switch portal</p>
            {links.map(link => (
              <a key={link.href} href={link.href}
                className="flex items-center gap-3 rounded-lg px-3 py-3 text-sm font-medium hover:bg-blue-50 focus-visible:bg-blue-50">
                <span className="shrink-0">{ICONS[link.kind]}</span>
                <span className="min-w-0 [overflow-wrap:anywhere]">{link.label}</span>
              </a>
            ))}
          </nav>
        </>
      )}
      {/* Clerk discovers only direct MenuItems children. */}
      <UserButton userProfileMode="navigation" userProfileUrl="/profile">
        <UserButton.MenuItems>
          {items.map(item => (
            <UserButton.Link
              key={item.href}
              label={item.label}
              href={item.href}
              labelIcon={ICONS[item.id] ?? <UserRound className="h-4 w-4" />}
            />
          ))}
        </UserButton.MenuItems>
      </UserButton>
    </div>
  );
}

export function AccountUserButton() {
  const { user, isLoaded, isSignedIn } = useUser();
  if (!isLoaded || !isSignedIn || !user) return null;
  const role = user.publicMetadata.role;
  return <AccountControls key={user.id} accountId={user.id} role={typeof role === 'string' ? role : undefined} />;
}
