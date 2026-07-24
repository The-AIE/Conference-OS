/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  assignTierOrdersByPosition,
  evaluateTicketLadders,
  isPriorTierExhausted,
  isTicketTypePurchasableOnLadder,
  validateLadderMembership,
  type LadderInventoryTicket,
} from '@/lib/ticket-tiers';

const now = new Date('2026-07-15T12:00:00.000Z');

function ticket(
  partial: Partial<LadderInventoryTicket> & Pick<LadderInventoryTicket, 'id'>
): LadderInventoryTicket {
  return {
    quantity: 100,
    tierGroup: 'day-2',
    tierOrder: 1,
    tierProgressionRule: 'SOLD_OUT',
    saleStartsAt: null,
    saleEndsAt: null,
    occupied: 0,
    ...partial,
  };
}

describe('validateLadderMembership', () => {
  it('allows standalone tickets with empty group', () => {
    expect(
      validateLadderMembership(
        { tierGroup: null, tierOrder: null, tierProgressionRule: null },
        []
      )
    ).toEqual({
      ok: true,
      tierGroup: null,
      tierOrder: null,
      tierProgressionRule: null,
    });
  });

  it('rejects order without a group', () => {
    const result = validateLadderMembership(
      { tierGroup: '', tierOrder: 1, tierProgressionRule: null },
      []
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/tier group/i);
  });

  it('requires positive unique order and a rule for group members', () => {
    const missingOrder = validateLadderMembership(
      {
        tierGroup: 'day-2',
        tierOrder: 0,
        tierProgressionRule: 'SOLD_OUT',
      },
      []
    );
    expect(missingOrder.ok).toBe(false);

    const missingRule = validateLadderMembership(
      { tierGroup: 'day-2', tierOrder: 1, tierProgressionRule: null },
      []
    );
    expect(missingRule.ok).toBe(false);

    const duplicate = validateLadderMembership(
      {
        id: 'b',
        tierGroup: 'day-2',
        tierOrder: 1,
        tierProgressionRule: 'SOLD_OUT',
      },
      [
        {
          id: 'a',
          tierGroup: 'day-2',
          tierOrder: 1,
          tierProgressionRule: 'SOLD_OUT',
        },
      ]
    );
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error).toMatch(/already used/i);
  });

  it('requires uniform progression rule within a group', () => {
    const result = validateLadderMembership(
      {
        id: 'b',
        tierGroup: 'day-2',
        tierOrder: 2,
        tierProgressionRule: 'SOLD_OUT_OR_EXPIRED',
      },
      [
        {
          id: 'a',
          tierGroup: 'day-2',
          tierOrder: 1,
          tierProgressionRule: 'SOLD_OUT',
        },
      ]
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/share progression rule/i);
  });

  it('accepts a valid ladder member', () => {
    const result = validateLadderMembership(
      {
        id: 'b',
        tierGroup: '  day-2  ',
        tierOrder: 2,
        tierProgressionRule: 'SOLD_OUT',
      },
      [
        {
          id: 'a',
          tierGroup: 'day-2',
          tierOrder: 1,
          tierProgressionRule: 'SOLD_OUT',
        },
      ]
    );
    expect(result).toEqual({
      ok: true,
      tierGroup: 'day-2',
      tierOrder: 2,
      tierProgressionRule: 'SOLD_OUT',
    });
  });
});

describe('evaluateTicketLadders', () => {
  it('marks only the first non-sold-out in-window tier as purchasable', () => {
    const early = ticket({
      id: 'early',
      tierOrder: 1,
      quantity: 10,
      occupied: 10,
    });
    const mid = ticket({
      id: 'mid',
      tierOrder: 2,
      quantity: 20,
      occupied: 3,
    });
    const late = ticket({
      id: 'late',
      tierOrder: 3,
      quantity: 50,
      occupied: 0,
    });

    const result = evaluateTicketLadders([early, mid, late], now);
    expect(result.get('early')).toMatchObject({
      status: 'sold_out',
      purchasable: false,
    });
    expect(result.get('mid')).toMatchObject({
      status: 'active',
      purchasable: true,
      remaining: 17,
    });
    expect(result.get('late')).toMatchObject({
      status: 'upcoming',
      purchasable: false,
    });
    expect(isTicketTypePurchasableOnLadder([early, mid, late], 'mid', now)).toBe(
      true
    );
    expect(isTicketTypePurchasableOnLadder([early, mid, late], 'late', now)).toBe(
      false
    );
  });

  it('counts active holds as occupied for sold-out progression', () => {
    const early = ticket({
      id: 'early',
      tierOrder: 1,
      quantity: 5,
      occupied: 5, // 3 sold + 2 holds
    });
    const next = ticket({ id: 'next', tierOrder: 2, occupied: 0 });
    const result = evaluateTicketLadders([early, next], now);
    expect(result.get('early')?.status).toBe('sold_out');
    expect(result.get('next')?.purchasable).toBe(true);
  });

  it('does not treat expired holds as occupying (caller already excluded them)', () => {
    // Evaluator trusts occupied; expired holds must not be included by inventory counts.
    const early = ticket({
      id: 'early',
      tierOrder: 1,
      quantity: 5,
      occupied: 4, // expired hold released
    });
    const next = ticket({ id: 'next', tierOrder: 2 });
    const result = evaluateTicketLadders([early, next], now);
    expect(result.get('early')?.purchasable).toBe(true);
    expect(result.get('next')?.purchasable).toBe(false);
  });

  it('SOLD_OUT_OR_EXPIRED unlocks next when prior sale window ends', () => {
    const early = ticket({
      id: 'early',
      tierOrder: 1,
      quantity: 100,
      occupied: 10,
      saleEndsAt: new Date('2026-07-01T00:00:00.000Z'),
      tierProgressionRule: 'SOLD_OUT_OR_EXPIRED',
    });
    const next = ticket({
      id: 'next',
      tierOrder: 2,
      tierProgressionRule: 'SOLD_OUT_OR_EXPIRED',
    });
    expect(isPriorTierExhausted(early, 'SOLD_OUT_OR_EXPIRED', now)).toBe(true);
    expect(isPriorTierExhausted(early, 'SOLD_OUT', now)).toBe(false);

    const result = evaluateTicketLadders([early, next], now);
    expect(result.get('early')?.status).toBe('closed');
    expect(result.get('next')?.purchasable).toBe(true);
  });

  it('keeps next locked under SOLD_OUT when prior only expired', () => {
    const early = ticket({
      id: 'early',
      tierOrder: 1,
      quantity: 100,
      occupied: 10,
      saleEndsAt: new Date('2026-07-01T00:00:00.000Z'),
      tierProgressionRule: 'SOLD_OUT',
    });
    const next = ticket({
      id: 'next',
      tierOrder: 2,
      tierProgressionRule: 'SOLD_OUT',
    });
    const result = evaluateTicketLadders([early, next], now);
    expect(result.get('next')?.purchasable).toBe(false);
    expect(result.get('next')?.status).toBe('upcoming');
  });

  it('marks sale-not-started tiers as upcoming even when unlocked', () => {
    const early = ticket({
      id: 'early',
      tierOrder: 1,
      occupied: 100,
      quantity: 100,
    });
    const next = ticket({
      id: 'next',
      tierOrder: 2,
      saleStartsAt: new Date('2026-08-01T00:00:00.000Z'),
    });
    const result = evaluateTicketLadders([early, next], now);
    expect(result.get('next')).toMatchObject({
      status: 'upcoming',
      purchasable: false,
    });
  });

  it('leaves standalone tickets purchasable without ladder membership', () => {
    const ga = ticket({
      id: 'ga',
      tierGroup: null,
      tierOrder: null,
      tierProgressionRule: null,
      occupied: 2,
      quantity: 50,
    });
    const result = evaluateTicketLadders([ga], now);
    expect(result.get('ga')).toMatchObject({
      status: 'standalone',
      purchasable: true,
      remaining: 48,
    });
  });
});

describe('assignTierOrdersByPosition', () => {
  it('assigns 1-based orders', () => {
    expect([...assignTierOrdersByPosition(['c', 'a', 'b']).entries()]).toEqual([
      ['c', 1],
      ['a', 2],
      ['b', 3],
    ]);
  });
});
