/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

const store = vi.hoisted(() => ({
  eventSponsors: new Map<string, Row>(),
  codes: new Map<string, Row>(),
  audits: [] as Row[],
  nextId: 1,
}));

vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', () => ({
  occupyingInventoryWhere: () => ({}),
}));

vi.mock('@/lib/db', () => {
  const discountCode = {
    findFirst: vi.fn(async ({ where }: { where: Row }) => {
      const c = store.codes.get(where.id as string);
      return c && c.eventId === where.eventId ? c : null;
    }),
    findUnique: vi.fn(async ({ where }: { where: Row }) =>
      [...store.codes.values()].find((c) => c.code === where.code) ?? null
    ),
    findMany: vi.fn(async ({ where }: { where: { eventId: string; id: { in: string[] } } }) =>
      [...store.codes.values()]
        .filter((c) => c.eventId === where.eventId && where.id.in.includes(c.id as string))
        .map((c) => ({ ...c, _count: { registrations: (c.used as number | undefined) ?? 0 } }))
    ),
    create: vi.fn(async ({ data }: { data: Row }) => {
      const row = { id: `dc_${store.nextId++}`, expiresAt: null, maxUses: null, discountAmount: null, ...data };
      store.codes.set(row.id as string, row);
      return row;
    }),
  };
  const eventSponsor = {
    findFirst: vi.fn(async ({ where }: { where: Row }) => {
      const es = store.eventSponsors.get(where.id as string);
      return es && es.eventId === where.eventId ? es : null;
    }),
    findUniqueOrThrow: vi.fn(async ({ where }: { where: Row }) => store.eventSponsors.get(where.id as string)),
    update: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const es = store.eventSponsors.get(where.id as string)!;
      Object.assign(es, data);
      return es;
    }),
  };
  const auditLog = { create: vi.fn(async ({ data }: { data: Row }) => store.audits.push(data)) };
  const prisma = {
    discountCode,
    eventSponsor,
    auditLog,
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ discountCode, eventSponsor, auditLog })
    ),
  };
  return { prisma };
});

import {
  createMissingPartnerDiscountCodes,
  createPartnerDiscountCode,
  getPartnerDiscountCodes,
} from '../../src/lib/partner-discount-codes-server';
import { PARTNER_DISCOUNT_CODE_KEY } from '../../src/lib/partner-discount-code';

const communityTier = { name: 'Community Partner', price: 0, kind: 'LEVEL' };

function addPartner(id: string, name: string, extra: Row = {}) {
  store.eventSponsors.set(id, {
    id,
    eventId: 'event_1',
    customBenefits: null,
    sponsor: { companyName: name },
    tier: communityTier,
    ...extra,
  });
}

beforeEach(() => {
  store.eventSponsors.clear();
  store.codes.clear();
  store.audits.length = 0;
  store.nextId = 1;
});

describe('createPartnerDiscountCode (#27)', () => {
  it('creates ORGNAME25, links it in customBenefits, keeps other keys, and audits it', async () => {
    addPartner('es_ced', 'CED', { customBenefits: { compTicketAllotment: 5 } });

    const result = await createPartnerDiscountCode({
      eventId: 'event_1',
      eventSponsorId: 'es_ced',
      actorId: 'admin_1',
    });

    expect(result).toEqual({ status: 'created', code: 'CED25' });
    const code = [...store.codes.values()][0];
    expect(code).toMatchObject({ eventId: 'event_1', code: 'CED25', discountPercent: 25 });
    expect(store.eventSponsors.get('es_ced')!.customBenefits).toEqual({
      compTicketAllotment: 5,
      [PARTNER_DISCOUNT_CODE_KEY]: code.id,
    });
    expect(store.audits).toEqual([
      expect.objectContaining({
        actorId: 'admin_1',
        action: 'discount_code.create',
        entityId: code.id,
      }),
    ]);
  });

  it('returns the existing code instead of making a duplicate', async () => {
    addPartner('es_ced', 'CED');
    await createPartnerDiscountCode({ eventId: 'event_1', eventSponsorId: 'es_ced', actorId: 'a' });
    const again = await createPartnerDiscountCode({
      eventId: 'event_1',
      eventSponsorId: 'es_ced',
      actorId: 'a',
    });
    expect(again).toEqual({ status: 'existing', code: 'CED25' });
    expect(store.codes.size).toBe(1);
  });

  it('returns the code another organizer just linked instead of orphaning a second one', async () => {
    addPartner('es_ced', 'CED');
    // The pre-check sees no link; by the time the serializable transaction
    // re-reads the row, someone else has linked CEDRTP25.
    const { prisma } = await import('@/lib/db');
    const findFirst = prisma.eventSponsor.findFirst as unknown as ReturnType<typeof vi.fn>;
    findFirst.mockResolvedValueOnce({
      ...store.eventSponsors.get('es_ced')!,
      customBenefits: null,
    });
    store.codes.set('dc_raced', { id: 'dc_raced', eventId: 'event_1', code: 'CEDRTP25' });
    store.eventSponsors.get('es_ced')!.customBenefits = { [PARTNER_DISCOUNT_CODE_KEY]: 'dc_raced' };

    const result = await createPartnerDiscountCode({
      eventId: 'event_1',
      eventSponsorId: 'es_ced',
      actorId: 'a',
    });

    expect(result).toEqual({ status: 'existing', code: 'CEDRTP25' });
    expect(store.codes.size).toBe(1);
    expect(store.audits).toHaveLength(0);
  });

  it('refuses a name that is already taken and links nothing', async () => {
    addPartner('es_ced', 'CED');
    store.codes.set('dc_taken', { id: 'dc_taken', eventId: 'event_other', code: 'CED25' });

    const result = await createPartnerDiscountCode({
      eventId: 'event_1',
      eventSponsorId: 'es_ced',
      actorId: 'a',
    });

    expect(result).toEqual({ status: 'error', error: 'CED25 is already in use. Pick another code.' });
    expect(store.eventSponsors.get('es_ced')!.customBenefits).toBeNull();
  });

  it('uses a custom code when given and rejects bad shapes', async () => {
    addPartner('es_ced', 'CED');
    expect(
      await createPartnerDiscountCode({ eventId: 'event_1', eventSponsorId: 'es_ced', actorId: 'a', code: 'ced-rtp' })
    ).toEqual({ status: 'created', code: 'CED-RTP' });

    addPartner('es_bad', 'Bad');
    const bad = await createPartnerDiscountCode({
      eventId: 'event_1',
      eventSponsorId: 'es_bad',
      actorId: 'a',
      code: 'not a code',
    });
    expect(bad.status).toBe('error');
  });

  it('does not give a paid sponsor or another event a partner code', async () => {
    addPartner('es_gold', 'Acme', { tier: { name: 'Gold', price: 500000, kind: 'LEVEL' } });
    expect(
      (await createPartnerDiscountCode({ eventId: 'event_1', eventSponsorId: 'es_gold', actorId: 'a' })).status
    ).toBe('error');
    addPartner('es_ced', 'CED');
    expect(
      (await createPartnerDiscountCode({ eventId: 'event_2', eventSponsorId: 'es_ced', actorId: 'a' })).status
    ).toBe('error');
    expect(store.codes.size).toBe(0);
  });
});

describe('getPartnerDiscountCodes', () => {
  it('reports real usage and marks a code at its limit as not live', async () => {
    store.codes.set('dc_full', {
      id: 'dc_full', eventId: 'event_1', code: 'FULL25', discountPercent: 25,
      discountAmount: null, expiresAt: null, maxUses: 2, used: 2,
    });
    store.codes.set('dc_open', {
      id: 'dc_open', eventId: 'event_1', code: 'OPEN25', discountPercent: 25,
      discountAmount: null, expiresAt: null, maxUses: 10, used: 3,
    });
    const views = await getPartnerDiscountCodes('event_1', [
      { id: 'es_full', customBenefits: { [PARTNER_DISCOUNT_CODE_KEY]: 'dc_full' } },
      { id: 'es_open', customBenefits: { [PARTNER_DISCOUNT_CODE_KEY]: 'dc_open' } },
      { id: 'es_none', customBenefits: null },
    ]);
    expect(views.get('es_full')).toMatchObject({ code: 'FULL25', usedCount: 2, live: false });
    expect(views.get('es_open')).toMatchObject({ code: 'OPEN25', usedCount: 3, live: true });
    expect(views.has('es_none')).toBe(false);
  });
});

describe('createMissingPartnerDiscountCodes', () => {
  it('is idempotent: a second run creates nothing new', async () => {
    addPartner('es_ced', 'CED');
    addPartner('es_dock', 'The Loading Dock');
    const partners = [
      { eventSponsorId: 'es_ced', name: 'CED' },
      { eventSponsorId: 'es_dock', name: 'The Loading Dock' },
      { eventSponsorId: '', name: 'Broken' },
    ];

    const first = await createMissingPartnerDiscountCodes({ eventId: 'event_1', actorId: 'a', partners });
    expect(first.map((r) => r.result)).toEqual([
      { status: 'created', code: 'CED25' },
      { status: 'created', code: 'LOADINGDOCK25' },
      { status: 'error', error: 'Partner has no listing record.' },
    ]);

    const second = await createMissingPartnerDiscountCodes({ eventId: 'event_1', actorId: 'a', partners });
    expect(second.slice(0, 2).map((r) => r.result.status)).toEqual(['existing', 'existing']);
    expect(store.codes.size).toBe(2);

    const views = await getPartnerDiscountCodes('event_1', [
      store.eventSponsors.get('es_ced')!,
      store.eventSponsors.get('es_dock')!,
    ] as Array<{ id: string; customBenefits: unknown }>);
    expect(views.get('es_dock')).toMatchObject({ code: 'LOADINGDOCK25', label: '25% off', live: true });
  });
});
