/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import { inboundRoutingAddresses } from '@/lib/support/parse';
import {
  firstSponsorsPlusEventSlug,
  parseSponsorsPlusEventSlug,
  receivingDomainsFromInboundAddresses,
} from '@/lib/support/plus-tag';

const RECEIVING = ['support.example.org', 'support.example.com'];

describe('parseSponsorsPlusEventSlug (#1745)', () => {
  it('extracts the event slug from a plus-address on a receiving domain', () => {
    expect(
      parseSponsorsPlusEventSlug(
        'sponsors+example-conf-2026@support.example.org',
        RECEIVING,
      ),
    ).toBe('example-conf-2026');
    expect(
      parseSponsorsPlusEventSlug(
        'Sponsors+Example-Conf-2026@Support.Example.COM',
        RECEIVING,
      ),
    ).toBe('example-conf-2026');
  });

  it('rejects generic sponsors addresses without a plus-tag', () => {
    expect(
      parseSponsorsPlusEventSlug('sponsors@example.org', RECEIVING),
    ).toBeNull();
    expect(
      parseSponsorsPlusEventSlug(
        'sponsors+example-conf@support.example.org',
        RECEIVING,
      ),
    ).toBe('example-conf');
    expect(
      parseSponsorsPlusEventSlug(
        'tickets+example-conf-2026@support.example.com',
        RECEIVING,
      ),
    ).toBeNull();
  });

  it('rejects a plus-tag whose domain is not a receiving domain', () => {
    expect(
      parseSponsorsPlusEventSlug(
        'sponsors+example-conf-2026@attacker.example',
        RECEIVING,
      ),
    ).toBeNull();
    expect(
      parseSponsorsPlusEventSlug(
        'sponsors+example-conf-2026@support.example.org',
        [],
      ),
    ).toBeNull();
  });

  it('returns a single slug when To addresses agree, else null', () => {
    expect(
      firstSponsorsPlusEventSlug(
        [
          'sponsors+example-conf-2026@support.example.com',
          'cc-someone@example.com',
        ],
        RECEIVING,
      ),
    ).toBe('example-conf-2026');
    expect(
      firstSponsorsPlusEventSlug(
        [
          'sponsors+example-conf-2026@support.example.com',
          'sponsors+other@support.example.com',
        ],
        RECEIVING,
      ),
    ).toBeNull();
  });

  it('does not honor a plus-tag that only appears on CC', () => {
    const routing = inboundRoutingAddresses({
      to: ['sponsors@support.example.org'],
      received_for: ['sponsors@support.example.org'],
    });
    expect(routing).toEqual(['sponsors@support.example.org']);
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
          'desk-sponsors@support.example.org',
          'orbital-general@support.example.com',
          null,
        ],
        ['support.example.org', '  Support.Example.COM  '],
      ).sort(),
    ).toEqual(['support.example.com', 'support.example.org']);
  });
});
