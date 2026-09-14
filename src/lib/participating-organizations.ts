/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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

// Confirmed names in prisma/seed-data/ata-2025-import.json, across both years.
// Rebrand evidence: https://obot.ai/blog/acorn-labs-is-now-obot-ai/
// Torc evidence: https://www.torc.dev/blog/the-next-chapter-in-global-talent-sourcing-torc-and-randstad-digital-unite
// Keep aliases explicit: shared domains, parent brands and fuzzy name matches
// can describe distinct organizations, chapters, or university departments.
const ALIAS_GROUPS = [
  ['obot.ai', 'obot ai', 'acorn labs'],
  ['aitp research triangle', 'aitp research triangle park',
    'association of it professionals - research triangle park',
    'association of it professionals research triangle park',
    'association of it professionals research triangle'],
  ['open invention network', 'open invention network (oin)'],
  ['producttank triangle', 'producttank triangle meetup group'],
  ['randstad digital powered by torc', 'torc'],
] as const;

const ALIASES = new Map<string, string>(
  ALIAS_GROUPS.flatMap(([canonical, ...aliases]) =>
    [canonical, ...aliases].map((alias) => [alias, canonical] as const)),
);

function isImportedRtpChapter(row: ParticipatingOrganizationInput): boolean {
  try {
    const url = new URL(row.website ?? '');
    if (url.hostname === 'community.womeninbio.org' &&
        url.pathname.replace(/\/$/, '') === '/clubs/view/rtp') return true;
  } catch { /* Missing or invalid URLs are not identity evidence. */ }
  // The older public import names the RTP chapter simply "Women In Bio".
  // This exact asset identifies that import when no website was retained.
  return row.logoUrl === 'https://allthingsai-org.vercel.app/2025/sponsors/women-in-bio.jpg';
}

export function participatingOrganizationKey(row: ParticipatingOrganizationInput): string {
  const key = nameKey(row.companyName);
  if (key === 'women in bio' && isImportedRtpChapter(row)) return 'women in bio rtp';
  return ALIASES.get(key) ?? key;
}

export function hasOrganizationLogo(row: ParticipatingOrganizationInput): boolean {
  return Boolean(row.logoUrl?.trim()) && !row.logoUrl!.includes('dicebear.com');
}

function participationTime(row: ParticipatingOrganizationInput): number {
  const eventTime = row.latestEventDate?.getTime();
  if (eventTime !== undefined && Number.isFinite(eventTime)) return eventTime;
  // Legacy imports may have no retained event link. Use only the known
  // archive's year path, never arbitrary digits in a logo filename or URL.
  const year = row.logoUrl?.match(/^https:\/\/allthingsai-org\.vercel\.app\/(20\d{2})\/sponsors\//)?.[1];
  return year ? Date.UTC(Number(year), 0, 1) : 0;
}

function stableRowKey(row: ParticipatingOrganizationInput): string {
  return JSON.stringify([row.companyName, row.logoUrl, row.website ?? '', row.id ?? '']);
}

/**
 * One display entry across event years; prefer the newest dated usable logo.
 * Unknown or equal dates use a stable tie-break, not an inferred year.
 * Bare Women In Bio names without chapter evidence are deliberately retained.
 */
export function deduplicateParticipatingOrganizations<T extends ParticipatingOrganizationInput>(
  rows: readonly T[],
): T[] {
  const groups = new Map<string, T>();
  for (const [index, row] of rows.entries()) {
    const key = participatingOrganizationKey(row);
    if (!key || ['independent', 'author & speaker', 'independent researcher'].includes(key)) continue;
    // A chapter-less umbrella name cannot establish that two rows describe
    // the same chapter. Preserve them until identity evidence is available.
    const groupKey = key === 'women in bio' ? `${key}:${row.id ?? index}` : key;
    const previous = groups.get(groupKey);
    const usable = hasOrganizationLogo(row);
    const previousUsable = previous ? hasOrganizationLogo(previous) : false;
    const dateDifference = previous ? participationTime(row) - participationTime(previous) : 0;
    if (!previous ||
        (usable && !previousUsable) ||
        (usable === previousUsable && (dateDifference > 0 ||
          (dateDifference === 0 && stableRowKey(row).localeCompare(stableRowKey(previous)) < 0)))) {
      groups.set(groupKey, row);
    }
  }
  return [...groups.values()].sort((a, b) =>
    participatingOrganizationKey(a).localeCompare(participatingOrganizationKey(b)) ||
      stableRowKey(a).localeCompare(stableRowKey(b)),
  );
}
