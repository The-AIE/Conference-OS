/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Role-aware profile page sections (#280).
 *
 * Pure config — no React, no Prisma — so unit tests can assert which portal
 * links and always-on sections appear for each Clerk `publicMetadata.role`
 * without mounting the page. Role-specific portals are linked out; they are
 * not re-implemented on /profile.
 *
 * Everyone always gets identity + about (editable UserProfile fields) + a
 * registrations/tickets summary. Role extras are additive.
 */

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
  /** Stable key for React and tests */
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
  speaker: [
    {
      id: "speaker",
      title: "Speaker",
      description:
        "CFP submissions, acceptance status, and session logistics live in the speaker portal.",
      href: "/speaker",
      ctaLabel: "Open speaker portal",
    },
  ],
  sponsor: [
    {
      id: "sponsor",
      title: "Sponsor",
      description:
        "Company sponsorships, booth benefits, and assets live in the sponsor portal.",
      href: "/sponsor",
      ctaLabel: "Open sponsor portal",
    },
  ],
  reviewer: [
    {
      id: "reviewer",
      title: "Reviewer",
      description:
        "Assigned CFP submissions and your scoring queue live in the reviewer portal.",
      href: "/reviewer",
      ctaLabel: "Open review queue",
    },
  ],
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

/**
 * Build ordered profile sections for a Clerk `publicMetadata.role` value.
 * Unknown / missing role → attendee baseline (always-on sections only).
 */
export function getProfileRoleSections(
  role: string | null | undefined
): ProfileRoleSection[] {
  const extras = role ? ROLE_EXTRAS[role] ?? [] : [];
  return [...ALWAYS_ON, ...extras];
}

/**
 * Role-portal link sections only (excludes always-on identity/about/tickets).
 * Handy for the page when rendering CTA cards separately from form + tickets.
 */
export function getProfilePortalSections(
  role: string | null | undefined
): ProfileRoleSection[] {
  return getProfileRoleSections(role).filter((s) => Boolean(s.href));
}

/** True when the role is treated as attendee baseline (no portal extras). */
export function isAttendeeBaselineRole(
  role: string | null | undefined
): boolean {
  return getProfilePortalSections(role).length === 0;
}
