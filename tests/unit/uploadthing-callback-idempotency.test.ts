/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #972 round-2 review, HIGH finding: a retried/replayed UploadThing
 * `onUploadComplete` callback for the SAME provider file key must be a
 * no-op — never a duplicate `ProjectTaskAttachment` row, and never a second
 * pass through the per-task cap check (which, on a replay after the cap had
 * since filled, previously rejected the "new" arrival and deleted the
 * ALREADY-referenced provider file out from under the original, successful
 * row).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  attachmentFindUnique: vi.fn(),
  attachmentCount: vi.fn(),
  attachmentCreate: vi.fn(),
  taskFindFirst: vi.fn(),
  recordActivity: vi.fn(),
  deleteUploadThingFiles: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    // withSerializableRetry just runs the callback against this same mock
    // object — isolation level / retry semantics are exercised elsewhere
    // (project-collab-review-fixes.test.ts); this test is about the
    // idempotency short-circuit itself.
    $transaction: (fn: (tx: unknown) => unknown) => fn(mockTx),
    projectTaskAttachment: {
      findUnique: mocks.attachmentFindUnique,
      count: mocks.attachmentCount,
      create: mocks.attachmentCreate,
    },
    projectTask: { findFirst: mocks.taskFindFirst },
  },
}));

const mockTx = {
  projectTaskAttachment: {
    findUnique: mocks.attachmentFindUnique,
    count: mocks.attachmentCount,
    create: mocks.attachmentCreate,
  },
  projectTask: { findFirst: mocks.taskFindFirst },
};

vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));

vi.mock('@/lib/uploadthing-cleanup', () => ({
  deleteUploadThingFiles: mocks.deleteUploadThingFiles,
}));

import { ourFileRouter } from '@/app/api/uploadthing/core';

const metadata = {
  userId: 'user_1',
  taskId: 'task_1',
  eventId: 'event_1',
  projectId: 'project_1',
  taskTitle: 'Book AV vendor',
  eventSlug: 'acme-2027',
};

const file = {
  key: 'ut_key_shared',
  name: 'plan.pdf',
  size: 2048,
  type: 'application/pdf',
  url: 'https://utfs.io/f/ut_key_shared',
  ufsUrl: 'https://utfs.io/f/ut_key_shared',
};

// The onUploadComplete resolver is directly callable with {metadata, file} —
// verified against the real `uploadthing` builder at the installed version.
type OnUploadCompleteFn = (args: {
  metadata: typeof metadata;
  file: typeof file;
}) => Promise<Record<string, unknown>>;

function callback(): OnUploadCompleteFn {
  return (ourFileRouter.projectTaskAttachment as unknown as {
    onUploadComplete: OnUploadCompleteFn;
  }).onUploadComplete;
}

describe('UploadThing onUploadComplete idempotency (round 2 HIGH finding)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.recordActivity.mockResolvedValue({ ok: true });
    mocks.deleteUploadThingFiles.mockResolvedValue({
      attempted: 1,
      deleted: true,
      orphanedKeys: [],
    });
  });

  it('creates exactly one row on the first callback', async () => {
    mocks.attachmentFindUnique.mockResolvedValue(null);
    mocks.taskFindFirst.mockResolvedValue({ id: 'task_1' });
    mocks.attachmentCount.mockResolvedValue(3);
    mocks.attachmentCreate.mockResolvedValue({
      id: 'att_1',
      filename: 'plan.pdf',
      url: file.url,
      contentType: 'application/pdf',
      sizeBytes: 2048,
    });

    const result = await callback()({ metadata, file });

    expect(mocks.attachmentCreate).toHaveBeenCalledTimes(1);
    expect(mocks.attachmentCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ fileKey: file.key, taskId: 'task_1' }),
      })
    );
    expect(result).toEqual(
      expect.objectContaining({ ok: true, attachmentId: 'att_1' })
    );
  });

  it('round 3: logs (not silently discards) a lost attachment-added activity record so it is diagnosable', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.attachmentFindUnique.mockResolvedValue(null);
    mocks.taskFindFirst.mockResolvedValue({ id: 'task_1' });
    mocks.attachmentCount.mockResolvedValue(3);
    mocks.attachmentCreate.mockResolvedValue({
      id: 'att_1',
      filename: 'plan.pdf',
      url: file.url,
      contentType: 'application/pdf',
      sizeBytes: 2048,
    });
    mocks.recordActivity.mockRejectedValue(new Error('activity outage'));

    const result = await callback()({ metadata, file });

    // The attachment is already persisted — a lost activity record must
    // never turn a successful upload into a reported failure.
    expect(result).toEqual(
      expect.objectContaining({ ok: true, attachmentId: 'att_1' })
    );
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('activity record lost'),
      'att_1',
      'activity outage'
    );
    errorSpy.mockRestore();
  });

  it('a replayed callback for the SAME file+task is a no-op — no duplicate row, no cap re-check', async () => {
    mocks.attachmentFindUnique.mockResolvedValue({
      id: 'att_1',
      taskId: 'task_1',
      filename: 'plan.pdf',
      url: file.url,
      contentType: 'application/pdf',
      sizeBytes: 2048,
    });

    const result = await callback()({ metadata, file });

    expect(mocks.attachmentCreate).not.toHaveBeenCalled();
    // The cap check must never even run on a recognized replay.
    expect(mocks.attachmentCount).not.toHaveBeenCalled();
    expect(mocks.taskFindFirst).not.toHaveBeenCalled();
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({ ok: true, attachmentId: 'att_1' })
    );
  });

  it('a replay after the cap has since filled does NOT reject or delete the original provider file', async () => {
    // Regression case: without the idempotency short-circuit, a replay
    // would fall through to the cap check, see the (now full) count, reject,
    // and delete file.key — which the original, already-visible row still
    // points to.
    mocks.attachmentFindUnique.mockResolvedValue({
      id: 'att_1',
      taskId: 'task_1',
      filename: 'plan.pdf',
      url: file.url,
      contentType: 'application/pdf',
      sizeBytes: 2048,
    });
    mocks.attachmentCount.mockResolvedValue(20); // at cap

    const result = await callback()({ metadata, file });

    expect(mocks.attachmentCount).not.toHaveBeenCalled();
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({ ok: true, attachmentId: 'att_1' })
    );
  });

  it('fails closed if the same file key is somehow claimed by a different task, but never deletes the row that owns it', async () => {
    mocks.attachmentFindUnique.mockResolvedValue({
      id: 'att_other',
      taskId: 'task_OTHER',
      filename: 'plan.pdf',
      url: file.url,
      contentType: 'application/pdf',
      sizeBytes: 2048,
    });

    const result = await callback()({ metadata, file });

    expect(mocks.attachmentCreate).not.toHaveBeenCalled();
    expect(result).toEqual(expect.objectContaining({ ok: false }));
    // #972 round 3 review, BLOCKER (was previously a real bug in this exact
    // branch): the rejection path must re-check existence immediately before
    // any delete call. A row still owns this fileKey (`att_other`), so the
    // provider file must NOT be deleted out from under it.
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
  });

  it('a genuine concurrent-insert race (P2002 unique-constraint violation, not a retryable P2034) treats the loser as a successful no-op and never deletes the winner\'s file', async () => {
    // #972 round 3 review, BLOCKER: two simultaneous callbacks for the SAME
    // provider file can both pass the idempotency pre-check above (neither
    // sees the other's row yet — both resolve `null` here), then both
    // attempt tx.projectTaskAttachment.create. Model the real Postgres
    // outcome: the first create succeeds (the "winner"); the second blocks
    // on the unique index and then raises a genuine P2002 once the winner
    // commits — this is NOT a P2034 serialization failure, so
    // withSerializableRetry does not retry it and the error reaches this
    // callback's own error handling.
    mocks.attachmentFindUnique
      .mockResolvedValueOnce(null) // this callback's idempotency pre-check (raced before the winner committed)
      .mockResolvedValueOnce({
        // post-conflict re-read: the winner's row, now committed
        id: 'att_winner',
        filename: 'plan.pdf',
        url: file.url,
        contentType: 'application/pdf',
        sizeBytes: 2048,
      });
    mocks.taskFindFirst.mockResolvedValue({ id: 'task_1' });
    mocks.attachmentCount.mockResolvedValue(3);
    mocks.attachmentCreate.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError(
        'Unique constraint failed on the fields: (`fileKey`)',
        { code: 'P2002', clientVersion: 'test' }
      )
    );

    const result = await callback()({ metadata, file });

    // Success as a no-op — this callback did no real work, but the
    // attachment it was trying to create already exists (owned by the
    // winner), and the provider file is never touched.
    expect(result).toEqual(
      expect.objectContaining({ ok: true, attachmentId: 'att_winner' })
    );
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
  });
});
