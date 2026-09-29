/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Committed employer marks for the PLACE town panel (#2100).
 * Keyed by the host of an organization's sourceHref, with a leading
 * `www.` removed and every other subdomain kept. The renderer requests
 * a file only when the host is in this set, so a missing mark is text.
 * tests/unit/org-marks.test.ts fails if this set and public/org-marks disagree.
 *
 * A wordmark already spells the name, so the panel shows the logo only.
 * A symbol does not, so the name stays visible beside it.
 */

export type OrgMarkKind = 'wordmark' | 'symbol';

/** Domain → kind. A file exists at public/org-marks/<domain>.svg for each key. */
export const ORG_MARK_KINDS = {
  'advanceautoparts.com': 'wordmark',
  'amgen.com': 'wordmark',
  'bandwidth.com': 'wordmark',
  'basf.com': 'wordmark',
  'db.com': 'symbol',
  'dukehealth.org': 'wordmark',
  'epicgames.com': 'symbol',
  'fidelity.com': 'wordmark',
  'fujifilmdiosynth.com': 'wordmark',
  'ibm.com': 'wordmark',
  'iqvia.com': 'wordmark',
  'labcorp.com': 'wordmark',
  'lenovo.com': 'wordmark',
  'martinmarietta.com': 'wordmark',
  'metlife.com': 'wordmark',
  'ncsecu.org': 'wordmark',
  'redhat.com': 'symbol',
  'syngenta.com': 'wordmark',
  'unchealth.org': 'wordmark',
  'wakemed.org': 'wordmark',
  'wolfspeed.com': 'wordmark',
} as const satisfies Record<string, OrgMarkKind>;

/** Domains that have a file at public/org-marks/<domain>.svg. */
export const ORG_MARK_DOMAINS: ReadonlySet<string> = new Set(Object.keys(ORG_MARK_KINDS));

/**
 * Host used to look up a mark. `www.` is stripped once; other subdomains
 * stay, so `jobs.fidelity.com` does not borrow `fidelity.com`. Invalid or
 * missing URLs have no host.
 */
export function orgMarkDomain(sourceHref: string | null | undefined): string | null {
  if (typeof sourceHref !== 'string') return null;
  const trimmed = sourceHref.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  let host = url.hostname.toLowerCase();
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (host.startsWith('www.')) host = host.slice(4);
  if (!host.includes('.')) return null;
  return host;
}

function kindForDomain(domain: string): OrgMarkKind | null {
  if (!Object.hasOwn(ORG_MARK_KINDS, domain)) return null;
  return ORG_MARK_KINDS[domain as keyof typeof ORG_MARK_KINDS];
}

/** Wordmark, symbol, or null when this organization has no committed mark. */
export function orgMarkKind(sourceHref: string | null | undefined): OrgMarkKind | null {
  const domain = orgMarkDomain(sourceHref);
  if (!domain) return null;
  return kindForDomain(domain);
}

/** Public path of the mark, or null when this organization has none. */
export function orgMarkSrc(sourceHref: string | null | undefined): string | null {
  const domain = orgMarkDomain(sourceHref);
  if (!domain || !kindForDomain(domain)) return null;
  return `/org-marks/${domain}.svg`;
}
