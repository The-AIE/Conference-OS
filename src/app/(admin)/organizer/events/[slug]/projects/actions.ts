'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { z } from 'zod';
import { boundedErrorFields } from '@/lib/bounded-error-fields';
import { AppError } from '@/lib/errors';
import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { withSerializableRetry } from '@/lib/prisma-retry';
import { deleteUploadThingFiles } from '@/lib/uploadthing-cleanup';
import { recordActivity } from '@/lib/activity-write-server';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import {
  listEventMembers,
  requireEventMemberAction,
} from '@/lib/event-member';
import { addEventTeamMember, removeEventTeamMember } from '@/lib/event-team';
import {
  deriveBlockedReason,
  deriveTaskCompletedAt,
  isEligibleAssignee,
  isProjectTaskStatus,
  rebalanceSortOrders,
  type ProjectTaskStatusValue,
} from '@/lib/project-task-core';
import {
  parseProjectInput,
  parseTaskInput,
  type ProjectFormInput,
  type TaskFormInput,
} from '@/lib/project-task-forms';
import {
  notifyTaskAssigned,
  notifyTaskBlocked,
} from '@/lib/project-task-notifications';

const log = createLogger("slug-projects-actions");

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
    // Authorize tasks:manage membership before resolving the slug, matching the event OWNER/ADMIN
    // controls shown by the page. Site-global admins remain allowed through the membership helper's
    // owner-equivalent authority.
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    const actorId = access.clerkUserId;

    const parsed = parseProjectInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    const project = await prisma.project.create({
      data: {
        eventId: event.id,
        name: parsed.value.name,
        description: parsed.value.description,
        color: parsed.value.color,
        templateId: parsed.value.templateId,
        createdByClerkId: actorId,
      },
      select: { id: true },
    });

    await recordActivity({
      eventId: event.id,
      name: ACTIVITY_EVENT_NAMES.projectCreated,
      summary: `Project "${parsed.value.name}" created`,
      subject: { kind: 'project', id: project.id },
      fields: { projectId: project.id },
      actorType: 'HUMAN',
      actorId,
    });

    refreshProjectsRoot(slug);
    return { success: true, data: { id: project.id } };
  } catch (error) {
    log.error('createProjectAction failed:', undefined, boundedErrorFields(error));
    return { success: false, error: 'Failed to create project', };
  }
}

export async function updateProjectAction(
  slug: string,
  eventId: string,
  projectId: string,
  input: ProjectFormInput
): Promise<ActionResult> {
  try {
    // Check event-scoped tasks:manage authority before resolving the slug, matching createProjectAction
    // and the page's edit controls.
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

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
    log.error('updateProjectAction failed:', undefined, boundedErrorFields(error));
    return { success: false, error: 'Failed to update project', };
  }
}

/** Toggle ACTIVE <-> ARCHIVED. Archiving is this feature's "delete" — Project
 * has no hard-delete path, matching the schema's own `ProjectStatus` design. */
export async function setProjectStatusAction(
  slug: string,
  eventId: string,
  projectId: string,
  status: 'ACTIVE' | 'ARCHIVED'
): Promise<ActionResult> {
  try {
    // Check event-scoped tasks:manage authority before resolving the slug, matching createProjectAction
    // and the page's edit controls.
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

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
    log.error('setProjectStatusAction failed:', undefined, boundedErrorFields(error));
    return { success: false, error: 'Failed to update project status', };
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
    // Make membership authorization the first await using the supplied event ID. Resolve the slug
    // afterward to confirm that it identifies the authorized event.
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    const actorId = access.clerkUserId;

    const project = await prisma.project.findFirst({
      where: { id: projectId, eventId: event.id },
      select: { id: true, name: true },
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
        createdByClerkId: actorId,
        startAt: parsed.value.startAt,
        dueAt: parsed.value.dueAt,
        blockedReason: parsed.value.blockedReason,
        tags: parsed.value.tags,
        sortOrder,
        completedAt: parsed.value.status === 'DONE' ? new Date() : null,
      },
      select: { id: true, updatedAt: true },
    });

    await recordActivity({
      eventId: event.id,
      name: ACTIVITY_EVENT_NAMES.projectTaskCreated,
      summary: `Task "${parsed.value.title}" created`,
      subject: { kind: 'project_task', id: task.id },
      fields: { projectId, taskId: task.id },
      actorType: 'HUMAN',
      actorId,
    });

    // Best-effort: notify new assignee on create (fail-soft).
    if (parsed.value.assigneeClerkId) {
      await notifyTaskAssigned({
        eventId: event.id,
        eventSlug: event.slug,
        eventName: event.name,
        projectId,
        projectName: project.name,
        taskId: task.id,
        taskTitle: parsed.value.title,
        actorClerkId: actorId,
        assigneeClerkId: parsed.value.assigneeClerkId,
        dueAt: parsed.value.dueAt ? parsed.value.dueAt.toISOString().slice(0, 10) : null,
        updatedAt: task.updatedAt.toISOString(),
      });
    }

    refreshProjectBoard(slug, projectId);
    return { success: true, data: { id: task.id } };
  } catch (error) {
    log.error('createTaskAction failed:', undefined, boundedErrorFields(error));
    return {
      success: false,
      error: 'Failed to create task',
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
    // Make membership authorization the first await using the supplied event ID. Resolve the slug
    // afterward to confirm that it identifies the authorized event.
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    const actorId = access.clerkUserId;

    const existing = await prisma.projectTask.findFirst({
      where: { id: taskId, eventId: event.id },
      select: {
        id: true,
        projectId: true,
        status: true,
        completedAt: true,
        assigneeClerkId: true,
        project: { select: { name: true } },
      },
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

    // Capture updatedAt from this write as the notification idempotency anchor. Wall-clock time would
    // give identical transitions different delivery keys.
    const updatedTask = await prisma.projectTask.update({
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
      select: { updatedAt: true },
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
        actorType: 'HUMAN',
        actorId,
      });
    }
    if (parsed.value.assigneeClerkId !== existing.assigneeClerkId) {
      await recordActivity({
        eventId: event.id,
        name: ACTIVITY_EVENT_NAMES.projectTaskAssigned,
        summary: `Task "${parsed.value.title}" reassigned`,
        subject: { kind: 'project_task', id: taskId },
        fields: { projectId: existing.projectId, taskId },
        actorType: 'HUMAN',
        actorId,
      });

      // Best-effort assignment email to the new assignee only.
      await notifyTaskAssigned({
        eventId: event.id,
        eventSlug: event.slug,
        eventName: event.name,
        projectId: existing.projectId,
        projectName: existing.project.name,
        taskId,
        taskTitle: parsed.value.title,
        actorClerkId: actorId,
        assigneeClerkId: parsed.value.assigneeClerkId,
        dueAt: parsed.value.dueAt ? parsed.value.dueAt.toISOString().slice(0, 10) : null,
        updatedAt: updatedTask.updatedAt.toISOString(),
      });
    }

    // Notify assignee when task newly becomes BLOCKED.
    if (
      parsed.value.status === 'BLOCKED' &&
      existing.status !== 'BLOCKED' &&
      parsed.value.assigneeClerkId
    ) {
      await notifyTaskBlocked({
        eventId: event.id,
        eventSlug: event.slug,
        eventName: event.name,
        projectId: existing.projectId,
        projectName: existing.project.name,
        taskId,
        taskTitle: parsed.value.title,
        actorClerkId: actorId,
        assigneeClerkId: parsed.value.assigneeClerkId,
        blockedReason,
        updatedAt: updatedTask.updatedAt.toISOString(),
      });
    }

    refreshProjectBoard(slug, existing.projectId);
    return { success: true };
  } catch (error) {
    log.error('updateTaskAction failed:', undefined, boundedErrorFields(error));
    return {
      success: false,
      error: 'Failed to update task',
    };
  }
}

export async function deleteTaskAction(
  slug: string,
  eventId: string,
  taskId: string
): Promise<ActionResult> {
  try {
    // Make membership authorization the first await using the supplied event ID. Resolve the slug
    // afterward to confirm that it identifies the authorized event.
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    // Read attachment keys and delete the task in one SERIALIZABLE transaction so a concurrent upload
    // cannot insert between the read and cascade deletion. Serialization conflicts force a retry,
    // preserving the final key set needed to clean up provider objects.
    const outcome = await withSerializableRetry(async (tx) => {
      const existing = await tx.projectTask.findFirst({
        where: { id: taskId, eventId: event.id },
        select: {
          id: true,
          projectId: true,
          attachments: { select: { fileKey: true } },
        },
      });
      if (!existing) {
        return { ok: false as const, error: 'Task not found for this event' };
      }
      await tx.projectTask.delete({ where: { id: taskId } });
      return {
        ok: true as const,
        projectId: existing.projectId,
        fileKeys: existing.attachments.map((a) => a.fileKey),
      };
    }, { exhaustion: "typed" });

    if (!outcome.ok) {
      return { success: false, error: outcome.error };
    }

    // Clean up provider files after cascading attachment-row deletion. Provider failures are
    // best-effort and logged by the shared helper.
    await deleteUploadThingFiles(outcome.fileKeys).catch(() => undefined);

    refreshProjectBoard(slug, outcome.projectId);
    return { success: true };
  } catch (error) {
    log.error('deleteTaskAction failed:', undefined, boundedErrorFields(error));
    const isSerializationConflict = (error instanceof AppError && error.code === 'ERR_API_006');
    return {
      success: false,
      error: isSerializationConflict
        ? 'Someone else changed this task at the same moment — refresh and try again'
        : 'Failed to delete task',
    };
  }
}

/**
 * Validate the proposed destination ordering against the full column because filtered boards expose
 * only a subset and must not strand hidden siblings. Read prior state, verify membership, and
 * reorder inside withSerializableRetry so concurrent moves cannot both validate stale membership
 * and corrupt sortOrder.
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
    if (!isProjectTaskStatus(destinationStatus)) {
      return { success: false, error: 'Invalid status' };
    }
    // Make membership authorization the first await using the supplied event ID. Resolve the slug
    // afterward to confirm that it identifies the authorized event.
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    const actorId = access.clerkUserId;

    const uniqueIds = new Set(orderedTaskIdsInDestinationColumn);
    if (uniqueIds.size !== orderedTaskIdsInDestinationColumn.length) {
      return { success: false, error: 'Destination column order has a duplicate task id' };
    }
    if (!uniqueIds.has(taskId)) {
      return { success: false, error: 'Moved task missing from its own destination column' };
    }

    const outcome = await withSerializableRetry(async (tx) => {
      const moved = await tx.projectTask.findFirst({
        where: { id: taskId, projectId, eventId: event.id },
        select: {
          status: true,
          completedAt: true,
          title: true,
          assigneeClerkId: true,
          blockedReason: true,
          project: { select: { name: true } },
        },
      });
      if (!moved) {
        return { ok: false as const, error: 'Task not found for this project' };
      }

      const currentColumnRows = await tx.projectTask.findMany({
        where: { projectId, status: destinationStatus, id: { not: taskId } },
        select: { id: true },
      });
      const expectedOtherIds = new Set(currentColumnRows.map((r) => r.id));
      const submittedOtherIds = orderedTaskIdsInDestinationColumn.filter((id) => id !== taskId);

      const matches =
        submittedOtherIds.length === expectedOtherIds.size &&
        submittedOtherIds.every((id) => expectedOtherIds.has(id));
      if (!matches) {
        return {
          ok: false as const,
          error:
            'Destination column changed since this view loaded (a filtered view, or someone else\'s edit) — refresh and try again',
        };
      }

      const sortOrders = rebalanceSortOrders(orderedTaskIdsInDestinationColumn);
      const completedAt = deriveTaskCompletedAt(
        destinationStatus,
        moved.status,
        moved.completedAt,
        new Date()
      );
      const clearBlockedReason = destinationStatus !== 'BLOCKED';

      // Capture the moved task's updatedAt for a stable BLOCKED-notification idempotency key. Using
      // Date.now would create a new key for every retry of the same transition.
      let movedUpdatedAt: Date | null = null;
      await Promise.all(
        orderedTaskIdsInDestinationColumn.map(async (id) => {
          if (id === taskId) {
            const row = await tx.projectTask.update({
              where: { id },
              data: {
                sortOrder: sortOrders[id],
                status: destinationStatus,
                completedAt,
                ...(clearBlockedReason ? { blockedReason: null } : {}),
              },
              select: { updatedAt: true },
            });
            movedUpdatedAt = row.updatedAt;
          } else {
            await tx.projectTask.update({
              where: { id },
              data: { sortOrder: sortOrders[id] },
            });
          }
        })
      );

      return {
        ok: true as const,
        fromStatus: moved.status,
        title: moved.title,
        assigneeClerkId: moved.assigneeClerkId,
        blockedReason: moved.blockedReason,
        projectName: moved.project.name,
        // `taskId` is always present in `orderedTaskIdsInDestinationColumn`
        // (enforced above), so `movedUpdatedAt` is always set here; the
        // `?? new Date()` is a defensive fallback only, never expected to
        // fire in practice.
        updatedAt: movedUpdatedAt ?? new Date(),
      };
    }, { exhaustion: "typed" });

    if (!outcome.ok) {
      return { success: false, error: outcome.error };
    }

    if (outcome.fromStatus !== destinationStatus) {
      await recordActivity({
        eventId: event.id,
        name: ACTIVITY_EVENT_NAMES.projectTaskStatusChanged,
        summary: `Task "${outcome.title}" moved to ${destinationStatus}`,
        subject: { kind: 'project_task', id: taskId },
        fields: {
          projectId,
          taskId,
          fromStatus: outcome.fromStatus,
          toStatus: destinationStatus,
        },
        actorType: 'HUMAN',
        actorId,
      });
    }

    // Send the same best-effort assignee notification as the form action when a drag enters BLOCKED.
    // Board moves must not bypass transition notifications.
    if (
      outcome.fromStatus !== 'BLOCKED' &&
      destinationStatus === 'BLOCKED' &&
      outcome.assigneeClerkId
    ) {
      await notifyTaskBlocked({
        eventId: event.id,
        eventSlug: event.slug,
        eventName: event.name,
        projectId,
        projectName: outcome.projectName,
        taskId,
        taskTitle: outcome.title,
        actorClerkId: actorId,
        assigneeClerkId: outcome.assigneeClerkId,
        blockedReason: outcome.blockedReason,
        updatedAt: outcome.updatedAt.toISOString(),
      });
    }

    refreshProjectBoard(slug, projectId);
    return { success: true };
  } catch (error) {
    log.error('moveTaskAction failed:', undefined, boundedErrorFields(error));
    const isSerializationConflict = (error instanceof AppError && error.code === 'ERR_API_006');
    return {
      success: false,
      error: isSerializationConflict
        ? 'Someone else moved a task in this column at the same moment — refresh and try again'
        : 'Failed to move task',
    };
  }
}

// Keep team membership changes behind requireEventPermission's site-admin gate, while task
// mutations use event-scoped tasks:manage. Granting membership-management authority to the same
// roles it can assign would expand the authorization model and requires an explicit permission
// design.

export async function addTeamMemberAction(
  slug: string,
  eventId: string,
  email: string,
  role: string
): Promise<ActionResult<{ id: string }>> {
  try {
    const adminId = await requireEventPermission('event:manage', { eventId });
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    // Shared with Site Admin → Users & roles (src/lib/event-team.ts): same
    // validation, same (eventId, normalized email) upsert, same activity entry.
    const result = await addEventTeamMember({
      eventId: event.id,
      email,
      role,
      actorId: adminId,
    });
    if (!result.ok) {
      return { success: false, error: result.error };
    }

    revalidatePath(`/organizer/events/${slug}/projects/team`);
    revalidatePath('/organizer/admin/users');
    return { success: true, data: { id: result.id } };
  } catch (error) {
    log.error('addTeamMemberAction failed:', undefined, boundedErrorFields(error));
    return {
      success: false,
      error: 'Failed to add team member',
    };
  }
}

export async function removeTeamMemberAction(
  slug: string,
  eventId: string,
  email: string,
  /** The row shown in the list; removes exactly it (see removeEventTeamMember). */
  memberId?: string
): Promise<ActionResult> {
  try {
    const adminId = await requireEventPermission('event:manage', { eventId });
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    const parsedMemberId = z.string().min(1).optional().safeParse(memberId ?? undefined);
    if (!parsedMemberId.success) {
      return { success: false, error: 'That team row reference is not valid. Reload the page and try again.' };
    }
    const result = await removeEventTeamMember({
      eventId: event.id,
      email,
      memberId: parsedMemberId.data,
      actorId: adminId,
    });
    if (!result.ok) {
      return { success: false, error: result.error };
    }

    revalidatePath(`/organizer/events/${slug}/projects/team`);
    revalidatePath('/organizer/admin/users');
    if (result.removed && result.activityRecorded === false) {
      return { success: false, error: 'The team member was removed, but the removal could not be recorded in the activity log.' };
    }
    return { success: true };
  } catch (error) {
    log.error('removeTeamMemberAction failed:', undefined, boundedErrorFields(error));
    return { success: false, error: 'Failed to remove team member' };
  }
}
