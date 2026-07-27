'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { revalidatePath } from 'next/cache';
import type { CrmSubjectKind } from '@prisma/client';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  isValidCrmNoteBody,
  isValidCrmTagName,
  isValidCrmTaskTitle,
  isCrmPipelineStage,
  isCrmSubjectKind,
  normalizeCrmNoteBody,
  normalizeCrmTagName,
  normalizeCrmTaskTitle,
  pipelineStageWriteSideEffects,
} from '@/lib/crm/local-core';
import { recordCrmActivity, resolveCrmSubject } from '@/lib/crm/local';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import { recordActivity } from '@/lib/activity-write-server';

interface ActionResult {
  success: boolean;
  error?: string;
  id?: string;
}

async function resolveEventBySlug(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
}

function refreshCrm(slug: string, kind?: string, id?: string) {
  revalidatePath(`/organizer/events/${slug}/crm`);
  revalidatePath(`/organizer/events/${slug}/crm/orgs`);
  revalidatePath(`/organizer/events/${slug}/crm/pipeline`);
  if (kind && id) {
    revalidatePath(`/organizer/events/${slug}/crm/people/${kind}/${id}`);
  }
}

async function assertSubject(
  eventId: string,
  kind: string,
  subjectId: string,
): Promise<{ ok: true; kind: CrmSubjectKind } | { ok: false; error: string }> {
  if (!isCrmSubjectKind(kind)) {
    return { ok: false, error: 'Invalid CRM subject kind' };
  }
  const detail = await resolveCrmSubject(eventId, kind, subjectId);
  if (!detail) {
    return { ok: false, error: 'Subject not found for this event' };
  }
  return { ok: true, kind: kind as CrmSubjectKind };
}

export async function addCrmNoteAction(
  slug: string,
  kind: string,
  subjectId: string,
  body: string,
): Promise<ActionResult> {
  try {
    const clerkUserId = await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const subject = await assertSubject(event.id, kind, subjectId);
    if (!subject.ok) return { success: false, error: subject.error };

    if (!isValidCrmNoteBody(body)) {
      return { success: false, error: 'Note must be 1–8000 characters' };
    }
    const normalized = normalizeCrmNoteBody(body);

    const note = await prisma.crmNote.create({
      data: {
        eventId: event.id,
        subjectKind: subject.kind,
        subjectId,
        body: normalized,
        createdByClerkId: clerkUserId,
      },
      select: { id: true },
    });

    await recordCrmActivity({
      eventId: event.id,
      subjectKind: subject.kind,
      subjectId,
      kind: 'note_added',
      summary: 'Note added',
      actorClerkId: clerkUserId,
      payload: { noteId: note.id },
    });

    refreshCrm(slug, kind, subjectId);
    return { success: true, id: note.id };
  } catch (error) {
    console.error('addCrmNoteAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to add note',
    };
  }
}

export async function deleteCrmNoteAction(
  slug: string,
  noteId: string,
): Promise<ActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const note = await prisma.crmNote.findFirst({
      where: { id: noteId, eventId: event.id },
      select: { id: true, subjectKind: true, subjectId: true },
    });
    if (!note) return { success: false, error: 'Note not found' };

    await prisma.crmNote.delete({ where: { id: note.id } });
    refreshCrm(slug, note.subjectKind, note.subjectId);
    return { success: true };
  } catch (error) {
    console.error('deleteCrmNoteAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete note',
    };
  }
}

export async function addCrmTaskAction(
  slug: string,
  kind: string,
  subjectId: string,
  title: string,
  dueAtIso?: string | null,
): Promise<ActionResult> {
  try {
    const clerkUserId = await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const subject = await assertSubject(event.id, kind, subjectId);
    if (!subject.ok) return { success: false, error: subject.error };

    if (!isValidCrmTaskTitle(title)) {
      return { success: false, error: 'Task title must be 1–240 characters' };
    }
    const normalized = normalizeCrmTaskTitle(title);
    let dueAt: Date | null = null;
    if (dueAtIso && dueAtIso.trim()) {
      const parsed = new Date(dueAtIso);
      if (Number.isNaN(parsed.getTime())) {
        return { success: false, error: 'Invalid due date' };
      }
      dueAt = parsed;
    }

    const task = await prisma.crmTask.create({
      data: {
        eventId: event.id,
        subjectKind: subject.kind,
        subjectId,
        title: normalized,
        dueAt,
        createdByClerkId: clerkUserId,
      },
      select: { id: true },
    });

    await recordCrmActivity({
      eventId: event.id,
      subjectKind: subject.kind,
      subjectId,
      kind: 'task_created',
      summary: `Task created: ${normalized}`,
      actorClerkId: clerkUserId,
      payload: { taskId: task.id },
    });

    refreshCrm(slug, kind, subjectId);
    return { success: true, id: task.id };
  } catch (error) {
    console.error('addCrmTaskAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to add task',
    };
  }
}

export async function completeCrmTaskAction(
  slug: string,
  taskId: string,
  completed: boolean,
): Promise<ActionResult> {
  try {
    const clerkUserId = await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const task = await prisma.crmTask.findFirst({
      where: { id: taskId, eventId: event.id },
      select: { id: true, subjectKind: true, subjectId: true, title: true },
    });
    if (!task) return { success: false, error: 'Task not found' };

    await prisma.crmTask.update({
      where: { id: task.id },
      data: { completedAt: completed ? new Date() : null },
    });

    if (completed) {
      await recordCrmActivity({
        eventId: event.id,
        subjectKind: task.subjectKind,
        subjectId: task.subjectId,
        kind: 'task_completed',
        summary: `Task completed: ${task.title}`,
        actorClerkId: clerkUserId,
        payload: { taskId: task.id },
      });
    }

    refreshCrm(slug, task.subjectKind, task.subjectId);
    return { success: true };
  } catch (error) {
    console.error('completeCrmTaskAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update task',
    };
  }
}

export async function deleteCrmTaskAction(
  slug: string,
  taskId: string,
): Promise<ActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const task = await prisma.crmTask.findFirst({
      where: { id: taskId, eventId: event.id },
      select: { id: true, subjectKind: true, subjectId: true },
    });
    if (!task) return { success: false, error: 'Task not found' };

    await prisma.crmTask.delete({ where: { id: task.id } });
    refreshCrm(slug, task.subjectKind, task.subjectId);
    return { success: true };
  } catch (error) {
    console.error('deleteCrmTaskAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete task',
    };
  }
}

export async function assignCrmTagAction(
  slug: string,
  kind: string,
  subjectId: string,
  tagName: string,
): Promise<ActionResult> {
  try {
    const clerkUserId = await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const subject = await assertSubject(event.id, kind, subjectId);
    if (!subject.ok) return { success: false, error: subject.error };

    if (!isValidCrmTagName(tagName)) {
      return { success: false, error: 'Tag name must be 1–64 characters' };
    }
    const name = normalizeCrmTagName(tagName);

    const tag = await prisma.crmTag.upsert({
      where: { eventId_name: { eventId: event.id, name } },
      create: { eventId: event.id, name },
      update: {},
      select: { id: true, name: true },
    });

    await prisma.crmTagAssignment.upsert({
      where: {
        tagId_subjectKind_subjectId: {
          tagId: tag.id,
          subjectKind: subject.kind,
          subjectId,
        },
      },
      create: {
        tagId: tag.id,
        eventId: event.id,
        subjectKind: subject.kind,
        subjectId,
      },
      update: {},
    });

    await recordCrmActivity({
      eventId: event.id,
      subjectKind: subject.kind,
      subjectId,
      kind: 'tag_added',
      summary: `Tag added: ${tag.name}`,
      actorClerkId: clerkUserId,
      payload: { tagId: tag.id, name: tag.name },
    });

    refreshCrm(slug, kind, subjectId);
    return { success: true, id: tag.id };
  } catch (error) {
    console.error('assignCrmTagAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to assign tag',
    };
  }
}

export async function removeCrmTagAction(
  slug: string,
  assignmentId: string,
): Promise<ActionResult> {
  try {
    const clerkUserId = await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const assignment = await prisma.crmTagAssignment.findFirst({
      where: { id: assignmentId, eventId: event.id },
      select: {
        id: true,
        subjectKind: true,
        subjectId: true,
        tag: { select: { name: true, id: true } },
      },
    });
    if (!assignment) return { success: false, error: 'Tag assignment not found' };

    await prisma.crmTagAssignment.delete({ where: { id: assignment.id } });

    await recordCrmActivity({
      eventId: event.id,
      subjectKind: assignment.subjectKind,
      subjectId: assignment.subjectId,
      kind: 'tag_removed',
      summary: `Tag removed: ${assignment.tag.name}`,
      actorClerkId: clerkUserId,
      payload: { tagId: assignment.tag.id },
    });

    refreshCrm(slug, assignment.subjectKind, assignment.subjectId);
    return { success: true };
  } catch (error) {
    console.error('removeCrmTagAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to remove tag',
    };
  }
}

export async function setPipelineStageAction(
  slug: string,
  eventSponsorId: string,
  stage: string,
): Promise<ActionResult> {
  try {
    const clerkUserId = await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    if (!isCrmPipelineStage(stage)) {
      return { success: false, error: 'Invalid pipeline stage' };
    }

    const deal = await prisma.eventSponsor.findFirst({
      where: { id: eventSponsorId, eventId: event.id },
      select: { id: true, pipelineStage: true, paid: true },
    });
    if (!deal) return { success: false, error: 'Sponsor deal not found' };

    const side = pipelineStageWriteSideEffects(stage);
    await prisma.eventSponsor.update({
      where: { id: deal.id },
      data: {
        pipelineStage: side.pipelineStage,
        paid: side.paid,
      },
    });

    await recordCrmActivity({
      eventId: event.id,
      subjectKind: 'EVENT_SPONSOR',
      subjectId: deal.id,
      kind: 'stage_changed',
      summary: `Pipeline stage → ${stage}`,
      actorClerkId: clerkUserId,
      payload: { stage, paid: side.paid },
    });

    // #789: organizer feed (DomainEvent). Separate from CrmActivity subject timeline.
    await recordActivity({
      eventId: event.id,
      name: ACTIVITY_EVENT_NAMES.sponsorStageChanged,
      summary: `Sponsor pipeline → ${stage}`,
      subject: { kind: 'event_sponsor', id: deal.id },
      fields: {
        stage,
        paid: side.paid,
        previousStage: deal.pipelineStage,
      },
      actorType: 'HUMAN',
      actorId: clerkUserId,
      // One row per (deal, from→to) transition so retries do not duplicate.
      idempotencyKey: `${ACTIVITY_EVENT_NAMES.sponsorStageChanged}:${deal.id}:${deal.pipelineStage ?? 'none'}->${stage}`,
    });

    refreshCrm(slug, 'EVENT_SPONSOR', deal.id);
    return { success: true };
  } catch (error) {
    console.error('setPipelineStageAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to update pipeline stage',
    };
  }
}
