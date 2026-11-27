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

/**
 * Initial-page size for task notes:
 * matches the system-activity page size already used a few lines below in
 * {@link listTaskCollabAction}.
 */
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

    // The note is persisted — from here on the action MUST report success
    //  a retry after a bookkeeping hiccup would create a
    // duplicate note and re-send mentions. Activity is retry-safe via the
    // note-id idempotency key, mention fan-out is best-effort with per-note
    // idempotent send keys, and  every
    // post-persistence step — including `revalidatePath` below — is now
    // caught and LOGGED rather than silently discarded, so a lost activity
    // record is at least diagnosable from logs even though there is no
    // durable retry queue in this codebase to re-drive it automatically.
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
      // eslint-disable-next-line no-console -- spy-tested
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
      // revalidatePath must never turn an already-persisted note into a
      // reported action failure.
      refreshBoard(slug, task.projectId);
    } catch (error) {
      // eslint-disable-next-line no-console -- spy-tested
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

    // This hard-delete removes the only record
    // (`fileKey`, unique-indexed) the upload callback's idempotency check
    // (src/app/api/uploadthing/core.ts, `existingByKey` lookup) uses to
    // detect a replayed/retried `onUploadComplete` webhook. If UploadThing
    // redelivers the original callback for THIS EXACT `fileKey` after a
    // human deletes it here (and its provider file, just below), the
    // callback's idempotency lookup finds no row, treats the replay as a
    // brand-new upload, and recreates a `ProjectTaskAttachment` row pointing
    // at a provider file that no longer exists — a broken/dangling download
    // link, not a security hole (the key can only ever be one this task's
    // own users uploaded). A durable fix needs a deletion tombstone (e.g. a
    // `deletedFileKeys` table, or soft-delete via a `deletedAt` column) so a
    // replayed callback for a deliberately-deleted key is recognized and
    // rejected instead of recreated — that's a schema change and is
    // outside this endpoint's scope and belongs in a separate additive schema
    // change.
    await prisma.projectTaskAttachment.delete({ where: { id: attachment.id } });

    // Delete the provider copy too  — best-effort with a
    // logged failure; the DB row is already gone either way.
    await deleteUploadThingFiles([attachment.fileKey]).catch(() => undefined);

    //  apply the same logged-not-
    // silently-discarded pattern  already applied to note activity
    // above — a lost activity record here (attachment already deleted, no
    // retry queue exists) must at least be diagnosable from logs.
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
      // eslint-disable-next-line no-console -- spy-tested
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
        // Cap the initial page instead of returning every note unbounded
        //  — 40 matches this same
        // function's system-activity page size just below.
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
      // Filter by THIS task in the database: the previous
      // shape took the event's newest 40 rows and filtered afterwards, so a
      // busy event's unrelated activity silently displaced this task's trail.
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
