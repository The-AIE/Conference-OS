/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

export interface ParticipatingOrganizationInput {
  id?: string;
  companyName: string;
  logoUrl: string | null;
  website?: string | null;
  latestEventDate?: Date | null;
}

function nameKey(name: string): string {
  return name.normalize('NFKC').trim().toLowerCase()
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/\s+/g, ' ');
}

/**
 * Optional tenant aliases. The default is empty: two rows merge only when
 * their normalized names are equal. A caller may pass a map of normalized
 * alias to normalized canonical name. The map is data, not a guess from a
 * shared website or a logo URL.
 */
export const DEFAULT_ORGANIZATION_ALIASES: ReadonlyMap<string, string> = new Map();

const NON_ORGANIZATIONS = new Set([
  'independent',
  'author & speaker',
  'independent researcher',
]);

export function participatingOrganizationKey(
  row: ParticipatingOrganizationInput,
  aliases: ReadonlyMap<string, string> = DEFAULT_ORGANIZATION_ALIASES,
): string {
  const key = nameKey(row.companyName);
  return aliases.get(key) ?? key;
}

export function hasOrganizationLogo(row: ParticipatingOrganizationInput): boolean {
  return Boolean(row.logoUrl?.trim()) && !row.logoUrl!.includes('dicebear.com');
}

function participationTime(row: ParticipatingOrganizationInput): number {
  const eventTime = row.latestEventDate?.getTime();
  if (eventTime !== undefined && Number.isFinite(eventTime)) return eventTime;
  // A missing or invalid date is not evidence. A year embedded in a logo
  // URL is not a date either: an unreadable clock must not rank a row.
  return 0;
}

function stableRowKey(row: ParticipatingOrganizationInput): string {
  return JSON.stringify([row.companyName, row.logoUrl, row.website ?? '', row.id ?? '']);
}

/**
 * One display entry per organization; prefer the newest dated usable logo.
 * Unknown or equal dates use a stable tie-break, not an inferred year.
 * Rows whose normalized name is empty, or is a role label rather than an
 * organization, are dropped.
 */
export function deduplicateParticipatingOrganizations<T extends ParticipatingOrganizationInput>(
  rows: readonly T[],
  aliases: ReadonlyMap<string, string> = DEFAULT_ORGANIZATION_ALIASES,
): T[] {
  const groups = new Map<string, T>();
  for (const row of rows) {
    const key = participatingOrganizationKey(row, aliases);
    if (!key || NON_ORGANIZATIONS.has(key)) continue;
    const previous = groups.get(key);
    const usable = hasOrganizationLogo(row);
    const previousUsable = previous ? hasOrganizationLogo(previous) : false;
    const dateDifference = previous ? participationTime(row) - participationTime(previous) : 0;
    if (!previous ||
        (usable && !previousUsable) ||
        (usable === previousUsable && (dateDifference > 0 ||
          (dateDifference === 0 && stableRowKey(row).localeCompare(stableRowKey(previous)) < 0)))) {
      groups.set(key, row);
    }
  }
  return [...groups.values()].sort((a, b) =>
    participatingOrganizationKey(a, aliases).localeCompare(participatingOrganizationKey(b, aliases)) ||
      stableRowKey(a).localeCompare(stableRowKey(b)),
  );
}
