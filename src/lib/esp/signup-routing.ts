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
 * Scope this iteration: only the "newsletter box" entry point
 * (`/api/subscribe`, `<NewsletterSignupForm>`) is wired end-to-end — it is
 * the only one of the three with an already-existing, reachable public
 * code path today. "Registration opt-in" (checkout-time consent, part of
 * #20's Tier-C checkout-compliance build) and "community join" (Beehiiv
 * Community itself, B36) don't have an equivalent existing entry point to
 * attach routing to yet; adding a key here for either would be UI for a
 * feature that doesn't exist. Tracked as explicit follow-up scope, not
 * silently dropped — see the issue this ships against.
 *
 * Deliberately NOT `server-only`: like field-mapping.ts, this is a pure
 * data transform reusable from both server actions and (if ever needed) a
 * client-side preview, with zero DB/env access of its own.
 */

export interface SignupRoutingConfig {
  /**
   * The Beehiiv signup flow whose first step a subscriber is redirected to
   * immediately after a successful `/api/subscribe` call for THIS event
   * (i.e. the public "stay in the loop" newsletter box). `undefined` means
   * no redirect — the existing "You're subscribed!" inline confirmation
   * stays unchanged.
   */
  newsletterBoxSignupFlowId?: string;
}

/**
 * A canonicalizing PARSER, not a boolean predicate paired with "trust the
 * original input" (this campaign's established #80-review lesson: a
 * validator that only checks shape and then preserves the raw value lets
 * any OTHER property on that same object ride along unexamined). Returns a
 * freshly-constructed object containing only the one field this codebase
 * recognizes, or `undefined` when there is nothing valid to keep — never
 * the original `value` reference.
 */
export function reconstructSignupRoutingConfig(
  value: unknown,
): SignupRoutingConfig | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const raw = value as Record<string, unknown>;
  const flowId = raw.newsletterBoxSignupFlowId;

  if (typeof flowId === "string" && flowId.trim()) {
    return { newsletterBoxSignupFlowId: flowId.trim() };
  }

  return undefined;
}
