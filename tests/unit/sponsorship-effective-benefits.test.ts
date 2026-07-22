/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  computeEffectiveBenefits,
  type EffectiveBenefitSource,
} from '@/lib/sponsorship-effective-benefits';

function benefit(
  partial: Partial<EffectiveBenefitSource> & Pick<EffectiveBenefitSource, 'id' | 'name' | 'tierId'>
): EffectiveBenefitSource {
  return {
    description: partial.description ?? partial.name,
    quantity: partial.quantity ?? null,
    displayOrder: partial.displayOrder ?? 0,
    alsoGrantedByAddOnIds: partial.alsoGrantedByAddOnIds ?? [],
    ...partial,
  };
}

const goldLogo = benefit({
  id: 'b-gold-logo',
  tierId: 'tier-gold',
  name: 'Logo on website',
  displayOrder: 1,
});

const goldMailing = benefit({
  id: 'b-gold-mailing',
  tierId: 'tier-gold',
  name: 'Email mailing',
  quantity: 2,
  displayOrder: 2,
});

/** Authored under Gold, also granted by Badge add-on purchase. */
const badgeLogo = benefit({
  id: 'b-badge-logo',
  tierId: 'tier-gold',
  name: 'Logo on badge',
  displayOrder: 3,
  alsoGrantedByAddOnIds: ['addon-badge'],
});

/** Authored under Presenting, also granted by Reception add-on. */
const receptionSignage = benefit({
  id: 'b-reception-sign',
  tierId: 'tier-presenting',
  name: 'Reception signage',
  displayOrder: 0,
  alsoGrantedByAddOnIds: ['addon-reception'],
});

const silverTierOnly = benefit({
  id: 'b-silver-list',
  tierId: 'tier-silver',
  name: 'Attendee list',
  displayOrder: 1,
});

const allEventBenefits = [
  goldLogo,
  goldMailing,
  badgeLogo,
  receptionSignage,
  silverTierOnly,
];

describe('computeEffectiveBenefits', () => {
  it('returns tier benefits only when no add-ons are purchased', () => {
    const result = computeEffectiveBenefits(
      [goldLogo, goldMailing, badgeLogo],
      allEventBenefits,
      []
    );
    expect(result.map((b) => b.id)).toEqual([
      'b-gold-logo',
      'b-gold-mailing',
      'b-badge-logo',
    ]);
  });

  it('includes add-on-granted benefits from other tiers when the add-on was purchased', () => {
    // Silver sponsor who bought the badge add-on gets logo-on-badge from Gold's catalog.
    const result = computeEffectiveBenefits(
      [silverTierOnly],
      allEventBenefits,
      ['addon-badge']
    );
    // silver displayOrder 1, badge 3
    expect(result.map((b) => b.id)).toEqual(['b-silver-list', 'b-badge-logo']);
  });

  it('dedupes by benefit id when tier already includes an also-granted benefit', () => {
    // Gold already has badgeLogo on their tier; buying the badge add-on must not double it.
    const result = computeEffectiveBenefits(
      [goldLogo, goldMailing, badgeLogo],
      allEventBenefits,
      ['addon-badge']
    );
    const ids = result.map((b) => b.id);
    expect(ids).toEqual(['b-gold-logo', 'b-gold-mailing', 'b-badge-logo']);
    expect(ids.filter((id) => id === 'b-badge-logo')).toHaveLength(1);
  });

  it('does not grant benefits for add-ons the sponsor did not purchase', () => {
    const result = computeEffectiveBenefits(
      [silverTierOnly],
      allEventBenefits,
      ['addon-other'] // not referenced by any benefit
    );
    expect(result.map((b) => b.id)).toEqual(['b-silver-list']);
  });

  it('unions multiple add-on grants with tier benefits', () => {
    const result = computeEffectiveBenefits(
      [silverTierOnly],
      allEventBenefits,
      ['addon-badge', 'addon-reception']
    );
    // displayOrder: reception 0, silver 1, badge 3
    expect(result.map((b) => b.id)).toEqual([
      'b-reception-sign',
      'b-silver-list',
      'b-badge-logo',
    ]);
  });

  it('sorts by displayOrder, then name, then id', () => {
    const a = benefit({ id: 'b-a', tierId: 't', name: 'Zulu', displayOrder: 1 });
    const b = benefit({ id: 'b-b', tierId: 't', name: 'Alpha', displayOrder: 1 });
    const c = benefit({ id: 'b-c', tierId: 't', name: 'Alpha', displayOrder: 0 });
    const result = computeEffectiveBenefits([a, b, c], [], []);
    expect(result.map((x) => x.id)).toEqual(['b-c', 'b-b', 'b-a']);
  });

  it('ignores empty alsoGrantedByAddOnIds even when purchases exist', () => {
    const plain = benefit({
      id: 'b-plain',
      tierId: 'tier-other',
      name: 'Plain',
      alsoGrantedByAddOnIds: [],
    });
    const result = computeEffectiveBenefits(
      [silverTierOnly],
      [...allEventBenefits, plain],
      ['addon-badge']
    );
    expect(result.map((b) => b.id)).not.toContain('b-plain');
    expect(result.map((b) => b.id)).toContain('b-badge-logo');
  });
});
