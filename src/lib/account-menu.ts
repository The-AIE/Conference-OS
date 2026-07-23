/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared, role-aware account menu for Clerk UserButton menus across the
 * marketing homepage, admin layout, and public event layout (#307).
 *
 * Pure config — no React — so unit tests can assert labels/hrefs without
 * mounting Clerk. Partner role is intentionally omitted (product decision).
 */

export type AccountMenuItem = {
  /** Stable key for React and tests */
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
 * Build the account-menu links for a Clerk `publicMetadata.role` value.
 * Unknown / missing role → attendee baseline (Profile, My events, Help only).
 */
export function getAccountMenuItems(
  role: string | null | undefined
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
    case "sponsor":
      // "Sponsor-linked" in the product sense: Clerk role is sponsor
      // (dashboard already fans sponsors to /sponsor).
      items.push({
        id: "sponsor",
        label: "Sponsor portal",
        href: "/sponsor",
      });
      break;
    case "reviewer":
      items.push({
        id: "reviewer",
        label: "Reviewer queue",
        href: "/reviewer",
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
  return items;
}
