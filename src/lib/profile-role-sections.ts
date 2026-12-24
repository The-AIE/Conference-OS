/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Define role-aware profile sections without React or Prisma. Everyone receives identity, about,
 * and registration summaries; role-specific portal links are additive and remain separate from
 * /profile.
 */

import type { PortalDestination } from "./account-menu";

export type ProfileSectionId =
  | "identity"
  | "about"
  | "registrations"
  | "speaker"
  | "sponsor"
  | "reviewer"
  | "organizer"
  | "promoter"
  | "checkin";

export type ProfileRoleSection = {
  /** Section family. Each linked destination has a distinct href. */
  id: ProfileSectionId;
  /** Section heading */
  title: string;
  /** One-line description shown under the heading */
  description: string;
  /**
   * Portal/deep-link when the section is a role hub rather than inline content.
   * Always-on sections (identity, about, registrations) leave this undefined.
   */
  href?: string;
  /** CTA label when `href` is set */
  ctaLabel?: string;
};

/** Sections every signed-in user sees on /profile. */
const ALWAYS_ON: ProfileRoleSection[] = [
  {
    id: "identity",
    title: "Account",
    description:
      "Name and email come from your sign-in account and are managed there.",
  },
  {
    id: "about",
    title: "About you",
    description:
      "City, workplace, bio, social links, and photo used across ConferenceOS.",
  },
  {
    id: "registrations",
    title: "Your tickets & events",
    description:
      "Registrations and ticket types for events you have signed up for.",
  },
];

const ROLE_EXTRAS: Record<string, ProfileRoleSection[]> = {
  admin: [
    {
      id: "organizer",
      title: "Organizer",
      description:
        "Event setup, schedule, ticketing, and reports live in the organizer console.",
      href: "/organizer",
      ctaLabel: "Open organizer console",
    },
  ],
  // Product treats organizer as admin in Clerk metadata today (same as
  // account-menu / requireRole). Accept the alias if it ever appears.
  organizer: [
    {
      id: "organizer",
      title: "Organizer",
      description:
        "Event setup, schedule, ticketing, and reports live in the organizer console.",
      href: "/organizer",
      ctaLabel: "Open organizer console",
    },
  ],
  promoter: [
    {
      id: "promoter",
      title: "Promoter",
      description:
        "Campaign links and promoter tools live in the promoter portal.",
      href: "/promoter",
      ctaLabel: "Open promoter portal",
    },
  ],
  checkin: [
    {
      id: "checkin",
      title: "Onsite check-in",
      description:
        "Day-of attendee search and check-in only — no organizer workspace.",
      href: "/checkin",
      ctaLabel: "Open check-in kiosk",
    },
  ],
};

const PORTAL_CONTENT = {
  speaker: {
    description: "Follow your proposals, invitations and session plans.",
    ctaLabel: "Open speaker portal",
  },
  sponsor: {
    description: "Manage this sponsorship’s booth, benefits and team.",
    ctaLabel: "Open sponsorship",
  },
  reviewer: {
    description: "See assigned proposals and record reviews or conflicts of interest.",
    ctaLabel: "Open review queue",
  },
};

export function getProfileRoleSections(
  role: string | null | undefined,
  memberships: readonly PortalDestination[] = [],
): ProfileRoleSection[] {
  const extras = role && Object.hasOwn(ROLE_EXTRAS, role) ? ROLE_EXTRAS[role] : [];
  return [...ALWAYS_ON, ...extras, ...memberships.map(({ kind, label, href }) => ({
    id: kind, title: label, href, ...PORTAL_CONTENT[kind],
  }))];
}

export function getProfilePortalSections(
  role: string | null | undefined,
  memberships: readonly PortalDestination[] = [],
): ProfileRoleSection[] {
  return getProfileRoleSections(role, memberships).filter((s) => Boolean(s.href));
}

export function isAttendeeBaselineRole(
  role: string | null | undefined,
  memberships: readonly PortalDestination[] = [],
): boolean {
  return getProfilePortalSections(role, memberships).length === 0;
}
