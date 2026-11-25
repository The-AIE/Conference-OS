'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { Prisma } from '@prisma/client';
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
    // Event-scoped authorization (#972 round 3 review, HIGH finding): the
    // page already grants edit controls to event OWNER/ADMIN via
    // requireEventScopedPageAccess; every mutation action must accept the
    // same authority, not just site-global admins. requireEventMemberAction
    // treats a site-global admin as an implicit OWNER-equivalent allow (see
    // eventMemberAllows in src/lib/event-member.ts), so this is not a
    // narrowing of who could act before. It runs before the slug lookup.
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
    log.error('createProjectAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create project',
    };
  }
}

export async function updateProjectAction(
  slug: string,
  eventId: string,
  projectId: string,
  input: ProjectFormInput
): Promise<ActionResult> {
  try {
    // Event-scoped authorization (#972 round 3 review, HIGH finding) — see
    // createProjectAction above for the full rationale. Membership is checked
    // before the slug lookup.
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
    log.error('updateProjectAction failed:', error);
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
  eventId: string,
  projectId: string,
  status: 'ACTIVE' | 'ARCHIVED'
): Promise<ActionResult> {
  try {
    // Event-scoped authorization (#972 round 3 review, HIGH finding) — see
    // createProjectAction above for the full rationale. Membership is checked
    // before the slug lookup.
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
    log.error('setProjectStatusAction failed:', error);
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
    // Event-scoped authorization (#972 round 3 review, HIGH finding) — see
    // createProjectAction above for the full rationale. The membership check
    // uses the caller-supplied event id so it is the first await; the slug
    // lookup below only confirms that id.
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
    log.error('createTaskAction failed:', error);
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
    // Event-scoped authorization (#972 round 3 review, HIGH finding) — see
    // createProjectAction above for the full rationale. The membership check
    // uses the caller-supplied event id so it is the first await; the slug
    // lookup below only confirms that id.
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

    // `updatedAt` from this exact write is captured (round 10 review, MEDIUM
    // finding) as the stable idempotency-key anchor for the notifications
    // below — NOT `Date.now()`, which made two calls for the identical
    // transition produce different keys.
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
    log.error('updateTaskAction failed:', error);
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
    // Event-scoped authorization (#972 round 3 review, HIGH finding) — see
    // createProjectAction above for the full rationale. The membership check
    // uses the caller-supplied event id so it is the first await; the slug
    // lookup below only confirms that id.
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    // Read-then-delete inside ONE SERIALIZABLE transaction (round 2 review,
    // BLOCKER 1b): a plain pre-read + separate delete left a window where an
    // in-flight UploadThing callback (also SERIALIZABLE — see
    // src/app/api/uploadthing/core.ts) could insert a new attachment row
    // AFTER the read but BEFORE the task delete's cascade removed it,
    // orphaning that file's provider copy forever with no record of its
    // key. Postgres SSI detects the resulting read-write conflict between
    // "read attachments for this task" (here) and "insert an attachment
    // for this task" (the callback) and aborts one side for retry, so the
    // key list this transaction commits with is always the true, final set.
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
    });

    if (!outcome.ok) {
      return { success: false, error: outcome.error };
    }

    // Attachment rows were cascade-deleted with the task; delete the
    // provider copies too (#972 review finding 2). Best-effort with logged
    // failure (finding 1 in round 2 makes that failure real, not assumed).
    await deleteUploadThingFiles(outcome.fileKeys).catch(() => undefined);

    refreshProjectBoard(slug, outcome.projectId);
    return { success: true };
  } catch (error) {
    log.error('deleteTaskAction failed:', error);
    const isSerializationConflict =
      error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034';
    return {
      success: false,
      error: isSerializationConflict
        ? 'Someone else changed this task at the same moment — refresh and try again'
        : error instanceof Error
          ? error.message
          : 'Failed to delete task',
    };
  }
}

/**
 * Board drag-and-drop persistence. Takes the caller's proposed ordering of
 * the destination column (including the moved task) but does NOT trust it
 * as complete — a filtered view (e.g. "My tasks") only ever sees a SUBSET of
 * a column, and blindly rebalancing just that subset would silently strand
 * every hidden sibling's `sortOrder`, corrupting the column (caught in
 * cross-vendor review). Everything (the re-read of `moved`'s prior state,
 * the ground-truth column-membership check, and the writes) happens inside
 * one {@link withSerializableRetry} transaction — a plain READ COMMITTED
 * transaction (the Postgres default) still let two concurrent moves into
 * the SAME destination column both pass the membership check before either
 * wrote, corrupting `sortOrder` (a second cross-vendor review round caught
 * this); Postgres's SERIALIZABLE isolation detects that write-write
 * conflict and aborts one side with a retryable error instead, which
 * {@link withSerializableRetry} retries up to 2 more times before giving up.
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
    // Event-scoped authorization (#972 round 3 review, HIGH finding) — see
    // createProjectAction above for the full rationale. The membership check
    // uses the caller-supplied event id so it is the first await; the slug
    // lookup below only confirms that id.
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

      // Capture the moved task's own update result (round 10 review, MEDIUM
      // finding) — its `updatedAt` is the stable idempotency-key anchor the
      // BLOCKED-transition notification below needs, in place of the
      // previous `Date.now()` (which made every call's key unique even for
      // the identical transition).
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
    });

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

    // Board drag-and-drop is the primary way tasks reach BLOCKED, but only
    // updateTaskAction's dedicated form fired the blocked-transition
    // notification — a task dragged straight into the BLOCKED column here
    // never notified its assignee (round 2 review, HIGH finding). Fire the
    // same best-effort path the dedicated action uses whenever this move IS
    // the transition into BLOCKED.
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
    log.error('moveTaskAction failed:', error);
    const isSerializationConflict =
      error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034';
    return {
      success: false,
      error: isSerializationConflict
        ? 'Someone else moved a task in this column at the same moment — refresh and try again'
        : error instanceof Error
          ? error.message
          : 'Failed to move task',
    };
  }
}

// ─── Team members ───────────────────────────────────────────────────────────
//
// #972 round 3 review, HIGH finding (judgment call): every task/project
// mutation action above was converted to event-scoped `tasks:manage`
// authorization so an event OWNER/ADMIN without site-global admin can use
// the controls requireEventScopedPageAccess already shows them. These two
// actions call requireEventPermission('event:manage', { eventId }). That
// helper still returns the site-admin gate, so they are not event-scoped
// to `tasks:manage` (or any EventMember permission): they grant and revoke
// EventMember ROLE membership itself — i.e. they decide who counts as an
// event OWNER/ADMIN in the first place. Event-scoping "who can add/remove
// team members" to the very role it grants would let an event OWNER
// promote themselves or others, or remove another OWNER, which is a
// materially bigger authorization-model change than this round's scope
// (closing a page/action authority mismatch for task and project
// mutations). No existing EventMemberRole/AuthzAction in src/lib/authz.ts
// or src/lib/event-member.ts models "who may change membership" as
// anything other than site-admin, so leaving this site-admin-only
// preserves the current (narrower, safer) authority rather than guessing
// at a new permission boundary. Revisit only as a deliberate, reviewed
// decision about the team-management authorization model. #370 names the
// event on the call. Access is unchanged.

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
    log.error('addTeamMemberAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to add team member',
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
    const result = await removeEventTeamMember({
      eventId: event.id,
      email,
      memberId: typeof memberId === 'string' && memberId ? memberId : undefined,
      actorId: adminId,
    });
    if (!result.ok) {
      return { success: false, error: result.error };
    }

    revalidatePath(`/organizer/events/${slug}/projects/team`);
    revalidatePath('/organizer/admin/users');
    return { success: true };
  } catch (error) {
    log.error('removeTeamMemberAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to remove team member',
    };
  }
}
