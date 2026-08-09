/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1191: unit coverage for the bugReportScreenshot UploadThing route —
 * middleware auth (signed-in / demo / reject unauthenticated) and
 * content-type / size rejection.
 *
 * Mirrors the call-shape used by event-image-uploadthing.test.ts:
 * middleware / onUploadComplete are directly invokable on the built router
 * entry at the installed uploadthing version.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UploadThingError } from 'uploadthing/server';
import { BUG_REPORT_SCREENSHOT_MAX_BYTES } from '@/lib/bug-report-screenshot-upload';

const mocks = vi.hoisted(() => ({
  cookieGet: vi.fn(),
  getCurrentUser: vi.fn(),
  isClerkConfigured: true as boolean,
  attachmentFindUnique: vi.fn(),
  deleteUploadThingFiles: vi.fn(),
  readDemoSessionCookies: vi.fn(),
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: mocks.cookieGet,
  }),
}));

vi.mock('@/lib/demo-mode-session-server', () => ({
  readDemoSessionCookies: () => mocks.readDemoSessionCookies(),
}));

vi.mock('@/lib/auth', () => ({
  getCurrentUser: mocks.getCurrentUser,
  get isClerkConfigured() {
    return mocks.isClerkConfigured;
  },
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findFirst: vi.fn() },
    projectTaskAttachment: {
      findUnique: mocks.attachmentFindUnique,
    },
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

const SIGNED_IN_USER = { id: 'user_bug_reporter_1' };

type MiddlewareFn = (args: {
  files: Array<{ name: string; size: number; type: string }>;
}) => Promise<Record<string, unknown>>;

type OnUploadCompleteFn = (args: {
  metadata: {
    userId: string | null;
    demoSession: boolean;
  };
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
    ourFileRouter.bugReportScreenshot as unknown as {
      middleware: MiddlewareFn;
    }
  ).middleware;
}

function onUploadComplete(): OnUploadCompleteFn {
  return (
    ourFileRouter.bugReportScreenshot as unknown as {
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

const validPng = [{ name: 'shot.png', size: 1024, type: 'image/png' }];

describe('bugReportScreenshot UploadThing route (#1191)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isClerkConfigured = true;
    mocks.cookieGet.mockReturnValue(undefined);
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: false,
      eventSlug: null,
    });
    mocks.getCurrentUser.mockResolvedValue(null);
    mocks.attachmentFindUnique.mockResolvedValue(null);
    mocks.deleteUploadThingFiles.mockResolvedValue({
      attempted: 1,
      deleted: true,
      orphanedKeys: [],
    });
  });

  describe('middleware — auth gate (matches BugReporterInner visibility)', () => {
    it('rejects an unauthenticated non-demo caller', async () => {
      mocks.cookieGet.mockReturnValue(undefined);
      mocks.readDemoSessionCookies.mockResolvedValue({
        active: false,
        eventSlug: null,
      });
      mocks.getCurrentUser.mockResolvedValue(null);

      await expectUploadThingError(
        middleware()({ files: validPng }),
        /Unauthorized/i
      );

      // Must not have accepted without identity or demo.
      expect(mocks.getCurrentUser).toHaveBeenCalled();
    });

    it('accepts a signed-in Clerk user', async () => {
      mocks.cookieGet.mockReturnValue(undefined);
      mocks.readDemoSessionCookies.mockResolvedValue({
        active: false,
        eventSlug: null,
      });
      mocks.getCurrentUser.mockResolvedValue(SIGNED_IN_USER);

      const meta = await middleware()({ files: validPng });

      expect(meta).toEqual(
        expect.objectContaining({
          userId: SIGNED_IN_USER.id,
          demoSession: false,
        })
      );
    });

    it('accepts an active demo-session cookie without a signed-in user', async () => {
      // #1210: gate uses readDemoSessionCookies (cookie + Event.demoMode).
      mocks.readDemoSessionCookies.mockResolvedValue({
        active: true,
        eventSlug: 'demo-event',
      });
      mocks.getCurrentUser.mockResolvedValue(null);

      const meta = await middleware()({ files: validPng });

      expect(meta).toEqual(
        expect.objectContaining({
          userId: null,
          demoSession: true,
        })
      );
    });

    it('rejects when Clerk is unconfigured and no demo session is active', async () => {
      mocks.isClerkConfigured = false;
      mocks.cookieGet.mockReturnValue(undefined);
      mocks.readDemoSessionCookies.mockResolvedValue({
        active: false,
        eventSlug: null,
      });
      mocks.getCurrentUser.mockResolvedValue(null);

      await expectUploadThingError(
        middleware()({ files: validPng }),
        /Unauthorized/i
      );
    });
  });

  describe('middleware — content-type and size rejection', () => {
    beforeEach(() => {
      mocks.getCurrentUser.mockResolvedValue(SIGNED_IN_USER);
    });

    it('rejects SVG before presign', async () => {
      await expectUploadThingError(
        middleware()({
          files: [{ name: 'x.svg', size: 200, type: 'image/svg+xml' }],
        }),
        /not allowed/i
      );
    });

    it('rejects an oversized file before presign', async () => {
      await expectUploadThingError(
        middleware()({
          files: [
            {
              name: 'big.png',
              size: BUG_REPORT_SCREENSHOT_MAX_BYTES + 1,
              type: 'image/png',
            },
          ],
        }),
        /byte/i
      );
    });
  });

  describe('onUploadComplete — content-type / URL rejection', () => {
    const baseMeta = {
      userId: SIGNED_IN_USER.id,
      demoSession: false,
    };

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

    it('returns the hosted URL on a valid upload', async () => {
      const result = await onUploadComplete()({
        metadata: baseMeta,
        file: {
          key: 'ut_key_ok',
          name: 'shot.webp',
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
