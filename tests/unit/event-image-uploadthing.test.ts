/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1099: unit coverage for the eventImage UploadThing route's validation
 * branches — content-type rejection, size rejection, and authz rejection.
 *
 * Mirrors the call-shape used by uploadthing-callback-idempotency.test.ts:
 * middleware / onUploadComplete are directly invokable on the built router
 * entry at the installed uploadthing version.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EVENT_IMAGE_BANNER_HERO_MAX_BYTES,
  EVENT_IMAGE_LOGO_MAX_BYTES,
} from '@/lib/event-image-upload';

const mocks = vi.hoisted(() => ({
  eventFindFirst: vi.fn(),
  requireEventMemberAction: vi.fn(),
  attachmentFindUnique: vi.fn(),
  deleteUploadThingFiles: vi.fn(),
  getCurrentUser: vi.fn(),
  authorizePartnerLogoUpload: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findFirst: mocks.eventFindFirst },
    projectTaskAttachment: {
      findUnique: mocks.attachmentFindUnique,
    },
    // projectTaskAttachment path still referenced by rejectUploadedFile;
    // project task route not exercised here but core imports need a surface.
    projectTask: { findFirst: vi.fn() },
    $transaction: (fn: (tx: unknown) => unknown) => fn({}),
  },
}));

vi.mock('@/lib/event-member', () => ({
  requireEventMemberAction: mocks.requireEventMemberAction,
}));

vi.mock('@/lib/auth', () => ({
  getCurrentUser: mocks.getCurrentUser,
  isClerkConfigured: true,
}));

vi.mock('@/lib/partner-onboarding-server', () => ({
  authorizePartnerLogoUpload: mocks.authorizePartnerLogoUpload,
}));

vi.mock('@/lib/uploadthing-cleanup', () => ({
  deleteUploadThingFiles: mocks.deleteUploadThingFiles,
}));

vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: vi.fn().mockResolvedValue({ ok: true }),
}));

import { ourFileRouter } from '@/app/api/uploadthing/core';

const MEMBER_ACCESS = {
  kind: 'member' as const,
  clerkUserId: 'user_org_1',
  eventMemberRole: 'ADMIN' as const,
  memberId: 'em_1',
};

const EVENT = { id: 'event_abc123', slug: 'acme-2027' };

type MiddlewareFn = (args: {
  input: { eventId: string; kind: 'banner' | 'logo' | 'hero' };
  files: Array<{ name: string; size: number; type: string }>;
}) => Promise<Record<string, unknown>>;

type OnUploadCompleteFn = (args: {
  metadata: {
    userId: string;
    eventId: string;
    eventSlug: string;
    kind: 'banner' | 'logo' | 'hero';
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
    ourFileRouter.eventImage as unknown as { middleware: MiddlewareFn }
  ).middleware;
}

function onUploadComplete(): OnUploadCompleteFn {
  return (
    ourFileRouter.eventImage as unknown as {
      onUploadComplete: OnUploadCompleteFn;
    }
  ).onUploadComplete;
}

async function expectUploadThingError(
  promise: Promise<unknown>,
  message: string | RegExp
) {
  await expect(promise).rejects.toSatisfy((err: unknown) => {
    // UploadThingError message may sit on .message; also accept plain Error.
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

describe('eventImage UploadThing route (#1099)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventFindFirst.mockResolvedValue(EVENT);
    mocks.requireEventMemberAction.mockResolvedValue(MEMBER_ACCESS);
    mocks.getCurrentUser.mockResolvedValue(null);
    mocks.authorizePartnerLogoUpload.mockResolvedValue(null);
    mocks.attachmentFindUnique.mockResolvedValue(null);
    mocks.deleteUploadThingFiles.mockResolvedValue({
      attempted: 1,
      deleted: true,
      orphanedKeys: [],
    });
  });

  describe('middleware — authz rejection', () => {
    it('rejects when requireEventMemberAction denies event:manage', async () => {
      mocks.requireEventMemberAction.mockResolvedValue(null);

      await expectUploadThingError(
        middleware()({
          input: { eventId: EVENT.id, kind: 'banner' },
          files: [{ name: 'b.png', size: 1024, type: 'image/png' }],
        }),
        /Unauthorized/i
      );

      expect(mocks.requireEventMemberAction).toHaveBeenCalledWith(
        EVENT.id,
        'event:manage'
      );
    });

    it('allows a redeemed partner session to upload a logo (#1222)', async () => {
      mocks.requireEventMemberAction.mockResolvedValue(null);
      mocks.getCurrentUser.mockResolvedValue({
        id: 'user_sponsor_1',
        email: 'ada@partner.test',
        role: 'sponsor',
      });
      mocks.authorizePartnerLogoUpload.mockResolvedValue({
        id: 'poi_1',
        sponsorId: 'spn_1',
      });

      const meta = await middleware()({
        input: { eventId: EVENT.id, kind: 'logo' },
        files: [{ name: 'logo.png', size: 1024, type: 'image/png' }],
      });

      expect(meta).toEqual(
        expect.objectContaining({
          userId: 'user_sponsor_1',
          eventId: EVENT.id,
          kind: 'logo',
        })
      );
      // #860: the grant is the bound invite, so the site role is no longer passed.
      expect(mocks.authorizePartnerLogoUpload).toHaveBeenCalledWith(
        EVENT.id,
        'user_sponsor_1',
        'ada@partner.test'
      );
    });

    it.each(['speaker', 'reviewer', 'promoter', 'checkin'])(
      'a %s with a redeemed partner invite may upload only a logo (#860)',
      async (role) => {
        mocks.requireEventMemberAction.mockResolvedValue(null);
        mocks.getCurrentUser.mockResolvedValue({ id: 'user_ada', email: 'ada@partner.test', role });
        mocks.authorizePartnerLogoUpload.mockResolvedValue({ id: 'poi_1', sponsorId: 'spn_1' });

        const meta = await middleware()({
          input: { eventId: EVENT.id, kind: 'logo' },
          files: [{ name: 'logo.png', size: 1024, type: 'image/png' }],
        });
        expect(meta).toEqual(expect.objectContaining({ userId: 'user_ada', kind: 'logo' }));

        for (const kind of ['banner', 'hero'] as const) {
          mocks.authorizePartnerLogoUpload.mockClear();
          await expectUploadThingError(
            middleware()({
              input: { eventId: EVENT.id, kind },
              files: [{ name: `${kind}.png`, size: 1024, type: 'image/png' }],
            }),
            /Unauthorized/i
          );
          expect(mocks.authorizePartnerLogoUpload).not.toHaveBeenCalled();
        }

        mocks.authorizePartnerLogoUpload.mockResolvedValue(null);
        await expectUploadThingError(
          middleware()({
            input: { eventId: EVENT.id, kind: 'logo' },
            files: [{ name: 'logo.png', size: 1024, type: 'image/png' }],
          }),
          /Unauthorized/i
        );
      }
    );

    it('rejects when the event id does not resolve', async () => {
      mocks.eventFindFirst.mockResolvedValue(null);

      await expectUploadThingError(
        middleware()({
          input: { eventId: 'event_missing', kind: 'logo' },
          files: [{ name: 'l.png', size: 512, type: 'image/png' }],
        }),
        /Event not found/i
      );

      // Must not authorize against a missing event.
      expect(mocks.requireEventMemberAction).not.toHaveBeenCalled();
    });
  });

  describe('middleware — content-type and size rejection', () => {
    it('rejects SVG (and other non-allowlisted) content types before presign', async () => {
      await expectUploadThingError(
        middleware()({
          input: { eventId: EVENT.id, kind: 'hero' },
          files: [{ name: 'x.svg', size: 200, type: 'image/svg+xml' }],
        }),
        /not allowed/i
      );
    });

    it('rejects an oversized logo (>4MB) before presign', async () => {
      await expectUploadThingError(
        middleware()({
          input: { eventId: EVENT.id, kind: 'logo' },
          files: [
            {
              name: 'logo.png',
              size: EVENT_IMAGE_LOGO_MAX_BYTES + 1,
              type: 'image/png',
            },
          ],
        }),
        /byte/i
      );
    });

    it('rejects an oversized banner (>8MB) before presign', async () => {
      await expectUploadThingError(
        middleware()({
          input: { eventId: EVENT.id, kind: 'banner' },
          files: [
            {
              name: 'banner.jpg',
              size: EVENT_IMAGE_BANNER_HERO_MAX_BYTES + 1,
              type: 'image/jpeg',
            },
          ],
        }),
        /byte/i
      );
    });

    it('passes auth + a valid candidate through with event metadata', async () => {
      const meta = await middleware()({
        input: { eventId: EVENT.id, kind: 'hero' },
        files: [{ name: 'hero.webp', size: 4096, type: 'image/webp' }],
      });

      expect(meta).toEqual(
        expect.objectContaining({
          userId: MEMBER_ACCESS.clerkUserId,
          eventId: EVENT.id,
          eventSlug: EVENT.slug,
          kind: 'hero',
        })
      );
      expect(mocks.requireEventMemberAction).toHaveBeenCalledWith(
        EVENT.id,
        'event:manage'
      );
    });
  });

  describe('onUploadComplete — content-type and size rejection', () => {
    const baseMeta = {
      userId: MEMBER_ACCESS.clerkUserId,
      eventId: EVENT.id,
      eventSlug: EVENT.slug,
      kind: 'banner' as const,
    };

    it('rejects a non-image content type and cleans up the provider file', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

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

    it('rejects an oversized logo and cleans up the provider file', async () => {
      const result = await onUploadComplete()({
        metadata: { ...baseMeta, kind: 'logo' },
        file: {
          key: 'ut_key_big_logo',
          name: 'logo.png',
          size: EVENT_IMAGE_LOGO_MAX_BYTES + 100,
          type: 'image/png',
          url: 'https://utfs.io/f/ut_key_big_logo',
          ufsUrl: 'https://utfs.io/f/ut_key_big_logo',
        },
      });

      expect(result).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.stringMatching(/byte/i),
        })
      );
      expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith([
        'ut_key_big_logo',
      ]);
    });

    it('rejects a non-UploadThing URL and cleans up the provider file', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const result = await onUploadComplete()({
        metadata: baseMeta,
        file: {
          key: 'ut_key_evil',
          name: 'b.png',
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

    it('never deletes a fileKey that a ProjectTaskAttachment row already owns', async () => {
      // rejectUploadedFile's "never delete a fileKey the database owns" rule
      // (shared helper used by both routes).
      mocks.attachmentFindUnique.mockResolvedValue({ id: 'att_owns_it' });

      const result = await onUploadComplete()({
        metadata: baseMeta,
        file: {
          key: 'ut_key_owned',
          name: 'b.png',
          size: 1024,
          type: 'image/svg+xml', // force rejection
          url: 'https://utfs.io/f/ut_key_owned',
          ufsUrl: 'https://utfs.io/f/ut_key_owned',
        },
      });

      expect(result).toEqual(expect.objectContaining({ ok: false }));
      expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
    });

    it('returns the hosted URL on a valid upload', async () => {
      const result = await onUploadComplete()({
        metadata: { ...baseMeta, kind: 'hero' },
        file: {
          key: 'ut_key_ok',
          name: 'hero.webp',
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
          kind: 'hero',
          contentType: 'image/webp',
          sizeBytes: 2048,
        })
      );
      expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
    });
  });
});
