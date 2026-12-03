/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export function eventAccessCookieName(eventSlug: string): string {
  const safe = eventSlug.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  return `cos_evt_access_${safe}`;
}
