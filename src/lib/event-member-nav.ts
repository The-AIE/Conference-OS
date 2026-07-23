/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Client-safe EventMember → organizer-shell nav reachability (#446).
 *
 * Kept free of prisma / Clerk / next/headers so the event workspace shell
 * (a client component) can import it without pulling server-only modules.
 */

export type EventMemberNavRole = "OWNER" | "ADMIN" | "REVIEWER";

export type EventWorkspaceNavMode = "admin" | "demo" | "member";

/**
 * Whether an EventMember may be shown a given organizer shell nav segment.
 *
 * Must stay aligned with page-level gates: every organizer child `page.tsx`
 * still uses requireAdminOrDemoEvent, which only admits global admin or
 * demoMode — never EventMember. Returning false for every segment
 * (including `cfp`) prevents dead-end tabs. Pure REVIEWER workflow is the
 * public `/reviewer` portal via getEventCfpReviewerAccess.
 *
 * When a future PR extends page guards for OWNER/ADMIN (or a CFP-only page
 * for REVIEWER), update this function — not the shell — so nav and pages
 * cannot drift.
 */
export function isOrganizerNavReachableForEventMember(
  _role: EventMemberNavRole | null | undefined,
  _segment: string
): boolean {
  return false;
}

/**
 * Filter organizer nav registrations for the workspace access mode.
 * Admin/demo keep full (event-type-filtered) nav; members only see segments
 * that {@link isOrganizerNavReachableForEventMember} allows.
 */
export function filterOrganizerNavForWorkspaceAccess<
  T extends { segment: string },
>(
  regs: readonly T[],
  opts: {
    mode: EventWorkspaceNavMode;
    eventMemberRole?: EventMemberNavRole | null;
  }
): T[] {
  if (opts.mode !== "member") {
    return [...regs];
  }
  return regs.filter((reg) =>
    isOrganizerNavReachableForEventMember(
      opts.eventMemberRole ?? null,
      reg.segment
    )
  );
}
