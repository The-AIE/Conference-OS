/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { inboundRoutingAddresses } from '@/lib/support/parse';
import {
  firstSponsorsPlusEventSlug,
  parseSponsorsPlusEventSlug,
  receivingDomainsFromInboundAddresses,
} from '@/lib/support/plus-tag';

const RECEIVING = ['support.allthingsai.org', 'support.example.com'];

describe('parseSponsorsPlusEventSlug (#1745)', () => {
  it('extracts the event slug from a plus-address on a receiving domain', () => {
    expect(
      parseSponsorsPlusEventSlug(
        'sponsors+ata-2026@support.allthingsai.org',
        RECEIVING,
      ),
    ).toBe('ata-2026');
    expect(
      parseSponsorsPlusEventSlug(
        'Sponsors+ATA-2026@Support.Example.COM',
        RECEIVING,
      ),
    ).toBe('ata-2026');
  });

  it('rejects generic sponsors addresses without a plus-tag', () => {
    expect(
      parseSponsorsPlusEventSlug('sponsors@allthingsai.org', RECEIVING),
    ).toBeNull();
    expect(
      parseSponsorsPlusEventSlug(
        'sponsors+ata@support.allthingsai.org',
        RECEIVING,
      ),
    ).toBe('ata');
    expect(
      parseSponsorsPlusEventSlug(
        'tickets+ata-2026@support.example.com',
        RECEIVING,
      ),
    ).toBeNull();
  });

  it('rejects a plus-tag whose domain is not a receiving domain', () => {
    expect(
      parseSponsorsPlusEventSlug(
        'sponsors+ata-2026@attacker.example',
        RECEIVING,
      ),
    ).toBeNull();
    expect(
      parseSponsorsPlusEventSlug(
        'sponsors+ata-2026@support.allthingsai.org',
        [],
      ),
    ).toBeNull();
  });

  it('returns a single slug when To addresses agree, else null', () => {
    expect(
      firstSponsorsPlusEventSlug(
        [
          'sponsors+ata-2026@support.example.com',
          'cc-someone@example.com',
        ],
        RECEIVING,
      ),
    ).toBe('ata-2026');
    expect(
      firstSponsorsPlusEventSlug(
        [
          'sponsors+ata-2026@support.example.com',
          'sponsors+other@support.example.com',
        ],
        RECEIVING,
      ),
    ).toBeNull();
  });

  it('does not honor a plus-tag that only appears on CC', () => {
    const routing = inboundRoutingAddresses({
      to: ['sponsors@support.allthingsai.org'],
      received_for: ['sponsors@support.allthingsai.org'],
    });
    expect(routing).toEqual(['sponsors@support.allthingsai.org']);
    expect(
      firstSponsorsPlusEventSlug(routing, RECEIVING),
    ).toBeNull();
    expect(
      parseSponsorsPlusEventSlug(
        'sponsors+target-event@attacker.example',
        RECEIVING,
      ),
    ).toBeNull();
  });
});

describe('receivingDomainsFromInboundAddresses (#1745)', () => {
  it('unions inboundAddress domains with SUPPORT_INBOUND_DOMAIN extras', () => {
    expect(
      receivingDomainsFromInboundAddresses(
        [
          'ata-sponsors@support.allthingsai.org',
          'orbital-general@support.example.com',
          null,
        ],
        ['support.allthingsai.org', '  Support.Example.COM  '],
      ).sort(),
    ).toEqual(['support.allthingsai.org', 'support.example.com']);
  });
});
