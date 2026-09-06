/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export type OrganizationMarkSource = {
  markSvgUrl?: string | null;
  logoUrl?: string | null;
};

function nonBlank(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Resolve the organization's preferred public mark without inventing a fallback. */
export function resolveOrganizationMark(
  organization: OrganizationMarkSource | null | undefined,
): string | null {
  if (!organization) return null;
  return nonBlank(organization.markSvgUrl) ?? nonBlank(organization.logoUrl);
}
