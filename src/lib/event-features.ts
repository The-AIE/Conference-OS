/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Product feature flags (schema-delta §Y).
 *
 * Stored on `Event.features` as a JSON map of flag key → boolean.
 * Missing flag / missing map / null = **off** (privacy- and product-safe).
 * Env vars still gate *capability* (doctor/bootstrap); these flags gate
 * *product exposure* in UI and server routes.
 */

/** Known product feature flag keys. Extend as new flags ship. */
export const FEATURE_FLAGS = [
  'sms_suite',
  'attendee_directory',
  'photo_sharing',
  'testimonials',
  'booth_picker',
  'booth_traffic_toolkit',
  'kiosk_checkin',
  'chatbot',
  'campaign_pages',
  'community_partners',
  'group_registration',
  'incident_reporting',
  'gamification',
  'lead_sync',
  'meetup_feed',
  /**
   * #786 virtual link-only mode. **Default ON** when missing — use
   * `isVirtualLinkOnlyMode()` from `@/lib/virtual-link-only`, not
   * `isFeatureEnabled` (which treats missing as off).
   */
  'virtual_link_only',
] as const;

export type FeatureFlag = (typeof FEATURE_FLAGS)[number];

export const ATTENDEE_DIRECTORY_FLAG: FeatureFlag = 'attendee_directory';

export type EventFeatureSource = {
  features?: unknown;
};

/**
 * Parse an Event.features JSON blob into a plain string→boolean map.
 * Non-objects and non-boolean values are ignored (treated as off).
 */
export function parseEventFeatures(raw: unknown): Record<string, boolean> {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof key !== 'string' || !key.trim()) continue;
    if (typeof value === 'boolean') {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Server-side gate: is the named product feature enabled for this event?
 * Default off when unset.
 */
export function isFeatureEnabled(
  event: EventFeatureSource | null | undefined,
  flag: FeatureFlag | string
): boolean {
  if (!event) return false;
  const map = parseEventFeatures(event.features);
  return map[flag] === true;
}

/**
 * Merge a partial features update onto an existing map (for organizer toggles).
 * Only boolean values are written; unknown keys are allowed so new flags can
 * land without a code deploy of the allowlist.
 */
export function mergeEventFeatures(
  existing: unknown,
  patch: Record<string, boolean>
): Record<string, boolean> {
  const base = parseEventFeatures(existing);
  for (const [key, value] of Object.entries(patch)) {
    if (typeof key !== 'string' || !key.trim()) continue;
    if (typeof value !== 'boolean') continue;
    base[key] = value;
  }
  return base;
}
