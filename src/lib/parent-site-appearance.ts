/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
