/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Route successful newsletter subscriptions from /api/subscribe and NewsletterSignupForm to the
 * selected Beehiiv flow, while registration sync applies signup-flow:<flowId> tags without
 * redirecting checkout. Missing flow selection leaves plain subscribe/sync and never blocks
 * registration; this pure transform has no database or environment access and no community-join
 * entry point.
 */

export interface SignupRoutingConfig {
  /**
   * Beehiiv signup flow whose first step a subscriber is redirected to
   * immediately after a successful `/api/subscribe` for THIS event.
   * `undefined` means no redirect — plain inline confirmation.
   */
  newsletterBoxSignupFlowId?: string;
  /**
   * Apply a configured registration signup-flow id as subscription tags without redirecting checkout.
   * Undefined leaves plain subscribe/sync.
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
 * Reconstruct only recognized valid routing fields into a fresh object, returning undefined when
 * none survive. Never return the original input, which could carry unchecked extra properties past
 * validation.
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
