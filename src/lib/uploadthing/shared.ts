/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createLogger } from '@/lib/logger';
import { createUploadthing } from 'uploadthing/next';
import { prisma } from '@/lib/db';
import { deleteUploadThingFiles } from '@/lib/uploadthing-cleanup';
export const f = createUploadthing();
export const log = createLogger('api-uploadthing-core');
/**
 * Skip keys already owned by ProjectTaskAttachment. Other tables' references and writes after
 * this query are not protected; rejected replays can delete those routes' files. Cleanup failures
 * must not mask rejection. Missing keys retain the cleanup helper's existing behavior.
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
    if (owner) return result;
  }
  await deleteUploadThingFiles([fileKey]).catch(() => undefined);
  return result;
}
