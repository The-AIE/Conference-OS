/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createLogger } from '@/lib/logger';
import { createUploadthing } from 'uploadthing/next';
import { prisma } from '@/lib/db';
import { deleteUploadThingFiles } from '@/lib/uploadthing-cleanup';
export const f = createUploadthing();
export const log = createLogger('uploadthing');

/**
 * Check ProjectTaskAttachment ownership before deleting a rejected provider file, because another
 * callback may have committed an attachment for the same fileKey. Skip keys found in that table;
 * references from other tables and writes after this check are not protected. A replay rejected after
 * another route saves its URL can therefore delete that route's referenced provider file. Keep cleanup
 * failures from masking the rejection result. A follow-up expands ownership checks to every upload
 * route and avoids provider deletion when the key is missing.
 */
export async function rejectUploadedFile<T extends { ok: false; error: string }>(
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
