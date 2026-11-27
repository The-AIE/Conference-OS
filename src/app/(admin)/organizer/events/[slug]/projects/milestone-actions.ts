'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import { requireEventMemberAction } from '@/lib/event-member';
import {
  isValidCalendarDateString,
  parseMilestoneInput,
  type MilestoneFormInput,
} from '@/lib/project-task-forms';

const log = createLogger("slug-projects-milestone-actions");

interface ActionResult<T = undefined> {
  success: boolean;
  error?: string;
  data?: T;
}

async function resolveEventBySlug(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
}

function refreshProjectBoard(slug: string, projectId: string) {
  revalidatePath(`/organizer/events/${slug}/projects/${projectId}`);
}

export async function createMilestoneAction(
  slug: string,
  eventId: string,
  projectId: string,
  input: MilestoneFormInput
): Promise<ActionResult<{ id: string }>> {
  try {
    // Event-scoped authorization (#972 round 5 review, HIGH finding): the
    // page already grants edit controls to event OWNER/ADMIN via
    // requireEventScopedPageAccess (readOnly: false), and the board/timeline
    // UI renders these milestone controls for that same readOnly flag —
    // this action must accept the same authority, not just site-global
    // admins, or an event OWNER sees a button that then rejects them. Same
    // pattern already applied to the sibling task/project actions in
    // actions.ts (round 3 review); requireEventMemberAction treats a
    // site-global admin as an implicit OWNER-equivalent allow (see
    // eventMemberAllows in src/lib/event-member.ts), so this is not a
    // narrowing of who could act before. Membership is checked before the
    // slug lookup.
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    const project = await prisma.project.findFirst({
      where: { id: projectId, eventId: event.id },
      select: { id: true },
    });
    if (!project) return { success: false, error: 'Project not found for this event' };

    const parsed = parseMilestoneInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    const maxOrder = await prisma.projectMilestone.aggregate({
      where: { projectId },
      _max: { sortOrder: true },
    });
    const sortOrder = parsed.value.sortOrder ?? (maxOrder._max.sortOrder ?? 0) + 10;

    const milestone = await prisma.projectMilestone.create({
      data: {
        projectId,
        name: parsed.value.name,
        dueAt: parsed.value.dueAt,
        status: parsed.value.status,
        sortOrder,
      },
      select: { id: true },
    });

    refreshProjectBoard(slug, projectId);
    return { success: true, data: { id: milestone.id } };
  } catch (error) {
    log.error('createMilestoneAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create milestone',
    };
  }
}

export async function updateMilestoneAction(
  slug: string,
  eventId: string,
  projectId: string,
  milestoneId: string,
  input: MilestoneFormInput
): Promise<ActionResult> {
  try {
    // Event-scoped authorization (#972 round 5 review, HIGH finding) — see
    // createMilestoneAction above for the full rationale. Membership is
    // checked before the slug lookup.
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    const project = await prisma.project.findFirst({
      where: { id: projectId, eventId: event.id },
      select: { id: true },
    });
    if (!project) return { success: false, error: 'Project not found for this event' };

    const existing = await prisma.projectMilestone.findFirst({
      where: { id: milestoneId, projectId },
      select: { id: true },
    });
    if (!existing) return { success: false, error: 'Milestone not found for this project' };

    const parsed = parseMilestoneInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    await prisma.projectMilestone.update({
      where: { id: milestoneId },
      data: {
        name: parsed.value.name,
        dueAt: parsed.value.dueAt,
        status: parsed.value.status,
        ...(parsed.value.sortOrder != null ? { sortOrder: parsed.value.sortOrder } : {}),
      },
    });

    refreshProjectBoard(slug, projectId);
    return { success: true };
  } catch (error) {
    log.error('updateMilestoneAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update milestone',
    };
  }
}

export async function deleteMilestoneAction(
  slug: string,
  eventId: string,
  projectId: string,
  milestoneId: string
): Promise<ActionResult> {
  try {
    // Event-scoped authorization (#972 round 5 review, HIGH finding) — see
    // createMilestoneAction above for the full rationale. Membership is
    // checked before the slug lookup.
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    const project = await prisma.project.findFirst({
      where: { id: projectId, eventId: event.id },
      select: { id: true },
    });
    if (!project) return { success: false, error: 'Project not found for this event' };

    const existing = await prisma.projectMilestone.findFirst({
      where: { id: milestoneId, projectId },
      select: { id: true },
    });
    if (!existing) return { success: false, error: 'Milestone not found for this project' };

    // Tasks reference milestone with onDelete: SetNull — deleting is safe.
    await prisma.projectMilestone.delete({ where: { id: milestoneId } });

    refreshProjectBoard(slug, projectId);
    return { success: true };
  } catch (error) {
    log.error('deleteMilestoneAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete milestone',
    };
  }
}

/**
 * Timeline drag: shift a task's startAt/dueAt by whole calendar days while
 * preserving duration. Both ends may be null independently.
 */
export async function rescheduleTaskDatesAction(
  slug: string,
  eventId: string,
  projectId: string,
  taskId: string,
  startAt: string | null,
  dueAt: string | null
): Promise<ActionResult> {
  try {
    // Event-scoped authorization (#972 round 5 review, HIGH finding) — see
    // createMilestoneAction above for the full rationale. Membership is
    // checked before the slug lookup.
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    const existing = await prisma.projectTask.findFirst({
      where: { id: taskId, projectId, eventId: event.id },
      select: { id: true },
    });
    if (!existing) return { success: false, error: 'Task not found for this project' };

    // Keep the timeline action's date-only contract while reusing the task
    // form's strict calendar round-trip validation. A shape-only regex would
    // let JavaScript silently normalize impossible dates such as Feb 30.
    const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
    if (
      startAt != null &&
      startAt !== '' &&
      (!DATE_RE.test(startAt) || !isValidCalendarDateString(startAt))
    ) {
      return { success: false, error: 'Invalid start date' };
    }
    if (
      dueAt != null &&
      dueAt !== '' &&
      (!DATE_RE.test(dueAt) || !isValidCalendarDateString(dueAt))
    ) {
      return { success: false, error: 'Invalid due date' };
    }

    // The drag UI deliberately submits both endpoints together so duration is
    // preserved as one atomic reschedule. A concurrent edit to either endpoint
    // is therefore superseded by the later drag, not merged endpoint-by-endpoint.
    await prisma.projectTask.update({
      where: { id: taskId },
      data: {
        startAt: startAt ? new Date(startAt) : null,
        dueAt: dueAt ? new Date(dueAt) : null,
      },
    });

    refreshProjectBoard(slug, projectId);
    return { success: true };
  } catch (error) {
    log.error('rescheduleTaskDatesAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to reschedule task',
    };
  }
}
