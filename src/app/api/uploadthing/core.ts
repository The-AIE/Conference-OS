/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { z } from 'zod';
import { createUploadthing, type FileRouter } from 'uploadthing/next';
import { UploadThingError } from 'uploadthing/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { readDemoSessionCookies } from '@/lib/demo-mode-session-server';
import { requireEventMemberAction } from '@/lib/event-member';
import { withSerializableRetry } from '@/lib/prisma-retry';
import {
  PROJECT_ATTACHMENT_MAX_BYTES,
  PROJECT_ATTACHMENT_MAX_PER_TASK,
  PROJECT_ATTACHMENT_UPLOADTHING_ROUTES,
  isAllowedAttachmentContentType,
  isAllowedUploadThingUrl,
  validateUploadCandidateFiles,
} from '@/lib/project-collab-core';
import {
  EVENT_IMAGE_LOGO_MAX_BYTES,
  EVENT_IMAGE_UPLOADTHING_ROUTES,
  isAllowedEventImageContentType,
  isAllowedEventImageSize,
  maxBytesForEventImageKind,
  validateEventImageUploadCandidate,
  type EventImageKind,
} from '@/lib/event-image-upload';
import {
  ORGANIZATION_SIZZLE_VIDEO_MAX_BYTES,
  ORGANIZATION_SIZZLE_VIDEO_UPLOADTHING_ROUTES,
  isAllowedSizzleVideoContentType,
  isAllowedSizzleVideoSize,
  validateOrganizationMediaUploadCandidate,
} from '@/lib/organization-media-upload';
import {
  TESTIMONIAL_MEDIA_MAX_BYTES,
  TESTIMONIAL_MEDIA_UPLOADTHING_ROUTES,
  isAllowedTestimonialMediaContentType,
  isAllowedTestimonialMediaSize,
  isAllowedTestimonialMediaUrl,
  validateTestimonialMediaUploadCandidate,
} from '@/lib/testimonial-media-upload';
import {
  BUG_REPORT_SCREENSHOT_MAX_BYTES,
  BUG_REPORT_SCREENSHOT_UPLOADTHING_ROUTES,
  isAllowedBugReportScreenshotContentType,
  isAllowedBugReportScreenshotSize,
  validateBugReportScreenshotUploadCandidate,
} from '@/lib/bug-report-screenshot-upload';
import { deleteUploadThingFiles } from '@/lib/uploadthing-cleanup';
import { recordActivity } from '@/lib/activity-write-server';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import { getCurrentUser, isClerkConfigured } from '@/lib/auth';
import { getCurrentUserOrTestIdentity } from '@/lib/test-mode-server';
import { authorizePartnerLogoUpload } from '@/lib/partner-onboarding-server';

const log = createLogger("api-uploadthing-core");
const f = createUploadthing();

/**
 * Profile avatar uploads (#1192): single raster image, avatar-sized cap.
 * Matches the organizer logo cap (4MB) — not the larger banner/hero route.
 * Exact MIME keys only (no SVG / image/*).
 */
const PROFILE_AVATAR_UPLOADTHING_ROUTES = {
  'image/png': { maxFileSize: '4MB' as const, maxFileCount: 1 },
  'image/jpeg': { maxFileSize: '4MB' as const, maxFileCount: 1 },
  'image/webp': { maxFileSize: '4MB' as const, maxFileCount: 1 },
} as const;

/**
 * Best-effort provider cleanup for a file that was uploaded but then rejected
 * by onUploadComplete (finding 1) — never lets cleanup failure mask the
 * rejection result.
 *
 * #972 round 3 review, BLOCKER: never delete a `fileKey` that currently
 * exists in the database, full stop. This function is called from several
 * rejection branches (bad content type, oversized file, invalid URL, the
 * "already recorded for a different task" branch, and the generic
 * persistence-failure catch), and more than one of those can race a
 * DIFFERENT callback that legitimately owns this exact fileKey by the time
 * we get here (e.g. two concurrent callbacks for the same file: the loser
 * lands in the generic catch below with a stale belief that "my insert
 * failed," but the winner's row already exists and actively references
 * this provider object). Always re-check existence immediately before any
 * delete call — if a row now owns this key, the file is no longer ours to
 * delete, and we skip cleanup entirely rather than removing a file the
 * database still points at.
 */
async function rejectUploadedFile<T extends { ok: false; error: string }>(
  fileKey: string | null | undefined,
  result: T
): Promise<T> {
  if (fileKey) {
    const owner = await prisma.projectTaskAttachment.findUnique({
      where: { fileKey },
      select: { id: true },
    });
    if (owner) {
      return result;
    }
  }
  await deleteUploadThingFiles([fileKey]).catch(() => undefined);
  return result;
}

/**
 * Client-side UploadThing router for Production Hub task attachments (#972).
 *
 * Security boundary (Tier C):
 * - Auth: event-scoped `tasks:manage` via EventMember (OWNER/ADMIN) or global
 *   admin — same authorization spine as the rest of the Production Hub
 *   (review finding 3; no site-global requireAdmin).
 * - Types: exact MIME routes only (no `blob`, no broad `text`) so UploadThing
 *   refuses disallowed types BEFORE presigning; middleware re-validates the
 *   client-declared type/size/cap before any presign (finding 1).
 * - Caps: per-task attachment cap enforced inside a SERIALIZABLE transaction
 *   at completion so concurrent callbacks cannot overshoot (finding 10).
 * - Persistence: onUploadComplete writes URL metadata + provider fileKey only
 *   (never blobs); any post-upload rejection deletes the vendor copy
 *   (findings 1–2).
 */
export const ourFileRouter = {
  projectTaskAttachment: f(PROJECT_ATTACHMENT_UPLOADTHING_ROUTES)
    .input(
      z.object({
        // Cuid-ish ids used by Prisma @default(cuid()) — reject obvious junk early.
        taskId: z
          .string()
          .trim()
          .min(8)
          .max(64)
          .regex(/^[a-z][a-z0-9_-]*$/i, 'Invalid task id'),
      })
    )
    .middleware(async ({ input, files }) => {
      const { taskId } = input;

      const task = await prisma.projectTask.findFirst({
        where: { id: taskId },
        select: {
          id: true,
          eventId: true,
          projectId: true,
          title: true,
          event: { select: { id: true, slug: true } },
          project: { select: { id: true, eventId: true } },
          _count: { select: { attachments: true } },
        },
      });
      if (!task || !task.event || !task.project) {
        // Do not leak whether the id exists vs cross-event — same message.
        throw new UploadThingError('Task not found');
      }
      // Defense in depth: denormalized eventId must match the project's event.
      if (task.eventId !== task.project.eventId || task.eventId !== task.event.id) {
        throw new UploadThingError('Task not found');
      }

      // Event-scoped authorization (finding 3): uploads need tasks:manage on
      // THIS task's event (EventMember OWNER/ADMIN or global admin).
      const access = await requireEventMemberAction(task.eventId, 'tasks:manage');
      if (!access) {
        throw new UploadThingError('Unauthorized');
      }

      // Validate the client-declared files BEFORE presigning (finding 1):
      // MIME allowlist, per-file size, and per-task cap headroom.
      const candidates = validateUploadCandidateFiles(
        files.map((file) => ({ name: file.name, size: file.size, type: file.type })),
        task._count.attachments
      );
      if (!candidates.ok) {
        throw new UploadThingError(candidates.error);
      }

      return {
        userId: access.clerkUserId,
        taskId: task.id,
        eventId: task.eventId,
        projectId: task.projectId,
        taskTitle: task.title,
        eventSlug: task.event.slug,
      };
    })
    .onUploadComplete(async ({ metadata, file }) => {
      const contentType = file.type || 'application/octet-stream';
      if (!isAllowedAttachmentContentType(contentType)) {
        log.error('Rejected attachment content type after upload', contentType);
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'File type not allowed',
        });
      }
      if (file.size <= 0 || file.size > PROJECT_ATTACHMENT_MAX_BYTES) {
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'File too large',
        });
      }

      const url = file.ufsUrl || file.url;
      if (!url || !isAllowedUploadThingUrl(url)) {
        log.error('Rejected non-UploadThing attachment URL');
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'Invalid file URL',
        });
      }

      // Cap + task re-verification + insert are one SERIALIZABLE transaction
      // (finding 10): concurrent completion callbacks cannot all observe 19
      // rows and overshoot the per-task cap — conflicting writers retry and
      // then see the true count.
      let row: {
        id: string;
        filename: string;
        url: string;
        contentType: string;
        sizeBytes: number;
      } | null = null;
      let rejection: string | null = null;
      try {
        row = await withSerializableRetry(async (tx) => {
          // Idempotency (round 2 review, HIGH finding): a retried/replayed
          // callback for the SAME provider file must be a no-op — not a
          // duplicate row, and not a second attempt against the per-task
          // cap (which, on a replay after the cap had since filled, would
          // otherwise reject a file that was already accepted and go on to
          // delete the WRONG — original, still-referenced — provider
          // object via rejectUploadedFile). The `fileKey` unique index
          // makes this lookup exact.
          //
          // #972 round 5 review, HIGH — round 7's re-review explicitly
          // ruled this ACCEPTABLE TO DEFER (see PR #1026 review comments);
          // this lookup is ALSO the exact vulnerable point of a narrower,
          // separate race. It only recognizes a replay while the original
          // attachment row still exists. If a human deletes the attachment
          // (task-collab-actions.ts `deleteTaskAttachmentAction`, which
          // hard-deletes the row and its provider file) and UploadThing then
          // redelivers the ORIGINAL `onUploadComplete` callback for that same
          // `fileKey`, this lookup finds nothing, falls through to the
          // create branch below, and resurrects a row pointing at a
          // provider file that's already gone — a dangling download link,
          // not unauthorized access (the key can only be one this task's own
          // users uploaded). Closing this needs a durable deletion tombstone
          // (e.g. a `deletedFileKeys` table, or soft-delete via a
          // `deletedAt` column) so a replay for a deliberately-deleted key
          // is rejected instead of recreated. That's a schema change outside
          // this round's authorized surface and belongs in the normal
          // additive-schema-PR process.
          const existingByKey = await tx.projectTaskAttachment.findUnique({
            where: { fileKey: file.key },
            select: {
              id: true,
              taskId: true,
              filename: true,
              url: true,
              contentType: true,
              sizeBytes: true,
            },
          });
          if (existingByKey) {
            if (existingByKey.taskId !== metadata.taskId) {
              // Should never happen (a provider file key belongs to exactly
              // one upload session/task) — fail closed rather than silently
              // attribute someone else's row to this task.
              rejection = 'Attachment already recorded for a different task';
              return null;
            }
            const { taskId: _taskId, ...existingRow } = existingByKey;
            return existingRow;
          }

          const stillThere = await tx.projectTask.findFirst({
            where: {
              id: metadata.taskId,
              eventId: metadata.eventId,
              projectId: metadata.projectId,
            },
            select: { id: true },
          });
          if (!stillThere) {
            rejection = 'Task not found';
            return null;
          }
          const currentCount = await tx.projectTaskAttachment.count({
            where: { taskId: metadata.taskId },
          });
          if (currentCount >= PROJECT_ATTACHMENT_MAX_PER_TASK) {
            rejection = 'Attachment limit reached';
            return null;
          }
          return tx.projectTaskAttachment.create({
            data: {
              taskId: metadata.taskId,
              filename: (file.name || 'attachment').slice(0, 255),
              contentType,
              url,
              sizeBytes: file.size,
              uploadedByClerkId: metadata.userId,
              fileKey: file.key,
            },
            select: {
              id: true,
              filename: true,
              url: true,
              contentType: true,
              sizeBytes: true,
            },
          });
        });
      } catch (error) {
        // #972 round 3 review, BLOCKER: two simultaneous callbacks for the
        // SAME provider file can both pass the idempotency pre-check above
        // (neither sees the other's row yet) and both attempt the create.
        // Postgres unique-index enforcement for concurrent INSERTs against
        // the same key is NOT covered by SERIALIZABLE's predicate locking —
        // the loser gets a genuine unique-constraint violation (P2002), not
        // a retryable serialization failure (P2034), so
        // `withSerializableRetry` does not retry it. Treating that as "this
        // upload failed" would fall into the rejection path below and try
        // to delete the provider file the WINNING row now references. The
        // loser instead re-reads the row the winner committed and reports
        // success as a no-op — this callback did no real work, but the
        // attachment it was trying to create already exists.
        const isUniqueConflict =
          error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
        if (isUniqueConflict) {
          const winner = await prisma.projectTaskAttachment.findUnique({
            where: { fileKey: file.key },
            select: { id: true, filename: true, url: true, contentType: true, sizeBytes: true },
          });
          if (winner) {
            row = winner;
          } else {
            // Vanishingly unlikely: the winner's row was itself removed
            // between the conflict and this read. Fall through to the
            // ordinary failure path — `rejectUploadedFile` re-checks
            // existence immediately before any delete, so it still will not
            // remove a file some other row now owns.
            rejection = 'Failed to store attachment';
          }
        } else {
          log.error(
            'Attachment persistence failed',
            error instanceof Error ? error.message : 'unknown'
          );
          rejection = 'Failed to store attachment';
        }
      }
      if (!row) {
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: rejection ?? 'Failed to store attachment',
        });
      }

      // #972 round 3 review, MEDIUM finding: apply the same logged-not-
      // silently-discarded pattern already used for note activity (round 2)
      // and the attachment-removed path (round 3) — a lost activity record
      // here (the attachment row already committed, no retry queue exists)
      // must at least be diagnosable from logs instead of vanishing.
      await recordActivity({
        eventId: metadata.eventId,
        name: ACTIVITY_EVENT_NAMES.projectTaskAttachmentAdded,
        summary: `Attachment "${row.filename}" added to task "${metadata.taskTitle}"`,
        subject: { kind: 'project_task', id: metadata.taskId },
        fields: {
          projectId: metadata.projectId,
          taskId: metadata.taskId,
          attachmentId: row.id,
        },
        actorType: 'HUMAN',
        actorId: metadata.userId,
        idempotencyKey: `project-task-attachment-added-${row.id}`,
      }).catch((error) => {
        // eslint-disable-next-line no-console -- spy-tested (#1322)
        console.error(
          'Task attachment-added activity record lost (attachment already saved, no retry queue exists):',
          row.id,
          error instanceof Error ? error.message : 'unknown error'
        );
      });

      return {
        ok: true as const,
        attachmentId: row.id,
        url: row.url,
        filename: row.filename,
        contentType: row.contentType,
        sizeBytes: row.sizeBytes,
      };
    }),

  /**
   * Organizer event imagery (#1099): banner / logo / hero.
   *
   * Security boundary:
   * - Auth: event-scoped `event:manage` via EventMember (OWNER/ADMIN) or
   *   global admin — same organizer spine as event settings, not tasks:manage.
   * - Types: exact MIME routes only (png/jpeg/webp; no SVG XSS vector).
   * - Caps: 8MB banner/hero, 4MB logo (logo re-checked in middleware + complete).
   * - Persistence: onUploadComplete returns the hosted URL only; the client
   *   writes it into the existing controlled URL input and saves through the
   *   existing event-settings actions. Rejected uploads are cleaned up via
   *   rejectUploadedFile (never deletes a fileKey the DB owns).
   */
  eventImage: f(EVENT_IMAGE_UPLOADTHING_ROUTES)
    .input(
      z.object({
        eventId: z
          .string()
          .trim()
          .min(8)
          .max(64)
          .regex(/^[a-z][a-z0-9_-]*$/i, 'Invalid event id'),
        kind: z.enum(['banner', 'logo', 'hero']),
      })
    )
    .middleware(async ({ input, files }) => {
      const { eventId, kind } = input;

      const event = await prisma.event.findFirst({
        where: { id: eventId },
        select: { id: true, slug: true },
      });
      if (!event) {
        throw new UploadThingError('Event not found');
      }

      // Organizer-level authorization: EventMember OWNER/ADMIN or global admin.
      // #1222: a redeemed partner-onboarding session may upload a logo only.
      const access = await requireEventMemberAction(event.id, 'event:manage');
      const user = access ? null : await getCurrentUser();
      const partnerAccess =
        !access && kind === 'logo' && user
          ? await authorizePartnerLogoUpload(event.id, user.id)
          : null;
      if (!access && !partnerAccess) {
        throw new UploadThingError('Unauthorized');
      }

      // Validate the client-declared files BEFORE presigning: MIME allowlist
      // and per-kind size (logo 4MB / banner+hero 8MB).
      const candidates = validateEventImageUploadCandidate(
        files.map((file) => ({ name: file.name, size: file.size, type: file.type })),
        kind
      );
      if (!candidates.ok) {
        throw new UploadThingError(candidates.error);
      }

      return {
        userId: access?.clerkUserId ?? user?.id ?? 'partner',
        eventId: event.id,
        eventSlug: event.slug,
        kind: kind as EventImageKind,
      };
    })
    .onUploadComplete(async ({ metadata, file }) => {
      const kind = metadata.kind as EventImageKind;
      const contentType = file.type || 'application/octet-stream';
      if (!isAllowedEventImageContentType(contentType)) {
        log.error('Rejected event-image content type after upload', contentType);
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'File type not allowed',
        });
      }
      if (!isAllowedEventImageSize(kind, file.size)) {
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: `File must be between 1 byte and ${maxBytesForEventImageKind(kind)} bytes`,
        });
      }

      const url = file.ufsUrl || file.url;
      if (!url || !isAllowedUploadThingUrl(url)) {
        log.error('Rejected non-UploadThing event-image URL');
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'Invalid file URL',
        });
      }

      return {
        ok: true as const,
        url,
        kind,
        contentType,
        sizeBytes: file.size,
      };
    }),

  /**
   * Bug / feedback reporter screenshot (#1191).
   *
   * Security boundary:
   * - Auth: signed-in Clerk user OR active demo-session cookie. The public
   *   launcher is visible to signed-out visitors (#2341); this upload route
   *   stays closed to them. No event-scoped permission (a bug can be
   *   reported from any page). Same gate as submitBugReportAction.
   * - Types: exact MIME routes only (png/jpeg/gif/webp; no SVG XSS vector).
   * - Cap: 8MB, single file — consistent with other image routes.
   * - Persistence: onUploadComplete returns the hosted URL only; the client
   *   writes it into screenshotUrl state and submitBugReportAction stores
   *   the string. Rejected uploads are cleaned up via rejectUploadedFile.
   */
  bugReportScreenshot: f(BUG_REPORT_SCREENSHOT_UPLOADTHING_ROUTES)
    .middleware(async ({ files }) => {
      // Demo session OR signed-in user. Fail closed when neither is present.
      // Do not widen this to match the public launcher (#2341).
      // Demo session = cookie + Event.demoMode still on (#1210 / #387).
      let demoActive = false;
      try {
        const session = await readDemoSessionCookies();
        demoActive = session.active;
      } catch {
        demoActive = false;
      }

      let userId: string | null = null;
      if (demoActive) {
        const user = await getCurrentUser();
        userId = user?.id ?? null;
      } else {
        if (!isClerkConfigured) {
          throw new UploadThingError('Unauthorized');
        }
        const user = await getCurrentUser();
        if (!user) {
          throw new UploadThingError('Unauthorized');
        }
        userId = user.id;
      }

      // Validate client-declared files BEFORE presigning (finding 1 discipline).
      const candidates = validateBugReportScreenshotUploadCandidate(
        files.map((file) => ({
          name: file.name,
          size: file.size,
          type: file.type,
        }))
      );
      if (!candidates.ok) {
        throw new UploadThingError(candidates.error);
      }

      return {
        userId,
        demoSession: demoActive,
      };
    })
    .onUploadComplete(async ({ metadata, file }) => {
      const contentType = file.type || 'application/octet-stream';
      if (!isAllowedBugReportScreenshotContentType(contentType)) {
        log.error(
          'Rejected bug-report screenshot content type after upload',
          contentType
        );
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'File type not allowed',
        });
      }
      if (!isAllowedBugReportScreenshotSize(file.size)) {
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: `File must be between 1 byte and ${BUG_REPORT_SCREENSHOT_MAX_BYTES} bytes`,
        });
      }

      const url = file.ufsUrl || file.url;
      if (!url || !isAllowedUploadThingUrl(url)) {
        log.error('Rejected non-UploadThing bug-report screenshot URL');
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'Invalid file URL',
        });
      }

      return {
        ok: true as const,
        url,
        contentType,
        sizeBytes: file.size,
        userId: metadata.userId,
        demoSession: metadata.demoSession,
      };
    }),

  /**
   * Signed-in user profile avatar (#1192).
   *
   * Security boundary:
   * - Auth: any signed-in Clerk user (same gate as requireProfileUser on
   *   PUT /api/profile) — no event scoping; each user uploads their own photo.
   * - Types: exact MIME routes only (png/jpeg/webp; no SVG XSS vector).
   * - Cap: 4MB (avatar-sized; reuses the logo-sized event-image helpers).
   * - Persistence: onUploadComplete returns the hosted URL only; the client
   *   writes it into the existing profile form `avatarUrl` field and saves
   *   through PUT /api/profile. Rejected uploads are cleaned up via
   *   rejectUploadedFile (never deletes a fileKey the DB owns).
   */
  profileAvatar: f(PROFILE_AVATAR_UPLOADTHING_ROUTES)
    .middleware(async ({ files }) => {
      // Same fail-closed shape as requireProfileUser() in
      // src/app/api/profile/route.ts — unconfigured or unsigned-in → deny.
      if (!isClerkConfigured) {
        throw new UploadThingError('Unauthorized');
      }
      const user = await getCurrentUser();
      if (!user) {
        throw new UploadThingError('Unauthorized');
      }

      // Reuse the event-image logo candidate check: images only, 4MB max,
      // single file — same allowlist discipline as #1099 without inventing
      // a parallel validator.
      const candidates = validateEventImageUploadCandidate(
        files.map((file) => ({
          name: file.name,
          size: file.size,
          type: file.type,
        })),
        'logo'
      );
      if (!candidates.ok) {
        throw new UploadThingError(candidates.error);
      }

      return { userId: user.id };
    })
    .onUploadComplete(async ({ metadata, file }) => {
      const contentType = file.type || 'application/octet-stream';
      if (!isAllowedEventImageContentType(contentType)) {
        log.error('Rejected profile-avatar content type after upload', contentType);
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'File type not allowed',
        });
      }
      if (
        !Number.isFinite(file.size) ||
        file.size <= 0 ||
        file.size > EVENT_IMAGE_LOGO_MAX_BYTES
      ) {
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: `File must be between 1 byte and ${EVENT_IMAGE_LOGO_MAX_BYTES} bytes`,
        });
      }

      const url = file.ufsUrl || file.url;
      if (!url || !isAllowedUploadThingUrl(url)) {
        log.error('Rejected non-UploadThing profile-avatar URL');
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'Invalid file URL',
        });
      }

      return {
        ok: true as const,
        url,
        contentType,
        sizeBytes: file.size,
        userId: metadata.userId,
      };
    }),

  /**
   * Speaker headshot for the CFP form and Speaker Portal (#2308).
   *
   * Security boundary:
   * - Auth: the same resolver CFP submit uses (`getCurrentUserOrTestIdentity`),
   *   so a test-mode identity can upload exactly where it can submit.
   *   Unconfigured Clerk, no user, an empty user id, or a resolver failure
   *   denies. This route does not accept an anonymous upload.
   * - Types: exact MIME routes only (png/jpeg/webp; no SVG).
   * - Cap: 4MB, single file, via the logo-sized event-image candidate check.
   * - Persistence: returns the hosted URL only. The CFP form writes it into
   *   `photoUrl`; the Speaker Portal action stores it on the owned submission.
   *   Rejected uploads go through `rejectUploadedFile`, which skips provider
   *   delete when a `ProjectTaskAttachment` row already owns the key.
   */
  speakerHeadshot: f(PROFILE_AVATAR_UPLOADTHING_ROUTES)
    .middleware(async ({ files }) => {
      if (!isClerkConfigured) {
        throw new UploadThingError('Unauthorized');
      }
      let user: { id?: string | null } | null;
      try {
        user = await getCurrentUserOrTestIdentity();
      } catch {
        throw new UploadThingError('Unauthorized');
      }
      if (!user?.id) {
        throw new UploadThingError('Unauthorized');
      }

      const candidates = validateEventImageUploadCandidate(
        files.map((file) => ({
          name: file.name,
          size: file.size,
          type: file.type,
        })),
        'logo'
      );
      if (!candidates.ok) {
        throw new UploadThingError(candidates.error);
      }

      return { userId: user.id };
    })
    .onUploadComplete(async ({ metadata, file }) => {
      const contentType = file.type || 'application/octet-stream';
      if (!isAllowedEventImageContentType(contentType)) {
        log.error('Rejected speaker-headshot content type after upload', contentType);
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'File type not allowed',
        });
      }
      if (
        !Number.isFinite(file.size) ||
        file.size <= 0 ||
        file.size > EVENT_IMAGE_LOGO_MAX_BYTES
      ) {
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: `File must be between 1 byte and ${EVENT_IMAGE_LOGO_MAX_BYTES} bytes`,
        });
      }

      const url = file.ufsUrl || file.url;
      if (!url || !isAllowedUploadThingUrl(url)) {
        log.error('Rejected non-UploadThing speaker-headshot URL');
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'Invalid file URL',
        });
      }

      return {
        ok: true as const,
        url,
        contentType,
        sizeBytes: file.size,
        userId: metadata.userId,
      };
    }),

  /**
   * Event AI agent avatar (#1228).
   *
   * Security boundary:
   * - Auth: site admin only — matches updateAiAgent's requireAdmin() gate
   *   in settings/actions.ts exactly. Checked inline via getCurrentUser()
   *   rather than calling requireAdmin() directly: that helper calls
   *   Next's redirect() on failure, which is a page/action-context
   *   behavior that doesn't belong in UploadThing middleware — an
   *   UploadThingError is the correct failure signal here.
   * - Types: exact MIME routes only (png/jpeg/webp; no SVG XSS vector).
   * - Cap: 4MB (avatar-sized; reuses the logo-sized event-image helpers,
   *   same as profileAvatar above).
   * - Persistence: onUploadComplete returns the hosted URL only; the client
   *   writes it into the existing ai-agent form's agentAvatarUrl field and
   *   saves through the existing updateAiAgent action. Rejected uploads are
   *   cleaned up via rejectUploadedFile.
   */
  aiAgentAvatar: f(PROFILE_AVATAR_UPLOADTHING_ROUTES)
    .middleware(async ({ files }) => {
      if (!isClerkConfigured) {
        throw new UploadThingError('Unauthorized');
      }
      const user = await getCurrentUser();
      if (!user || user.role !== 'admin') {
        throw new UploadThingError('Unauthorized');
      }

      // Validate client-declared files BEFORE presigning (finding 1
      // discipline) — same logo-sized candidate check as profileAvatar.
      const candidates = validateEventImageUploadCandidate(
        files.map((file) => ({
          name: file.name,
          size: file.size,
          type: file.type,
        })),
        'logo'
      );
      if (!candidates.ok) {
        throw new UploadThingError(candidates.error);
      }

      return { userId: user.id };
    })
    .onUploadComplete(async ({ metadata, file }) => {
      const contentType = file.type || 'application/octet-stream';
      if (!isAllowedEventImageContentType(contentType)) {
        log.error('Rejected ai-agent-avatar content type after upload', contentType);
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'File type not allowed',
        });
      }
      if (
        !Number.isFinite(file.size) ||
        file.size <= 0 ||
        file.size > EVENT_IMAGE_LOGO_MAX_BYTES
      ) {
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: `File must be between 1 byte and ${EVENT_IMAGE_LOGO_MAX_BYTES} bytes`,
        });
      }

      const url = file.ufsUrl || file.url;
      if (!url || !isAllowedUploadThingUrl(url)) {
        log.error('Rejected non-UploadThing ai-agent-avatar URL');
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'Invalid file URL',
        });
      }

      return {
        ok: true as const,
        url,
        contentType,
        sizeBytes: file.size,
        userId: metadata.userId,
      };
    }),

  /**
   * Organization logo + square favicon (#1114 / #1115) and sizzle poster
   * (#1212). Poster is the same image allowlist and 4MB cap as logo — the
   * sizzle reel itself uses the sibling `organizationVideo` route.
   *
   * Security boundary:
   * - Auth: site admin only — matches saveOrganization's requireAdmin() gate
   *   in organizer/organization/actions.ts. Checked inline via getCurrentUser()
   *   rather than calling requireAdmin() (redirect is page/action-context;
   *   UploadThingError is the correct failure signal here). Same shape as
   *   aiAgentAvatar above.
   * - Types: exact MIME routes only (png/jpeg/webp; no SVG XSS vector).
   *   Manual URL/path entry still allows SVG at /brand/*.svg in public/.
   * - Cap: 4MB (logo-sized; reuses the event-image logo helpers).
   * - Persistence: onUploadComplete returns the hosted URL only; the client
   *   writes it into logoUrl / faviconUrl / sizzlePosterUrl controlled state
   *   and saves through the existing saveOrganization action. Favicon
   *   squareness is enforced client-side after the hosted URL is returned
   *   (Image natural dimensions). Never a data URI.
   */
  organizationImage: f(PROFILE_AVATAR_UPLOADTHING_ROUTES)
    .input(
      z.object({
        // #1182: 'hero' covers the homepage hero background image + video poster
        // (same image allowlist and logo-sized 4MB cap; larger assets can be
        // hosted elsewhere and pasted as a URL).
        kind: z.enum(['logo', 'favicon', 'poster', 'hero']),
      })
    )
    .middleware(async ({ input, files }) => {
      if (!isClerkConfigured) {
        throw new UploadThingError('Unauthorized');
      }
      const user = await getCurrentUser();
      if (!user || user.role !== 'admin') {
        throw new UploadThingError('Unauthorized');
      }

      // Validate client-declared files BEFORE presigning — same logo-sized
      // candidate check as profileAvatar / aiAgentAvatar (no new validators).
      const candidates = validateEventImageUploadCandidate(
        files.map((file) => ({
          name: file.name,
          size: file.size,
          type: file.type,
        })),
        'logo'
      );
      if (!candidates.ok) {
        throw new UploadThingError(candidates.error);
      }

      return {
        userId: user.id,
        kind: input.kind as 'logo' | 'favicon' | 'poster' | 'hero',
      };
    })
    .onUploadComplete(async ({ metadata, file }) => {
      const contentType = file.type || 'application/octet-stream';
      if (!isAllowedEventImageContentType(contentType)) {
        log.error(
          'Rejected organization-image content type after upload',
          contentType
        );
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'File type not allowed',
        });
      }
      if (
        !Number.isFinite(file.size) ||
        file.size <= 0 ||
        file.size > EVENT_IMAGE_LOGO_MAX_BYTES
      ) {
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: `File must be between 1 byte and ${EVENT_IMAGE_LOGO_MAX_BYTES} bytes`,
        });
      }

      const url = file.ufsUrl || file.url;
      if (!url || !isAllowedUploadThingUrl(url)) {
        log.error('Rejected non-UploadThing organization-image URL');
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'Invalid file URL',
        });
      }

      return {
        ok: true as const,
        url,
        kind: metadata.kind,
        contentType,
        sizeBytes: file.size,
        userId: metadata.userId,
      };
    }),

  /**
   * Organization sizzle reel (#1212).
   *
   * Same auth and "return a hosted URL, never persist a blob" shape as
   * `organizationImage`. Video MIME types cannot share that route (logo
   * and favicon must stay image-only), so this is a sibling — not a second
   * hosting mechanism.
   *
   * Security boundary:
   * - Auth: site admin only — same gate as saveOrganization / organizationImage.
   * - Types: exact MIME routes only (mp4 / webm / quicktime).
   * - Cap: 32MB (seeded reel is ~12MB; re-checked in middleware + complete).
   * - Persistence: onUploadComplete returns the hosted URL only; the client
   *   writes it into sizzleVideoUrl and saves through saveOrganization.
   *   isAllowedUploadThingUrl rejects data: / non-https / non-UT hosts.
   */
  organizationVideo: f(ORGANIZATION_SIZZLE_VIDEO_UPLOADTHING_ROUTES)
    .middleware(async ({ files }) => {
      if (!isClerkConfigured) {
        throw new UploadThingError('Unauthorized');
      }
      const user = await getCurrentUser();
      if (!user || user.role !== 'admin') {
        throw new UploadThingError('Unauthorized');
      }

      const candidates = validateOrganizationMediaUploadCandidate(
        files.map((file) => ({
          name: file.name,
          size: file.size,
          type: file.type,
        })),
        'video'
      );
      if (!candidates.ok) {
        throw new UploadThingError(candidates.error);
      }

      return { userId: user.id };
    })
    .onUploadComplete(async ({ metadata, file }) => {
      const contentType = file.type || 'application/octet-stream';
      if (!isAllowedSizzleVideoContentType(contentType)) {
        log.error(
          'Rejected organization-video content type after upload',
          contentType
        );
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'File type not allowed. Upload an MP4, WebM, or MOV.',
        });
      }
      if (!isAllowedSizzleVideoSize(file.size)) {
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: `File must be between 1 byte and ${ORGANIZATION_SIZZLE_VIDEO_MAX_BYTES} bytes`,
        });
      }

      const url = file.ufsUrl || file.url;
      if (!url || !isAllowedUploadThingUrl(url)) {
        log.error('Rejected non-UploadThing organization-video URL');
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'Invalid file URL',
        });
      }

      return {
        ok: true as const,
        url,
        kind: 'video' as const,
        contentType,
        sizeBytes: file.size,
        userId: metadata.userId,
      };
    }),

  /**
   * Testimonial clips and WebVTT captions (#1854 Packet A).
   *
   * This route deliberately does not write EventTestimonial or any other row.
   * It returns only the validated hosted URL; selecting a real clip, recording
   * consent, and attaching that URL to a testimonial remain separate actions.
   */
  testimonialVideo: f(TESTIMONIAL_MEDIA_UPLOADTHING_ROUTES)
    .middleware(async ({ files }) => {
      if (!isClerkConfigured) {
        throw new UploadThingError('Unauthorized');
      }
      const user = await getCurrentUser();
      if (!user || user.role !== 'admin') {
        throw new UploadThingError('Unauthorized');
      }

      const candidates = validateTestimonialMediaUploadCandidate(
        files.map((file) => ({
          name: file.name,
          size: file.size,
          type: file.type,
        })),
      );
      if (!candidates.ok) {
        throw new UploadThingError(candidates.error);
      }

      return { userId: user.id };
    })
    .onUploadComplete(async ({ file }) => {
      const contentType = file.type || 'application/octet-stream';
      if (!isAllowedTestimonialMediaContentType(contentType)) {
        log.error('Rejected testimonial-media content type after upload');
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'File type not allowed. Upload an MP4, WebM, MOV, or WebVTT file.',
        });
      }
      if (!isAllowedTestimonialMediaSize(file.size)) {
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: `File must be between 1 byte and ${TESTIMONIAL_MEDIA_MAX_BYTES} bytes`,
        });
      }

      const url = file.ufsUrl || file.url;
      if (!url || !isAllowedTestimonialMediaUrl(url)) {
        log.error('Rejected non-UploadThing testimonial-media URL');
        return rejectUploadedFile(file.key, {
          ok: false as const,
          error: 'Invalid file URL',
        });
      }

      return { url };
    }),
} satisfies FileRouter;

export type OurFileRouter = typeof ourFileRouter;
