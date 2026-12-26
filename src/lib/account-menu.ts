/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Share pure, role-aware Clerk account-menu configuration across the homepage, admin layout, and
 * public event layout so labels and links can be tested without mounting Clerk. Omit the partner
 * role by product design.
 */

export type PortalDestination = {
  kind: "speaker" | "sponsor" | "reviewer";
  label: string;
  href: string;
};

export type AccountMenuItem = {
  /** Icon family. Use href as the unique key. */
  id: string;
  label: string;
  href: string;
};

const BASE_ITEMS: AccountMenuItem[] = [
  { id: "profile", label: "Profile", href: "/profile" },
  { id: "dashboard", label: "My events", href: "/dashboard" },
  { id: "help", label: "Help", href: "/help" },
];

/**
 * Preserve site-role shortcuts and append only server-resolved portals.
 */
export function getAccountMenuItems(
  role: string | null | undefined,
  memberships: readonly PortalDestination[] = [],
): AccountMenuItem[] {
  const items = [...BASE_ITEMS];
  switch (role) {
    case "admin":
      items.push({
        id: "organizer",
        label: "Organizer",
        href: "/organizer",
      });
      break;
    case "checkin":
      items.push({
        id: "checkin",
        label: "Check-in",
        href: "/checkin",
      });
      break;
    default:
      break;
  }
  return [...items, ...memberships.map(({ kind, label, href }) => ({ id: kind, label, href }))];
}
