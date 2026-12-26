/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Partner page publication state (#886).
 *
 * A PartnerPage row is authoritative once it exists. Only the absence of a
 * row selects the legacy page built from the sponsorship. A draft or
 * withdrawn row hides the page; it never falls back to the legacy one.
 */

export type PartnerPageVisibility = 'legacy' | 'draft' | 'published' | 'withdrawn';

/** The publication state of one sponsorship's page record, or of its absence. */
export function partnerPageVisibility(
  page: { status: string } | null | undefined
): PartnerPageVisibility {
  if (!page) return 'legacy';
  if (page.status === 'PUBLISHED') return 'published';
  if (page.status === 'WITHDRAWN') return 'withdrawn';
  return 'draft';
}

/** True only when no page record exists, so today's page still applies. */
export function usesLegacyPartnerPage(
  page: { status: string } | null | undefined
): boolean {
  return partnerPageVisibility(page) === 'legacy';
}
