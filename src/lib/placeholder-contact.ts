/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Detect RFC 2606 / demo placeholder contacts so public sales surfaces
 * never render dead mailto: or example.com CTAs as live links.
 *
 * Reserved-looking values (example.com, .example, demo@…example) are
 * treated as absent for display. Organizer forms can use the same helpers
 * to reject obvious placeholders at save time.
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
export function isPlaceholderEmail(email: string | null | undefined): boolean {
  if (email == null) return true;
  const trimmed = email.trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('demo@') || lower.startsWith('test@') || lower.startsWith('noreply@example')) {
    // demo@ on a reserved domain is definitely placeholder; demo@real.com is allowed
    const host = hostFromEmail(lower);
    if (!host || isReservedHost(host)) return true;
  }
  const host = hostFromEmail(lower);
  if (!host) return true;
  return isReservedHost(host);
}

/** True when a website/URL is missing or points at example.com / RFC 2606 hosts. */
export function isPlaceholderUrl(url: string | null | undefined): boolean {
  if (url == null) return true;
  const trimmed = url.trim();
  if (!trimmed) return true;
  const host = hostFromUrlOrHost(trimmed);
  if (!host) return true;
  return isReservedHost(host);
}

/**
 * Return a live contact email or null when the value is absent/placeholder.
 * Use for public mailto CTAs and PDF contact lines.
 */
export function publicContactEmail(email: string | null | undefined): string | null {
  if (isPlaceholderEmail(email)) return null;
  return email!.trim();
}

/**
 * Return a live website URL or null when the value is absent/placeholder.
 * Use for "Visit website" CTAs.
 */
export function publicWebsiteUrl(url: string | null | undefined): string | null {
  if (isPlaceholderUrl(url)) return null;
  const trimmed = url!.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}
