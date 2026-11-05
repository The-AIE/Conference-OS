/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  ADD_ONS,
  BENEFIT_CATALOG,
  BOOTHS,
  benefitRowsFor,
  TIERS,
  type BenefitKey,
} from '../../scripts/seed-prospectus';

// Guards the fictional Example Conf sample sponsorship catalog seeded by
// scripts/seed-prospectus.ts. Tier amounts are sample structure. Pure data
// assertions — no database.

describe('sample sponsorship levels', () => {
  const byName = Object.fromEntries(TIERS.map((t) => [t.name, t]));

  it('has the six levels at the sample prices (cents) and caps', () => {
    expect(TIERS.map((t) => t.name)).toEqual([
      'Platinum / Title',
      'Gold',
      'Silver',
      'Booth',
      'Logo',
      'Community Partner',
    ]);
    expect(byName['Platinum / Title'].price).toBe(50_000_00);
    expect(byName['Platinum / Title'].maxSponsors).toBe(1);
    expect(byName['Gold'].price).toBe(25_000_00);
    expect(byName['Gold'].maxSponsors).toBe(4);
    expect(byName['Silver'].price).toBe(12_500_00);
    expect(byName['Silver'].maxSponsors).toBe(8);
    expect(byName['Booth'].price).toBe(4_000_00);
    expect(byName['Booth'].maxSponsors).toBe(30);
    expect(byName['Logo'].price).toBe(1_500_00);
  });

  it('treats Logo as an open (uncapped) level', () => {
    expect(byName['Logo'].maxSponsors).toBeNull();
  });

  it('comps Community Partner and excludes it from revenue (price 0, capped at 8)', () => {
    expect(byName['Community Partner'].price).toBe(0);
    expect(byName['Community Partner'].maxSponsors).toBe(8);
  });

  it('keeps Community Partner off the public prospectus (reserved/comped)', () => {
    expect(byName['Community Partner'].isPublished).toBe(false);
    // Every sellable level stays public.
    for (const name of ['Platinum / Title', 'Gold', 'Silver', 'Booth', 'Logo']) {
      expect(byName[name].isPublished ?? true).toBe(true);
    }
  });

  it('gives 20x10 booths to Platinum/Gold and 10x10 to Silver/Booth/Community; none to Logo', () => {
    expect(byName['Platinum / Title'].boothSizeOptions).toEqual(['20x10']);
    expect(byName['Gold'].boothSizeOptions).toEqual(['20x10']);
    expect(byName['Silver'].boothSizeOptions).toEqual(['10x10']);
    expect(byName['Booth'].boothSizeOptions).toEqual(['10x10']);
    expect(byName['Community Partner'].boothSizeOptions).toEqual(['10x10']);
    expect(byName['Logo'].boothIncluded).toBe(false);
    expect(byName['Logo'].boothSizeOptions).toEqual([]);
  });
});

describe('potential sponsorship revenue', () => {
  // The revenue-potential math #241 will persist; asserted here so the seed
  // stays the single source of truth. Comped ($0) tiers contribute nothing.
  const cappedTierPotential = TIERS.filter((t) => t.maxSponsors != null).reduce(
    (sum, t) => sum + t.price * (t.maxSponsors as number),
    0,
  );
  const addOnPotential = ADD_ONS.reduce((sum, a) => sum + a.price * a.inventory, 0);

  it('sums capped paid tiers to $370k and excludes the comped Community Partner', () => {
    // 50k*1 + 25k*4 + 12.5k*8 + 4k*30 = 370k (Logo is open/uncapped; Community is comped $0)
    expect(cappedTierPotential).toBe(370_000_00);
    const community = TIERS.find((t) => t.name === 'Community Partner')!;
    expect(community.price * (community.maxSponsors as number)).toBe(0);
  });

  it('sums add-on potential to $123k', () => {
    // capped tiers $370k + add-ons $123k = $493k before open Logo sales.
    expect(addOnPotential).toBe(123_000_00);
  });
});

describe('sample add-ons / one-offs', () => {
  it('has all eleven add-ons', () => {
    expect(ADD_ONS).toHaveLength(11);
    expect(ADD_ONS.map((a) => a.name)).toContain('Workshop Track Sponsor');
    expect(ADD_ONS.map((a) => a.name)).toContain('Coffee / Break Sponsor');
  });

  it('sets multi-inventory add-ons (Workshop Track x4, Coffee / Break x2)', () => {
    const byName = Object.fromEntries(ADD_ONS.map((a) => [a.name, a]));
    expect(byName['Workshop Track Sponsor'].inventory).toBe(4);
    expect(byName['Workshop Track Sponsor'].price).toBe(12_000_00);
    expect(byName['Coffee / Break Sponsor'].inventory).toBe(2);
    expect(byName['Day 2 Lunch Sponsor'].price).toBe(15_000_00);
    expect(byName['Coffee / Break Sponsor'].price).toBe(3_000_00);
  });

  it('has unique display orders', () => {
    const orders = ADD_ONS.map((a) => a.displayOrder);
    expect(new Set(orders).size).toBe(orders.length);
  });
});

describe('booth floor inventory', () => {
  it('covers 20x10 and 10x10 demand from the booth-bearing tiers', () => {
    const total = BOOTHS.reduce((n, b) => n + b.count, 0);
    expect(total).toBe(51); // 5 x 20x10 + 46 x 10x10
    const bySize = Object.fromEntries(BOOTHS.map((b) => [b.sizeLabel, b.count]));
    expect(bySize['20x10']).toBe(5); // Platinum 1 + Gold 4
    expect(bySize['10x10']).toBe(46); // Silver 8 + Booth 30 + Community 8
  });
});

describe('benefit catalog + per-tier matrix', () => {
  it('emits benefit rows in canonical catalog order', () => {
    const order = Object.keys(BENEFIT_CATALOG) as BenefitKey[];
    const platinum = TIERS.find((t) => t.name === 'Platinum / Title')!;
    const rows = benefitRowsFor(platinum);
    const labelIndex = (label: string) =>
      order.findIndex((k) => BENEFIT_CATALOG[k].label === label);
    const indices = rows.map((r) => labelIndex(r.name));
    const sorted = [...indices].sort((a, b) => a - b);
    expect(indices).toEqual(sorted);
  });

  it('gives Platinum the opening keynote and all opt-in leads', () => {
    const platinum = TIERS.find((t) => t.name === 'Platinum / Title')!;
    const rows = benefitRowsFor(platinum);
    const speaking = rows.find((r) => r.name === BENEFIT_CATALOG.speaking.label);
    expect(speaking?.description).toMatch(/opening keynote/i);
    const leads = rows.find((r) => r.name === BENEFIT_CATALOG.opt_in_leads.label);
    expect(leads?.description).toMatch(/all opt-in/i);
  });

  it('labels consent-gated benefits as planned, never as a guarantee', () => {
    const platinum = TIERS.find((t) => t.name === 'Platinum / Title')!;
    const rows = benefitRowsFor(platinum);
    // Platinum offers both consent-gated benefits — require the rows exist
    // (not a vacuous conditional) and that each is qualified as planned.
    for (const key of ['opt_in_leads', 'attendee_data_report'] as BenefitKey[]) {
      const row = rows.find((r) => r.name === BENEFIT_CATALOG[key].label);
      expect(row, `expected Platinum to carry the ${key} benefit row`).toBeDefined();
      expect(row!.description).toMatch(/planned/i);
      expect(row!.description).toMatch(/consent-gated disclosure/i);
      expect(row!.description).toMatch(/executed sponsor terms/i);
    }
  });

  it('never publishes an unqualified data-sharing promise in a tier description', () => {
    // Tier descriptions render verbatim on the public prospectus, so they must
    // not promise opt-in leads / attendee data outside the planned benefit rows.
    for (const tier of TIERS) {
      expect(tier.description).not.toMatch(/opt-?in lead|attendee data|every lead/i);
    }
  });

  it('mirrors comp-ticket quantity into the benefit row for fulfillment counting', () => {
    const gold = TIERS.find((t) => t.name === 'Gold')!;
    const rows = benefitRowsFor(gold);
    const passes = rows.find((r) => r.name === BENEFIT_CATALOG.comp_tickets.label);
    expect(passes?.quantity).toBe(5);
  });
});
