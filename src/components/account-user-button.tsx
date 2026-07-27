'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * Shared Clerk UserButton with role-aware custom MenuItems (#307).
 * Used by homepage nav, admin layout, and public event layout so signed-in
 * users get the same Profile / My events / Help / role-portal links
 * everywhere. Partner role is intentionally not included.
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
export function AccountMenuItems() {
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
 * Drop-in UserButton with the shared account menu.
 * "Manage account" navigates to the embedded full <UserProfile /> on
 * /profile instead of opening Clerk's limited modal popup (#747).
 */
export function AccountUserButton() {
  return (
    <UserButton userProfileMode="navigation" userProfileUrl="/profile">
      <AccountMenuItems />
    </UserButton>
  );
}
