'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { recordActivity } from '@/lib/activity-write-server';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import {
  listEventMembers,
  softRemoveEventMember,
  upsertEventMember,
  type EventMemberRole,
} from '@/lib/event-member';
import { EVENT_MEMBER_ROLES, isEventMemberRole } from '@/lib/authz';
import {
  deriveBlockedReason,
  deriveTaskCompletedAt,
  isEligibleAssignee,
  isProjectTaskStatus,
  parseProjectInput,
  parseTaskInput,
  rebalanceSortOrders,
  type ProjectFormInput,
  type ProjectTaskStatusValue,
  type TaskFormInput,
} from '@/lib/project-task-core';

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

function refreshProjectsRoot(slug: string) {
  revalidatePath(`/organizer/events/${slug}/projects`);
}

function refreshProjectBoard(slug: string, projectId: string) {
  revalidatePath(`/organizer/events/${slug}/projects/${projectId}`);
}

async function loadActiveMemberClerkIds(eventId: string): Promise<string[]> {
  const members = await listEventMembers(eventId);
  return members
    .map((m) => m.userId)
    .filter((id): id is string => Boolean(id));
}

// ─── Projects ──────────────────────────────────────────────────────────────

export async function createProjectAction(
  slug: string,
  eventId: string,
  input: ProjectFormInput
): Promise<ActionResult<{ id: string }>> {
  try {
    await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    const parsed = parseProjectInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    const project = await prisma.project.create({
      data: {
        eventId: event.id,
        name: parsed.value.name,
        description: parsed.value.description,
        color: parsed.value.color,
        templateId: parsed.value.templateId,
      },
      select: { id: true },
    });

    await recordActivity({
      eventId: event.id,
      name: ACTIVITY_EVENT_NAMES.projectCreated,
      summary: `Project "${parsed.value.name}" created`,
      subject: { kind: 'project', id: project.id },
      fields: { projectId: project.id },
    });

    refreshProjectsRoot(slug);
    return { success: true, data: { id: project.id } };
  } catch (error) {
    console.error('createProjectAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create project',
    };
  }
}

export async function updateProjectAction(
  slug: string,
  projectId: string,
  input: ProjectFormInput
): Promise<ActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const existing = await prisma.project.findFirst({
      where: { id: projectId, eventId: event.id },
      select: { id: true },
    });
    if (!existing) return { success: false, error: 'Project not found for this event' };

    const parsed = parseProjectInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    await prisma.project.update({
      where: { id: projectId },
      data: {
        name: parsed.value.name,
        description: parsed.value.description,
        color: parsed.value.color,
      },
    });

    refreshProjectsRoot(slug);
    refreshProjectBoard(slug, projectId);
    return { success: true };
  } catch (error) {
    console.error('updateProjectAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update project',
    };
  }
}

/** Toggle ACTIVE <-> ARCHIVED. Archiving is this feature's "delete" — Project
 * has no hard-delete path, matching the schema's own `ProjectStatus` design. */
export async function setProjectStatusAction(
  slug: string,
  projectId: string,
  status: 'ACTIVE' | 'ARCHIVED'
): Promise<ActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const result = await prisma.project.updateMany({
      where: { id: projectId, eventId: event.id },
      data: { status },
    });
    if (result.count === 0) {
      return { success: false, error: 'Project not found for this event' };
    }

    refreshProjectsRoot(slug);
    refreshProjectBoard(slug, projectId);
    return { success: true };
  } catch (error) {
    console.error('setProjectStatusAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update project status',
    };
  }
}

// ─── Tasks ─────────────────────────────────────────────────────────────────

export async function createTaskAction(
  slug: string,
  eventId: string,
  projectId: string,
  input: TaskFormInput
): Promise<ActionResult<{ id: string }>> {
  try {
    await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    const project = await prisma.project.findFirst({
      where: { id: projectId, eventId: event.id },
      select: { id: true },
    });
    if (!project) return { success: false, error: 'Project not found for this event' };

    const parsed = parseTaskInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    if (parsed.value.assigneeClerkId) {
      const activeIds = await loadActiveMemberClerkIds(event.id);
      if (!isEligibleAssignee(activeIds, parsed.value.assigneeClerkId)) {
        return { success: false, error: 'Assignee is not an active team member' };
      }
    }

    if (parsed.value.milestoneId) {
      const milestone = await prisma.projectMilestone.findFirst({
        where: { id: parsed.value.milestoneId, projectId },
        select: { id: true },
      });
      if (!milestone) return { success: false, error: 'Milestone not found for this project' };
    }

    const maxOrder = await prisma.projectTask.aggregate({
      where: { projectId, status: parsed.value.status },
      _max: { sortOrder: true },
    });
    const sortOrder = (maxOrder._max.sortOrder ?? 0) + 10;

    const task = await prisma.projectTask.create({
      data: {
        eventId: event.id,
        projectId,
        milestoneId: parsed.value.milestoneId,
        title: parsed.value.title,
        description: parsed.value.description,
        status: parsed.value.status,
        priority: parsed.value.priority,
        assigneeClerkId: parsed.value.assigneeClerkId,
        startAt: parsed.value.startAt,
        dueAt: parsed.value.dueAt,
        blockedReason: parsed.value.blockedReason,
        tags: parsed.value.tags,
        sortOrder,
        completedAt: parsed.value.status === 'DONE' ? new Date() : null,
      },
      select: { id: true },
    });

    await recordActivity({
      eventId: event.id,
      name: ACTIVITY_EVENT_NAMES.projectTaskCreated,
      summary: `Task "${parsed.value.title}" created`,
      subject: { kind: 'project_task', id: task.id },
      fields: { projectId, taskId: task.id },
    });

    refreshProjectBoard(slug, projectId);
    return { success: true, data: { id: task.id } };
  } catch (error) {
    console.error('createTaskAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create task',
    };
  }
}

export async function updateTaskAction(
  slug: string,
  eventId: string,
  taskId: string,
  input: TaskFormInput
): Promise<ActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    const existing = await prisma.projectTask.findFirst({
      where: { id: taskId, eventId: event.id },
      select: { id: true, projectId: true, status: true, completedAt: true, assigneeClerkId: true },
    });
    if (!existing) return { success: false, error: 'Task not found for this event' };

    const parsed = parseTaskInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    if (parsed.value.assigneeClerkId) {
      const activeIds = await loadActiveMemberClerkIds(event.id);
      if (!isEligibleAssignee(activeIds, parsed.value.assigneeClerkId)) {
        return { success: false, error: 'Assignee is not an active team member' };
      }
    }

    if (parsed.value.milestoneId) {
      const milestone = await prisma.projectMilestone.findFirst({
        where: { id: parsed.value.milestoneId, projectId: existing.projectId },
        select: { id: true },
      });
      if (!milestone) return { success: false, error: 'Milestone not found for this project' };
    }

    const completedAt = deriveTaskCompletedAt(
      parsed.value.status,
      existing.status,
      existing.completedAt,
      new Date()
    );
    const blockedReason = deriveBlockedReason(parsed.value.status, parsed.value.blockedReason);

    await prisma.projectTask.update({
      where: { id: taskId },
      data: {
        title: parsed.value.title,
        description: parsed.value.description,
        status: parsed.value.status,
        priority: parsed.value.priority,
        assigneeClerkId: parsed.value.assigneeClerkId,
        milestoneId: parsed.value.milestoneId,
        startAt: parsed.value.startAt,
        dueAt: parsed.value.dueAt,
        blockedReason,
        tags: parsed.value.tags,
        completedAt,
      },
    });

    if (parsed.value.status !== existing.status) {
      await recordActivity({
        eventId: event.id,
        name: ACTIVITY_EVENT_NAMES.projectTaskStatusChanged,
        summary: `Task "${parsed.value.title}" moved to ${parsed.value.status}`,
        subject: { kind: 'project_task', id: taskId },
        fields: {
          projectId: existing.projectId,
          taskId,
          fromStatus: existing.status,
          toStatus: parsed.value.status,
        },
      });
    }
    if (parsed.value.assigneeClerkId !== existing.assigneeClerkId) {
      await recordActivity({
        eventId: event.id,
        name: ACTIVITY_EVENT_NAMES.projectTaskAssigned,
        summary: `Task "${parsed.value.title}" reassigned`,
        subject: { kind: 'project_task', id: taskId },
        fields: { projectId: existing.projectId, taskId },
      });
    }

    refreshProjectBoard(slug, existing.projectId);
    return { success: true };
  } catch (error) {
    console.error('updateTaskAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update task',
    };
  }
}

export async function deleteTaskAction(
  slug: string,
  eventId: string,
  taskId: string
): Promise<ActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    const existing = await prisma.projectTask.findFirst({
      where: { id: taskId, eventId: event.id },
      select: { id: true, projectId: true },
    });
    if (!existing) return { success: false, error: 'Task not found for this event' };

    await prisma.projectTask.delete({ where: { id: taskId } });

    refreshProjectBoard(slug, existing.projectId);
    return { success: true };
  } catch (error) {
    console.error('deleteTaskAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete task',
    };
  }
}

/**
 * Board drag-and-drop persistence. Takes the FULL post-drop ordering of the
 * destination column (including the moved task) and rebalances every task
 * in it to evenly-spaced sortOrder values in one transaction — simpler and
 * more robust than computing a single midpoint insert server-side, at the
 * cost of rewriting a handful of sibling rows per drop (a board column is
 * never large enough for that to matter).
 */
export async function moveTaskAction(
  slug: string,
  eventId: string,
  projectId: string,
  taskId: string,
  destinationStatus: ProjectTaskStatusValue,
  orderedTaskIdsInDestinationColumn: string[]
): Promise<ActionResult> {
  try {
    await requireAdmin();
    if (!isProjectTaskStatus(destinationStatus)) {
      return { success: false, error: 'Invalid status' };
    }
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    if (!orderedTaskIdsInDestinationColumn.includes(taskId)) {
      return { success: false, error: 'Moved task missing from its own destination column' };
    }

    const rows = await prisma.projectTask.findMany({
      where: { id: { in: orderedTaskIdsInDestinationColumn }, projectId, eventId: event.id },
      select: { id: true, status: true, completedAt: true, title: true },
    });
    if (rows.length !== orderedTaskIdsInDestinationColumn.length) {
      return { success: false, error: 'One or more tasks no longer belong to this project' };
    }
    const byId = new Map(rows.map((r) => [r.id, r]));
    const moved = byId.get(taskId);
    if (!moved) return { success: false, error: 'Task not found' };

    const sortOrders = rebalanceSortOrders(orderedTaskIdsInDestinationColumn);
    const completedAt = deriveTaskCompletedAt(
      destinationStatus,
      moved.status,
      moved.completedAt,
      new Date()
    );
    // A plain drag never carries a blocked-reason string; clear the stale
    // one when the destination column isn't BLOCKED (matches
    // deriveBlockedReason's rule), leave it untouched otherwise — adding a
    // reason for a newly-blocked task is the drawer's job, not the board's.
    const clearBlockedReason = destinationStatus !== 'BLOCKED';

    await prisma.$transaction(
      orderedTaskIdsInDestinationColumn.map((id) =>
        id === taskId
          ? prisma.projectTask.update({
              where: { id },
              data: {
                sortOrder: sortOrders[id],
                status: destinationStatus,
                completedAt,
                ...(clearBlockedReason ? { blockedReason: null } : {}),
              },
            })
          : prisma.projectTask.update({
              where: { id },
              data: { sortOrder: sortOrders[id] },
            })
      )
    );

    if (moved.status !== destinationStatus) {
      await recordActivity({
        eventId: event.id,
        name: ACTIVITY_EVENT_NAMES.projectTaskStatusChanged,
        summary: `Task "${moved.title}" moved to ${destinationStatus}`,
        subject: { kind: 'project_task', id: taskId },
        fields: { projectId, taskId, fromStatus: moved.status, toStatus: destinationStatus },
      });
    }

    refreshProjectBoard(slug, projectId);
    return { success: true };
  } catch (error) {
    console.error('moveTaskAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to move task',
    };
  }
}

// ─── Team members ───────────────────────────────────────────────────────────

export async function addTeamMemberAction(
  slug: string,
  eventId: string,
  email: string,
  role: string
): Promise<ActionResult<{ id: string }>> {
  try {
    await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      return { success: false, error: 'Enter a valid email address' };
    }
    if (!isEventMemberRole(role)) {
      return { success: false, error: `Role must be one of: ${EVENT_MEMBER_ROLES.join(', ')}` };
    }

    const { id } = await upsertEventMember({
      eventId: event.id,
      email: trimmedEmail,
      role: role as EventMemberRole,
    });

    revalidatePath(`/organizer/events/${slug}/projects/team`);
    return { success: true, data: { id } };
  } catch (error) {
    console.error('addTeamMemberAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to add team member',
    };
  }
}

export async function removeTeamMemberAction(
  slug: string,
  eventId: string,
  email: string
): Promise<ActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    await softRemoveEventMember({ eventId: event.id, email });
    revalidatePath(`/organizer/events/${slug}/projects/team`);
    return { success: true };
  } catch (error) {
    console.error('removeTeamMemberAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to remove team member',
    };
  }
}

