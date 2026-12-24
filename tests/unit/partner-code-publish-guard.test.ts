/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * A partner page shows a code only after the organizer confirmed that code's
 * warnings. Changing the linked code takes it off the page, and publishing
 * is refused unless the linked code is the one the organizer reviewed.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isPartnerDiscountCodePublished,
  PARTNER_DISCOUNT_CODE_KEY,
  PUBLISHED_PARTNER_DISCOUNT_CODE_KEY,
} from '../../src/lib/partner-discount-code';

type Row = {
  id: string;
  eventId: string;
  customBenefits: Record<string, unknown> | null;
  publishCodeOnPartnerPage: boolean;
  tier: { name: string; price: number; kind: string };
  sponsor: { companyName: string };
};
type Code = { id: string; eventId: string; code: string };

const state = vi.hoisted(() => ({
  row: null as unknown as Row,
  codes: [] as Code[],
  audit: [] as Array<Record<string, unknown>>,
}));

const tx = vi.hoisted(() => {
  const matches = (where: Record<string, unknown>) =>
    state.row.id === where.id && (where.eventId == null || state.row.eventId === where.eventId);
  return {
    eventSponsor: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if ('customBenefits' in where) return null;
        if (where.id && typeof where.id === 'object') return null;
        return matches(where) ? { ...state.row } : null;
      }),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          if (where.id !== state.row.id) throw new Error('missing row');
          const next = { ...data };
          if (next.customBenefits && typeof next.customBenefits !== 'object') {
            next.customBenefits = null;
          }
          Object.assign(state.row, next);
          return { ...state.row };
        }
      ),
    },
    discountCode: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; eventId: string } }) =>
        state.codes.find((c) => c.id === where.id && c.eventId === where.eventId) ?? null
      ),
      findUnique: vi.fn(async ({ where }: { where: { code: string } }) =>
        state.codes.find((c) => c.code === where.code) ?? null
      ),
      create: vi.fn(async ({ data }: { data: { eventId: string; code: string } }) => {
        const created = { id: `dc_${state.codes.length + 1}`, ...data };
        state.codes.push(created);
        return { id: created.id };
      }),
    },
    auditLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.audit.push(data);
        return data;
      }),
    },
  };
});

vi.mock('@/lib/db', () => ({
  prisma: {
    ...tx,
    $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
  },
}));

import {
  createPartnerDiscountCode,
  setPartnerCodePublished,
  setPartnerDiscountCode,
} from '../../src/lib/partner-discount-code-server';

const COMMUNITY_TIER = { name: 'Community Partner', price: 0, kind: 'LEVEL' };

function seed(linkedCodeId: string | null, published: boolean) {
  state.row = {
    id: 'es_1',
    eventId: 'event_1',
    customBenefits: linkedCodeId
      ? {
          [PARTNER_DISCOUNT_CODE_KEY]: linkedCodeId,
          // A published fixture carries the approval id, as the publish action records it.
          ...(published ? { [PUBLISHED_PARTNER_DISCOUNT_CODE_KEY]: linkedCodeId } : {}),
        }
      : null,
    publishCodeOnPartnerPage: published,
    tier: COMMUNITY_TIER,
    sponsor: { companyName: 'Echo' },
  };
}

const publish = (expectedDiscountCodeId: string | null, on = true) =>
  setPartnerCodePublished({
    eventId: 'event_1',
    eventSponsorId: 'es_1',
    publish: on,
    expectedDiscountCodeId,
    actorId: 'admin_1',
  });

beforeEach(() => {
  vi.clearAllMocks();
  state.codes = [
    { id: 'dc_echo', eventId: 'event_1', code: 'ECHO25' },
    { id: 'dc_vip', eventId: 'event_1', code: 'VIP90' },
  ];
  state.audit = [];
});

describe('changing the linked code unpublishes it', () => {
  it('relinking a published partner to another code turns the partner page code off', async () => {
    seed('dc_echo', true);
    await setPartnerDiscountCode('event_1', 'es_1', 'dc_vip');
    expect(state.row.customBenefits).toEqual({ [PARTNER_DISCOUNT_CODE_KEY]: 'dc_vip' });
    expect(state.row.publishCodeOnPartnerPage).toBe(false);
    expect(isPartnerDiscountCodePublished(state.row)).toBe(false);
  });

  it('unlinking turns it off too', async () => {
    seed('dc_echo', true);
    await setPartnerDiscountCode('event_1', 'es_1', null);
    expect(state.row.publishCodeOnPartnerPage).toBe(false);
    expect(isPartnerDiscountCodePublished(state.row)).toBe(false);
  });

  it('re-saving the same code keeps the organizer\'s choice', async () => {
    seed('dc_echo', true);
    await setPartnerDiscountCode('event_1', 'es_1', 'dc_echo');
    expect(state.row.publishCodeOnPartnerPage).toBe(true);
    expect(isPartnerDiscountCodePublished(state.row)).toBe(true);
  });

  it('a refused relink leaves the published code alone', async () => {
    seed('dc_echo', true);
    await expect(setPartnerDiscountCode('event_1', 'es_1', 'dc_missing')).rejects.toThrow(
      'Discount code not found for this event.'
    );
    expect(state.row.publishCodeOnPartnerPage).toBe(true);
    expect(state.row.customBenefits).toEqual({
      [PARTNER_DISCOUNT_CODE_KEY]: 'dc_echo',
      [PUBLISHED_PARTNER_DISCOUNT_CODE_KEY]: 'dc_echo',
    });
    expect(isPartnerDiscountCodePublished(state.row)).toBe(true);
  });

  it('creating and linking a new code starts unpublished', async () => {
    seed(null, true);
    const result = await createPartnerDiscountCode({
      eventId: 'event_1',
      eventSponsorId: 'es_1',
      actorId: 'admin_1',
      code: 'NEW25',
    });
    expect(result).toEqual({ status: 'created', code: 'NEW25' });
    expect(state.row.publishCodeOnPartnerPage).toBe(false);
  });
});

describe('setPartnerCodePublished', () => {
  it('publishes the code the organizer reviewed and records who did it', async () => {
    seed('dc_echo', false);
    await expect(publish('dc_echo')).resolves.toEqual({ companyName: 'Echo' });
    expect(state.row.publishCodeOnPartnerPage).toBe(true);
    expect(state.row.customBenefits).toEqual({
      [PARTNER_DISCOUNT_CODE_KEY]: 'dc_echo',
      [PUBLISHED_PARTNER_DISCOUNT_CODE_KEY]: 'dc_echo',
    });
    // One EventSponsor write: pins publication approval to the exact reviewed code id.
    expect(tx.eventSponsor.update).toHaveBeenCalledTimes(1);
    expect(tx.eventSponsor.update).toHaveBeenCalledWith({
      where: { id: 'es_1' },
      data: {
        publishCodeOnPartnerPage: true,
        customBenefits: {
          [PARTNER_DISCOUNT_CODE_KEY]: 'dc_echo',
          [PUBLISHED_PARTNER_DISCOUNT_CODE_KEY]: 'dc_echo',
        },
      },
    });
    expect(isPartnerDiscountCodePublished(state.row)).toBe(true);
    // Even if an older deployment replaces partnerDiscountCodeId without clearing
    // publishCodeOnPartnerPage, read-time verification rejects the unapproved code.
    expect(
      isPartnerDiscountCodePublished({
        publishCodeOnPartnerPage: true,
        customBenefits: {
          [PARTNER_DISCOUNT_CODE_KEY]: 'dc_vip',
          [PUBLISHED_PARTNER_DISCOUNT_CODE_KEY]: 'dc_echo',
        },
      })
    ).toBe(false);
    expect(state.audit).toEqual([
      expect.objectContaining({
        actorType: 'HUMAN',
        actorId: 'admin_1',
        action: 'event_sponsor.partner_code_publish',
        entityType: 'EventSponsor',
        entityId: 'es_1',
        diff: {
          eventId: 'event_1',
          publishCodeOnPartnerPage: true,
          discountCodeId: 'dc_echo',
          code: 'ECHO25',
        },
      }),
    ]);
  });

  it('refuses when the linked code is not the one whose warnings were confirmed', async () => {
    seed('dc_vip', false);
    await expect(publish('dc_echo')).rejects.toThrow("This partner's code changed");
    expect(state.row.publishCodeOnPartnerPage).toBe(false);
    expect(state.audit).toEqual([]);
  });

  it('refuses a code deleted and recreated under the same string', async () => {
    // The organizer reviewed ECHO25 at 25% off; it was replaced by a new
    // ECHO25 row with harsher terms, which is a different DiscountCode id.
    state.codes = [{ id: 'dc_echo_v2', eventId: 'event_1', code: 'ECHO25' }];
    seed('dc_echo_v2', false);
    await expect(publish('dc_echo')).rejects.toThrow("This partner's code changed");
    expect(state.row.publishCodeOnPartnerPage).toBe(false);
  });

  it('refuses to publish without a named code or with nothing linked', async () => {
    seed('dc_echo', false);
    await expect(publish(null)).rejects.toThrow("This partner's code changed");
    seed(null, false);
    await expect(publish('dc_echo')).rejects.toThrow('Link a discount code before publishing it.');
    expect(state.row.publishCodeOnPartnerPage).toBe(false);
  });

  it('unpublishing needs no code and is audited', async () => {
    seed('dc_vip', true);
    await publish(null, false);
    expect(state.row.publishCodeOnPartnerPage).toBe(false);
    expect(state.audit[0]).toMatchObject({
      action: 'event_sponsor.partner_code_unpublish',
      diff: { publishCodeOnPartnerPage: false, discountCodeId: 'dc_vip', code: 'VIP90' },
    });
  });

  it('refuses paid sponsors and other events', async () => {
    seed('dc_echo', false);
    state.row.tier = { name: 'Gold', price: 500000, kind: 'LEVEL' };
    await expect(publish('dc_echo')).rejects.toThrow('Community partner not found for this event.');
    seed('dc_echo', false);
    state.row.eventId = 'event_other';
    await expect(publish('dc_echo')).rejects.toThrow('Community partner not found for this event.');
    expect(state.row.publishCodeOnPartnerPage).toBe(false);
  });
});

describe('createPartnerDiscountCode existing link before suggestion', () => {
  it('returns existing code for a non-ASCII partner name when already linked', async () => {
    seed('dc_echo', false);
    state.row.sponsor.companyName = '東京';
    const result = await createPartnerDiscountCode({
      eventId: 'event_1',
      eventSponsorId: 'es_1',
      actorId: 'admin_1',
    });
    expect(result).toEqual({ status: 'existing', code: 'ECHO25' });
  });
});
