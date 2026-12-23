/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Keep first-run wizard decisions pure and independent of Prisma and Clerk. */

import type { FeatureFlag } from "@/lib/event-features";

/**
 * Steps the server can derive from persisted state alone. `services` and
 * `flags` are NOT included here on purpose: they have no independent
 * persisted signal (the hardening report is always re-computable, and
 * feature flags default to "unset" indistinguishably from "visited and left
 * off"), so they are only ever reached as local, in-session forward steps
 * immediately after `event` completes — never resumed into directly by a
 * fresh page load. See setup-client.tsx's step machine for how those two
 * are sequenced after `event`.
 */
export type FirstRunStep = "admin" | "org" | "event" | "complete";

export interface FirstRunStatus {
  adminExists: boolean;
  hasOrgIdentity: boolean;
  eventCount: number;
}

/**
 * Choose the first-run step from persisted state and require the atomic admin claim before every
 * other write: until that claim, assertFirstRunOrAdmin admits any signed-in person who reaches
 * /setup on an open-signup install, not necessarily the operator. Claiming first closes that
 * window; complete means an admin, organization identity, and event already exist, so the caller
 * must redirect away.
 */
export function computeFirstRunStep(status: FirstRunStatus): FirstRunStep {
  if (!status.adminExists) return "admin";
  if (!status.hasOrgIdentity) return "org";
  if (status.eventCount === 0) return "event";
  return "complete";
}

/**
 * After advanceFromServer refetches authoritative setup state, redirect when nothing remains even
 * if the admin or event was created outside the current wizard session; otherwise show the returned
 * step locally. Keep this boundary pure so redirect-versus-render behavior is testable without
 * component rendering.
 */
export function shouldRedirectAwayFromWizard(step: FirstRunStep): boolean {
  return step === "complete";
}

/** Default end date for a quick-created event: one day after the start. */
export function defaultEventEndDate(startDate: Date): Date {
  return new Date(startDate.getTime() + 24 * 60 * 60 * 1000);
}

/**
 * Deterministic slug-dedup candidates for a base slug: `base`, `base-2`,
 * `base-3`, ... up to `max` total candidates. Pure — the caller checks each
 * candidate against the database in order and uses the first free one.
 */
export function buildSlugCandidates(base: string, max = 8): string[] {
  const safeBase = base || "event";
  const out: string[] = [safeBase];
  for (let n = 2; out.length < max; n += 1) {
    out.push(`${safeBase}-${n}`);
  }
  return out;
}

/**
 * Curated starter subset of `FEATURE_FLAGS` (src/lib/event-features.ts)
 * offered on the first-run wizard's flags step. Deliberately NOT the full
 * flag list — several existing flags are venue/format-specific
 * (`booth_traffic_toolkit`, `kiosk_checkin`, `lead_sync`) and inappropriate
 * to surface before an organizer has even configured their first event's
 * format. This list is broadly applicable regardless of event type. All
 * default OFF, matching the "missing = off" contract in event-features.ts;
 * organizers can enable the rest later from the event's own settings once
 * that surface exists (tracked separately — event-features.ts today has no
 * organizer-facing toggle UI at all, this wizard step is the first one).
 */
export const STARTER_FEATURE_FLAGS: ReadonlyArray<{
  flag: FeatureFlag;
  label: string;
  description: string;
}> = [
  {
    flag: "attendee_directory",
    label: "Attendee directory",
    description:
      "Opt-in profile directory so attendees can find and message each other.",
  },
  {
    flag: "testimonials",
    label: "Testimonials",
    description: "Collect and showcase attendee testimonials on the event page.",
  },
  {
    flag: "community_partners",
    label: "Community partners",
    description: "A partners/co-hosts section on the public event page.",
  },
  {
    flag: "gamification",
    label: "Gamification",
    description: "Points and leaderboards to drive attendee engagement.",
  },
  {
    flag: "chatbot",
    label: "AI chat assistant",
    description: "An AI assistant attendees can ask event questions.",
  },
];
