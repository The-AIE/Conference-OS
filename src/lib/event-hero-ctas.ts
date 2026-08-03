/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure visibility helpers for the public event hero CTAs (#322).
 *
 * Keeps "no dead buttons" rules out of JSX so unit tests can assert them
 * without rendering the full landing page.
 */

/**
 * Whether the hero should show "Get Tickets".
 *
 * - The availability gate (`ticketCtaKind === 'hidden'`) always wins first —
 *   a custom organizer CTA may override the *destination* (label/href) but
 *   must never resurrect a closed/past/sales-closed ticket CTA. Showing a
 *   "Get Tickets" button that leads nowhere useful is worse than showing
 *   nothing.
 * - `customHeroCta` only ever overrides the *destination* (label/href),
 *   never the availability gate itself — a round-1 review fix accidentally
 *   made it bypass `hasTicketTypes` too (caught by round 3 review), which
 *   let a native custom CTA show "Get Tickets" with zero purchasable
 *   inventory. Fixed: a native-kind CTA still requires at least one
 *   purchasable TicketType whether or not it has a custom label/href.
 * - External third-party ticket URLs do not depend on local TicketType rows
 *   at all (there's nothing local to check), so they show whenever not
 *   hidden, custom label/href or not.
 */
export function shouldShowHeroGetTicketsCta(input: {
  /** kind from resolvePublicTicketCta (or a compatible subset). */
  ticketCtaKind: 'hidden' | 'native' | 'external';
  hasTicketTypes: boolean;
  customHeroCta: boolean;
}): boolean {
  if (input.ticketCtaKind === 'hidden') return false;
  if (input.ticketCtaKind === 'external') return true;
  return input.hasTicketTypes;
}

/**
 * Whether the hero should show "Submit a Talk".
 * Only while CFP is open for this event type / event flags.
 */
export function shouldShowHeroSubmitTalkCta(input: {
  cfpOpen: boolean;
}): boolean {
  return input.cfpOpen === true;
}

/**
 * Format label for EventFormat enum values shown in hero meta.
 * "In person" / "Virtual" / "Hybrid" (sentence case, spaces).
 */
export function formatEventFormatLabel(eventFormat: string): string {
  const raw = eventFormat.replace(/_/g, ' ').trim().toLowerCase();
  if (!raw) return 'In person';
  // Title-case first letter of the phrase only (In person, not In Person).
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

/**
 * Hero supporting meta: conference name always; date + format when present.
 * Returns a compact list of non-empty chips for the eyebrow row.
 */
export function buildHeroMetaChips(input: {
  eventName: string;
  dateRange: string | null | undefined;
  eventFormatLabel: string | null | undefined;
}): string[] {
  const chips: string[] = [];
  const name = input.eventName?.trim();
  if (name) chips.push(name);
  const date = input.dateRange?.trim();
  if (date) chips.push(date);
  const format = input.eventFormatLabel?.trim();
  if (format) chips.push(format);
  return chips;
}
