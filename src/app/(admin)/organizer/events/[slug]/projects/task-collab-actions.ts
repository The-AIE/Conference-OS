'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import {
  hasDemoPreviewViewAccess,
  listEventMembers,
  requireEventMemberAction,
} from '@/lib/event-member';
import { recordActivity } from '@/lib/activity-write-server';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import {
  parseNoteBody,
  resolveMentionedClerkIds,
} from '@/lib/project-collab-core';
import { notifyTaskMentions } from '@/lib/project-task-notifications';
import { deleteUploadThingFiles } from '@/lib/uploadthing-cleanup';

const log = createLogger("slug-projects-task-collab-actions");

interface ActionResult<T = undefined> {
  success: boolean;
  error?: string;
  data?: T;
}

async function resolveEventBySlug(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
}

function refreshBoard(slug: string, projectId: string) {
  revalidatePath(`/organizer/events/${slug}/projects/${projectId}`);
}

/** Bound the initial notes page to match listTaskCollabAction's system-activity page size. */
const TASK_COLLAB_NOTES_PAGE_SIZE = 40;

export async function addTaskNoteAction(
  slug: string,
  eventId: string,
  taskId: string,
  bodyMarkdown: string
): Promise<ActionResult<{ id: string }>> {
  try {
    // Notes need tasks:manage on THIS event. The check uses the supplied
    // event id so it is the first await; the slug lookup only confirms it.
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    const actorId = access.clerkUserId;

    const parsed = parseNoteBody(bodyMarkdown);
    if (!parsed.ok) return { success: false, error: parsed.error };

    const task = await prisma.projectTask.findFirst({
      where: { id: taskId, eventId: event.id },
      select: {
        id: true,
        title: true,
        projectId: true,
        project: { select: { name: true } },
      },
    });
    if (!task) return { success: false, error: 'Task not found for this event' };

    const members = await listEventMembers(event.id);
    const mentionedClerkIds = resolveMentionedClerkIds(
      parsed.value,
      members.map((m) => ({ userId: m.userId, email: m.email }))
    );

    const note = await prisma.projectTaskNote.create({
      data: {
        taskId: task.id,
        bodyMarkdown: parsed.value,
        authorClerkId: actorId,
        mentionedClerkIds,
      },
      select: { id: true },
    });

    // Once the note is saved, report success even when activity, mention delivery, or revalidation
    // fails, avoiding duplicate notes on retries. Use note-based idempotency for bookkeeping and log
    // every post-persistence failure because no durable queue retries it automatically.
    await recordActivity({
      eventId: event.id,
      name: ACTIVITY_EVENT_NAMES.projectTaskNoteAdded,
      summary: `Note added on task "${task.title}"`,
      subject: { kind: 'project_task', id: task.id },
      fields: { projectId: task.projectId, taskId: task.id, noteId: note.id },
      actorType: 'HUMAN',
      actorId,
      idempotencyKey: `project-task-note-added-${note.id}`,
    }).catch((error) => {
      // eslint-disable-next-line no-console -- the failure log is asserted by tests.
      console.error(
        'Task note activity record lost (note already saved, no retry queue exists):',
        note.id,
        error instanceof Error ? error.message : 'unknown error'
      );
    });

    if (mentionedClerkIds.length > 0) {
      await notifyTaskMentions({
        eventId: event.id,
        eventSlug: event.slug,
        eventName: event.name,
        projectId: task.projectId,
        projectName: task.project.name,
        taskId: task.id,
        taskTitle: task.title,
        actorClerkId: actorId,
        mentionedClerkIds,
        excerpt: parsed.value,
        noteId: note.id,
      }).catch((error) => {
        log.error(
          'Task note mention fan-out failed (note already saved):',
          note.id,
          { arg0: error instanceof Error ? error.message : 'unknown error' }
        );
      });
    }

    try {
      // Do not report an already-persisted note as failed merely because path revalidation throws.
      refreshBoard(slug, task.projectId);
    } catch (error) {
      // eslint-disable-next-line no-console -- the failure log is asserted by tests.
      console.error(
        'refreshBoard (revalidatePath) failed after note persisted:',
        note.id,
        error instanceof Error ? error.message : 'unknown error'
      );
    }
    return { success: true, data: { id: note.id } };
  } catch (error) {
    log.error('addTaskNoteAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to add note',
    };
  }
}

export async function deleteTaskAttachmentAction(
  slug: string,
  eventId: string,
  attachmentId: string
): Promise<ActionResult> {
  try {
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    const actorId = access.clerkUserId;

    const attachment = await prisma.projectTaskAttachment.findFirst({
      where: { id: attachmentId, task: { eventId: event.id } },
      select: {
        id: true,
        filename: true,
        fileKey: true,
        taskId: true,
        task: { select: { projectId: true, title: true } },
      },
    });
    if (!attachment) {
      return { success: false, error: 'Attachment not found for this event' };
    }

    // Hard deletion removes the fileKey row used to recognize upload-callback replays, so redelivery
    // can recreate a dangling link after its provider object is gone. Preventing resurrection requires
    // a durable deletion tombstone or soft-delete field through the additive schema process.
    await prisma.projectTaskAttachment.delete({ where: { id: attachment.id } });

    // Delete the provider copy best-effort after removing the database row, with failures logged by the
    // shared helper.
    await deleteUploadThingFiles([attachment.fileKey]).catch(() => undefined);

    // Log a failed removal-activity write because the attachment is already deleted and no retry queue
    // can recover the missing record.
    await recordActivity({
      eventId: event.id,
      name: ACTIVITY_EVENT_NAMES.projectTaskAttachmentRemoved,
      summary: `Attachment "${attachment.filename}" removed from task "${attachment.task.title}"`,
      subject: { kind: 'project_task', id: attachment.taskId },
      fields: {
        projectId: attachment.task.projectId,
        taskId: attachment.taskId,
        attachmentId: attachment.id,
      },
      actorType: 'HUMAN',
      actorId,
      idempotencyKey: `project-task-attachment-removed-${attachment.id}`,
    }).catch((error) => {
      // eslint-disable-next-line no-console -- the failure log is asserted by tests.
      console.error(
        'Task attachment-removed activity record lost (attachment already deleted, no retry queue exists):',
        attachment.id,
        error instanceof Error ? error.message : 'unknown error'
      );
    });

    refreshBoard(slug, attachment.task.projectId);
    return { success: true };
  } catch (error) {
    log.error('deleteTaskAttachmentAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to remove attachment',
    };
  }
}

export async function listTaskCollabAction(
  slug: string,
  eventId: string,
  taskId: string
): Promise<
  ActionResult<{
    notes: Array<{
      id: string;
      bodyMarkdown: string;
      authorClerkId: string;
      mentionedClerkIds: string[];
      createdAt: string;
    }>;
    attachments: Array<{
      id: string;
      filename: string;
      contentType: string;
      url: string;
      sizeBytes: number;
      uploadedByClerkId: string | null;
      createdAt: string;
    }>;
    systemEvents: Array<{ id: string; name: string; summary: string; createdAt: string }>;
  }>
> {
  try {
    // Listing needs tasks:view. A demo-preview visitor whose page already
    // rendered read-only may load the panel. Both checks use the supplied
    // event id before the slug lookup. hasDemoPreviewViewAccess re-checks
    // DB demoMode plus the demo-preview cookie and grants no mutation.
    const access = await requireEventMemberAction(eventId, 'tasks:view');
    if (!access) {
      const demoAccess = await hasDemoPreviewViewAccess(eventId);
      if (!demoAccess) {
        return { success: false, error: 'Not authorized for this event' };
      }
    }
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    const task = await prisma.projectTask.findFirst({
      where: { id: taskId, eventId: event.id },
      select: { id: true },
    });
    if (!task) return { success: false, error: 'Task not found for this event' };

    const [notes, attachments, domainEvents] = await Promise.all([
      prisma.projectTaskNote.findMany({
        where: { taskId },
        orderBy: { createdAt: 'desc' },
        // Bound the initial notes page to the same size as system activity instead of loading every note.
        take: TASK_COLLAB_NOTES_PAGE_SIZE,
        select: {
          id: true,
          bodyMarkdown: true,
          authorClerkId: true,
          mentionedClerkIds: true,
          createdAt: true,
        },
      }),
      prisma.projectTaskAttachment.findMany({
        where: { taskId },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          filename: true,
          contentType: true,
          url: true,
          sizeBytes: true,
          uploadedByClerkId: true,
          createdAt: true,
        },
      }),
      // Filter activity by this task before limiting the query so unrelated event activity cannot
      // displace its history.
      prisma.domainEvent.findMany({
        where: {
          eventId: event.id,
          name: {
            in: [
              ACTIVITY_EVENT_NAMES.projectTaskCreated,
              ACTIVITY_EVENT_NAMES.projectTaskStatusChanged,
              ACTIVITY_EVENT_NAMES.projectTaskAssigned,
              ACTIVITY_EVENT_NAMES.projectTaskNoteAdded,
              ACTIVITY_EVENT_NAMES.projectTaskAttachmentAdded,
              ACTIVITY_EVENT_NAMES.projectTaskAttachmentRemoved,
            ],
          },
          OR: [
            { payload: { path: ['subjectId'], equals: taskId } },
            { payload: { path: ['taskId'], equals: taskId } },
          ],
        },
        orderBy: { createdAt: 'desc' },
        take: 40,
        select: { id: true, name: true, payload: true, createdAt: true },
      }),
    ]);

    const systemEvents = domainEvents.map((e) => {
      const p = e.payload as { summary?: string } | null;
      return {
        id: e.id,
        name: e.name,
        summary: p?.summary ?? e.name,
        createdAt: e.createdAt.toISOString(),
      };
    });

    return {
      success: true,
      data: {
        notes: notes.map((n) => ({
          ...n,
          createdAt: n.createdAt.toISOString(),
        })),
        attachments: attachments.map((a) => ({
          ...a,
          createdAt: a.createdAt.toISOString(),
        })),
        systemEvents,
      },
    };
  } catch (error) {
    log.error('listTaskCollabAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to load task activity',
    };
  }
}
