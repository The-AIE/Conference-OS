/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  filterPubliclyPurchasableTicketTypes,
  isPubliclyPurchasableTicketType,
  publiclyPurchasableTicketTypeWhere,
} from '@/lib/public-tickets';

describe('publicly purchasable ticket filter (#381 / #380)', () => {
  const earlyBird = {
    id: 'tt-early',
    quantity: 100,
    isComped: false,
    isScholarship: false,
  };
  const scholarshipComp = {
    id: 'tt-scholarship',
    quantity: 50,
    isComped: true,
    isScholarship: true,
    name: 'Scholarship Comp',
  };
  const pureComp = {
    id: 'tt-comp',
    quantity: 10,
    isComped: true,
    isScholarship: false,
  };
  const pureScholarship = {
    id: 'tt-schol-only',
    quantity: 10,
    isComped: false,
    isScholarship: true,
  };
  const soldOut = {
    id: 'tt-sold-out',
    quantity: 0,
    isComped: false,
    isScholarship: false,
  };

  it('excludes isComped and isScholarship tiers (including $0 Scholarship Comp)', () => {
    expect(isPubliclyPurchasableTicketType(earlyBird)).toBe(true);
    expect(isPubliclyPurchasableTicketType(scholarshipComp)).toBe(false);
    expect(isPubliclyPurchasableTicketType(pureComp)).toBe(false);
    expect(isPubliclyPurchasableTicketType(pureScholarship)).toBe(false);
    expect(isPubliclyPurchasableTicketType(soldOut)).toBe(false);
  });

  it('requires remaining inventory when provided (individual + group agree)', () => {
    expect(
      isPubliclyPurchasableTicketType(earlyBird, { remaining: 5 })
    ).toBe(true);
    expect(
      isPubliclyPurchasableTicketType(earlyBird, { remaining: 0 })
    ).toBe(false);
  });

  it('filterPubliclyPurchasableTicketTypes drops comp/scholarship from mixed catalogs', () => {
    const catalog = filterPubliclyPurchasableTicketTypes([
      earlyBird,
      scholarshipComp,
      pureComp,
      pureScholarship,
      soldOut,
      {
        id: 'tt-ga',
        quantity: 200,
        isComped: false,
        isScholarship: false,
      },
    ]);
    expect(catalog.map((t) => t.id)).toEqual(['tt-early', 'tt-ga']);
    expect(catalog.some((t) => t.id === 'tt-scholarship')).toBe(false);
  });

  it('inventory map zeros remaining for both individual and group catalogs', () => {
    const inventory = new Map([
      ['tt-early', { remaining: 0 }],
      ['tt-ga', { remaining: 3 }],
    ]);
    const catalog = filterPubliclyPurchasableTicketTypes(
      [
        earlyBird,
        {
          id: 'tt-ga',
          quantity: 200,
          isComped: false,
          isScholarship: false,
        },
        scholarshipComp,
      ],
      inventory
    );
    expect(catalog.map((t) => t.id)).toEqual(['tt-ga']);
  });

  it('Prisma where clause encodes quantity>0, not comped, not scholarship', () => {
    const where = publiclyPurchasableTicketTypeWhere(
      new Date('2026-07-01T12:00:00.000Z')
    );
    expect(where.quantity).toEqual({ gt: 0 });
    expect(where.isComped).toBe(false);
    expect(where.isScholarship).toBe(false);
    expect(where.AND).toHaveLength(2);
  });
});
