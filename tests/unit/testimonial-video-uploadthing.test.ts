/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TESTIMONIAL_MEDIA_MAX_BYTES } from '@/lib/testimonial-media-upload';

const mocks = vi.hoisted(() => ({
  isClerkConfigured: true as boolean,
  getCurrentUser: vi.fn(),
  attachmentOwner: vi.fn(),
  deleteUploadThingFiles: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  get isClerkConfigured() {
    return mocks.isClerkConfigured;
  },
  getCurrentUser: mocks.getCurrentUser,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findFirst: vi.fn() },
    projectTaskAttachment: { findUnique: mocks.attachmentOwner },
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

const ADMIN = {
  id: 'user_admin_testimonial',
  email: 'admin@example.com',
  firstName: 'Ada',
  lastName: 'Admin',
  imageUrl: null,
  role: 'admin' as const,
};

const ATTENDEE = { ...ADMIN, id: 'user_attendee_testimonial', role: 'attendee' as const };

type TestimonialMiddleware = (args: {
  files: Array<{ name: string; size: number; type: string }>;
}) => Promise<Record<string, unknown>>;

type TestimonialComplete = (args: {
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

function middleware(): TestimonialMiddleware {
  return (
    ourFileRouter.testimonialVideo as unknown as {
      middleware: TestimonialMiddleware;
    }
  ).middleware;
}

function complete(): TestimonialComplete {
  return (
    ourFileRouter.testimonialVideo as unknown as {
      onUploadComplete: TestimonialComplete;
    }
  ).onUploadComplete;
}

function file(overrides: Partial<Parameters<TestimonialComplete>[0]['file']> = {}) {
  return {
    key: 'ut_testimonial_key',
    name: 'clip.mp4',
    size: 1024,
    type: 'video/mp4',
    url: 'https://utfs.io/f/ut_testimonial_key',
    ufsUrl: 'https://tenant.ufs.sh/f/ut_testimonial_key',
    ...overrides,
  };
}

async function expectUploadThingError(
  promise: Promise<unknown>,
  message: string | RegExp,
) {
  await expect(promise).rejects.toSatisfy((error: unknown) => {
    const actual = error instanceof Error ? error.message : String(error);
    return typeof message === 'string' ? actual.includes(message) : message.test(actual);
  });
}

describe('testimonialVideo UploadThing route (#1854 Packet A)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isClerkConfigured = true;
    mocks.getCurrentUser.mockResolvedValue(ADMIN);
    mocks.attachmentOwner.mockResolvedValue(null);
    mocks.deleteUploadThingFiles.mockResolvedValue({
      attempted: 1,
      deleted: true,
      orphanedKeys: [],
    });
  });

  describe('middleware auth and pre-presign validation', () => {
    it('fails closed before auth lookup when Clerk is unconfigured', async () => {
      mocks.isClerkConfigured = false;
      await expectUploadThingError(
        middleware()({ files: [{ name: 'clip.mp4', size: 1024, type: 'video/mp4' }] }),
        /Unauthorized/i,
      );
      expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    });

    it('rejects unauthenticated and signed-in non-admin callers', async () => {
      mocks.getCurrentUser.mockResolvedValueOnce(null).mockResolvedValueOnce(ATTENDEE);
      const candidate = {
        files: [{ name: 'clip.mp4', size: 1024, type: 'video/mp4' }],
      };
      await expectUploadThingError(middleware()(candidate), /Unauthorized/i);
      await expectUploadThingError(middleware()(candidate), /Unauthorized/i);
    });

    it('accepts each approved exact MIME for a site admin', async () => {
      for (const type of ['video/mp4', 'video/webm', 'video/quicktime', 'text/vtt']) {
        await expect(
          middleware()({ files: [{ name: 'media', size: 1024, type }] }),
        ).resolves.toEqual({ userId: ADMIN.id });
      }
    });

    it.each(['video/*', 'text/*', 'text/plain', 'application/octet-stream'])(
      'rejects broad or unapproved MIME %s before presign',
      async (type) => {
        await expectUploadThingError(
          middleware()({ files: [{ name: 'media', size: 1024, type }] }),
          /not allowed/i,
        );
      },
    );

    it.each([
      0,
      -1,
      TESTIMONIAL_MEDIA_MAX_BYTES + 1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ])('rejects unsafe byte size %s before presign', async (size) => {
      await expectUploadThingError(
        middleware()({ files: [{ name: 'clip.mp4', size, type: 'video/mp4' }] }),
        /byte/i,
      );
    });
  });

  describe('completion revalidation and cleanup', () => {
    it('rejects a changed MIME after upload and cleans up the vendor object', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const result = await complete()({
        metadata: { userId: ADMIN.id },
        file: file({ key: 'bad-type', type: 'video/*' }),
      });
      expect(result).toEqual({
        ok: false,
        error: 'File type not allowed. Upload an MP4, WebM, MOV, or WebVTT file.',
      });
      expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith(['bad-type']);
      errorSpy.mockRestore();
    });

    it.each([
      0,
      TESTIMONIAL_MEDIA_MAX_BYTES + 1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ])('rejects unsafe completion byte size %s and cleans up', async (size) => {
      const result = await complete()({
        metadata: { userId: ADMIN.id },
        file: file({ key: `bad-size-${String(size)}`, size }),
      });
      expect(result).toEqual(expect.objectContaining({ ok: false, error: expect.stringMatching(/byte/i) }));
      expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith([
        `bad-size-${String(size)}`,
      ]);
    });

    it.each([
      'http://utfs.io/f/key',
      'https://utfs.io.evil.example/f/key',
      'https://evil.example/f/key',
      'data:video/mp4;base64,AAAA',
      'blob:https://example.com/key',
    ])('rejects unsafe completion URL %s and cleans up', async (url) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const result = await complete()({
        metadata: { userId: ADMIN.id },
        file: file({ key: 'bad-url', url, ufsUrl: url }),
      });
      expect(result).toEqual({ ok: false, error: 'Invalid file URL' });
      expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith(['bad-url']);
      errorSpy.mockRestore();
    });

    it('keeps the rejection fail-closed when provider cleanup itself fails', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      mocks.deleteUploadThingFiles.mockRejectedValueOnce(new Error('provider unavailable'));
      await expect(
        complete()({
          metadata: { userId: ADMIN.id },
          file: file({ key: 'cleanup-failure', type: 'application/pdf' }),
        }),
      ).resolves.toEqual(expect.objectContaining({ ok: false }));
      expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith(['cleanup-failure']);
      errorSpy.mockRestore();
    });

    it('does not delete a key that an existing attachment row already owns', async () => {
      mocks.attachmentOwner.mockResolvedValueOnce({ id: 'attachment_1' });
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const result = await complete()({
        metadata: { userId: ADMIN.id },
        file: file({ key: 'owned-key', type: 'application/pdf' }),
      });
      expect(result).toEqual(expect.objectContaining({ ok: false }));
      expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
      errorSpy.mockRestore();
    });
  });

  it.each([
    ['video/mp4', 'https://tenant.ufs.sh/f/video-key'],
    ['text/vtt', 'https://utfs.io/f/caption-key'],
  ])('returns exactly the hosted URL for accepted %s and persists nothing', async (type, url) => {
    const result = await complete()({
      metadata: { userId: ADMIN.id },
      file: file({ key: 'success-key', type, url, ufsUrl: url }),
    });
    expect(result).toEqual({ url });
    expect(Object.keys(result)).toEqual(['url']);
    expect(mocks.attachmentOwner).not.toHaveBeenCalled();
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
  });
});
