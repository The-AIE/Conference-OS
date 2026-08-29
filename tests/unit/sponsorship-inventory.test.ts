/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  buildInventorySnapshot,
  computeInventoryItem,
  computeInventoryKpis,
  type InventoryItemSource,
} from '@/lib/services/sponsorship-read';
import {
  buildInventorySnapshot as buildInventorySnapshotCompat,
  computeInventoryItem as computeInventoryItemCompat,
  computeInventoryKpis as computeInventoryKpisCompat,
} from '@/lib/services/sponsorship';
import { buildBenefitMatrix, renderProspectusPdf } from '@/lib/prospectus-pdf';

describe('computeInventoryItem', () => {
  it('preserves compatibility export identity for inventory reads', () => {
    expect(buildInventorySnapshotCompat).toBe(buildInventorySnapshot);
    expect(computeInventoryItemCompat).toBe(computeInventoryItem);
    expect(computeInventoryKpisCompat).toBe(computeInventoryKpis);
  });

  it('computes remaining, revenue, and % sold for a capped paid tier', () => {
    const item = computeInventoryItem({
      itemKind: 'TIER',
      itemId: 'gold',
      name: 'Gold',
      price: 50_000_00,
      capacity: 3,
      committed: 2,
    });
    expect(item.remaining).toBe(1);
    expect(item.committedRevenue).toBe(100_000_00);
    expect(item.potentialRevenue).toBe(150_000_00);
    expect(item.pctSold).toBeCloseTo(2 / 3);
  });

  it('treats open/uncapped capacity as null remaining and potential', () => {
    const item = computeInventoryItem({
      itemKind: 'TIER',
      itemId: 'open',
      name: 'Open',
      price: 10_000_00,
      capacity: null,
      committed: 1,
    });
    expect(item.remaining).toBeNull();
    expect(item.potentialRevenue).toBeNull();
    expect(item.pctSold).toBeNull();
    expect(item.committedRevenue).toBe(10_000_00);
  });

  it('keeps comped (price 0) rows with $0 revenue', () => {
    const item = computeInventoryItem({
      itemKind: 'TIER',
      itemId: 'community',
      name: 'Community Partner',
      price: 0,
      capacity: 10,
      committed: 4,
    });
    expect(item.remaining).toBe(6);
    expect(item.committedRevenue).toBe(0);
    expect(item.potentialRevenue).toBe(0);
    expect(item.pctSold).toBeCloseTo(0.4);
  });

  it('clamps remaining at zero when over-committed', () => {
    const item = computeInventoryItem({
      itemKind: 'ADDON',
      itemId: 'badge',
      name: 'Badge',
      price: 5_000_00,
      capacity: 1,
      committed: 3,
    });
    expect(item.remaining).toBe(0);
    expect(item.pctSold).toBe(3);
  });
});

describe('computeInventoryKpis', () => {
  const sources: InventoryItemSource[] = [
    {
      itemKind: 'TIER',
      itemId: 'presenting',
      name: 'Presenting',
      price: 100_000_00,
      capacity: 1,
      committed: 1,
    },
    {
      itemKind: 'TIER',
      itemId: 'gold',
      name: 'Gold',
      price: 50_000_00,
      capacity: 3,
      committed: 1,
    },
    {
      itemKind: 'TIER',
      itemId: 'community',
      name: 'Community Partner',
      price: 0,
      capacity: 20,
      committed: 5,
    },
    {
      itemKind: 'TIER',
      itemId: 'open',
      name: 'Open Level',
      price: 25_000_00,
      capacity: null,
      committed: 2,
    },
    {
      itemKind: 'ADDON',
      itemId: 'reception',
      name: 'Day 1 Reception',
      price: 15_000_00,
      capacity: 1,
      committed: 0,
    },
  ];

  it('excludes comped tiers from revenue totals and sold-through base', () => {
    const { items, kpis } = buildInventorySnapshot(sources);
    // Comped contributes $0 even though 5 are committed.
    expect(items.find((i) => i.itemId === 'community')?.committedRevenue).toBe(0);

    // Capped paid potential: 100k + 150k + 15k = 265k
    expect(kpis.totalPotentialRevenue).toBe(265_000_00);
    // Committed revenue includes open-tier commits (2 * 25k) + capped (100k + 50k)
    // = 50k + 100k + 50k = 200k
    expect(kpis.totalCommittedRevenue).toBe(200_000_00);
    // Sold-through uses capped revenue only: (100k + 50k + 0) / 265k
    expect(kpis.soldThroughPct).toBeCloseTo(150_000_00 / 265_000_00);
    // Remaining opportunity against capped potential: 265k - 150k = 115k
    expect(kpis.remainingOpportunity).toBe(115_000_00);
  });

  it('returns null sold-through when there is no potential revenue base', () => {
    const kpis = computeInventoryKpis([
      computeInventoryItem({
        itemKind: 'TIER',
        itemId: 'open',
        name: 'Open',
        price: 10_000_00,
        capacity: null,
        committed: 1,
      }),
      computeInventoryItem({
        itemKind: 'TIER',
        itemId: 'free',
        name: 'Free',
        price: 0,
        capacity: 5,
        committed: 2,
      }),
    ]);
    expect(kpis.totalPotentialRevenue).toBe(0);
    expect(kpis.soldThroughPct).toBeNull();
    expect(kpis.totalCommittedRevenue).toBe(10_000_00);
  });
});

describe('buildBenefitMatrix', () => {
  it('builds benefit rows × levels from config, not hardcoding', () => {
    const { benefitNames, matrix } = buildBenefitMatrix([
      {
        name: 'Gold',
        benefitItems: [
          { name: 'Email mailing', quantity: 3, description: 'Three mailings' },
          { name: 'Booth', quantity: null, description: 'Expo booth' },
        ],
      },
      {
        name: 'Silver',
        benefitItems: [
          { name: 'Email mailing', quantity: 1, description: 'One mailing' },
          { name: 'Logo on site', quantity: null, description: 'Logo' },
        ],
      },
    ]);
    expect(benefitNames).toEqual(['Email mailing', 'Booth', 'Logo on site']);
    // ASCII cells: quantities as digits, included = Yes, excluded = -
    expect(matrix.Gold['Email mailing']).toBe('3');
    expect(matrix.Gold.Booth).toBe('Yes');
    expect(matrix.Gold['Logo on site']).toBe('-');
    expect(matrix.Silver['Email mailing']).toBe('1');
    expect(matrix.Silver.Booth).toBe('-');
    expect(matrix.Silver['Logo on site']).toBe('Yes');
  });

  it('marks boolean benefits Yes so web + PDF never render blank included cells', () => {
    const { matrix } = buildBenefitMatrix([
      {
        name: 'Presenting',
        benefitItems: [
          { name: 'Named association', quantity: null, description: 'Title' },
          { name: 'Logo placement', quantity: null, description: 'Logo' },
        ],
      },
      {
        name: 'Gold',
        benefitItems: [
          { name: 'Logo placement', quantity: null, description: 'Logo' },
        ],
      },
    ]);
    expect(matrix.Presenting['Named association']).toBe('Yes');
    expect(matrix.Presenting['Logo placement']).toBe('Yes');
    expect(matrix.Gold['Named association']).toBe('-');
    expect(matrix.Gold['Logo placement']).toBe('Yes');
  });
});

describe('renderProspectusPdf', () => {
  it('renders a valid multi-section prospectus PDF', () => {
    const pdf = renderProspectusPdf({
      eventName: 'All Things AI 2027',
      showAvailability: true,
      supportEmail: 'sponsors@ai-space-jam.demo',
      tiers: [
        {
          name: 'Gold',
          priceCents: 50_000_00,
          maxSponsors: 3,
          soldCount: 1,
          benefits: [{ name: 'Booth', quantity: 1, description: 'Expo booth' }],
        },
      ],
      addOns: [
        {
          name: 'Reception',
          priceCents: 15_000_00,
          inventory: 1,
          soldCount: 0,
        },
      ],
      benefitNames: ['Booth', 'Named association'],
      matrix: {
        Gold: { Booth: '1', 'Named association': 'Yes' },
      },
    });
    const content = pdf.toString('binary');
    expect(content.startsWith('%PDF-1.4')).toBe(true);
    expect(content).toContain('SPONSORSHIP PROSPECTUS');
    expect(content).toContain('Gold');
    expect(content).toContain('Reception');
    // Matrix cells must survive Helvetica ASCII filtering (not empty).
    expect(content).toContain('Yes');
    expect(content).toContain('Named association');
    expect(content).toContain('NEXT STEPS');
    expect(content).toContain('sponsors@ai-space-jam.demo');
    expect(content).toContain('xref');
    expect(content.endsWith('%%EOF\n')).toBe(true);
  });
});
