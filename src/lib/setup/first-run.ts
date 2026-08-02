/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * First-run setup wizard (#28) — pure helpers.
 *
 * Kept dependency-free (no Prisma/Clerk imports) so the step logic, slug
 * dedup candidates, and default-date math are unit-testable without a
 * database, matching the pattern used elsewhere in this codebase (e.g.
 * `src/lib/organization.ts`) of separating pure decision logic from the
 * server actions that carry it out.
 */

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
 * Decide which step of the first-run wizard to show given persisted state.
 * The admin claim comes FIRST: every other step writes persisted state, and
 * until the claim is taken the only gate those writes have is "is signed
 * in" (see assertFirstRunOrAdmin in src/app/setup/actions.ts) — on an
 * install with open sign-up that is anyone who reaches /setup, not
 * necessarily the operator. Claiming first closes that window, and the
 * claim itself is already first-come by design (#506). `complete` means the
 * install has an admin, org identity, and at least one event — the wizard
 * has nothing left to do and the caller should redirect away.
 */
export function computeFirstRunStep(status: FirstRunStatus): FirstRunStep {
  if (!status.adminExists) return "admin";
  if (!status.hasOrgIdentity) return "org";
  if (status.eventCount === 0) return "event";
  return "complete";
}

/**
 * The client's `advanceFromServer()` (setup-client.tsx) calls this after
 * re-fetching a fresh `FirstRunStep` from the server, to decide whether to
 * redirect away (nothing left to do — including the case where an admin
 * and/or event already existed from outside the wizard's own session) or
 * show that step locally. Extracted as its own pure function so this
 * specific decision boundary — the one round-1 cross-vendor review on
 * PR #993 flagged as needing regression coverage — is unit-testable
 * without rendering the component (this repo has no component-level
 * render-test infrastructure; see STATE.md's established pattern of
 * extracting pure decision logic out of client components for exactly
 * this reason).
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
