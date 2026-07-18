/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  assertUniqueTicketTypeNames,
  databaseIdentity,
  diffTicketTypeConfig,
  ticketTypeConfigFromSource,
} from '../../scripts/ticket-type-sync.mjs';

const sourceTicket = {
  description: 'Full conference access',
  price: 29900,
  quantity: 200,
  sold: 99,
  isScholarship: false,
  isComped: false,
  isVirtual: false,
  saleStartsAt: new Date('2026-04-01T00:00:00.000Z'),
  saleEndsAt: new Date('2027-03-21T00:00:00.000Z'),
  espTagId: null,
};

describe('ticket type sync helpers', () => {
  it('identifies pooled and direct URLs for the same database as identical', () => {
    expect(
      databaseIdentity('postgresql://user:secret@ep-example-pooler.neon.tech/neondb')
    ).toBe(
      databaseIdentity('postgresql://other:password@ep-example.neon.tech/neondb')
    );
  });

  it('copies configuration without copying the source sold counter', () => {
    const config = ticketTypeConfigFromSource(sourceTicket);

    expect(config).toMatchObject({ price: 29900, quantity: 200 });
    expect(config).not.toHaveProperty('sold');
  });

  it('reports only configuration fields that differ', () => {
    const config = ticketTypeConfigFromSource(sourceTicket);
    const differences = diffTicketTypeConfig(config, {
      ...sourceTicket,
      price: 39900,
      sold: 12,
    });

    expect(differences).toEqual([
      { field: 'price', from: 39900, to: 29900 },
    ]);
  });

  it('compares dates by value rather than object identity', () => {
    const config = ticketTypeConfigFromSource(sourceTicket);
    const differences = diffTicketTypeConfig(config, {
      ...sourceTicket,
      saleStartsAt: new Date('2026-04-01T00:00:00.000Z'),
      saleEndsAt: new Date('2027-03-21T00:00:00.000Z'),
    });

    expect(differences).toEqual([]);
  });

  it('rejects duplicate names that would make an upsert ambiguous', () => {
    expect(() =>
      assertUniqueTicketTypeNames(
        [{ name: 'VIP' }, { name: 'VIP' }],
        'Source event'
      )
    ).toThrow(/duplicate ticket type name "VIP"/);
  });
});
