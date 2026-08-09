/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1114 / #1115: unit coverage for the organizationImage UploadThing route —
 * admin-only auth rejection (non-admin and unauthenticated), content-type/size
 * rejection, and happy-path URL return. Mirrors
 * ai-agent-avatar-uploadthing.test.ts call shape.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UploadThingError } from 'uploadthing/server';
import { EVENT_IMAGE_LOGO_MAX_BYTES } from '@/lib/event-image-upload';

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

type MiddlewareFn = (args: {
  input: { kind: 'logo' | 'favicon' };
  files: Array<{ name: string; size: number; type: string }>;
}) => Promise<Record<string, unknown>>;

type OnUploadCompleteFn = (args: {
  metadata: { userId: string; kind: 'logo' | 'favicon' };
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
    ourFileRouter.organizationImage as unknown as { middleware: MiddlewareFn }
  ).middleware;
}

function onUploadComplete(): OnUploadCompleteFn {
  return (
    ourFileRouter.organizationImage as unknown as {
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

describe('organizationImage UploadThing route (#1114)', () => {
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

  describe('middleware — auth rejection', () => {
    it('rejects an unauthenticated caller', async () => {
      mocks.getCurrentUser.mockResolvedValue(null);

      await expectUploadThingError(
        middleware()({
          input: { kind: 'logo' },
          files: [{ name: 'logo.png', size: 1024, type: 'image/png' }],
        }),
        /Unauthorized/i
      );
    });

    it('rejects when Clerk is not configured', async () => {
      mocks.isClerkConfigured = false;

      await expectUploadThingError(
        middleware()({
          input: { kind: 'favicon' },
          files: [{ name: 'mark.png', size: 1024, type: 'image/png' }],
        }),
        /Unauthorized/i
      );

      // Fail closed before looking up a user session.
      expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    });

    it('rejects a signed-in non-admin (attendee) — admin-only matches saveOrganization', async () => {
      mocks.getCurrentUser.mockResolvedValue(ATTENDEE);

      await expectUploadThingError(
        middleware()({
          input: { kind: 'logo' },
          files: [{ name: 'logo.png', size: 1024, type: 'image/png' }],
        }),
        /Unauthorized/i
      );
    });

    it('passes a signed-in admin through with user + kind metadata', async () => {
      const meta = await middleware()({
        input: { kind: 'favicon' },
        files: [{ name: 'mark.webp', size: 4096, type: 'image/webp' }],
      });

      expect(meta).toEqual(
        expect.objectContaining({ userId: ADMIN.id, kind: 'favicon' })
      );
    });
  });

  describe('middleware — content-type and size rejection', () => {
    it('rejects SVG (and other non-allowlisted) content types before presign', async () => {
      await expectUploadThingError(
        middleware()({
          input: { kind: 'logo' },
          files: [{ name: 'x.svg', size: 200, type: 'image/svg+xml' }],
        }),
        /not allowed/i
      );
    });

    it('rejects an oversized image (>4MB) before presign', async () => {
      await expectUploadThingError(
        middleware()({
          input: { kind: 'logo' },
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
    const baseMeta = { userId: ADMIN.id, kind: 'logo' as const };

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

    it('rejects a non-UploadThing URL and cleans up the provider file', async () => {
      const errorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      const result = await onUploadComplete()({
        metadata: { ...baseMeta, kind: 'favicon' },
        file: {
          key: 'ut_key_evil',
          name: 'mark.png',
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

    it('returns the hosted URL on a valid logo upload', async () => {
      const result = await onUploadComplete()({
        metadata: baseMeta,
        file: {
          key: 'ut_key_ok',
          name: 'logo.webp',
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
          kind: 'logo',
          contentType: 'image/webp',
          sizeBytes: 2048,
          userId: ADMIN.id,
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
