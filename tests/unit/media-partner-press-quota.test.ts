/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1248 — sponsored press-credential slot quota vs SponsorBenefit.quantity.
 * Atomic claim, concurrency, add-on grants, null sponsor = #791 unchanged.
 *
 * Does not re-enable the shared rate limiter. These tests cover quota /
 * atomic claim, not rate limiting; leave RATE_LIMIT_DISABLED as vitest
 * configures it (true). Still use a distinct synthetic IP and clear the
 * in-memory limiter map so we never touch the shared "unknown" bucket.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetRateLimitForTests } from '@/lib/rate-limit';

const mocks = vi.hoisted(() => ({
  eventSponsorFindUnique: vi.fn(),
  mediaRegistrationCount: vi.fn(),
  mediaRegistrationFindFirst: vi.fn(),
  mediaRegistrationCreate: vi.fn(),
  sponsorTierFindMany: vi.fn(),
  queryRaw: vi.fn(),
  transaction: vi.fn(),
  headers: vi.fn(),
  eventFindUnique: vi.fn(),
  mediaCreate: vi.fn(),
  sendEmail: vi.fn(),
  assertNotDemoEventBySlug: vi.fn(),
  assertNotBot: vi.fn(),
  recordActivity: vi.fn(),
  eventSponsorFindFirst: vi.fn(),
  claimSponsoredPressSlot: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    eventSponsor: {
      findUnique: mocks.eventSponsorFindUnique,
      findFirst: mocks.eventSponsorFindFirst,
    },
    mediaRegistration: {
      count: mocks.mediaRegistrationCount,
      findFirst: mocks.mediaRegistrationFindFirst,
      create: (...args: unknown[]) => {
        mocks.mediaCreate(...args);
        return mocks.mediaRegistrationCreate(...args);
      },
    },
    sponsorTier: { findMany: mocks.sponsorTierFindMany },
    event: { findUnique: mocks.eventFindUnique },
    $transaction: mocks.transaction,
    $queryRaw: mocks.queryRaw,
  },
}));

vi.mock('next/headers', () => ({
  headers: mocks.headers,
}));
vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: mocks.assertNotBot,
}));
vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEventBySlug: mocks.assertNotDemoEventBySlug,
  assertNotDemoEvent: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ requireAdmin: vi.fn() }));
vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import {
  assertSponsoredPressSlotAvailable,
  claimSponsoredPressSlot,
  getSponsoredPressSlotQuota,
  simulateConcurrentPressSlotClaims,
  sumPressCredentialQuota,
} from '@/lib/media-partner-press-quota';
import { submitMediaRegistration } from '@/app/(public)/events/[eventSlug]/media/actions';

const VALID_MEDIA_FORM = {
  firstName: 'Jane',
  lastName: 'Reporter',
  email: 'jane@outlet.example',
  outlet: 'Outlet News',
  roleTitle: 'Staff writer',
  portfolioUrl: 'https://outlet.example/jane',
  coverageIntent: 'Covering keynotes and startup product launches on the floor.',
  datesAttending: 'Day 1 only',
};

beforeEach(() => {
  vi.clearAllMocks();
  _resetRateLimitForTests();
  mocks.assertNotBot.mockResolvedValue({ ok: true });
  mocks.assertNotDemoEventBySlug.mockResolvedValue(undefined);
  // Distinct synthetic IP — never the shared default "unknown" bucket.
  mocks.headers.mockResolvedValue({
    get: (name: string) => (name === 'x-forwarded-for' ? '10.0.30.1' : null),
  });
  mocks.eventFindUnique.mockResolvedValue({ id: 'event-1', name: 'Test Conf' });
  mocks.mediaCreate.mockResolvedValue({
    id: 'media-1',
    firstName: 'Jane',
    lastName: 'Reporter',
    outlet: 'Outlet News',
  });
  mocks.mediaRegistrationCreate.mockResolvedValue({
    id: 'media-1',
    firstName: 'Jane',
    lastName: 'Reporter',
    outlet: 'Outlet News',
  });
  mocks.sendEmail.mockResolvedValue({ success: true });
  mocks.recordActivity.mockResolvedValue({ ok: true, id: 'a', created: true });
  mocks.sponsorTierFindMany.mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  _resetRateLimitForTests();
});

describe('sumPressCredentialQuota / concurrent simulation (#1248)', () => {
  it('sums only press-credential quantities', () => {
    expect(
      sumPressCredentialQuota([
        { name: 'Sponsored press credentials', quantity: 3 },
        { name: 'Complimentary tickets', quantity: 5 },
        { name: 'Logo placement', quantity: null },
      ])
    ).toBe(3);
  });

  it('two simultaneous claims against quota 1 accept exactly one', () => {
    const result = simulateConcurrentPressSlotClaims({
      quota: 1,
      attempts: 2,
    });
    expect(result.accepted).toBe(1);
    expect(result.rejected).toBe(1);
    expect(result.used).toBe(1);
  });

  it('retried same email is idempotent and does not double-consume', () => {
    const result = simulateConcurrentPressSlotClaims({
      quota: 2,
      attempts: 3,
      emailKeys: ['a@x.com', 'a@x.com', 'b@x.com'],
    });
    expect(result.accepted).toBe(2);
    expect(result.used).toBe(2);
    expect(result.results.filter((r) => r === 'idempotent')).toHaveLength(1);
  });
});

describe('getSponsoredPressSlotQuota (#1248)', () => {
  it('sums press-credential benefit quantities and counts active links', async () => {
    mocks.eventSponsorFindUnique.mockResolvedValue({
      id: 'es-1',
      eventId: 'event-1',
      tier: {
        benefitItems: [
          {
            id: 'b1',
            tierId: 't1',
            name: 'Sponsored press credentials',
            description: '',
            quantity: 3,
            displayOrder: 0,
            alsoGrantedByAddOnIds: [],
          },
          {
            id: 'b2',
            tierId: 't1',
            name: 'Complimentary tickets',
            description: '',
            quantity: 5,
            displayOrder: 1,
            alsoGrantedByAddOnIds: [],
          },
        ],
      },
      addOns: [],
    });
    mocks.mediaRegistrationCount.mockResolvedValue(2);

    const stats = await getSponsoredPressSlotQuota('es-1');
    expect(stats).toEqual({
      eventSponsorId: 'es-1',
      quota: 3,
      used: 2,
      remaining: 1,
    });
  });

  it('includes effective add-on–granted press benefits in quota', async () => {
    mocks.eventSponsorFindUnique.mockResolvedValue({
      id: 'es-1',
      eventId: 'event-1',
      tier: {
        benefitItems: [
          {
            id: 'b-tier',
            tierId: 't1',
            name: 'Logo placement',
            description: '',
            quantity: null,
            displayOrder: 0,
            alsoGrantedByAddOnIds: [],
          },
        ],
      },
      addOns: [{ addOnId: 'addon-press' }],
    });
    mocks.sponsorTierFindMany.mockResolvedValue([
      {
        benefitItems: [
          {
            id: 'b-addon',
            tierId: 't2',
            name: 'Sponsored press credentials',
            description: 'via add-on',
            quantity: 4,
            displayOrder: 0,
            alsoGrantedByAddOnIds: ['addon-press'],
          },
        ],
      },
    ]);
    mocks.mediaRegistrationCount.mockResolvedValue(1);

    const stats = await getSponsoredPressSlotQuota('es-1');
    expect(stats.quota).toBe(4);
    expect(stats.used).toBe(1);
    expect(stats.remaining).toBe(3);
  });

  it('rejects over-quota claims', async () => {
    mocks.eventSponsorFindUnique.mockResolvedValue({
      id: 'es-1',
      eventId: 'event-1',
      tier: {
        benefitItems: [
          {
            id: 'b1',
            tierId: 't1',
            name: 'Sponsored press credentials',
            description: '',
            quantity: 2,
            displayOrder: 0,
            alsoGrantedByAddOnIds: [],
          },
        ],
      },
      addOns: [],
    });
    mocks.mediaRegistrationCount.mockResolvedValue(2);

    const claim = await assertSponsoredPressSlotAvailable('es-1');
    expect(claim.ok).toBe(false);
    if (!claim.ok) {
      expect(claim.error).toMatch(/full/i);
      expect(claim.quota).toBe(2);
      expect(claim.used).toBe(2);
    }
  });

  it('allows claims under quota', async () => {
    mocks.eventSponsorFindUnique.mockResolvedValue({
      id: 'es-1',
      eventId: 'event-1',
      tier: {
        benefitItems: [
          {
            id: 'b1',
            tierId: 't1',
            name: 'Sponsored press credentials',
            description: '',
            quantity: 2,
            displayOrder: 0,
            alsoGrantedByAddOnIds: [],
          },
        ],
      },
      addOns: [],
    });
    mocks.mediaRegistrationCount.mockResolvedValue(1);

    const claim = await assertSponsoredPressSlotAvailable('es-1');
    expect(claim.ok).toBe(true);
  });
});

describe('claimSponsoredPressSlot atomic path (#1248)', () => {
  function setupTx(opts: {
    used: number;
    existing?: { id: string } | null;
    quotaBenefits?: Array<{ name: string; quantity: number | null }>;
  }) {
    mocks.transaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          $queryRaw: vi.fn().mockResolvedValue([{ id: 'es-1' }]),
          mediaRegistration: {
            findFirst: vi.fn().mockResolvedValue(opts.existing ?? null),
            count: vi.fn().mockResolvedValue(opts.used),
            create: mocks.mediaRegistrationCreate,
          },
          eventSponsor: {
            findUnique: vi.fn().mockResolvedValue({
              id: 'es-1',
              eventId: 'event-1',
              tier: {
                benefitItems: (
                  opts.quotaBenefits ?? [
                    {
                      id: 'b1',
                      tierId: 't1',
                      name: 'Sponsored press credentials',
                      description: '',
                      quantity: 1,
                      displayOrder: 0,
                      alsoGrantedByAddOnIds: [],
                    },
                  ]
                ).map((b, i) => ({
                  id: `b${i}`,
                  tierId: 't1',
                  name: b.name,
                  description: '',
                  quantity: b.quantity,
                  displayOrder: i,
                  alsoGrantedByAddOnIds: [],
                })),
              },
              addOns: [],
            }),
          },
          sponsorTier: { findMany: vi.fn().mockResolvedValue([]) },
        };
        return fn(tx);
      }
    );
  }

  it('creates when under quota inside the transaction', async () => {
    setupTx({ used: 0 });
    mocks.mediaRegistrationCreate.mockResolvedValue({
      id: 'media-new',
      firstName: 'Jane',
      lastName: 'Reporter',
      outlet: 'Outlet News',
    });

    const result = await claimSponsoredPressSlot({
      eventSponsorId: 'es-1',
      data: {
        eventId: 'event-1',
        firstName: 'Jane',
        lastName: 'Reporter',
        email: 'jane@outlet.example',
        outlet: 'Outlet News',
        roleTitle: 'Staff writer',
        portfolioUrl: null,
        coverageIntent: 'Coverage',
        datesAttending: 'Day 1',
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.idempotent).toBe(false);
      expect(result.application.id).toBe('media-new');
    }
    expect(mocks.mediaRegistrationCreate).toHaveBeenCalled();
  });

  it('rejects when slots are full (atomic count)', async () => {
    setupTx({ used: 1 });
    const result = await claimSponsoredPressSlot({
      eventSponsorId: 'es-1',
      data: {
        eventId: 'event-1',
        firstName: 'Jane',
        lastName: 'Reporter',
        email: 'other@outlet.example',
        outlet: 'Outlet News',
        roleTitle: 'Staff writer',
        portfolioUrl: null,
        coverageIntent: 'Coverage',
        datesAttending: 'Day 1',
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/full/i);
    }
    expect(mocks.mediaRegistrationCreate).not.toHaveBeenCalled();
  });

  it('returns existing row for same partner+email (idempotent)', async () => {
    setupTx({
      used: 1,
      existing: {
        id: 'media-existing',
      },
    });
    // findFirst returns full shape
    mocks.transaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          $queryRaw: vi.fn().mockResolvedValue([{ id: 'es-1' }]),
          mediaRegistration: {
            findFirst: vi.fn().mockResolvedValue({
              id: 'media-existing',
              firstName: 'Jane',
              lastName: 'Reporter',
              outlet: 'Outlet News',
            }),
            count: vi.fn(),
            create: mocks.mediaRegistrationCreate,
          },
          eventSponsor: { findUnique: vi.fn() },
          sponsorTier: { findMany: vi.fn() },
        };
        return fn(tx);
      }
    );

    const result = await claimSponsoredPressSlot({
      eventSponsorId: 'es-1',
      data: {
        eventId: 'event-1',
        firstName: 'Jane',
        lastName: 'Reporter',
        email: 'jane@outlet.example',
        outlet: 'Outlet News',
        roleTitle: 'Staff writer',
        portfolioUrl: null,
        coverageIntent: 'Coverage',
        datesAttending: 'Day 1',
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.idempotent).toBe(true);
      expect(result.application.id).toBe('media-existing');
    }
    expect(mocks.mediaRegistrationCreate).not.toHaveBeenCalled();
  });
});

describe('MediaRegistration null sponsoringEventSponsorId (#791 unaffected)', () => {
  it('creates application without sponsor link when field omitted', async () => {
    const result = await submitMediaRegistration('test-event', VALID_MEDIA_FORM);
    expect(result.success).toBe(true);
    expect(mocks.mediaCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventId: 'event-1',
        firstName: 'Jane',
        sponsoringEventSponsorId: null,
        status: 'SUBMITTED',
      }),
      select: expect.any(Object),
    });
    expect(mocks.eventSponsorFindFirst).not.toHaveBeenCalled();
  });

  it('creates application without sponsor link when field is empty string', async () => {
    const result = await submitMediaRegistration('test-event', {
      ...VALID_MEDIA_FORM,
      sponsoringEventSponsorId: '',
    });
    expect(result.success).toBe(true);
    expect(mocks.mediaCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sponsoringEventSponsorId: null,
      }),
      select: expect.any(Object),
    });
  });

  it('rejects when partner slots are over quota via atomic claim', async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue({ id: 'es-1' });
    mocks.transaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          $queryRaw: vi.fn().mockResolvedValue([{ id: 'es-1' }]),
          mediaRegistration: {
            findFirst: vi.fn().mockResolvedValue(null),
            count: vi.fn().mockResolvedValue(1),
            create: mocks.mediaRegistrationCreate,
          },
          eventSponsor: {
            findUnique: vi.fn().mockResolvedValue({
              id: 'es-1',
              eventId: 'event-1',
              tier: {
                benefitItems: [
                  {
                    id: 'b1',
                    tierId: 't1',
                    name: 'Sponsored press credentials',
                    description: '',
                    quantity: 1,
                    displayOrder: 0,
                    alsoGrantedByAddOnIds: [],
                  },
                ],
              },
              addOns: [],
            }),
          },
          sponsorTier: { findMany: vi.fn().mockResolvedValue([]) },
        };
        return fn(tx);
      }
    );

    const result = await submitMediaRegistration('test-event', {
      ...VALID_MEDIA_FORM,
      sponsoringEventSponsorId: 'es-1',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/full|slots/i);
    expect(mocks.mediaRegistrationCreate).not.toHaveBeenCalled();
  });

  it('links sponsoringEventSponsorId when under quota via atomic claim', async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue({ id: 'es-1' });
    mocks.mediaRegistrationCreate.mockResolvedValue({
      id: 'media-1',
      firstName: 'Jane',
      lastName: 'Reporter',
      outlet: 'Outlet News',
    });
    mocks.transaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          $queryRaw: vi.fn().mockResolvedValue([{ id: 'es-1' }]),
          mediaRegistration: {
            findFirst: vi.fn().mockResolvedValue(null),
            count: vi.fn().mockResolvedValue(0),
            create: mocks.mediaRegistrationCreate,
          },
          eventSponsor: {
            findUnique: vi.fn().mockResolvedValue({
              id: 'es-1',
              eventId: 'event-1',
              tier: {
                benefitItems: [
                  {
                    id: 'b1',
                    tierId: 't1',
                    name: 'Sponsored press credentials',
                    description: '',
                    quantity: 3,
                    displayOrder: 0,
                    alsoGrantedByAddOnIds: [],
                  },
                ],
              },
              addOns: [],
            }),
          },
          sponsorTier: { findMany: vi.fn().mockResolvedValue([]) },
        };
        return fn(tx);
      }
    );

    const result = await submitMediaRegistration('test-event', {
      ...VALID_MEDIA_FORM,
      sponsoringEventSponsorId: 'es-1',
    });
    expect(result.success).toBe(true);
    expect(mocks.mediaRegistrationCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sponsoringEventSponsorId: 'es-1',
      }),
      select: expect.any(Object),
    });
  });
});
