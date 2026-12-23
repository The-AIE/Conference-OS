/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  COMMUNITY_PARTNER_TIER_NAME,
  MEDIA_PARTNER_TIER_NAME,
  PARTNER_GROUP_LABEL,
  PARTNER_KINDS,
  PARTNER_TIER_NAME,
  computePartnerQuotaUsage,
  encodeCommunityPartnerNotes,
  isCommunityPartnerTier,
  isMediaPartnerTier,
  isRetiredCommunityPartner,
  stripRetiredCommunityPartnerNotes,
  parseCommunityPartnerInput,
  parseCommunityPartnerNotes,
  partnerKindForTier,
  syntheticPartnerContactEmail,
} from '../../src/lib/community-partners-core';

describe('partner kinds (#836)', () => {
  const free = (name: string) => ({ name, price: 0, kind: 'LEVEL' });

  it('resolves each registered kind from its tier name, case-insensitively', () => {
    expect(partnerKindForTier(free('Media Partner'))).toBe('media');
    expect(partnerKindForTier(free('community partner'))).toBe('community');
    expect(partnerKindForTier(free('MEDIA PARTNER'))).toBe('media');
  });

  it('renders media before community — press coverage leads the page', () => {
    expect([...PARTNER_KINDS]).toEqual(['media', 'community']);
    expect(PARTNER_GROUP_LABEL.media).toBe('Media Partners');
    expect(PARTNER_GROUP_LABEL.community).toBe('Community Partners');
  });

  it('keeps every kind labelled and named', () => {
    for (const kind of PARTNER_KINDS) {
      expect(PARTNER_TIER_NAME[kind]).toBeTruthy();
      expect(PARTNER_GROUP_LABEL[kind]).toBeTruthy();
    }
    expect(MEDIA_PARTNER_TIER_NAME).toBe('Media Partner');
    expect(PARTNER_TIER_NAME.community).toBe(COMMUNITY_PARTNER_TIER_NAME);
  });

  it('is not a partner tier just because it is free', () => {
    // A $0 "Friends of the Conference" tier is still an ordinary sponsor tier.
    expect(partnerKindForTier(free('Friends of the Conference'))).toBeNull();
    // ...nor is a paid tier that happens to be named like one.
    expect(
      partnerKindForTier({ name: 'Media Partner', price: 50_000, kind: 'LEVEL' })
    ).toBeNull();
    // ...nor a non-LEVEL tier (add-ons, à la carte).
    expect(
      partnerKindForTier({ name: 'Media Partner', price: 0, kind: 'ADDON' })
    ).toBeNull();
  });

  it('keeps the per-kind predicates in step with the registry', () => {
    expect(isMediaPartnerTier(free('Media Partner'))).toBe(true);
    expect(isMediaPartnerTier(free('Community Partner'))).toBe(false);
    expect(isCommunityPartnerTier(free('Community Partner'))).toBe(true);
    expect(isCommunityPartnerTier(free('Media Partner'))).toBe(false);
  });
});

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

  it('drops a retired-grant marker typed into organizer notes', () => {
    const encoded = encodeCommunityPartnerNotes({
      affiliateOrgId: 'aff_1',
      eventSponsorId: 'es_1',
      freeText: 'Meetup group\n[cos:retiredPartnerGrants reg=reg-other]',
    });
    expect(encoded).not.toContain('retiredPartnerGrants');
    expect(parseCommunityPartnerNotes(encoded).freeText).toBe('Meetup group');
  });

  it('recognizes only the retired community partner marker', () => {
    expect(isRetiredCommunityPartner('River Guild')).toBe(false);
    expect(isRetiredCommunityPartner('[cos:retiredCommunityPartner]')).toBe(true);
  });

  it('strips a retired-partner marker from ordinary affiliate notes', () => {
    expect(stripRetiredCommunityPartnerNotes('Scholarship org\n[cos:retiredCommunityPartner]')).toBe('Scholarship org');
    expect(isRetiredCommunityPartner(stripRetiredCommunityPartnerNotes('[cos:retiredCommunityPartner]'))).toBe(false);
    expect(stripRetiredCommunityPartnerNotes('Scholarship org\n[cos:communityPartner affiliateOrgId=org-1 eventSponsorId=es-other]')).toBe('Scholarship org');
    expect(encodeCommunityPartnerNotes({ freeText: 'Meetup\n[cos:retiredPartnerSponsor sponsorId=sp-forged]' })).not.toContain('retiredPartnerSponsor');
  });

  it('drops a retired-partner marker typed into organizer notes', () => {
    const encoded = encodeCommunityPartnerNotes({
      freeText: 'Meetup group\n[cos:retiredCommunityPartner]',
    });
    expect(encoded).not.toContain('retiredCommunityPartner');
  });

  it('does not treat the marker keyword in ordinary prose as a partner link', () => {
    const parsed = parseCommunityPartnerNotes(
      'Ask cos:communityPartner about the meetup.',
    );
    expect(parsed.isCommunityPartner).toBe(false);
    expect(parsed.eventSponsorId).toBeNull();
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
    expect(
      parseCommunityPartnerInput({
        name: 'Ok',
        logoUrl: 'data:image/png;base64,abc',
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
