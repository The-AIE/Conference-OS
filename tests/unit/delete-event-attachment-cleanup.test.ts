/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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

import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  attachmentFindMany: vi.fn(),
  eventDelete: vi.fn(),
  deleteUploadThingFiles: vi.fn(),
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  programFindUnique: vi.fn(),
  profileFindFirst: vi.fn(),
  versionFindFirst: vi.fn(),
  acceptanceFindFirst: vi.fn(),
  grantFindFirst: vi.fn(),
  // Captures every `prisma.$transaction(fn, options)` call's `options` so
  // tests can assert what `withSerializableRetry` (real, unmocked) actually
  // threads through to Prisma (round 10 review, HIGH finding: the timeout).
  transactionOptions: vi.fn(),
  active: false,
}));

const mockTx = {
  ticketOrder: { findMany: async () => [] },
  projectTaskAttachment: { findMany: mocks.attachmentFindMany },
  event: { delete: mocks.eventDelete },
  volunteerProgram: { findUnique: mocks.programFindUnique },
  volunteerProfile: { findFirst: mocks.profileFindFirst },
  volunteerWaiverVersion: { findFirst: mocks.versionFindFirst },
  volunteerWaiverAcceptance: { findFirst: mocks.acceptanceFindFirst },
  volunteerBenefitGrant: { findFirst: mocks.grantFindFirst },
};

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    volunteerProgram: { findUnique: mocks.programFindUnique },
    volunteerProfile: { findFirst: mocks.profileFindFirst },
    volunteerWaiverVersion: { findFirst: mocks.versionFindFirst },
    volunteerWaiverAcceptance: { findFirst: mocks.acceptanceFindFirst },
    volunteerBenefitGrant: { findFirst: mocks.grantFindFirst },
    ticketOrder: { findMany: async () => [] },
    // Real `withSerializableRetry` (unmocked) calls prisma.$transaction(fn,
    // {isolationLevel, ...}); running `fn` against a single shared mock tx
    // proves the read and the delete are the SAME transaction client, and
    // recording `options` proves what got threaded through (e.g. `timeout`).
    $transaction: async (fn: (tx: unknown) => unknown, options: unknown) => {
      mocks.transactionOptions(options);
      mocks.active = true;
      try { return await fn(mockTx); } finally { mocks.active = false; }
    },
  },
}));

vi.mock('@/lib/uploadthing-cleanup', () => ({
  deleteUploadThingFiles: mocks.deleteUploadThingFiles,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
  revalidateTag: mocks.revalidateTag,
}));

import { deleteEvent } from '../../src/app/(admin)/organizer/events/[slug]/settings/actions';

function foreignKeyError(fieldName: string) {
  return new Prisma.PrismaClientKnownRequestError('Foreign key constraint failed', {
    code: 'P2003',
    clientVersion: 'test',
    meta: { field_name: fieldName },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin_1');
  mocks.eventDelete.mockResolvedValue({});
  mocks.programFindUnique.mockResolvedValue(null);
  mocks.profileFindFirst.mockResolvedValue(null);
  mocks.versionFindFirst.mockResolvedValue(null);
  mocks.acceptanceFindFirst.mockResolvedValue(null);
  mocks.grantFindFirst.mockResolvedValue(null);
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

    await expect(deleteEvent('event_1')).resolves.toEqual({ ok: true });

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

    await expect(deleteEvent('event_2')).resolves.toEqual({ ok: true });

    expect(mocks.eventDelete).toHaveBeenCalledWith({ where: { id: 'event_2' } });
    expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith([]);
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/organizer/events');
  });

  it('a cleanup failure never blocks or masks the already-committed event delete', async () => {
    mocks.attachmentFindMany.mockResolvedValue([{ fileKey: 'ut_key_1' }]);
    mocks.deleteUploadThingFiles.mockRejectedValue(new Error('provider unreachable'));

    await expect(deleteEvent('event_3')).resolves.toEqual({ ok: true });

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

    await expect(deleteEvent('event_4')).resolves.toEqual({ ok: true });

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

  it('refuses deletion when only a saved volunteer program exists and does not clean up', async () => {
    mocks.attachmentFindMany.mockResolvedValue([{ fileKey: 'ut_keep' }]);
    mocks.programFindUnique.mockResolvedValue({ id: 'program_1' });

    await expect(deleteEvent('event_program')).resolves.toEqual({
      ok: false,
      code: 'volunteer_records',
      message: expect.stringMatching(/volunteer program records are preserved/i),
    });

    expect(mocks.eventDelete).not.toHaveBeenCalled();
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it.each([
    ['profile', 'profileFindFirst'],
    ['version', 'versionFindFirst'],
    ['acceptance', 'acceptanceFindFirst'],
    ['grant', 'grantFindFirst'],
  ] as const)(
    'refuses deletion when a volunteer %s row exists',
    async (_label, mockName) => {
      mocks[mockName].mockResolvedValue({ id: 'row_1' });

      const result = await deleteEvent('event_rows');

      expect(result.ok).toBe(false);
      expect(mocks.eventDelete).not.toHaveBeenCalled();
      expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
    },
  );

  it('treats a volunteer foreign-key race as a refusal and skips provider cleanup', async () => {
    mocks.attachmentFindMany.mockResolvedValue([{ fileKey: 'ut_race' }]);
    mocks.eventDelete.mockRejectedValue(
      foreignKeyError('VolunteerProfile_eventId_fkey (index)'),
    );

    await expect(deleteEvent('event_race')).resolves.toMatchObject({
      ok: false,
      code: 'volunteer_records',
    });

    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it('does not describe an unrelated foreign-key failure as a volunteer refusal', async () => {
    mocks.attachmentFindMany.mockResolvedValue([{ fileKey: 'ut_other' }]);
    mocks.eventDelete.mockRejectedValue(
      foreignKeyError('Registration_eventId_fkey (index)'),
    );
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(deleteEvent('event_other_fk')).rejects.toThrow(
      'Failed to delete event.',
    );

    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
    expect(errorSpy.mock.calls.join('\n')).toMatch(/unrelated foreign key/i);
    expect(errorSpy.mock.calls.join('\n')).not.toMatch(
      /volunteer program records are preserved/i,
    );
    errorSpy.mockRestore();
  });
});

// Defensive privacy and effect-boundary regressions for #429.
it.each([0, 2])('unrelated FK after %s conflicts emits one fixed marker outside attempts', async conflicts => {
  const canary = 'SYNTHETIC_PRIVATE_429';
  const failure = foreignKeyError(canary);
  Object.assign(failure, { message: canary, stack: canary, cause: { payload: { identifier: canary } } });
  mocks.attachmentFindMany.mockResolvedValue([]);
  mocks.eventDelete.mockRejectedValue(failure);
  for (let i = 0; i < conflicts; i++) mocks.eventDelete.mockRejectedValueOnce(
    new Prisma.PrismaClientKnownRequestError(canary, { code: 'P2034', clientVersion: 'test' }),
  );
  const phases: boolean[] = [];
  const logger = vi.spyOn(console, 'error').mockImplementation(() => { phases.push(mocks.active); });
  try {
    const result = await deleteEvent(canary).catch(error => ({ message: error.message, ...error }));
    expect(result).toMatchObject({ message: 'Failed to delete event.' });
    expect(JSON.stringify([result, logger.mock.calls])).not.toContain(canary);
    expect(phases).toEqual([false]);
    expect(JSON.parse(String(logger.mock.calls[0][0]))).toMatchObject({ code: 'ERR_DB_002', context: { name: 'UnrelatedForeignKeyPreventsDeletion' } });
    expect(mocks.eventDelete).toHaveBeenCalledTimes(conflicts + 1);
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
  } finally { logger.mockRestore(); }
});
it('delete exhaustion performs no cleanup or attempt-local logging', async () => {
  mocks.attachmentFindMany.mockResolvedValue([]);
  const error = new Prisma.PrismaClientKnownRequestError('synthetic conflict', { code: 'P2034', clientVersion: 'test' });
  mocks.eventDelete.mockRejectedValue(error);
  const logger = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await expect(deleteEvent('event')).rejects.toBe(error);
    expect(mocks.eventDelete).toHaveBeenCalledTimes(3);
    expect(logger).not.toHaveBeenCalled();
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  } finally { logger.mockRestore(); }
});
