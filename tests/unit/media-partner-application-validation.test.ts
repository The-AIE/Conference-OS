/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  assertMediaPartnerApplicationStatusTransition,
  isPressCredentialBenefitName,
  mediaPartnerApplicationFormSchema,
  normalizeEventSponsorCta,
  simulateConcurrentApprovalClaims,
} from '@/lib/media-partner-application';

describe('mediaPartnerApplicationFormSchema (#1248)', () => {
  const valid = {
    orgName: 'Outlet Media',
    website: 'https://outlet.example',
    logoUrl: '',
    description: 'We cover AI conferences.',
    contactName: 'Alex Editor',
    contactEmail: 'alex@outlet.example',
    tierId: 'tier_123',
    ctaTitle: '',
    ctaDescription: '',
    ctaUrl: '',
    ctaLabel: '',
  };

  it('accepts a valid application payload', () => {
    const parsed = mediaPartnerApplicationFormSchema.parse(valid);
    expect(parsed.orgName).toBe('Outlet Media');
    expect(parsed.tierId).toBe('tier_123');
  });

  it('rejects invalid contact email', () => {
    const result = mediaPartnerApplicationFormSchema.safeParse({
      ...valid,
      contactEmail: 'nope',
    });
    expect(result.success).toBe(false);
  });

  it('rejects short org names', () => {
    const result = mediaPartnerApplicationFormSchema.safeParse({
      ...valid,
      orgName: 'A',
    });
    expect(result.success).toBe(false);
  });
});

describe('assertMediaPartnerApplicationStatusTransition', () => {
  it('allows SUBMITTED → APPROVED / DENIED only', () => {
    expect(
      assertMediaPartnerApplicationStatusTransition('SUBMITTED', 'APPROVED').ok
    ).toBe(true);
    expect(
      assertMediaPartnerApplicationStatusTransition('SUBMITTED', 'DENIED').ok
    ).toBe(true);
    expect(
      assertMediaPartnerApplicationStatusTransition('APPROVED', 'DENIED').ok
    ).toBe(false);
  });
});

describe('simulateConcurrentApprovalClaims', () => {
  it('exactly one of many concurrent claims materializes an EventSponsor', () => {
    const result = simulateConcurrentApprovalClaims({ attempts: 8 });
    expect(result.claimed).toBe(1);
    expect(result.eventSponsorsMaterialized).toBe(1);
    expect(result.rejected).toBe(7);
  });
});

describe('isPressCredentialBenefitName', () => {
  it('matches seeded and variant names', () => {
    expect(isPressCredentialBenefitName('Sponsored press credentials')).toBe(
      true
    );
    expect(isPressCredentialBenefitName('3 press credential slots')).toBe(true);
    expect(isPressCredentialBenefitName('Complimentary tickets')).toBe(false);
  });
});

describe('normalizeEventSponsorCta', () => {
  it('clears CTA fields when url missing', () => {
    expect(
      normalizeEventSponsorCta({
        ctaTitle: 'Hi',
        ctaUrl: '',
        ctaLabel: 'Go',
      })
    ).toEqual({
      ctaTitle: null,
      ctaDescription: null,
      ctaUrl: null,
      ctaLabel: null,
    });
  });

  it('defaults label when url present', () => {
    const cta = normalizeEventSponsorCta({
      ctaUrl: 'https://example.com',
      ctaTitle: 'Title',
    });
    expect(cta.ctaUrl).toBe('https://example.com');
    expect(cta.ctaLabel).toBe('Learn more');
    expect(cta.ctaTitle).toBe('Title');
  });
});
