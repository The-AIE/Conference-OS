/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  deduplicateParticipatingOrganizations,
  participatingOrganizationKey,
  type ParticipatingOrganizationInput,
} from '@/lib/participating-organizations';

function company(
  companyName: string,
  year: number | null,
  logoUrl: string | null = year === null ? '/logos/undated.png' : `/logos/${year}.png`,
): ParticipatingOrganizationInput {
  return {
    companyName,
    logoUrl,
    latestEventDate: year === null ? null : new Date(Date.UTC(year, 3, 1)),
  };
}

const ACME_ALIASES = new Map<string, string>([
  ['acme labs', 'acme'],
  ['acme', 'acme'],
]);

describe('participating organizations', () => {
  it('returns nothing for an empty list', () => {
    expect(deduplicateParticipatingOrganizations([])).toEqual([]);
  });

  it('deduplicates on the normalized name and prefers the newest event date', () => {
    const rows = [
      company('ACME', 2025),
      company(' acme ', 2026),
      company('Acme', 2027, '/older-looking-2024-logo.png'),
    ];
    expect(deduplicateParticipatingOrganizations(rows)).toEqual([rows[2]]);
  });

  it('treats unicode dashes as the same name', () => {
    const older = company('Acme\u2011Labs', 2024);
    const newer = company('Acme-Labs', 2026);
    expect(deduplicateParticipatingOrganizations([older, newer])).toEqual([newer]);
  });

  it('retains an older usable logo when a newer record lacks one or uses a placeholder', () => {
    const older = company('Acme Labs', 2025, '/real.png');
    expect(deduplicateParticipatingOrganizations([
      company('Acme Labs', 2027, 'https://api.dicebear.com/seed.svg'),
      older,
      company('Acme Labs', 2026, null),
    ])).toEqual([older]);
  });

  it('does not merge different names that share a website', () => {
    const names = ['Acme', 'Acme East', 'Example Conf', 'Example Labs'];
    const rows = names.map((name) => ({ ...company(name, 2026), website: 'https://example.org/shared' }));
    expect(deduplicateParticipatingOrganizations(rows)).toHaveLength(names.length);
  });

  it('merges identical names even when their websites differ, including a malformed website', () => {
    const older = { ...company('Acme', 2025), website: 'not a url' };
    const newer = { ...company('Acme', 2026), website: 'https://example.org/acme' };
    expect(() => deduplicateParticipatingOrganizations([older, newer])).not.toThrow();
    expect(deduplicateParticipatingOrganizations([older, newer])).toEqual([newer]);
  });

  it('applies caller-supplied aliases and does not invent any by default', () => {
    const labs = company('Acme Labs', 2025, '/labs.png');
    const acme = company('Acme', 2026, '/acme.png');
    expect(participatingOrganizationKey(labs)).toBe('acme labs');
    expect(participatingOrganizationKey(labs, ACME_ALIASES)).toBe('acme');
    expect(deduplicateParticipatingOrganizations([labs, acme])).toHaveLength(2);
    expect(deduplicateParticipatingOrganizations([labs, acme], ACME_ALIASES)).toEqual([acme]);
  });

  it('does not read a year out of a logo URL when the event date is missing or invalid', () => {
    const dated = company('Acme', 2024, 'https://cdn.example.org/2001/acme.png');
    const undatedLaterYear = {
      companyName: 'Acme',
      logoUrl: 'https://cdn.example.org/2099/acme.png',
      latestEventDate: new Date(Number.NaN),
    };
    expect(deduplicateParticipatingOrganizations([undatedLaterYear, dated])).toEqual([dated]);

    const earlyUrl = { companyName: 'Acme', logoUrl: 'https://cdn.example.org/2001/a.png' };
    const lateUrl = { companyName: 'Acme', logoUrl: 'https://cdn.example.org/2099/b.png' };
    const winner = deduplicateParticipatingOrganizations([lateUrl, earlyUrl]);
    expect(winner).toEqual([earlyUrl]);
    expect(deduplicateParticipatingOrganizations([earlyUrl, lateUrl])).toEqual(winner);
  });

  it('drops empty names and role labels', () => {
    const acme = company('Acme', 2026);
    const rows = [
      company('Independent', 2026),
      company('Author & Speaker', 2026),
      company('Independent Researcher', 2026),
      { companyName: '   ', logoUrl: '/blank.png' },
      acme,
    ];
    expect(deduplicateParticipatingOrganizations(rows)).toEqual([acme]);
  });

  it('uses a stable representative when neither row has date evidence', () => {
    const rows = [
      { companyName: 'Acme', logoUrl: '/one.png' },
      { companyName: 'ACME', logoUrl: '/two.png' },
    ];
    expect(deduplicateParticipatingOrganizations(rows)).toHaveLength(1);
    expect(deduplicateParticipatingOrganizations([...rows].reverse())).toEqual(
      deduplicateParticipatingOrganizations(rows),
    );
  });
});
