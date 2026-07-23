/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  COMMUNITY_PARTNER_TIER_NAME,
  computePartnerQuotaUsage,
  encodeCommunityPartnerNotes,
  isCommunityPartnerTier,
  parseCommunityPartnerInput,
  parseCommunityPartnerNotes,
  syntheticPartnerContactEmail,
} from '../../src/lib/community-partners-core';

describe('isCommunityPartnerTier', () => {
  it('matches free Community Partner LEVEL tier', () => {
    expect(
      isCommunityPartnerTier({
        name: COMMUNITY_PARTNER_TIER_NAME,
        price: 0,
        kind: 'LEVEL',
      })
    ).toBe(true);
    expect(
      isCommunityPartnerTier({
        name: 'community partner',
        price: 0,
      })
    ).toBe(true);
  });

  it('rejects paid tiers and ORGANIZING kind', () => {
    expect(
      isCommunityPartnerTier({
        name: COMMUNITY_PARTNER_TIER_NAME,
        price: 50000,
        kind: 'LEVEL',
      })
    ).toBe(false);
    expect(
      isCommunityPartnerTier({
        name: 'Gold',
        price: 0,
        kind: 'LEVEL',
      })
    ).toBe(false);
    expect(
      isCommunityPartnerTier({
        name: COMMUNITY_PARTNER_TIER_NAME,
        price: 0,
        kind: 'ORGANIZING',
      })
    ).toBe(false);
  });
});

describe('community partner notes marker', () => {
  it('round-trips affiliate + eventSponsor ids with free text', () => {
    const encoded = encodeCommunityPartnerNotes({
      affiliateOrgId: 'aff_1',
      eventSponsorId: 'es_1',
      freeText: 'Meetup group in Durham',
    });
    expect(encoded).toContain('cos:communityPartner');
    expect(encoded).toContain('affiliateOrgId=aff_1');
    expect(encoded).toContain('eventSponsorId=es_1');

    const parsed = parseCommunityPartnerNotes(encoded);
    expect(parsed.isCommunityPartner).toBe(true);
    expect(parsed.affiliateOrgId).toBe('aff_1');
    expect(parsed.eventSponsorId).toBe('es_1');
    expect(parsed.freeText).toBe('Meetup group in Durham');
  });

  it('returns non-partner for plain notes', () => {
    const parsed = parseCommunityPartnerNotes('Just a regular affiliate school');
    expect(parsed.isCommunityPartner).toBe(false);
    expect(parsed.affiliateOrgId).toBeNull();
  });
});

describe('computePartnerQuotaUsage', () => {
  it('computes used and remaining from approved scholarship count', () => {
    expect(computePartnerQuotaUsage(10, 3)).toEqual({
      quota: 10,
      used: 3,
      remaining: 7,
    });
    expect(computePartnerQuotaUsage(5, 5)).toEqual({
      quota: 5,
      used: 5,
      remaining: 0,
    });
    expect(computePartnerQuotaUsage(2, 5)).toEqual({
      quota: 2,
      used: 5,
      remaining: 0,
    });
  });

  it('floors negative inputs', () => {
    expect(computePartnerQuotaUsage(-1, -3)).toEqual({
      quota: 0,
      used: 0,
      remaining: 0,
    });
  });
});

describe('parseCommunityPartnerInput', () => {
  it('accepts name, logo, and quota', () => {
    const result = parseCommunityPartnerInput({
      name: 'Durham AI Meetup',
      logoUrl: 'https://cdn.example.com/logo.png',
      quota: 8,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.name).toBe('Durham AI Meetup');
      expect(result.value.logoUrl).toBe('https://cdn.example.com/logo.png');
      expect(result.value.quota).toBe(8);
    }
  });

  it('rejects empty name and negative quota', () => {
    expect(parseCommunityPartnerInput({ name: '  ', quota: 1 }).ok).toBe(false);
    expect(parseCommunityPartnerInput({ name: 'Ok', quota: -1 }).ok).toBe(false);
  });

  it('rejects unsafe logo URLs', () => {
    expect(
      parseCommunityPartnerInput({
        name: 'Ok',
        logoUrl: 'javascript:alert(1)',
        quota: 1,
      }).ok
    ).toBe(false);
  });
});

describe('syntheticPartnerContactEmail', () => {
  it('builds a stable local-looking address', () => {
    const email = syntheticPartnerContactEmail('Durham AI Meetup', 'evt_abc123xyz');
    expect(email).toMatch(/^community-partner\+/);
    expect(email).toContain('@partners.local');
  });
});
