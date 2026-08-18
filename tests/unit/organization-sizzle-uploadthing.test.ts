/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1212: unit coverage for organization sizzle uploads.
 *
 * Poster reuses organizationImage (kind=poster). Video is the sibling
 * organizationVideo route. Both must return a hosted HTTPS URL and must
 * never persist a data-URI / base64 payload.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UploadThingError } from 'uploadthing/server';
import {
  ORGANIZATION_SIZZLE_POSTER_MAX_BYTES,
  ORGANIZATION_SIZZLE_VIDEO_MAX_BYTES,
  isInlinedMediaPayload,
} from '@/lib/organization-media-upload';

const mocks = vi.hoisted(() => ({
  isClerkConfigured: true as boolean,
  getCurrentUser: vi.fn(),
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
    projectTaskAttachment: { findUnique: vi.fn() },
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
  id: 'user_admin_1',
  email: 'admin@example.com',
  firstName: 'Ada',
  lastName: 'Admin',
  imageUrl: null,
  role: 'admin' as const,
};

const ATTENDEE = { ...ADMIN, id: 'user_attendee_1', role: 'attendee' as const };

type ImageMiddlewareFn = (args: {
  input: { kind: 'logo' | 'favicon' | 'poster' };
  files: Array<{ name: string; size: number; type: string }>;
}) => Promise<Record<string, unknown>>;

type VideoMiddlewareFn = (args: {
  files: Array<{ name: string; size: number; type: string }>;
}) => Promise<Record<string, unknown>>;

type OnUploadCompleteFn = (args: {
  metadata: { userId: string; kind?: 'logo' | 'favicon' | 'poster' };
  file: {
    key: string;
    name: string;
    size: number;
    type: string;
    url: string;
    ufsUrl: string;
  };
}) => Promise<Record<string, unknown>>;

function imageMiddleware(): ImageMiddlewareFn {
  return (
    ourFileRouter.organizationImage as unknown as { middleware: ImageMiddlewareFn }
  ).middleware;
}

function imageComplete(): OnUploadCompleteFn {
  return (
    ourFileRouter.organizationImage as unknown as {
      onUploadComplete: OnUploadCompleteFn;
    }
  ).onUploadComplete;
}

function videoMiddleware(): VideoMiddlewareFn {
  return (
    ourFileRouter.organizationVideo as unknown as { middleware: VideoMiddlewareFn }
  ).middleware;
}

function videoComplete(): OnUploadCompleteFn {
  return (
    ourFileRouter.organizationVideo as unknown as {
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

function expectHostedUrl(url: unknown) {
  expect(typeof url).toBe('string');
  expect(url).toMatch(/^https:\/\//);
  expect(isInlinedMediaPayload(String(url))).toBe(false);
  expect(String(url)).not.toMatch(/^data:/i);
  expect(String(url)).not.toMatch(/base64/i);
}

describe('organizationImage poster kind (#1212)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isClerkConfigured = true;
    mocks.getCurrentUser.mockResolvedValue(ADMIN);
    mocks.deleteUploadThingFiles.mockResolvedValue({
      attempted: 1,
      deleted: true,
      orphanedKeys: [],
    });
  });

  it('rejects a non-admin before presign', async () => {
    mocks.getCurrentUser.mockResolvedValue(ATTENDEE);
    await expectUploadThingError(
      imageMiddleware()({
        input: { kind: 'poster' },
        files: [{ name: 'poster.png', size: 1024, type: 'image/png' }],
      }),
      /Unauthorized/i
    );
  });

  it('rejects an oversized poster before presign with a usable error', async () => {
    await expectUploadThingError(
      imageMiddleware()({
        input: { kind: 'poster' },
        files: [
          {
            name: 'huge.png',
            size: ORGANIZATION_SIZZLE_POSTER_MAX_BYTES + 1,
            type: 'image/png',
          },
        ],
      }),
      /byte/i
    );
  });

  it('rejects a wrong-typed poster (SVG) before presign', async () => {
    await expectUploadThingError(
      imageMiddleware()({
        input: { kind: 'poster' },
        files: [{ name: 'x.svg', size: 200, type: 'image/svg+xml' }],
      }),
      /not allowed/i
    );
  });

  it('returns a hosted URL on a valid poster upload — never a data URI', async () => {
    const result = await imageComplete()({
      metadata: { userId: ADMIN.id, kind: 'poster' },
      file: {
        key: 'ut_key_poster',
        name: 'poster.webp',
        size: 2048,
        type: 'image/webp',
        url: 'https://utfs.io/f/ut_key_poster',
        ufsUrl: 'https://utfs.io/f/ut_key_poster',
      },
    });

    expect(result).toEqual(
      expect.objectContaining({
        ok: true,
        url: 'https://utfs.io/f/ut_key_poster',
        kind: 'poster',
        contentType: 'image/webp',
      })
    );
    expectHostedUrl(result.url);
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
  });
});

describe('organizationVideo UploadThing route (#1212)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isClerkConfigured = true;
    mocks.getCurrentUser.mockResolvedValue(ADMIN);
    mocks.deleteUploadThingFiles.mockResolvedValue({
      attempted: 1,
      deleted: true,
      orphanedKeys: [],
    });
  });

  describe('middleware — auth, type, and size', () => {
    it('rejects an unauthenticated caller', async () => {
      mocks.getCurrentUser.mockResolvedValue(null);
      await expectUploadThingError(
        videoMiddleware()({
          files: [{ name: 'sizzle.mp4', size: 1024, type: 'video/mp4' }],
        }),
        /Unauthorized/i
      );
    });

    it('rejects when Clerk is not configured', async () => {
      mocks.isClerkConfigured = false;
      await expectUploadThingError(
        videoMiddleware()({
          files: [{ name: 'sizzle.mp4', size: 1024, type: 'video/mp4' }],
        }),
        /Unauthorized/i
      );
      expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    });

    it('rejects a signed-in non-admin', async () => {
      mocks.getCurrentUser.mockResolvedValue(ATTENDEE);
      await expectUploadThingError(
        videoMiddleware()({
          files: [{ name: 'sizzle.mp4', size: 1024, type: 'video/mp4' }],
        }),
        /Unauthorized/i
      );
    });

    it('passes a signed-in admin through', async () => {
      const meta = await videoMiddleware()({
        files: [
          { name: 'sizzle.mp4', size: 12 * 1024 * 1024, type: 'video/mp4' },
        ],
      });
      expect(meta).toEqual(expect.objectContaining({ userId: ADMIN.id }));
    });

    it('rejects a wrong-typed file (image) before presign with a usable error', async () => {
      await expectUploadThingError(
        videoMiddleware()({
          files: [{ name: 'clip.png', size: 1024, type: 'image/png' }],
        }),
        /not allowed/i
      );
    });

    it('rejects an oversized video before presign with a usable error', async () => {
      await expectUploadThingError(
        videoMiddleware()({
          files: [
            {
              name: 'huge.mp4',
              size: ORGANIZATION_SIZZLE_VIDEO_MAX_BYTES + 1,
              type: 'video/mp4',
            },
          ],
        }),
        /byte/i
      );
    });
  });

  describe('onUploadComplete — validation and success', () => {
    const baseMeta = { userId: ADMIN.id };

    it('rejects a non-video content type and cleans up the provider file', async () => {
      const errorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      const result = await videoComplete()({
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
        expect.objectContaining({
          ok: false,
          error: expect.stringMatching(/not allowed/i),
        })
      );
      expect(String((result as { error?: string }).error)).toMatch(/MP4|WebM|MOV/i);
      expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith([
        'ut_key_bad_type',
      ]);
      errorSpy.mockRestore();
    });

    it('rejects an oversized video after upload with a usable error', async () => {
      const result = await videoComplete()({
        metadata: baseMeta,
        file: {
          key: 'ut_key_huge',
          name: 'huge.mp4',
          size: ORGANIZATION_SIZZLE_VIDEO_MAX_BYTES + 1,
          type: 'video/mp4',
          url: 'https://utfs.io/f/ut_key_huge',
          ufsUrl: 'https://utfs.io/f/ut_key_huge',
        },
      });

      expect(result).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.stringMatching(/byte/i),
        })
      );
      expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith(['ut_key_huge']);
    });

    it('rejects a non-UploadThing (including data:) URL and cleans up', async () => {
      const errorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      const dataUri = 'data:video/mp4;base64,AAAAIGZ0eXBpc29t';
      const result = await videoComplete()({
        metadata: baseMeta,
        file: {
          key: 'ut_key_data',
          name: 'sizzle.mp4',
          size: 1024,
          type: 'video/mp4',
          url: dataUri,
          ufsUrl: dataUri,
        },
      });

      expect(result).toEqual(
        expect.objectContaining({ ok: false, error: 'Invalid file URL' })
      );
      expect(result).not.toEqual(
        expect.objectContaining({ url: expect.stringMatching(/^data:/i) })
      );
      expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith(['ut_key_data']);
      errorSpy.mockRestore();
    });

    it('returns the hosted URL on a valid video upload — never a data URI', async () => {
      const hosted = 'https://utfs.io/f/ut_key_sizzle';
      const result = await videoComplete()({
        metadata: baseMeta,
        file: {
          key: 'ut_key_sizzle',
          name: 'sizzle.mp4',
          size: 12 * 1024 * 1024,
          type: 'video/mp4',
          url: hosted,
          ufsUrl: hosted,
        },
      });

      expect(result).toEqual(
        expect.objectContaining({
          ok: true,
          url: hosted,
          kind: 'video',
          contentType: 'video/mp4',
          sizeBytes: 12 * 1024 * 1024,
          userId: ADMIN.id,
        })
      );
      expectHostedUrl(result.url);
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
