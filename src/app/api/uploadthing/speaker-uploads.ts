/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createUploadthing } from 'uploadthing/next';
import { UploadThingError, UTFiles } from 'uploadthing/server';
import { z } from 'zod';
import { isClerkConfigured } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  EVENT_IMAGE_LOGO_MAX_BYTES,
  isAllowedEventImageContentType,
  validateEventImageUploadCandidate,
} from '@/lib/event-image-upload';
import { isAllowedUploadThingUrl } from '@/lib/project-collab-core';
import {
  authorizeSpeakerSlidesUpload,
  persistSpeakerSlidesUpload,
} from '@/lib/speaker-slides-access';
import {
  isAllowedSpeakerSlidesSize,
  readSpeakerSlidesBytes,
  sniffSpeakerSlides,
  SPEAKER_SLIDES_UPLOADTHING_ROUTES,
  speakerSlidesStorageKey,
  validateSpeakerSlidesCandidate,
} from '@/lib/speaker-slides-upload';
import { getCurrentUserOrTestIdentity } from '@/lib/test-mode-server';
import { deleteUploadThingFiles } from '@/lib/uploadthing-cleanup';

const f = createUploadthing();

const PROFILE_AVATAR_UPLOADTHING_ROUTES = {
  'image/png': { maxFileSize: '4MB' as const, maxFileCount: 1 },
  'image/jpeg': { maxFileSize: '4MB' as const, maxFileCount: 1 },
  'image/webp': { maxFileSize: '4MB' as const, maxFileCount: 1 },
} as const;

async function rejectUploadedFile<T extends { ok: false; error: string }>(
  fileKey: string | null | undefined,
  result: T,
): Promise<T> {
  if (fileKey) {
    const owner = await prisma.projectTaskAttachment.findUnique({
      where: { fileKey },
      select: { id: true },
    });
    if (owner) return result;
  }
  await deleteUploadThingFiles([fileKey]).catch(() => undefined);
  return result;
}

async function requireSpeakerUploader() {
  if (!isClerkConfigured) throw new UploadThingError('Unauthorized');
  let user: Awaited<ReturnType<typeof getCurrentUserOrTestIdentity>>;
  try {
    user = await getCurrentUserOrTestIdentity();
  } catch {
    throw new UploadThingError('Unauthorized');
  }
  if (!user?.id) throw new UploadThingError('Unauthorized');
  return user;
}

export const speakerHeadshot = f(PROFILE_AVATAR_UPLOADTHING_ROUTES)
  .middleware(async ({ files }) => {
    const user = await requireSpeakerUploader();
    const candidates = validateEventImageUploadCandidate(
      files.map((file) => ({ name: file.name, size: file.size, type: file.type })),
      'logo',
    );
    if (!candidates.ok) throw new UploadThingError(candidates.error);
    return { userId: user.id };
  })
  .onUploadComplete(async ({ metadata, file }) => {
    const contentType = file.type || 'application/octet-stream';
    if (!isAllowedEventImageContentType(contentType)) {
      return rejectUploadedFile(file.key, { ok: false as const, error: 'File type not allowed' });
    }
    if (!Number.isFinite(file.size) || file.size <= 0 || file.size > EVENT_IMAGE_LOGO_MAX_BYTES) {
      return rejectUploadedFile(file.key, {
        ok: false as const,
        error: `File must be between 1 byte and ${EVENT_IMAGE_LOGO_MAX_BYTES} bytes`,
      });
    }
    const url = file.ufsUrl || file.url;
    if (!url || !isAllowedUploadThingUrl(url)) {
      return rejectUploadedFile(file.key, { ok: false as const, error: 'Invalid file URL' });
    }
    return {
      ok: true as const,
      url,
      contentType,
      sizeBytes: file.size,
      userId: metadata.userId,
    };
  });

export const speakerSlides = f(SPEAKER_SLIDES_UPLOADTHING_ROUTES)
  .input(z.object({
    submissionId: z.string().trim().min(1).max(200),
    expectedUpdatedAt: z.iso.datetime({ precision: 3 }),
    expectedSessionSlidesUrl: z.string().max(2_048).nullable(),
  }).strict())
  .middleware(async ({ input, files }) => {
    const user = await requireSpeakerUploader();
    const candidates = validateSpeakerSlidesCandidate(
      files.map((file) => ({ name: file.name, size: file.size, type: file.type })),
    );
    if (!candidates.ok) throw new UploadThingError(candidates.error);
    const target = await authorizeSpeakerSlidesUpload(user, input.submissionId);
    if (!target || target.updatedAt !== input.expectedUpdatedAt) {
      throw new UploadThingError('Unauthorized');
    }
    return {
      userId: user.id,
      email: user.email,
      verifiedEmails: user.verifiedEmails ?? [],
      submissionId: target.submissionId,
      sessionId: target.sessionId,
      eventId: target.eventId,
      expectedUpdatedAt: target.updatedAt,
      expectedSessionSlidesUrl: input.expectedSessionSlidesUrl,
      [UTFiles]: files.map((file) => ({
        ...file,
        customId: speakerSlidesStorageKey(target.sessionId, user.id),
      })),
    };
  })
  .onUploadComplete(async ({ metadata, file }) => {
    const actor = {
      id: metadata.userId,
      email: metadata.email,
      verifiedEmails: metadata.verifiedEmails ?? [],
    };
    const target = actor.id
      ? await authorizeSpeakerSlidesUpload(actor, metadata.submissionId)
      : null;
    if (!target || target.sessionId !== metadata.sessionId) {
      return rejectUploadedFile(file.key, { ok: false as const, error: 'Unauthorized' });
    }
    if (!isAllowedSpeakerSlidesSize(file.size)) {
      return rejectUploadedFile(file.key, {
        ok: false as const,
        error: 'File must be between 1 byte and 52428800 bytes',
      });
    }
    const url = file.ufsUrl || file.url;
    if (!url || !isAllowedUploadThingUrl(url)) {
      return rejectUploadedFile(file.key, { ok: false as const, error: 'Invalid file URL' });
    }
    let bytes: Uint8Array;
    try {
      const response = await fetch(url);
      if (!response.ok) {
        return rejectUploadedFile(file.key, { ok: false as const, error: 'Could not read the uploaded file' });
      }
      const read = await readSpeakerSlidesBytes(response);
      if (!read) {
        return rejectUploadedFile(file.key, { ok: false as const, error: 'Could not read the uploaded file' });
      }
      bytes = read;
    } catch {
      return rejectUploadedFile(file.key, { ok: false as const, error: 'Could not read the uploaded file' });
    }
    const sniffed = sniffSpeakerSlides(bytes);
    if (!sniffed.ok) {
      return rejectUploadedFile(file.key, { ok: false as const, error: sniffed.error });
    }
    const saved = await persistSpeakerSlidesUpload({
      actor,
      submissionId: metadata.submissionId,
      sessionId: metadata.sessionId,
      providerUrl: url,
      expectedUpdatedAt: metadata.expectedUpdatedAt,
      expectedSessionSlidesUrl: metadata.expectedSessionSlidesUrl,
    });
    if (!saved) {
      return rejectUploadedFile(file.key, { ok: false as const, error: 'This talk changed. Reload and try again.' });
    }
    return {
      ok: true as const,
      url: saved.serveUrl,
      updatedAt: saved.updatedAt,
      contentType: sniffed.contentType,
      sizeBytes: file.size,
      userId: metadata.userId,
    };
  });
