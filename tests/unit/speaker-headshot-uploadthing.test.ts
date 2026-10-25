/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #2308: speakerHeadshot UploadThing route. Middleware denies when Clerk is
 * unconfigured, the identity resolver returns nothing, or the resolver throws.
 * onUploadComplete re-checks type, size, and UploadThing URL.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EVENT_IMAGE_LOGO_MAX_BYTES } from '@/lib/event-image-upload';

const mocks = vi.hoisted(() => ({
  isClerkConfigured: true as boolean,
  getCurrentUserOrTestIdentity: vi.fn(),
  deleteUploadThingFiles: vi.fn(),
  attachmentFindUnique: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  get isClerkConfigured() {
    return mocks.isClerkConfigured;
  },
  getCurrentUser: vi.fn(),
}));

vi.mock('@/lib/test-mode-server', () => ({
  getCurrentUserOrTestIdentity: mocks.getCurrentUserOrTestIdentity,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findFirst: vi.fn() },
    projectTaskAttachment: { findUnique: mocks.attachmentFindUnique },
    projectTask: { findFirst: vi.fn() },
    $transaction: (fn: (tx: unknown) => unknown) => fn({}),
  },
}));

vi.mock('@/lib/event-member', () => ({
  requireEventMemberAction: vi.fn(),
}));

vi.mock('@/lib/uploadthing-cleanup', () => ({
  deleteUploadThingFiles: mocks.deleteUploadThingFiles,
}));

vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: vi.fn().mockResolvedValue({ ok: true }),
}));

import { ourFileRouter } from '@/app/api/uploadthing/core';

const SPEAKER = {
  id: 'user_speaker_1',
  email: 'ada@example.com',
  firstName: 'Ada',
  lastName: 'Lovelace',
  imageUrl: null,
  role: 'speaker' as const,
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
    ourFileRouter.speakerHeadshot as unknown as { middleware: MiddlewareFn }
  ).middleware;
}

function onUploadComplete(): OnUploadCompleteFn {
  return (
    ourFileRouter.speakerHeadshot as unknown as {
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

const PNG = [{ name: 'headshot.png', size: 1024, type: 'image/png' }];

describe('speakerHeadshot UploadThing route (#2308)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isClerkConfigured = true;
    mocks.getCurrentUserOrTestIdentity.mockResolvedValue(SPEAKER);
    mocks.attachmentFindUnique.mockResolvedValue(null);
    mocks.deleteUploadThingFiles.mockResolvedValue({
      attempted: 1,
      deleted: true,
      orphanedKeys: [],
    });
  });

  describe('middleware — auth fails closed', () => {
    it('rejects when Clerk is not configured, before resolving identity', async () => {
      mocks.isClerkConfigured = false;
      mocks.getCurrentUserOrTestIdentity.mockResolvedValue(SPEAKER);

      await expectUploadThingError(middleware()({ files: PNG }), /Unauthorized/i);
      expect(mocks.getCurrentUserOrTestIdentity).not.toHaveBeenCalled();
    });

    it('rejects when the identity resolver returns no user', async () => {
      mocks.getCurrentUserOrTestIdentity.mockResolvedValue(null);

      await expectUploadThingError(middleware()({ files: PNG }), /Unauthorized/i);
    });

    it('rejects when the identity resolver throws', async () => {
      mocks.getCurrentUserOrTestIdentity.mockRejectedValue(
        new Error('headers unavailable')
      );

      await expectUploadThingError(middleware()({ files: PNG }), /Unauthorized/i);
    });

    it('rejects a user object with no id', async () => {
      mocks.getCurrentUserOrTestIdentity.mockResolvedValue({
        ...SPEAKER,
        id: '',
      });

      await expectUploadThingError(middleware()({ files: PNG }), /Unauthorized/i);
    });

    it('passes a resolved speaker, including a test-mode id', async () => {
      mocks.getCurrentUserOrTestIdentity.mockResolvedValue({
        ...SPEAKER,
        id: 'test-mode-speaker',
      });

      const meta = await middleware()({
        files: [{ name: 'headshot.webp', size: 4096, type: 'image/webp' }],
      });

      expect(meta).toEqual(
        expect.objectContaining({ userId: 'test-mode-speaker' })
      );
    });
  });

  describe('middleware — content-type and size rejection', () => {
    it('rejects SVG before presign', async () => {
      await expectUploadThingError(
        middleware()({
          files: [{ name: 'x.svg', size: 200, type: 'image/svg+xml' }],
        }),
        /not allowed/i
      );
    });

    it('rejects a second file before presign', async () => {
      await expectUploadThingError(
        middleware()({
          files: [
            { name: 'a.png', size: 100, type: 'image/png' },
            { name: 'b.png', size: 100, type: 'image/png' },
          ],
        }),
        /one image/i
      );
    });

    it('rejects an oversized headshot (>4MB) before presign', async () => {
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
  });

  describe('onUploadComplete — validation and success', () => {
    const baseMeta = { userId: SPEAKER.id };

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

    it('does not delete a provider key a ProjectTaskAttachment row already owns', async () => {
      mocks.attachmentFindUnique.mockResolvedValue({ id: 'attachment_1' });
      const errorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      const result = await onUploadComplete()({
        metadata: baseMeta,
        file: {
          key: 'ut_key_owned',
          name: 'x.pdf',
          size: 1024,
          type: 'application/pdf',
          url: 'https://utfs.io/f/ut_key_owned',
          ufsUrl: 'https://utfs.io/f/ut_key_owned',
        },
      });

      expect(result).toEqual(
        expect.objectContaining({ ok: false, error: 'File type not allowed' })
      );
      expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
      errorSpy.mockRestore();
    });

    it('rejects a non-UploadThing URL and cleans up the provider file', async () => {
      const errorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      const result = await onUploadComplete()({
        metadata: baseMeta,
        file: {
          key: 'ut_key_evil',
          name: 'headshot.png',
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
          name: 'headshot.webp',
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
          userId: SPEAKER.id,
        })
      );
      expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
    });
  });
});
