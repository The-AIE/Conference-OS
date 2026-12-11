/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { UploadedFileData } from 'uploadthing/types';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withSerializableRetry } from '@/lib/prisma-retry';
import { PROJECT_ATTACHMENT_MAX_BYTES, PROJECT_ATTACHMENT_MAX_PER_TASK,
  isAllowedAttachmentContentType, isAllowedUploadThingUrl } from '@/lib/project-collab-core';
import { recordActivity } from '@/lib/activity-write-server';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import { log, rejectUploadedFile } from './shared';

export async function completeTaskAttachment({ metadata, file }: {
  metadata: Record<'userId' | 'taskId' | 'eventId' | 'projectId' | 'taskTitle' | 'eventSlug', string>; file: UploadedFileData;
}) {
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
          // Treat an existing fileKey as a no-op replay so a repeated callback cannot consume capacity or
          // delete an accepted file. Hard-deleting an attachment removes this replay protection: a later
          // callback can recreate a dangling link. Prevention is deferred to an additive schema change
          // that introduces a durable deletion tombstone or soft-delete field.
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
        // Concurrent inserts for one fileKey can raise P2002 even inside SERIALIZABLE transactions, and the
        // serialization retry helper only retries P2034. Re-read the winning row and return it as success
        // so the losing callback does not delete the provider object it references.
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
            // ordinary failure path — rejectUploadedFile checks for a
            // ProjectTaskAttachment row before deletion. That lookup does
            // not protect references in other tables or subsequent writes.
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

      // Log a failed attachment activity write because the attachment has already committed and there is
      // no retry queue to recover the missing record.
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
        // eslint-disable-next-line no-console -- the failure log is asserted by tests.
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
    }
