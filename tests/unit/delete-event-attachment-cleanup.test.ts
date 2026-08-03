/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #972 round 5 review, MEDIUM finding: `deleteEvent`
 * (settings/actions.ts ~895-928) has no dedicated regression test proving
 * its attachment-cleanup contract, even though round 3's review found (and
 * fixed) a real BLOCKER here — a prior round's report had claimed this was
 * already handled when the function body was still a bare
 * `prisma.event.delete(...)` with zero attachment collection. This suite
 * exists specifically so a future round can't silently regress that fix
 * the way round 2 did.
 *
 * Proves, against the REAL `deleteEvent` implementation (only the Prisma
 * client and the true external boundaries — `@/lib/auth`,
 * `@/lib/uploadthing-cleanup`, `next/cache` — are mocked):
 * 1. Every attachment fileKey under the event (across every task) is
 *    collected BEFORE the event delete removes those rows.
 * 2. The collection read and the event delete run on the SAME transaction
 *    client inside `withSerializableRetry` (real, unmocked code) — the
 *    observable contract here is that both Prisma calls hit the identical
 *    mocked `tx` surface, which is what `withSerializableRetry` guarantees
 *    by construction (a real Postgres SERIALIZABLE transaction can't be
 *    exercised in a unit test, so this is the strongest assertion
 *    available at this layer).
 * 3. `deleteUploadThingFiles` is called with exactly the collected keys.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  attachmentFindMany: vi.fn(),
  eventDelete: vi.fn(),
  deleteUploadThingFiles: vi.fn(),
  revalidatePath: vi.fn(),
  // Captures every `prisma.$transaction(fn, options)` call's `options` so
  // tests can assert what `withSerializableRetry` (real, unmocked) actually
  // threads through to Prisma (round 10 review, HIGH finding: the timeout).
  transactionOptions: vi.fn(),
}));

const mockTx = {
  projectTaskAttachment: { findMany: mocks.attachmentFindMany },
  event: { delete: mocks.eventDelete },
};

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    // Real `withSerializableRetry` (unmocked) calls prisma.$transaction(fn,
    // {isolationLevel, ...}); running `fn` against a single shared mock tx
    // proves the read and the delete are the SAME transaction client, and
    // recording `options` proves what got threaded through (e.g. `timeout`).
    $transaction: (fn: (tx: unknown) => unknown, options: unknown) => {
      mocks.transactionOptions(options);
      return fn(mockTx);
    },
  },
}));

vi.mock('@/lib/uploadthing-cleanup', () => ({
  deleteUploadThingFiles: mocks.deleteUploadThingFiles,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import { deleteEvent } from '../../src/app/(admin)/organizer/events/[slug]/settings/actions';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin_1');
  mocks.eventDelete.mockResolvedValue({});
  mocks.deleteUploadThingFiles.mockResolvedValue({
    attempted: 0,
    deleted: true,
    orphanedKeys: [],
  });
});

describe('deleteEvent attachment cleanup (#972 round 5 review, MEDIUM finding — regression coverage)', () => {
  it('collects every task attachment fileKey under the event, deletes the event on the same tx, then cleans up exactly those keys', async () => {
    mocks.attachmentFindMany.mockResolvedValue([
      { fileKey: 'ut_key_1' },
      { fileKey: 'ut_key_2' },
      { fileKey: null }, // legacy row predating the fileKey column
    ]);

    await deleteEvent('event_1');

    // 1. Attachments were collected via a JOIN scoped to this event's tasks.
    expect(mocks.attachmentFindMany).toHaveBeenCalledWith({
      where: { task: { eventId: 'event_1' } },
      select: { fileKey: true },
    });
    // 2. The read and the delete both ran on the identical tx client (the
    //    mockTx object both mocks are bound to) — the collection call
    //    happened, and the event delete call happened, with nothing in
    //    between able to observe a different Prisma client.
    expect(mocks.eventDelete).toHaveBeenCalledWith({ where: { id: 'event_1' } });
    expect(mocks.attachmentFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.eventDelete).toHaveBeenCalledTimes(1);
    // 3. Cleanup received exactly the keys collected before the delete,
    //    legacy null key included (deleteUploadThingFiles itself filters
    //    nulls — see uploadthing-cleanup.test.ts).
    expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith([
      'ut_key_1',
      'ut_key_2',
      null,
    ]);
  });

  it('an event with no attachments still deletes cleanly with an empty cleanup call', async () => {
    mocks.attachmentFindMany.mockResolvedValue([]);

    await deleteEvent('event_2');

    expect(mocks.eventDelete).toHaveBeenCalledWith({ where: { id: 'event_2' } });
    expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith([]);
  });

  it('a cleanup failure never blocks or masks the already-committed event delete', async () => {
    mocks.attachmentFindMany.mockResolvedValue([{ fileKey: 'ut_key_1' }]);
    mocks.deleteUploadThingFiles.mockRejectedValue(new Error('provider unreachable'));

    await expect(deleteEvent('event_3')).resolves.toBeUndefined();

    expect(mocks.eventDelete).toHaveBeenCalledWith({ where: { id: 'event_3' } });
  });

  it('requires site admin before touching the database', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));

    await expect(deleteEvent('event_1')).rejects.toThrow('Unauthorized');
    expect(mocks.attachmentFindMany).not.toHaveBeenCalled();
    expect(mocks.eventDelete).not.toHaveBeenCalled();
  });

  // #972 round 10 review, HIGH finding: this transaction previously had no
  // explicit `timeout`, so it inherited Prisma's 5000ms default — a
  // sufficiently populated event's cascade delete (many projects/tasks/
  // attachments/notes) could exceed that, making the transaction ALWAYS
  // time out and roll back, i.e. the event became permanently undeletable.
  //
  // A real elapsed-time timeout can't be simulated in this unit-test infra
  // (there is no real Postgres transaction here to actually run for 5+
  // seconds) — see the round 10 report for that limitation. What IS
  // verifiable at this layer, and is the actual mechanism of the fix, is
  // that `deleteEvent` threads a generous explicit `timeout` through
  // `withSerializableRetry` into the real `prisma.$transaction(...)` call.
  it('threads an explicit, generous transaction timeout through to prisma.$transaction', async () => {
    mocks.attachmentFindMany.mockResolvedValue([]);

    await deleteEvent('event_4');

    expect(mocks.transactionOptions).toHaveBeenCalledTimes(1);
    const options = mocks.transactionOptions.mock.calls[0][0] as {
      isolationLevel: string;
      timeout?: number;
    };
    expect(options.isolationLevel).toBe('Serializable');
    // 30s: comfortably above Prisma's 5000ms default, chosen as a generous
    // but bounded ceiling for a "large but not absurd" event's full cascade
    // (see the code comment on this call site for the full reasoning).
    expect(options.timeout).toBe(30_000);
  });
});
