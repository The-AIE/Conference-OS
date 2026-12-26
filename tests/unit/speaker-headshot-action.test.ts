/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #2308: updateSubmissionPhoto. Denies when identity cannot be evaluated or
 * the caller does not own the submission. Writes the new photo URL and does
 * not delete the previous UploadThing object. No per-file ownership metadata
 * exists to delete that object safely.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isClerkConfigured: true as boolean,
  requirePageActor: vi.fn(),
  queryRaw: vi.fn(),
  cfpFindFirst: vi.fn(),
  cfpUpdateMany: vi.fn(),
  deleteUploadThingFiles: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  get isClerkConfigured() {
    return mocks.isClerkConfigured;
  },
  requirePageActor: mocks.requirePageActor,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    cfpSubmission: {
      findFirst: mocks.cfpFindFirst,
      updateMany: mocks.cfpUpdateMany,
    },
  },
}));

vi.mock('@/lib/uploadthing-cleanup', () => ({
  deleteUploadThingFiles: mocks.deleteUploadThingFiles,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import { updateSubmissionPhoto } from '@/app/(public)/speaker/actions';

const USER = {
  id: 'user_1',
  email: 'Ada@Example.com',
  verifiedEmails: ['ada@example.com'],
  firstName: 'Ada',
  lastName: 'Lovelace',
  imageUrl: null,
  role: 'speaker' as const,
};

const OLD_URL = 'https://utfs.io/f/old-key';
const NEXT_URL = 'https://utfs.io/f/new-key';

const OWNED: {
  id: string;
  photoUrl: string | null;
  email: string;
  clerkUserId: string | null;
  event: { slug: string };
} = {
  id: 'sub_1',
  photoUrl: OLD_URL,
  email: 'ada@example.com',
  clerkUserId: 'user_1',
  event: { slug: 'cosmic-2027' },
};

function primeOwned(row: typeof OWNED | null = OWNED) {
  mocks.cfpFindFirst.mockImplementation(
    async (args: { where?: { id?: string } }) => {
      if (row && args?.where?.id === row.id) return row;
      return null;
    }
  );
}

describe('updateSubmissionPhoto (#2308)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isClerkConfigured = true;
    mocks.requirePageActor.mockResolvedValue(USER);
    mocks.queryRaw.mockResolvedValue([{ id: 'sub_1' }]);
    primeOwned();
    mocks.cfpUpdateMany.mockResolvedValue({ count: 1 });
    mocks.deleteUploadThingFiles.mockResolvedValue({
      attempted: 1,
      deleted: true,
      orphanedKeys: [],
    });
  });

  it('rejects when Clerk is not configured, before reading the user or the database', async () => {
    mocks.isClerkConfigured = false;
    mocks.requirePageActor.mockResolvedValue(USER);

    const result = await updateSubmissionPhoto({
      submissionId: 'sub_1',
      photoUrl: NEXT_URL,
    });

    expect(result).toEqual({
      ok: false,
      error: 'Sign in to update your headshot.',
    });
    expect(mocks.requirePageActor).not.toHaveBeenCalled();
    expect(mocks.cfpFindFirst).not.toHaveBeenCalled();
    expect(mocks.cfpUpdateMany).not.toHaveBeenCalled();
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
  });

  it('rejects a missing user before any database read', async () => {
    mocks.requirePageActor.mockResolvedValue(null);

    const result = await updateSubmissionPhoto({
      submissionId: 'sub_1',
      photoUrl: NEXT_URL,
    });

    expect(result).toEqual({
      ok: false,
      error: 'Sign in to update your headshot.',
    });
    expect(mocks.cfpFindFirst).not.toHaveBeenCalled();
    expect(mocks.cfpUpdateMany).not.toHaveBeenCalled();
  });

  it('rejects when the user lookup throws', async () => {
    mocks.requirePageActor.mockRejectedValue(new Error('identity unknown'));

    const result = await updateSubmissionPhoto({
      submissionId: 'sub_1',
      photoUrl: NEXT_URL,
    });

    expect(result).toEqual({
      ok: false,
      error: 'Sign in to update your headshot.',
    });
    expect(mocks.cfpFindFirst).not.toHaveBeenCalled();
    expect(mocks.cfpUpdateMany).not.toHaveBeenCalled();
  });

  it('rejects a user with no id', async () => {
    mocks.requirePageActor.mockResolvedValue({ ...USER, id: '' });

    const result = await updateSubmissionPhoto({
      submissionId: 'sub_1',
      photoUrl: NEXT_URL,
    });

    expect(result.ok).toBe(false);
    expect(mocks.cfpFindFirst).not.toHaveBeenCalled();
    expect(mocks.cfpUpdateMany).not.toHaveBeenCalled();
  });

  it('rejects a signed-in caller who does not own the submission, and does not write', async () => {
    primeOwned(null);

    const result = await updateSubmissionPhoto({
      submissionId: 'sub_1',
      photoUrl: NEXT_URL,
    });

    expect(result).toEqual({
      ok: false,
      error: 'You can only update a headshot on your own confirmed talk.',
    });
    expect(mocks.cfpFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'sub_1',
          status: { in: ['CONFIRMED', 'ACCEPTED'] },
          OR: [
            { clerkUserId: USER.id },
            { id: { in: ['sub_1'] }, clerkUserId: null },
          ],
        }),
      })
    );
    expect(mocks.cfpUpdateMany).not.toHaveBeenCalled();
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
  });

  it('omits the email clause when the caller has no email', async () => {
    mocks.requirePageActor.mockResolvedValue({
      ...USER,
      email: '  ',
      verifiedEmails: [],
    });
    primeOwned(null);

    await updateSubmissionPhoto({
      submissionId: 'sub_1',
      photoUrl: NEXT_URL,
    });

    expect(mocks.queryRaw).not.toHaveBeenCalled();
    expect(mocks.cfpFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          clerkUserId: USER.id,
        }),
      })
    );
    expect(mocks.cfpUpdateMany).not.toHaveBeenCalled();
  });

  it('rejects an unclaimed submission whose stored email no longer matches a verified address', async () => {
    primeOwned({
      ...OWNED,
      clerkUserId: null,
      email: 'erased@erased.invalid',
    });

    const result = await updateSubmissionPhoto({
      submissionId: 'sub_1',
      photoUrl: NEXT_URL,
    });

    expect(result).toEqual({
      ok: false,
      error: 'You can only update a headshot on your own confirmed talk.',
    });
    expect(mocks.cfpUpdateMany).not.toHaveBeenCalled();
  });

  it.each([
    ['Ada Lovelace', 'other-account'],
    ['New Presenter', null],
  ])('denies a secondary verified email owner after reassignment to %s', async (speakerName, speakerClerkUserId) => {
    mocks.requirePageActor.mockResolvedValue({
      ...USER, email: 'primary@example.com', verifiedEmails: ['primary@example.com', OWNED.email],
    });
    mocks.cfpFindFirst.mockResolvedValueOnce({
      ...OWNED, clerkUserId: null, firstName: 'Ada', lastName: 'Lovelace',
      eventId: 'event', sessionId: 'talk',
      session: { id: 'talk', eventId: 'event', speakerName, speakerClerkUserId },
    });

    const result = await updateSubmissionPhoto({ submissionId: OWNED.id, photoUrl: NEXT_URL });

    expect(result.ok).toBe(false);
    expect(mocks.cfpUpdateMany).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('pins the session presenter at write time even for a verified unclaimed talk', async () => {
    const session = { id: 'talk', eventId: 'event', speakerName: 'Ada L.', speakerClerkUserId: USER.id };
    mocks.cfpFindFirst.mockResolvedValueOnce({
      ...OWNED, clerkUserId: null, firstName: 'Ada', lastName: 'Lovelace',
      eventId: 'event', sessionId: session.id, session,
    });
    const result = await updateSubmissionPhoto({ submissionId: OWNED.id, photoUrl: NEXT_URL });
    expect(result.ok).toBe(true);
    expect(mocks.cfpUpdateMany.mock.calls[0][0].where).toMatchObject({
      sessionId: session.id, session: { is: session }, clerkUserId: null,
    });
  });

  it('rejects a non-UploadThing URL before any database read', async () => {
    const result = await updateSubmissionPhoto({
      submissionId: 'sub_1',
      photoUrl: 'https://example.com/photo.jpg',
    });

    expect(result).toEqual({
      ok: false,
      error: 'Headshot URL must be an UploadThing file.',
    });
    expect(mocks.cfpFindFirst).not.toHaveBeenCalled();
    expect(mocks.cfpUpdateMany).not.toHaveBeenCalled();
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
  });

  it('writes an owned UploadThing URL when there was no previous file', async () => {
    primeOwned({ ...OWNED, photoUrl: null });

    const result = await updateSubmissionPhoto({
      submissionId: 'sub_1',
      photoUrl: NEXT_URL,
    });

    expect(result).toEqual({ ok: true });
    expect(mocks.cfpUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'sub_1',
          photoUrl: null,
          email: 'ada@example.com',
        }),
        data: { photoUrl: NEXT_URL },
      })
    );
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/speaker');
  });

  it('rejects when the compare-and-swap matches zero rows, and does not delete', async () => {
    mocks.cfpUpdateMany.mockResolvedValue({ count: 0 });

    const result = await updateSubmissionPhoto({
      submissionId: 'sub_1',
      photoUrl: NEXT_URL,
    });

    expect(result.ok).toBe(false);
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
  });

  it('replacing a headshot writes the new URL and never calls deleteUploadThingFiles', async () => {
    const result = await updateSubmissionPhoto({
      submissionId: 'sub_1',
      photoUrl: NEXT_URL,
    });

    expect(result).toEqual({ ok: true });
    expect(mocks.cfpFindFirst).toHaveReturned();
    expect(mocks.cfpUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'sub_1',
          photoUrl: OLD_URL,
          email: 'ada@example.com',
        }),
        data: { photoUrl: NEXT_URL },
      })
    );
    expect(OLD_URL).toMatch(/^https:\/\/utfs\.io\//);
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
    expect(mocks.requirePageActor.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.cfpFindFirst.mock.invocationCallOrder[0]
    );
  });

  it('does not import deleteUploadThingFiles', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/app/(public)/speaker/actions.ts'),
      'utf8'
    );
    expect(source).not.toContain('deleteUploadThingFiles');
    expect(source).not.toContain('uploadthing-cleanup');
  });
});
