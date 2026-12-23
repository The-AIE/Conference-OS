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
  Building2,
  CalendarDays,
  ClipboardList,
  HelpCircle,
  LayoutDashboard,
  UserRound,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { getAccountMenuItems } from '@/lib/account-menu';

const ICONS: Record<string, ReactNode> = {
  profile: <UserRound className="h-4 w-4" />,
  dashboard: <CalendarDays className="h-4 w-4" />,
  help: <HelpCircle className="h-4 w-4" />,
  organizer: <LayoutDashboard className="h-4 w-4" />,
  sponsor: <Building2 className="h-4 w-4" />,
  reviewer: <ClipboardList className="h-4 w-4" />,
};

/** Custom MenuItems driven by Clerk publicMetadata.role. */
function AccountMenuItems() {
  const { user } = useUser();
  const role = (user?.publicMetadata as { role?: string } | undefined)?.role;
  const items = getAccountMenuItems(role);

  return (
    <UserButton.MenuItems>
      {items.map((item) => (
        <UserButton.Link
          key={item.id}
          label={item.label}
          href={item.href}
          labelIcon={ICONS[item.id] ?? <UserRound className="h-4 w-4" />}
        />
      ))}
    </UserButton.MenuItems>
  );
}

/**
 * Navigate Manage account to the full embedded UserProfile at /profile so users can access settings
 * beyond Clerk's popup.
 */
export function AccountUserButton() {
  return (
    <UserButton userProfileMode="navigation" userProfileUrl="/profile">
      <AccountMenuItems />
    </UserButton>
  );
}
