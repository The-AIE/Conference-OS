/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Beehiiv signup-flow routing for onboarding entry points (#79, backlog
 * B38: "the organizer picks which Beehiiv signup flow/form drives a given
 * entry point — registration opt-in, newsletter box on the event site,
 * community join").
 *
 * Entry points wired end-to-end:
 * - **Newsletter box** (`/api/subscribe`, `<NewsletterSignupForm>`): after a
 *   successful subscribe, redirect to the chosen flow's first step URL.
 * - **Registration** (ESP outbound sync via `syncRegistration`): when a
 *   registration is pushed to Beehiiv, apply a stable tag
 *   `signup-flow:<flowId>` so Beehiiv automations/signup sequences can pick
 *   the subscriber up without a post-checkout redirect. No flow selected →
 *   plain subscribe/sync (never blocks registration).
 *
 * "Community join" (Beehiiv Community, B36) still has no reachable COS entry
 * point — intentionally not configured here.
 *
 * Deliberately NOT `server-only`: pure data transform reusable from server
 * actions and unit tests, with zero DB/env access of its own.
 */

export interface SignupRoutingConfig {
  /**
   * Beehiiv signup flow whose first step a subscriber is redirected to
   * immediately after a successful `/api/subscribe` for THIS event.
   * `undefined` means no redirect — plain inline confirmation.
   */
  newsletterBoxSignupFlowId?: string;
  /**
   * Beehiiv signup flow associated with registration → ESP sync (#79).
   * Applied as tags on the subscription (never a hard redirect after
   * checkout). `undefined` means plain subscribe/sync only.
   */
  registrationSignupFlowId?: string;
}

/**
 * Stable Beehiiv tags applied when a registration is synced and a
 * registration signup flow is configured. Organizers map these tags to
 * automations inside Beehiiv; ConferenceOS does not run welcome sequences.
 */
export function registrationSignupFlowTags(
  flowId: string | null | undefined,
): string[] {
  const id = typeof flowId === "string" ? flowId.trim() : "";
  if (!id) return [];
  return [`signup-flow:${id}`, "registration-opt-in"];
}

/**
 * A canonicalizing PARSER, not a boolean predicate paired with "trust the
 * original input" (this campaign's established #80-review lesson: a
 * validator that only checks shape and then preserves the raw value lets
 * any OTHER property on that same object ride along unexamined). Returns a
 * freshly-constructed object containing only the recognized fields, or
 * `undefined` when there is nothing valid to keep — never the original
 * `value` reference.
 */
export function reconstructSignupRoutingConfig(
  value: unknown,
): SignupRoutingConfig | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const raw = value as Record<string, unknown>;
  const out: SignupRoutingConfig = {};

  const newsletter = raw.newsletterBoxSignupFlowId;
  if (typeof newsletter === "string" && newsletter.trim()) {
    out.newsletterBoxSignupFlowId = newsletter.trim();
  }

  const registration = raw.registrationSignupFlowId;
  if (typeof registration === "string" && registration.trim()) {
    out.registrationSignupFlowId = registration.trim();
  }

  if (!out.newsletterBoxSignupFlowId && !out.registrationSignupFlowId) {
    return undefined;
  }
  return out;
}
