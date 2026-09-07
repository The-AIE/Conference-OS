/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  revalidatePath: vi.fn(),
  eventUpdate: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
  revalidateTag: mocks.revalidateTag,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: {
      update: mocks.eventUpdate,
    },
  },
}));

import { updateEventTicketConfig } from '@/app/(admin)/organizer/events/[slug]/settings/actions';

describe('updateEventTicketConfig (#1399)', () => {
  const storedCutoff = new Date('2026-01-15T12:00:00.000Z');
  let stored: {
    id: string;
    slug: string;
    totalCapacity: number | null;
    ticketSaleOpen: boolean;
    externalTicketUrl: string | null;
    ticketTransfersEnabled: boolean;
    ticketTransferCutoffAt: Date | null;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin-1');
    stored = {
      id: 'event-1',
      slug: 'all-things-ai-2026',
      totalCapacity: 100,
      ticketSaleOpen: false,
      externalTicketUrl: null,
      ticketTransfersEnabled: false,
      ticketTransferCutoffAt: storedCutoff,
    };
    mocks.eventUpdate.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(stored, data);
        return { ...stored };
      }
    );
  });

  it('does not persist ticketTransferCutoffAt even when the payload includes it', async () => {
    const craftedCutoff = new Date('2026-08-01T00:00:00.000Z');

    await updateEventTicketConfig('event-1', {
      totalCapacity: 250,
      ticketSaleOpen: true,
      externalTicketUrl: null,
      ticketTransfersEnabled: true,
      ticketTransferCutoffAt: craftedCutoff,
    });

    expect(stored.ticketTransferCutoffAt).toEqual(storedCutoff);
    expect(stored.ticketTransferCutoffAt?.getTime()).not.toBe(
      craftedCutoff.getTime()
    );
    expect(stored.totalCapacity).toBe(250);
    expect(stored.ticketSaleOpen).toBe(true);
    expect(stored.ticketTransfersEnabled).toBe(true);

    const updateData = mocks.eventUpdate.mock.calls[0]?.[0]?.data as
      | Record<string, unknown>
      | undefined;
    expect(updateData).toBeDefined();
    expect(updateData).not.toHaveProperty('ticketTransferCutoffAt');
    expect(mocks.revalidateTag).toHaveBeenCalledWith(
      'public-ticket-remaining-counts',
      { expire: 0 },
    );
  });

  it('does not write ticketTransferCutoffAt in the action source', () => {
    const source = readFileSync(
      resolve(
        'src/app/(admin)/organizer/events/[slug]/settings/actions/ticket-config.ts'
      ),
      'utf8'
    );
    expect(source).not.toContain(
      'ticketTransferCutoffAt: data.ticketTransferCutoffAt'
    );
    expect(source).toContain('ticketTransferCutoffAt is inert');
  });
});
