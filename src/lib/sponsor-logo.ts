/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Public sponsor-logo resolution (#718).
 *
 * Seeded demo data (and some stale EventSponsor rows) store DiceBear
 * "shapes" geometric placeholders as logoUrl. Those must never reach the
 * public sponsors wall or event-landing strip — fall back to a hand-designed
 * Space Jam mark when we have one, otherwise the clean company-name
 * wordmark treatment already used when logoUrl is null.
 *
 * Real uploaded / self-hosted logos pass through unchanged. No schema.
 */

/** Hand-designed SVG lockups under public/sponsors/space-jam/ (AI Space Jam). */
const HAND_DESIGNED_SPONSOR_LOGO_SLUGS = new Set([
  "mars-colonization-project",
  "helios-dynamics",
  "kepler-intelligence",
  "zenith-aerospace",
  "nova-foundry",
  "parsec-ventures",
  "cygnus-robotics",
  "aether-compute",
  "redshift-research",
  "meridian-space-systems",
  "orbital-freight-co",
  "andromeda-galaxy-chamber-of-commerce",
  "the-europa-institute",
  "starbound-collective",
]);

const HAND_DESIGNED_SPONSOR_LOGO_BASE = "/sponsors/space-jam";

function nonBlank(value?: string | null): string | null {
  const normalized = value?.trim();
  return normalized || null;
}

/** Slug used for public/sponsors/space-jam/{slug}.svg filenames. */
export function sponsorLogoSlug(companyName: string): string {
  return companyName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * True when the URL is empty or a DiceBear geometric/avatar placeholder.
 * Relative site paths (e.g. /sponsors/space-jam/…) are never placeholders.
 */
function isDicebearHostname(host: string): boolean {
  const h = host.toLowerCase();
  return h === "dicebear.com" || h.endsWith(".dicebear.com");
}

export function isPlaceholderSponsorLogoUrl(
  url: string | null | undefined
): boolean {
  const src = nonBlank(url);
  if (!src) return true;
  // Same-origin site paths only — protocol-relative //host/... is NOT local.
  if (src.startsWith("/") && !src.startsWith("//")) return false;

  try {
    // Protocol-relative URLs need a base for the WHATWG URL parser.
    const parsed = src.startsWith("//")
      ? new URL(`https:${src}`)
      : new URL(src);
    return isDicebearHostname(parsed.hostname);
  } catch {
    // Malformed absolute-looking strings still carrying the host.
    return /(?:^|\/\/)(?:[\w.-]+\.)?dicebear\.com\b/i.test(src);
  }
}

/** Hand-designed local path for a known demo sponsor, else null. */
export function handDesignedSponsorLogoPath(
  companyName: string | null | undefined
): string | null {
  const name = nonBlank(companyName);
  if (!name) return null;
  const slug = sponsorLogoSlug(name);
  if (!HAND_DESIGNED_SPONSOR_LOGO_SLUGS.has(slug)) return null;
  return `${HAND_DESIGNED_SPONSOR_LOGO_BASE}/${slug}.svg`;
}

/**
 * Resolve the URL that public sponsor surfaces should render.
 *
 * - Real / uploaded / self-hosted logos → unchanged
 * - Empty or DiceBear placeholder → hand-designed Space Jam mark if known
 * - Otherwise → null (caller renders company-name wordmark)
 */
export function resolvePublicSponsorLogoUrl(input: {
  logoUrl?: string | null;
  companyName?: string | null;
}): string | null {
  const raw = nonBlank(input.logoUrl);
  if (raw && !isPlaceholderSponsorLogoUrl(raw)) {
    return raw;
  }
  return handDesignedSponsorLogoPath(input.companyName);
}
