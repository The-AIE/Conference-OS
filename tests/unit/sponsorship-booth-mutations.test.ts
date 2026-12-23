/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #992 — RETIRED is a terminal BoothSpace state in the service layer.
 * Organizer delete/release/block (and sponsor hold/confirm) must fail
 * closed against a retired row, including the stale-page CAS race
 * where updateMany/deleteMany matches 0 rows.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const findUnique = vi.fn();
  const findUniqueOrThrow = vi.fn();
  const findFirst = vi.fn();
  const findMany = vi.fn();
  const update = vi.fn();
  const updateMany = vi.fn();
  const deleteFn = vi.fn();
  const deleteMany = vi.fn();
  const eventSponsorFindUniqueOrThrow = vi.fn();
  const eventSponsorUpdate = vi.fn();
  const boothSpace = () => ({
    findUnique,
    findUniqueOrThrow,
    findFirst,
    findMany,
    update,
    updateMany,
    delete: deleteFn,
    deleteMany,
  });
  return {
    findUnique,
    findUniqueOrThrow,
    findFirst,
    findMany,
    update,
    updateMany,
    delete: deleteFn,
    deleteMany,
    eventSponsorFindUniqueOrThrow,
    eventSponsorUpdate,
    eventSponsorFindFirst: vi.fn(),
    eventSponsorUpdateMany: vi.fn(),
    virtualBoothUpsert: vi.fn(),
    boothSpace,
  };
});

vi.mock('@/lib/db', () => ({
  prisma: {
    boothSpace: mocks.boothSpace(),
    eventSponsor: {
      findUniqueOrThrow: mocks.eventSponsorFindUniqueOrThrow,
      findFirst: mocks.eventSponsorFindFirst,
      update: mocks.eventSponsorUpdate,
      updateMany: mocks.eventSponsorUpdateMany,
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) =>
      fn({
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'es_1' }]),
        boothSpace: mocks.boothSpace(),
        eventSponsor: {
          findUniqueOrThrow: mocks.eventSponsorFindUniqueOrThrow,
          findFirst: mocks.eventSponsorFindFirst,
          update: mocks.eventSponsorUpdate,
          updateMany: mocks.eventSponsorUpdateMany,
        },
        virtualBooth: { upsert: mocks.virtualBoothUpsert },
      })
    ),
  },
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

import {
  BOOTH_RETIRED_ERROR_MESSAGE,
  BoothRetiredError,
  confirmBooth,
  deleteBooth,
  holdBooth,
  releaseBooth,
  updateBooth,
  upsertVirtualBooth,
} from '@/lib/services/sponsorship';

const RETIRED = {
  id: 'booth_89',
  boothNumber: '89',
  status: 'RETIRED',
  eventSponsorId: null,
  heldUntil: null,
  eventId: 'event_1',
  sizeLabel: '10x10',
  tierIds: [] as string[],
  notes: null,
};

const retiredFailure = {
  name: 'BoothRetiredError',
  code: 'BOOTH_RETIRED',
  message: BOOTH_RETIRED_ERROR_MESSAGE,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('RETIRED is terminal (#992 service mutations)', () => {
  it('deleteBooth refuses a RETIRED row and does not delete it', async () => {
    mocks.findFirst.mockResolvedValue({ ...RETIRED });
    await expect(deleteBooth('event_1', 'booth_89')).rejects.toBeInstanceOf(BoothRetiredError);
    await expect(deleteBooth('event_1', 'booth_89')).rejects.toMatchObject(retiredFailure);
    expect(mocks.deleteMany).not.toHaveBeenCalled();
    expect(mocks.delete).not.toHaveBeenCalled();
  });

  it('releaseBooth refuses a RETIRED row and does not set AVAILABLE', async () => {
    mocks.findFirst.mockResolvedValue({ ...RETIRED });
    await expect(releaseBooth('event_1', 'booth_89')).rejects.toMatchObject(retiredFailure);
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.eventSponsorUpdate).not.toHaveBeenCalled();
    expect(mocks.eventSponsorUpdateMany).not.toHaveBeenCalled();
  });

  it('updateBooth (block) refuses a RETIRED row', async () => {
    mocks.findFirst.mockResolvedValue({ ...RETIRED });
    await expect(updateBooth('event_1', 'booth_89', { status: 'BLOCKED' })).rejects.toMatchObject(
      retiredFailure
    );
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('updateBooth (unblock) refuses a RETIRED row', async () => {
    mocks.findFirst.mockResolvedValue({ ...RETIRED });
    await expect(updateBooth('event_1', 'booth_89', { status: 'AVAILABLE' })).rejects.toMatchObject(
      retiredFailure
    );
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it('updateBooth refuses non-status writes against a RETIRED row', async () => {
    mocks.findFirst.mockResolvedValue({ ...RETIRED });
    await expect(updateBooth('event_1', 'booth_89', { notes: 'stale page' })).rejects.toMatchObject(
      retiredFailure
    );
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it('holdBooth refuses a RETIRED row', async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue({
      id: 'es_1',
      eventId: 'event_1',
      tierId: 'tier_1',
      tier: { boothSizeOptions: [] as string[] },
    });
    mocks.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...RETIRED });
    await expect(holdBooth('event_1', 'es_1', 'booth_89')).rejects.toMatchObject(retiredFailure);
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it('confirmBooth refuses a RETIRED row (stale hold confirm)', async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue({ id: 'es_1', eventId: 'event_1' });
    mocks.updateMany.mockResolvedValue({ count: 0 });
    mocks.findFirst.mockResolvedValue({ ...RETIRED });
    await expect(confirmBooth('event_1', 'es_1', 'booth_89')).rejects.toMatchObject(retiredFailure);
    expect(mocks.eventSponsorUpdate).not.toHaveBeenCalled();
    expect(mocks.eventSponsorUpdateMany).not.toHaveBeenCalled();
  });

  it('deleteBooth CAS race: stale AVAILABLE read, deleteMany count 0, row now RETIRED', async () => {
    mocks.findFirst
      .mockResolvedValueOnce({
        ...RETIRED,
        status: 'AVAILABLE',
      })
      .mockResolvedValueOnce({ ...RETIRED });
    mocks.deleteMany.mockResolvedValue({ count: 0 });
    await expect(deleteBooth('event_1', 'booth_89')).rejects.toMatchObject(retiredFailure);
    expect(mocks.deleteMany).toHaveBeenCalledWith({
      where: { id: 'booth_89', eventId: 'event_1', status: { not: 'RETIRED' } },
    });
    expect(mocks.delete).not.toHaveBeenCalled();
  });

  it('upsertVirtualBooth refuses a portal write after retirement changes the authorized sponsor', async () => {
    mocks.eventSponsorFindFirst
      .mockResolvedValueOnce({
        id: 'es_1',
        eventId: 'event_1',
        sponsorId: 'sp_1',
        notes: null,
      })
      .mockResolvedValueOnce({
        id: 'es_1',
        eventId: 'event_1',
        sponsorId: 'tombstone_1',
        notes: null,
      });
    await expect(
      upsertVirtualBooth('event_1', 'es_1', { headline: 'Late edit', isPublished: true }, 'sp_1'),
    ).rejects.toThrow('Sponsorship not found for this event.');
    expect(mocks.virtualBoothUpsert).not.toHaveBeenCalled();
  });

  it('holdBooth refuses a portal write after retirement changes the authorized sponsor', async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue({
      id: 'es_1',
      eventId: 'event_1',
      sponsorId: 'tombstone_1',
      notes: null,
      tierId: 'tier_1',
      tier: { boothSizeOptions: [] as string[] },
    });
    await expect(holdBooth('event_1', 'es_1', 'booth_1', 'sp_1')).rejects.toThrow(
      'Sponsorship not found for this event.',
    );
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it('portal releaseBooth keeps the owner on the release write', async () => {
    mocks.findFirst
      .mockResolvedValueOnce({
        ...RETIRED,
        status: 'ASSIGNED',
        eventSponsorId: 'es_1',
      })
      .mockResolvedValueOnce({
        ...RETIRED,
        status: 'ASSIGNED',
        eventSponsorId: 'es_2',
      });
    mocks.eventSponsorFindFirst.mockResolvedValue({
      id: 'es_1',
      eventId: 'event_1',
      sponsorId: 'sp_1',
      notes: null,
    });
    mocks.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      releaseBooth('event_1', 'booth_89', { eventSponsorId: 'es_1', sponsorId: 'sp_1' }),
    ).rejects.toThrow('Booth could not be released.');
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'booth_89',
        eventId: 'event_1',
        status: { not: 'RETIRED' },
        eventSponsorId: 'es_1',
      },
      data: { status: 'AVAILABLE', eventSponsorId: null, heldUntil: null },
    });
    expect(mocks.eventSponsorUpdateMany).not.toHaveBeenCalled();
  });

  it('releaseBooth CAS race: stale AVAILABLE read, updateMany count 0, row now RETIRED', async () => {
    mocks.findFirst
      .mockResolvedValueOnce({ ...RETIRED, status: 'AVAILABLE', eventSponsorId: 'es_1' })
      .mockResolvedValueOnce({ ...RETIRED });
    mocks.updateMany.mockResolvedValue({ count: 0 });
    await expect(releaseBooth('event_1', 'booth_89')).rejects.toMatchObject(retiredFailure);
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: 'booth_89', eventId: 'event_1', status: { not: 'RETIRED' } },
      data: { status: 'AVAILABLE', eventSponsorId: null, heldUntil: null },
    });
    expect(mocks.eventSponsorUpdate).not.toHaveBeenCalled();
    expect(mocks.eventSponsorUpdateMany).not.toHaveBeenCalled();
  });
});
