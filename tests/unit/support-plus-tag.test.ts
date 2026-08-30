/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  firstSponsorsPlusEventSlug,
  parseSponsorsPlusEventSlug,
} from '@/lib/support/plus-tag';

describe('parseSponsorsPlusEventSlug (#1745)', () => {
  it('extracts the event slug from a plus-address', () => {
    expect(
      parseSponsorsPlusEventSlug('sponsors+ata-2026@support.allthingsai.org'),
    ).toBe('ata-2026');
    expect(
      parseSponsorsPlusEventSlug('Sponsors+ATA-2026@Support.Example.COM'),
    ).toBe('ata-2026');
  });

  it('rejects generic sponsors addresses without a plus-tag', () => {
    expect(
      parseSponsorsPlusEventSlug('sponsors@allthingsai.org'),
    ).toBeNull();
    expect(
      parseSponsorsPlusEventSlug('sponsors+ata@support.allthingsai.org'),
    ).toBe('ata');
    expect(parseSponsorsPlusEventSlug('tickets+ata-2026@support.example.com')).toBeNull();
  });

  it('returns a single slug when To addresses agree, else null', () => {
    expect(
      firstSponsorsPlusEventSlug([
        'sponsors+ata-2026@support.example.com',
        'cc-someone@example.com',
      ]),
    ).toBe('ata-2026');
    expect(
      firstSponsorsPlusEventSlug([
        'sponsors+ata-2026@support.example.com',
        'sponsors+other@support.example.com',
      ]),
    ).toBeNull();
  });
});
