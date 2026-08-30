/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Parse `sponsors+<event-slug>@<receiving-domain>` recipient aliases (#1745).
 * These are operator-facing routing addresses, not customer-facing mailboxes.
 *
 * The full address is required: local-part `sponsors+<slug>` AND a domain
 * we actually receive on (same domains as SupportQueue.inboundAddress /
 * SUPPORT_INBOUND_DOMAIN). Callers must pass only To / received_for
 * delivery targets, never attacker-controlled CC.
 */

import {
  emailDomain,
  normalizeEmail,
  parseFromHeader,
} from '@/lib/support/parse';

const SPONSORS_PLUS_LOCAL = /^sponsors\+([a-z0-9](?:[a-z0-9-]{0,62}))$/i;

function allowedDomainSet(
  allowedDomains: readonly (string | null | undefined)[],
): Set<string> {
  const allowed = new Set<string>();
  for (const raw of allowedDomains) {
    const d = raw?.trim().toLowerCase();
    if (d) allowed.add(d);
  }
  return allowed;
}

/**
 * Domains we accept inbound on: unique domains from stored
 * SupportQueue.inboundAddress rows plus any extra (typically
 * SUPPORT_INBOUND_DOMAIN). Exact match only — same standard as
 * matchQueueByInboundAddress (full address, not local-part).
 */
export function receivingDomainsFromInboundAddresses(
  inboundAddresses: readonly (string | null | undefined)[],
  extraDomains: readonly (string | null | undefined)[] = [],
): string[] {
  const domains = new Set<string>();
  for (const addr of inboundAddresses) {
    const d = emailDomain(addr);
    if (d) domains.add(d);
  }
  for (const extra of extraDomains) {
    const d = extra?.trim().toLowerCase();
    if (d) domains.add(d);
  }
  return [...domains];
}

/**
 * Return the event slug encoded in a `sponsors+<slug>` local-part, or null.
 * Rejects any domain not in `allowedDomains`. Does not look up the Event.
 */
export function parseSponsorsPlusEventSlug(
  raw: string | null | undefined,
  allowedDomains: readonly (string | null | undefined)[],
): string | null {
  const email =
    normalizeEmail(raw) ?? parseFromHeader(raw).email;
  if (!email) return null;
  const at = email.lastIndexOf('@');
  if (at < 1) return null;
  const domain = email.slice(at + 1);
  const allowed = allowedDomainSet(allowedDomains);
  if (!domain || !allowed.has(domain)) return null;
  const local = email.slice(0, at);
  const match = SPONSORS_PLUS_LOCAL.exec(local);
  return match ? match[1].toLowerCase() : null;
}

/**
 * First `sponsors+<slug>` hit across delivery-target addresses
 * (To / received_for only). Multiple plus-tags that disagree are ignored.
 */
export function firstSponsorsPlusEventSlug(
  toAddresses: readonly string[],
  allowedDomains: readonly (string | null | undefined)[],
): string | null {
  const slugs = new Set<string>();
  for (const addr of toAddresses) {
    const slug = parseSponsorsPlusEventSlug(addr, allowedDomains);
    if (slug) slugs.add(slug);
  }
  if (slugs.size !== 1) return null;
  return [...slugs][0] ?? null;
}
