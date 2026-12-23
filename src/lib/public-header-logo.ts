/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

function nonBlank(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Prefer the event logo, then the organization logo. Return null when neither exists so public
 * pages use a text name rather than the backend ConferenceOS product mark.
 */
export function resolvePublicHeaderLogo(input: {
  eventLogo?: string | null;
  orgLogo?: string | null;
}): string | null {
  return nonBlank(input.eventLogo) ?? nonBlank(input.orgLogo);
}
