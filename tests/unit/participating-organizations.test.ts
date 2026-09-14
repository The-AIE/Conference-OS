/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  deduplicateParticipatingOrganizations,
  participatingOrganizationKey,
  type ParticipatingOrganizationInput,
} from '@/lib/participating-organizations';

function company(companyName: string, year: number, logoUrl: string | null = `/logos/${year}.png`): ParticipatingOrganizationInput {
  return { companyName, logoUrl, latestEventDate: new Date(Date.UTC(year, 3, 1)) };
}

describe('participating organizations across event years', () => {
  it('deduplicates the complete 2025 and 2026 import, retaining the 2026 representative', () => {
    const archive = JSON.parse(readFileSync(join(process.cwd(), 'prisma/seed-data/ata-2025-import.json'), 'utf8'));
    const rows = [2025, 2026].flatMap((year) =>
      archive[`sponsors${year}`].map((row: { name: string; logo: string; website: string | null }) => ({
        companyName: row.name, logoUrl: row.logo, website: row.website,
        latestEventDate: new Date(Date.UTC(year, 3, 1)),
      })),
    );
    const unique = deduplicateParticipatingOrganizations(rows);
    expect(rows).toHaveLength(94);
    expect(unique).toHaveLength(77);
    const winners = [
      'Obot.ai', 'Association of IT Professionals Research Triangle',
      'Open Invention Network', 'ProductTank Triangle',
      'Randstad Digital Powered by Torc', 'Women in Bio RTP', 'RiOT',
      'Auth0', 'Carolina Women+ in Tech', 'CrossComm, Inc.', 'IBM',
      'Raleigh Founded', 'Red Hat', 'SIM Women RTP Chapter', 'Stacklok',
      'The Loading Dock', 'Triangle Women in STEM',
    ];
    for (const name of winners) {
      const winner = unique.find((row) => row.companyName === name);
      expect(winner, name).toBeDefined();
      expect(winner?.logoUrl, name).toContain('/2026/sponsors/');
    }
    expect(deduplicateParticipatingOrganizations([...rows].reverse())).toEqual(unique);
    expect(rows).toHaveLength(94);
  });

  it('deduplicates any number of event years and prefers actual event dates to asset paths', () => {
    const rows = [company('ACME', 2025), company(' acme ', 2026), company('Acme', 2027, '/older-looking-2024-logo.png')];
    expect(deduplicateParticipatingOrganizations(rows)).toEqual([rows[2]]);
  });

  it('retains an older usable logo when a newer record lacks one or uses a placeholder', () => {
    const older = company('Acorn Labs', 2025, '/real.png');
    expect(deduplicateParticipatingOrganizations([
      company('Obot.ai', 2027, 'https://api.dicebear.com/seed.svg'),
      older, company('Obot AI', 2026, null),
    ])).toEqual([older]);
  });

  it('does not conflate other chapters, departments, or unrelated organizations sharing a website', () => {
    const names = ['AITP', 'AITP Charlotte', 'AITP Research Triangle', 'Women In Bio', 'Women in Bio RTP',
      'Women in Bio Boston', 'Duke University', 'Duke Innovation & Entrepreneurship', 'Randstad Digital',
      'Torc', 'AI Tinkerers RTP', 'AI – RTP Meetup Group', 'C++', 'C'];
    const rows = names.map((name) => ({ ...company(name, 2026), website: 'https://www.meetup.com/' }));
    expect(deduplicateParticipatingOrganizations(rows)).toHaveLength(names.length);
  });

  it('uses the known RTP chapter source when the older imported name lacks its chapter', () => {
    const older = { ...company('Women In Bio', 2025), website: 'https://community.womeninbio.org/clubs/view/rtp' };
    const newer = company('Women in Bio RTP', 2026);
    expect(deduplicateParticipatingOrganizations([older, newer])).toEqual([newer]);
    expect(participatingOrganizationKey({ ...older, website: 'https://community.womeninbio.org/clubs/view/boston' })).toBe('women in bio');
  });

  it('uses year-specific archive logos when legacy event links are unavailable', () => {
    const older = { companyName: 'Obot AI', logoUrl: 'https://allthingsai-org.vercel.app/2025/sponsors/obot.jpg' };
    const newer = { companyName: 'Obot.ai', logoUrl: 'https://allthingsai-org.vercel.app/2026/sponsors/obot-ai.jpg' };
    expect(deduplicateParticipatingOrganizations([newer, older])).toEqual([newer]);
  });

  it('preserves ambiguous chapter-less records instead of merging them with national or other chapters', () => {
    const rows = [
      { ...company('Women In Bio', 2025), id: 'national', website: 'https://womeninbio.org' },
      { ...company('Women In Bio', 2026), id: 'unknown-rtp', website: null },
      { ...company('Women In Bio', 2027), id: 'boston', website: 'https://community.womeninbio.org/clubs/view/boston' },
      company('Women in Bio RTP', 2026),
    ];
    expect(deduplicateParticipatingOrganizations(rows)).toHaveLength(4);
    expect(deduplicateParticipatingOrganizations([...rows].reverse())).toEqual(deduplicateParticipatingOrganizations(rows));
    const withoutIds = rows.map(({ id: _id, ...row }) => row);
    expect(deduplicateParticipatingOrganizations(withoutIds)).toHaveLength(4);
  });

  it('uses a stable representative when neither row has date evidence', () => {
    const rows = [
      { companyName: 'Acme', logoUrl: '/one.png' },
      { companyName: 'ACME', logoUrl: '/two.png' },
    ];
    expect(deduplicateParticipatingOrganizations(rows)).toHaveLength(1);
    expect(deduplicateParticipatingOrganizations([...rows].reverse())).toEqual(deduplicateParticipatingOrganizations(rows));
  });
});
