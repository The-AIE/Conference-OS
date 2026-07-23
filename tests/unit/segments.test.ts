/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildSegmentRegistrationWhere,
  compileSegmentFilter,
  normalizeSegmentName,
  parseSegmentDefinition,
  SEGMENT_FIELD_SPECS,
} from '@/lib/segments';

describe('parseSegmentDefinition', () => {
  it('requires a top-level and/or group', () => {
    expect(parseSegmentDefinition({ field: 'status', op: 'eq', value: 'CONFIRMED' })).toEqual({
      ok: false,
      error: 'Filter definition must start with an "and" or "or" group',
    });
    expect(parseSegmentDefinition(null).ok).toBe(false);
    expect(parseSegmentDefinition('nope').ok).toBe(false);
  });

  it('accepts a simple AND group of allowlisted conditions', () => {
    const parsed = parseSegmentDefinition({
      op: 'and',
      conditions: [
        { field: 'status', op: 'in', value: ['CONFIRMED', 'CHECKED_IN'] },
        { field: 'isScholarship', op: 'eq', value: true },
      ],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.op).toBe('and');
    expect(parsed.value.conditions).toHaveLength(2);
  });

  it('rejects unknown fields (allowlist gate)', () => {
    const parsed = parseSegmentDefinition({
      op: 'and',
      conditions: [{ field: 'clerkUserId', op: 'eq', value: 'user_1' }],
    });
    expect(parsed).toEqual({
      ok: false,
      error: 'Field "clerkUserId" is not filterable',
    });
  });

  it('rejects operators not allowed for a field', () => {
    const parsed = parseSegmentDefinition({
      op: 'and',
      conditions: [{ field: 'isScholarship', op: 'contains', value: 'yes' }],
    });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toMatch(/not allowed for field "isScholarship"/);
  });

  it('rejects invalid enum values', () => {
    const parsed = parseSegmentDefinition({
      op: 'and',
      conditions: [{ field: 'status', op: 'eq', value: 'HACKED' }],
    });
    expect(parsed).toEqual({
      ok: false,
      error: 'Field "status" has an invalid value',
    });
  });

  it('rejects empty groups and oversized trees', () => {
    expect(
      parseSegmentDefinition({ op: 'and', conditions: [] }).ok
    ).toBe(false);

    const tooDeep = {
      op: 'and',
      conditions: [
        {
          op: 'or',
          conditions: [
            {
              op: 'and',
              conditions: [
                {
                  op: 'or',
                  conditions: [
                    {
                      op: 'and',
                      conditions: [
                        {
                          op: 'or',
                          conditions: [
                            {
                              op: 'and',
                              conditions: [
                                {
                                  op: 'or',
                                  conditions: [
                                    {
                                      op: 'and',
                                      conditions: [
                                        {
                                          op: 'or',
                                          conditions: [
                                            {
                                              field: 'status',
                                              op: 'eq',
                                              value: 'CONFIRMED',
                                            },
                                          ],
                                        },
                                      ],
                                    },
                                  ],
                                },
                              ],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const deep = parseSegmentDefinition(tooDeep);
    expect(deep.ok).toBe(false);
    if (deep.ok) return;
    expect(deep.error).toMatch(/max nesting depth/);
  });

  it('requires values for comparison ops and not for null checks', () => {
    expect(
      parseSegmentDefinition({
        op: 'and',
        conditions: [{ field: 'email', op: 'eq' }],
      }).ok
    ).toBe(false);

    const ok = parseSegmentDefinition({
      op: 'and',
      conditions: [{ field: 'checkInAt', op: 'is_not_null' }],
    });
    expect(ok.ok).toBe(true);
  });
});

describe('compileSegmentFilter', () => {
  it('compiles status + ticket type filters into Prisma where', () => {
    const where = compileSegmentFilter({
      op: 'and',
      conditions: [
        { field: 'status', op: 'in', value: ['CONFIRMED', 'CHECKED_IN'] },
        { field: 'ticketTypeId', op: 'eq', value: 'tt_vip' },
      ],
    });
    expect(where).toEqual({
      AND: [
        { status: { in: ['CONFIRMED', 'CHECKED_IN'] } },
        { ticketTypeId: 'tt_vip' },
      ],
    });
  });

  it('compiles string contains with case-insensitive mode', () => {
    const where = compileSegmentFilter({
      op: 'and',
      conditions: [
        { field: 'organization', op: 'contains', value: 'Acme' },
        { field: 'email', op: 'starts_with', value: 'ceo@' },
      ],
    });
    expect(where).toEqual({
      AND: [
        { organization: { contains: 'Acme', mode: 'insensitive' } },
        { email: { startsWith: 'ceo@', mode: 'insensitive' } },
      ],
    });
  });

  it('compiles null checks and date comparisons', () => {
    const where = compileSegmentFilter({
      op: 'or',
      conditions: [
        { field: 'checkInAt', op: 'is_not_null' },
        {
          field: 'createdAt',
          op: 'gte',
          value: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    expect(where).toEqual({
      OR: [
        { checkInAt: { not: null } },
        { createdAt: { gte: new Date('2026-01-01T00:00:00.000Z') } },
      ],
    });
  });

  it('compiles boolean equality', () => {
    expect(
      compileSegmentFilter({
        op: 'and',
        conditions: [{ field: 'isScholarship', op: 'eq', value: false }],
      })
    ).toEqual({ isScholarship: false });
  });

  it('compiles nested AND/OR trees', () => {
    const where = compileSegmentFilter({
      op: 'and',
      conditions: [
        { field: 'status', op: 'eq', value: 'CONFIRMED' },
        {
          op: 'or',
          conditions: [
            { field: 'smsConsent', op: 'eq', value: true },
            { field: 'email', op: 'contains', value: '@partner.com' },
          ],
        },
      ],
    });
    expect(where).toEqual({
      AND: [
        { status: 'CONFIRMED' },
        {
          OR: [
            { smsConsent: true },
            { email: { contains: '@partner.com', mode: 'insensitive' } },
          ],
        },
      ],
    });
  });

  it('throws on invalid definitions (never emits raw field paths)', () => {
    expect(() =>
      compileSegmentFilter({
        op: 'and',
        conditions: [{ field: '__proto__', op: 'eq', value: 'x' }],
      })
    ).toThrow(/not filterable/);

    expect(() =>
      compileSegmentFilter({
        op: 'and',
        conditions: [{ field: 'status', op: 'eq', value: 'NOPE' }],
      })
    ).toThrow(/invalid value/);
  });

  it('never allows arbitrary Prisma operators via value objects', () => {
    // value must be a scalar/list for allowlisted ops — not a Prisma fragment
    const parsed = parseSegmentDefinition({
      op: 'and',
      conditions: [
        {
          field: 'email',
          op: 'eq',
          value: { not: { equals: 'x' } },
        },
      ],
    });
    expect(parsed.ok).toBe(false);
  });
});

describe('buildSegmentRegistrationWhere', () => {
  it('always scopes to eventId so segments cannot leak across events', () => {
    const where = buildSegmentRegistrationWhere('evt_1', {
      op: 'and',
      conditions: [{ field: 'status', op: 'eq', value: 'CONFIRMED' }],
    });
    expect(where).toEqual({
      AND: [{ eventId: 'evt_1' }, { status: 'CONFIRMED' }],
    });
  });

  it('requires eventId', () => {
    expect(() =>
      buildSegmentRegistrationWhere('', {
        op: 'and',
        conditions: [{ field: 'status', op: 'eq', value: 'CONFIRMED' }],
      })
    ).toThrow(/eventId/);
  });
});

describe('normalizeSegmentName', () => {
  it('trims and enforces length', () => {
    expect(normalizeSegmentName('  VIPs  ')).toBe('VIPs');
    expect(normalizeSegmentName('')).toBeNull();
    expect(normalizeSegmentName('x'.repeat(121))).toBeNull();
    expect(normalizeSegmentName(42)).toBeNull();
  });
});

describe('allowlist completeness', () => {
  it('exposes only Registration-safe fields', () => {
    // Guard against accidental expansion to sensitive columns.
    const forbidden = [
      'clerkUserId',
      'transferTokenHash',
      'emailVerifyTokenHash',
      'phoneVerifyCodeHash',
      'stripePaymentId',
      'qrCode',
    ];
    for (const field of forbidden) {
      expect(Object.hasOwn(SEGMENT_FIELD_SPECS, field)).toBe(false);
    }
  });
});
