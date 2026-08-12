/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Normalize organizer-configured click-out destinations.
 *
 * These URLs are rendered on public pages, so accept only absolute HTTPS
 * destinations without embedded credentials. The returned URL is canonical
 * and safe to place in an anchor href; null means invalid or absent.
 */
export function normalizeKarmaTargetUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function requireKarmaTargetUrl(value: unknown): string {
  const normalized = normalizeKarmaTargetUrl(value);
  if (!normalized) {
    throw new Error('targetUrl must be an absolute HTTPS URL without credentials');
  }
  return normalized;
}
