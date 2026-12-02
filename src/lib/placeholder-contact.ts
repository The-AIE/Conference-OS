/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Detect RFC 2606 / demo placeholder contacts so public sales surfaces
 * never render placeholder contacts as live links on ordinary events.
 *
 * Reserved-looking values (example.com, .example, demo@…example) are
 * treated as absent for display. Organizer forms can use the same helpers
 * to reject obvious placeholders at save time.
 * Known seeded demo events may explicitly display their reserved fictional
 * .example.invalid contacts. Context must come from the database, never input.
 */

const RFC2606_HOSTS = new Set([
  'example.com',
  'example.net',
  'example.org',
  'example.edu',
  'test',
  'invalid',
  'localhost',
]);

const RFC2606_TLDS = new Set(['example', 'test', 'invalid', 'localhost']);

export type DemoContactEvent = { slug?: string; seedBatch?: string | null; demoMode?: boolean | null } | null | undefined;

function isDemoFixtureHost(host: string, event: DemoContactEvent): boolean {
  if (!host.endsWith('.example.invalid') || !event?.seedBatch || event.demoMode !== true) return false;
  if (event.slug !== 'ai-space-jam' && event.slug !== 'orbital-summit-2026') return false;
  // Only the corresponding seeder's canonical provenance shape qualifies.
  // The shared contact helpers remain browser-safe (the seeder imports crypto).
  const prefix = `seed-${event.slug}:`;
  return event.seedBatch.startsWith(prefix) && /^\d{8}T\d{6}Z:[0-9a-f]{8}$/.test(event.seedBatch.slice(prefix.length));
}

function hostFromEmail(email: string): string | null {
  const at = email.lastIndexOf('@');
  if (at < 0) return null;
  return email.slice(at + 1).toLowerCase().trim() || null;
}

function hostFromUrlOrHost(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
    const u = new URL(withScheme);
    return u.hostname.toLowerCase().replace(/\.$/, '') || null;
  } catch {
    // bare host or path-ish string
    const host = raw
      .replace(/^https?:\/\//i, '')
      .split('/')[0]
      ?.split('?')[0]
      ?.toLowerCase()
      .replace(/\.$/, '');
    return host || null;
  }
}

function isReservedHost(host: string): boolean {
  if (RFC2606_HOSTS.has(host)) return true;
  if (host.endsWith('.example.com') || host.endsWith('.example.net') || host.endsWith('.example.org')) {
    return true;
  }
  const tld = host.split('.').pop() ?? '';
  if (RFC2606_TLDS.has(tld)) return true;
  // Subdomains of reserved single-label TLDs (e.g. ai-space-jam.example)
  if (host.endsWith('.example') || host.endsWith('.test') || host.endsWith('.invalid') || host.endsWith('.localhost')) {
    return true;
  }
  return false;
}

/** True when an email is missing or an obvious placeholder (demo@…example, @example.com). */
export function isPlaceholderEmail(email: string | null | undefined, event?: DemoContactEvent): boolean {
  if (email == null) return true;
  const trimmed = email.trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('demo@') || lower.startsWith('test@') || lower.startsWith('noreply@example')) {
    // Demo prefixes follow the same event-scoped placeholder policy.
    const host = hostFromEmail(lower);
    if (!host || (isReservedHost(host) && !isDemoFixtureHost(host, event))) return true;
  }
  const host = hostFromEmail(lower);
  if (!host) return true;
  return isReservedHost(host) && !isDemoFixtureHost(host, event);
}

/** True when a website/URL is missing or points at example.com / RFC 2606 hosts. */
export function isPlaceholderUrl(url: string | null | undefined, event?: DemoContactEvent): boolean {
  if (url == null) return true;
  const trimmed = url.trim();
  if (!trimmed) return true;
  const host = hostFromUrlOrHost(trimmed);
  if (!host) return true;
  return isReservedHost(host) && !isDemoFixtureHost(host, event);
}

/**
 * Return a contact email or null when absent/placeholder; identified demo
 * events may explicitly retain their reserved fictional contact.
 * Use for public mailto CTAs and PDF contact lines.
 */
export function publicContactEmail(email: string | null | undefined, event?: DemoContactEvent): string | null {
  if (isPlaceholderEmail(email, event)) return null;
  return email!.trim();
}

/**
 * Return a website URL or null when absent/placeholder, with the same explicit
 * exception for identified demo events' reserved fictional destinations.
 * Use for "Visit website" CTAs.
 */
export function publicWebsiteUrl(url: string | null | undefined, event?: DemoContactEvent): string | null {
  if (isPlaceholderUrl(url, event)) return null;
  const trimmed = url!.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}
