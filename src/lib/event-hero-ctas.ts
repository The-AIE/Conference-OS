/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Keep hero action availability in pure helpers so tests can enforce the absence of dead buttons
 * without rendering the full page.
 */

/**
 * Hide ticket actions whenever availability is hidden, and require purchasable local inventory for
 * native checkout even with a custom destination. External checkout needs no local TicketType rows,
 * while custom actions may change destinations but never bypass availability.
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
