/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  PARTNER_DISCOUNT_CODE_KEY,
  discountCodeParamError,
  isPartnerDiscountCodeLive,
  mergePartnerDiscountCodeId,
  normalizeDiscountCodeParam,
  partnerDiscountLabel,
  readPartnerDiscountCodeId,
  suggestPartnerDiscountCode,
} from '../../src/lib/partner-discount-code';
import { COMP_ALLOTMENT_OVERRIDE_KEY } from '../../src/lib/sponsor-comp-tickets';

describe('suggestPartnerDiscountCode (#27)', () => {
  it('builds ORGNAME25 from partner names', () => {
    const cases: Array<[string, string]> = [
      ['CED', 'CED25'],
      ['The Loading Dock', 'LOADINGDOCK25'],
      ['Carolina Women+ in Tech', 'CAROLINAWOMENINTECH25'],
      ['RIoT', 'RIOT25'],
      ['  Café Société  ', 'CAFESOCIETE25'],
    ];
    for (const [name, code] of cases) {
      expect(suggestPartnerDiscountCode(name)).toBe(code);
    }
  });

  it('uses the given percent and caps the name part at 40 characters', () => {
    const code = suggestPartnerDiscountCode('A'.repeat(60), 30);
    expect(code).toBe(`${'A'.repeat(40)}30`);
  });

  it('returns null when the name has no letters or digits', () => {
    expect(suggestPartnerDiscountCode('+++')).toBeNull();
    expect(suggestPartnerDiscountCode('   ')).toBeNull();
  });
});

describe('partner code link in customBenefits', () => {
  it('reads the linked id and ignores junk', () => {
    expect(readPartnerDiscountCodeId({ [PARTNER_DISCOUNT_CODE_KEY]: 'dc_1' })).toBe('dc_1');
    expect(readPartnerDiscountCodeId(null)).toBeNull();
    expect(readPartnerDiscountCodeId([])).toBeNull();
    expect(readPartnerDiscountCodeId({ [PARTNER_DISCOUNT_CODE_KEY]: 7 })).toBeNull();
    expect(readPartnerDiscountCodeId({ [PARTNER_DISCOUNT_CODE_KEY]: ' ' })).toBeNull();
  });

  it('merges without dropping the comp-pass override', () => {
    const merged = mergePartnerDiscountCodeId({ [COMP_ALLOTMENT_OVERRIDE_KEY]: 5 }, 'dc_1');
    expect(merged).toEqual({ [COMP_ALLOTMENT_OVERRIDE_KEY]: 5, [PARTNER_DISCOUNT_CODE_KEY]: 'dc_1' });
  });

  it('clears the link and returns null when nothing else is left', () => {
    expect(mergePartnerDiscountCodeId({ [PARTNER_DISCOUNT_CODE_KEY]: 'dc_1' }, null)).toBeNull();
    expect(
      mergePartnerDiscountCodeId(
        { [PARTNER_DISCOUNT_CODE_KEY]: 'dc_1', [COMP_ALLOTMENT_OVERRIDE_KEY]: 2 },
        null
      )
    ).toEqual({ [COMP_ALLOTMENT_OVERRIDE_KEY]: 2 });
  });
});

describe('normalizeDiscountCodeParam (?code= on /register)', () => {
  it('trims and uppercases a plausible code', () => {
    expect(normalizeDiscountCodeParam(' ced25 ')).toBe('CED25');
    expect(normalizeDiscountCodeParam(['riot25', 'other'])).toBe('RIOT25');
    expect(normalizeDiscountCodeParam('early-bird_2')).toBe('EARLY-BIRD_2');
  });

  it('ignores anything that is not a code shape', () => {
    expect(normalizeDiscountCodeParam(null)).toBeNull();
    expect(normalizeDiscountCodeParam(undefined)).toBeNull();
    expect(normalizeDiscountCodeParam('')).toBeNull();
    expect(normalizeDiscountCodeParam('<script>')).toBeNull();
    expect(normalizeDiscountCodeParam('CED 25')).toBeNull();
    expect(normalizeDiscountCodeParam('A'.repeat(65))).toBeNull();
  });
});

describe('discountCodeParamError (malformed ?code= on /register)', () => {
  it('reports a code-shaped param that is not a valid code', () => {
    const message = "The discount code in your link didn't work. Type your code below and apply it.";
    expect(discountCodeParamError('CED 25')).toBe(message);
    expect(discountCodeParamError(['<script>'])).toBe(message);
    expect(discountCodeParamError('A'.repeat(65))).toBe(message);
  });

  it('says nothing when there is no code or the code looks valid', () => {
    expect(discountCodeParamError(null)).toBeNull();
    expect(discountCodeParamError(undefined)).toBeNull();
    expect(discountCodeParamError('   ')).toBeNull();
    expect(discountCodeParamError('ced25')).toBeNull();
  });
});

describe('partnerDiscountLabel and isPartnerDiscountCodeLive', () => {
  it('labels percent and amount codes', () => {
    expect(partnerDiscountLabel({ discountPercent: 25, discountAmount: null })).toBe('25% off');
    expect(partnerDiscountLabel({ discountPercent: null, discountAmount: 5000 })).toBe('$50.00 off');
    // Cents are shown as charged, never rounded down.
    expect(partnerDiscountLabel({ discountPercent: null, discountAmount: 199 })).toBe('$1.99 off');
    expect(partnerDiscountLabel({ discountPercent: 0, discountAmount: null })).toBeNull();
  });

  it('is not live when expired or at its use limit', () => {
    const now = new Date('2027-01-01T00:00:00Z');
    expect(isPartnerDiscountCodeLive({ expiresAt: null, maxUses: null }, 900, now)).toBe(true);
    expect(
      isPartnerDiscountCodeLive({ expiresAt: new Date('2026-12-31T00:00:00Z'), maxUses: null }, 0, now)
    ).toBe(false);
    expect(isPartnerDiscountCodeLive({ expiresAt: null, maxUses: 10 }, 10, now)).toBe(false);
    expect(isPartnerDiscountCodeLive({ expiresAt: null, maxUses: 10 }, 9, now)).toBe(true);
  });
});

describe('uniquePartnerPaths (#27)', () => {
  it('uses the name slug only when no other event sponsor shares it', async () => {
    const { uniquePartnerPaths } = await import('../../src/lib/sponsor-public-path');
    const paths = uniquePartnerPaths('ata-2027', [
      { id: 'es_ced', companyName: 'CED' },
      { id: 'es_a1', companyName: 'Acme Inc.' },
      { id: 'es_a2', companyName: 'Acme-Inc' },
    ]);
    expect(paths.get('es_ced')).toBe('/events/ata-2027/partners/ced');
    // Two names that slugify alike fall back to their ids, so neither link
    // can open the other organization's page or code.
    expect(paths.get('es_a1')).toBe('/events/ata-2027/partners/es_a1');
    expect(paths.get('es_a2')).toBe('/events/ata-2027/partners/es_a2');
  });
});
