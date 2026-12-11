/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { z } from 'zod';
import { type FileRouter } from 'uploadthing/next';
import { UploadThingError } from 'uploadthing/server';
import { prisma } from '@/lib/db';
import { readDemoSessionCookies } from '@/lib/demo-mode-session-server';
import { requireEventMemberAction } from '@/lib/event-member';
import { PROJECT_ATTACHMENT_UPLOADTHING_ROUTES, validateUploadCandidateFiles, isAllowedUploadThingUrl } from '@/lib/project-collab-core';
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
import { getCurrentUser, isClerkConfigured } from '@/lib/auth';
import { getCurrentUserOrTestIdentity } from '@/lib/test-mode-server';
import { authorizePartnerLogoUpload } from '@/lib/partner-onboarding-server';

import { completeTaskAttachment } from './task-attachment';
import { f, log, rejectUploadedFile } from './shared';


/**
 * Restrict avatar uploads to one raster image with the logo-sized 4MB cap. Exact PNG, JPEG, and
 * WebP MIME routes exclude SVG and broad image wildcards.
 */
const PROFILE_AVATAR_UPLOADTHING_ROUTES = {
  'image/png': { maxFileSize: '4MB' as const, maxFileCount: 1 },
  'image/jpeg': { maxFileSize: '4MB' as const, maxFileCount: 1 },
  'image/webp': { maxFileSize: '4MB' as const, maxFileCount: 1 },
} as const;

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
    }).onUploadComplete(completeTaskAttachment),

  /**
   * Require event:manage for organizer imagery and accept only PNG, JPEG, or WebP, with an 8MB
   * banner/hero cap and a 4MB logo cap checked before and after upload. Return the hosted URL for the
   * settings action to persist; cleanup skips keys found in ProjectTaskAttachment only.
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

      // Require an event OWNER/ADMIN or global admin; a redeemed partner-onboarding session may upload
      // only a logo.
      const access = await requireEventMemberAction(event.id, 'event:manage');
      const user = access ? null : await getCurrentUser();
      const partnerAccess =
        !access && kind === 'logo' && user
          ? await authorizePartnerLogoUpload(event.id, user.id, user.email, user.role)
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
   * Allow one PNG, JPEG, GIF, or WebP screenshot up to 8MB only for a signed-in user or active demo
   * session, even though the public reporter is visible anonymously. Return the hosted URL for
   * submitBugReportAction to persist and clean up rejected uploads.
   */
  bugReportScreenshot: f(BUG_REPORT_SCREENSHOT_UPLOADTHING_ROUTES)
    .middleware(async ({ files }) => {
      // Fail closed unless a signed-in user or verified demo session exists. Demo access requires both
      // its cookie and Event.demoMode, so the anonymous launcher's visibility must not widen upload
      // access.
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
   * Require a signed-in user and one PNG, JPEG, or WebP avatar up to 4MB. Return the hosted URL for
   * PUT /api/profile to persist; rejection cleanup skips keys found in ProjectTaskAttachment only.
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

      // Reuse the event-logo validator to enforce one raster image up to 4MB without duplicating the MIME
      // allowlist.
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
   * Use the CFP identity resolver for speaker headshots so test identities can upload wherever they
   * can submit, and deny missing Clerk configuration, resolver failures, or empty user IDs. Accept
   * one PNG, JPEG, or WebP up to 4MB and return its URL for the owned submission; rejection cleanup
   * skips fileKeys found in ProjectTaskAttachment only, not CFP or speaker references.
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
   * Require the site-admin role used by updateAiAgent and signal failure with UploadThingError
   * because requireAdmin redirects in a page/action context. Accept one PNG, JPEG, or WebP up to 4MB,
   * returning its hosted URL for the settings action and cleaning up rejected uploads.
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
   * Require site-admin access and exact PNG, JPEG, or WebP uploads up to 4MB for organization images,
   * returning hosted URLs for saveOrganization rather than blobs. The client checks favicon
   * squareness; manual /brand/*.svg paths remain supported separately, and sizzle videos use
   * organizationVideo.
   */
  organizationImage: f(PROFILE_AVATAR_UPLOADTHING_ROUTES)
    .input(
      z.object({
        // Use hero for homepage backgrounds and video posters with the same 4MB image limit. Larger assets
        // may be hosted elsewhere and entered as URLs.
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
   * Keep sizzle uploads separate so organization logos and favicons remain image-only. Require a site
   * admin, accept only MP4, WebM, or QuickTime up to 32MB at both validation stages, and return an
   * allowed HTTPS UploadThing URL for saveOrganization to persist.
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
   * Return only the validated hosted clip or WebVTT URL without writing testimonial rows. Clip
   * selection, consent recording, and attaching media to a testimonial remain separate actions.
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
