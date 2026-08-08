/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1192: unit coverage for the profileAvatar UploadThing route —
 * unauthenticated rejection (required), content-type/size rejection, and
 * happy-path URL return. Mirrors event-image-uploadthing.test.ts call shape.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UploadThingError } from 'uploadthing/server';
import { EVENT_IMAGE_LOGO_MAX_BYTES } from '@/lib/event-image-upload';

const mocks = vi.hoisted(() => ({
  isClerkConfigured: true as boolean,
  getCurrentUser: vi.fn(),
  attachmentFindUnique: vi.fn(),
  deleteUploadThingFiles: vi.fn(),
  eventFindFirst: vi.fn(),
  requireEventMemberAction: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  get isClerkConfigured() {
    return mocks.isClerkConfigured;
  },
  getCurrentUser: mocks.getCurrentUser,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findFirst: mocks.eventFindFirst },
    projectTaskAttachment: {
      findUnique: mocks.attachmentFindUnique,
    },
    projectTask: { findFirst: vi.fn() },
    $transaction: (fn: (tx: unknown) => unknown) => fn({}),
  },
}));

vi.mock('@/lib/event-member', () => ({
  requireEventMemberAction: mocks.requireEventMemberAction,
}));

vi.mock('@/lib/uploadthing-cleanup', () => ({
  deleteUploadThingFiles: mocks.deleteUploadThingFiles,
}));

vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: vi.fn().mockResolvedValue({ ok: true }),
}));

import { ourFileRouter } from '@/app/api/uploadthing/core';

const USER = {
  id: 'user_profile_1',
  email: 'member@example.com',
  firstName: 'Ada',
  lastName: 'Lovelace',
  imageUrl: 'https://img.clerk.com/ada.png',
  role: 'attendee' as const,
};

type MiddlewareFn = (args: {
  files: Array<{ name: string; size: number; type: string }>;
}) => Promise<Record<string, unknown>>;

type OnUploadCompleteFn = (args: {
  metadata: { userId: string };
  file: {
    key: string;
    name: string;
    size: number;
    type: string;
    url: string;
    ufsUrl: string;
  };
}) => Promise<Record<string, unknown>>;

function middleware(): MiddlewareFn {
  return (
    ourFileRouter.profileAvatar as unknown as { middleware: MiddlewareFn }
  ).middleware;
}

function onUploadComplete(): OnUploadCompleteFn {
  return (
    ourFileRouter.profileAvatar as unknown as {
      onUploadComplete: OnUploadCompleteFn;
    }
  ).onUploadComplete;
}

async function expectUploadThingError(
  promise: Promise<unknown>,
  message: string | RegExp
) {
  await expect(promise).rejects.toSatisfy((err: unknown) => {
    const msg =
      err instanceof Error
        ? err.message
        : typeof err === 'string'
          ? err
          : String(err);
    if (typeof message === 'string') {
      return msg.includes(message) || msg === message;
    }
    return message.test(msg);
  });
}

describe('profileAvatar UploadThing route (#1192)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isClerkConfigured = true;
    mocks.getCurrentUser.mockResolvedValue(USER);
    mocks.attachmentFindUnique.mockResolvedValue(null);
    mocks.deleteUploadThingFiles.mockResolvedValue({
      attempted: 1,
      deleted: true,
      orphanedKeys: [],
    });
  });

  describe('middleware — auth rejection', () => {
    it('rejects an unauthenticated caller', async () => {
      mocks.getCurrentUser.mockResolvedValue(null);

      await expectUploadThingError(
        middleware()({
          files: [{ name: 'me.png', size: 1024, type: 'image/png' }],
        }),
        /Unauthorized/i
      );

      expect(mocks.getCurrentUser).toHaveBeenCalled();
    });

    it('rejects when Clerk is not configured', async () => {
      mocks.isClerkConfigured = false;

      await expectUploadThingError(
        middleware()({
          files: [{ name: 'me.png', size: 1024, type: 'image/png' }],
        }),
        /Unauthorized/i
      );

      // Fail closed before looking up a user session.
      expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    });
  });

  describe('middleware — content-type and size rejection', () => {
    it('rejects SVG (and other non-allowlisted) content types before presign', async () => {
      await expectUploadThingError(
        middleware()({
          files: [{ name: 'x.svg', size: 200, type: 'image/svg+xml' }],
        }),
        /not allowed/i
      );
    });

    it('rejects an oversized avatar (>4MB) before presign', async () => {
      await expectUploadThingError(
        middleware()({
          files: [
            {
              name: 'huge.png',
              size: EVENT_IMAGE_LOGO_MAX_BYTES + 1,
              type: 'image/png',
            },
          ],
        }),
        /byte/i
      );
    });

    it('passes auth + a valid candidate through with user metadata', async () => {
      const meta = await middleware()({
        files: [{ name: 'me.webp', size: 4096, type: 'image/webp' }],
      });

      expect(meta).toEqual(
        expect.objectContaining({
          userId: USER.id,
        })
      );
      expect(mocks.getCurrentUser).toHaveBeenCalled();
    });
  });

  describe('onUploadComplete — validation and success', () => {
    const baseMeta = { userId: USER.id };

    it('rejects a non-image content type and cleans up the provider file', async () => {
      const errorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      const result = await onUploadComplete()({
        metadata: baseMeta,
        file: {
          key: 'ut_key_bad_type',
          name: 'x.pdf',
          size: 1024,
          type: 'application/pdf',
          url: 'https://utfs.io/f/ut_key_bad_type',
          ufsUrl: 'https://utfs.io/f/ut_key_bad_type',
        },
      });

      expect(result).toEqual(
        expect.objectContaining({ ok: false, error: 'File type not allowed' })
      );
      expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith([
        'ut_key_bad_type',
      ]);
      errorSpy.mockRestore();
    });

    it('rejects an oversized file and cleans up the provider file', async () => {
      const result = await onUploadComplete()({
        metadata: baseMeta,
        file: {
          key: 'ut_key_big',
          name: 'big.png',
          size: EVENT_IMAGE_LOGO_MAX_BYTES + 100,
          type: 'image/png',
          url: 'https://utfs.io/f/ut_key_big',
          ufsUrl: 'https://utfs.io/f/ut_key_big',
        },
      });

      expect(result).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.stringMatching(/byte/i),
        })
      );
      expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith(['ut_key_big']);
    });

    it('rejects a non-UploadThing URL and cleans up the provider file', async () => {
      const errorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      const result = await onUploadComplete()({
        metadata: baseMeta,
        file: {
          key: 'ut_key_evil',
          name: 'me.png',
          size: 1024,
          type: 'image/png',
          url: 'https://evil.example/f/ut_key_evil',
          ufsUrl: 'https://evil.example/f/ut_key_evil',
        },
      });

      expect(result).toEqual(
        expect.objectContaining({ ok: false, error: 'Invalid file URL' })
      );
      expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith(['ut_key_evil']);
      errorSpy.mockRestore();
    });

    it('returns the hosted URL on a valid upload', async () => {
      const result = await onUploadComplete()({
        metadata: baseMeta,
        file: {
          key: 'ut_key_ok',
          name: 'me.webp',
          size: 2048,
          type: 'image/webp',
          url: 'https://utfs.io/f/ut_key_ok',
          ufsUrl: 'https://utfs.io/f/ut_key_ok',
        },
      });

      expect(result).toEqual(
        expect.objectContaining({
          ok: true,
          url: 'https://utfs.io/f/ut_key_ok',
          contentType: 'image/webp',
          sizeBytes: 2048,
          userId: USER.id,
        })
      );
      expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
    });
  });

  describe('UploadThingError shape smoke', () => {
    it('UploadThingError is constructible (route throws this class)', () => {
      const err = new UploadThingError('Unauthorized');
      expect(err).toBeInstanceOf(Error);
      expect(String(err.message || err)).toMatch(/Unauthorized/);
    });
  });
});
