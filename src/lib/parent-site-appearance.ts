/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Parent branding is independent of an event's visual template. */
export function isAllThingsAiParent(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      ['allthingsai.org', 'www.allthingsai.org', 'staging.allthingsai.org'].includes(url.hostname);
  } catch {
    return false;
  }
}
