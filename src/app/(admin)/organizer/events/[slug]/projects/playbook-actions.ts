'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Production Hub Playbook (#973): create a project + milestones + tasks
 * from a ProjectTemplate in one transaction, anchored to the event start.
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import { requireEventMemberAction } from '@/lib/event-member';
import { recordActivity } from '@/lib/activity-write-server';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import { withSerializableRetry } from '@/lib/prisma-retry';
import {
  buildAnchoredPlaybookPlan,
  parseProjectTemplateItems,
} from '@/lib/project-template-core';
import type { Prisma } from '@prisma/client';
import { stampLegacyPlaybookBaseline } from '@/lib/playbook-reanchor-persist';
import {
  STALE_REANCHOR_PLAN_ERROR,
  buildReanchorProposal,
  hashReanchorProposal,
  type ReanchorProposal,
} from '@/lib/project-reanchor-core';

const log = createLogger("slug-projects-playbook-actions");

interface ActionResult<T = undefined> {
  success: boolean;
  error?: string;
  data?: T;
}

export type CreateFromPlaybookInput = {
  templateId: string;
  /** Optional override; defaults to template name. */
  projectName?: string;
  projectDescription?: string;
  color?: string;
};

/**
 * Create a project from a Playbook template.
 * Fails closed when the event has no startDate (clear message, no crash).
 */
export async function createProjectFromPlaybookAction(
  slug: string,
  eventId: string,
  input: CreateFromPlaybookInput
): Promise<ActionResult<{ id: string; taskCount: number; milestoneCount: number }>> {
  try {
    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true, slug: true, name: true, startDate: true },
    });
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    const access = await requireEventMemberAction(event.id, 'tasks:manage');
    if (!access) {
      return { success: false, error: 'Not authorized for this event' };
    }
    const actorId = access.clerkUserId;

    if (!event.startDate) {
      return {
        success: false,
        error:
          'This event has no start date. Set the event start date before creating a project from a Playbook so T-offsets can be computed.',
      };
    }

    const templateId = input.templateId?.trim();
    if (!templateId) {
      return { success: false, error: 'Choose a Playbook template' };
    }

    const template = await prisma.projectTemplate.findUnique({
      where: { id: templateId },
      select: { id: true, name: true, description: true, itemsJson: true },
    });
    if (!template) {
      return { success: false, error: 'Playbook template not found' };
    }

    const parsed = parseProjectTemplateItems(template.itemsJson);
    if (!parsed.ok) {
      return { success: false, error: parsed.error };
    }

    const plan = buildAnchoredPlaybookPlan(parsed.items, event.startDate);
    if (!plan) {
      return {
        success: false,
        error:
          'Could not compute dates from the event start date. Check that the start date is valid.',
      };
    }

    const projectName =
      (input.projectName?.trim() || template.name).slice(0, 160) || template.name;
    const projectDescription =
      input.projectDescription?.trim() ||
      template.description ||
      null;
    const color = input.color?.trim() || null;

    const result = await withSerializableRetry(async (tx) => {
      const project = await tx.project.create({
        data: {
          eventId: event.id,
          name: projectName,
          description: projectDescription,
          color,
          templateId: template.id,
          playbookAppliedAnchorAt: event.startDate,
          createdByClerkId: actorId,
        },
        select: { id: true },
      });

      const milestoneIdByName = new Map<string, string>();
      for (const m of plan.milestones) {
        const row = await tx.projectMilestone.create({
          data: {
            projectId: project.id,
            name: m.name,
            dueAt: m.dueAt,
            status: 'OPEN',
            sortOrder: m.sortOrder,
            playbookGenerated: true,
          },
          select: { id: true, name: true },
        });
        milestoneIdByName.set(row.name, row.id);
      }

      let sortOrder = 0;
      for (const task of plan.tasks) {
        const milestoneId = task.milestone
          ? milestoneIdByName.get(task.milestone) ?? null
          : null;
        await tx.projectTask.create({
          data: {
            eventId: event.id,
            projectId: project.id,
            milestoneId,
            title: task.title,
            description: task.description,
            status: 'TODO',
            priority: task.priority,
            startAt: task.startAt,
            dueAt: task.dueAt,
            createdByClerkId: actorId,
            sortOrder,
            tags: [],
            playbookGenerated: true,
          },
        });
        sortOrder += 1;
      }

      return project;
    });

    await recordActivity({
      eventId: event.id,
      name: ACTIVITY_EVENT_NAMES.projectCreated,
      summary: `Project "${projectName}" created from Playbook`,
      subject: { kind: 'project', id: result.id },
      fields: {
        projectId: result.id,
        templateId: template.id,
        taskCount: plan.taskCount,
        milestoneCount: plan.milestoneCount,
      },
      actorType: 'HUMAN',
      actorId,
    });

    revalidatePath(`/organizer/events/${slug}/projects`);
    return {
      success: true,
      data: {
        id: result.id,
        taskCount: plan.taskCount,
        milestoneCount: plan.milestoneCount,
      },
    };
  } catch (error) {
    log.error('createProjectFromPlaybookAction failed:', error);
    return {
      success: false,
      error: 'Failed to create from Playbook',
    };
  }
}

/**
 * Preview plan for the Playbook modal (server-side so itemsJson stays private
 * until chosen — also re-validates template existence).
 */
export async function previewPlaybookAction(
  slug: string,
  eventId: string,
  templateId: string
): Promise<
  ActionResult<{
    templateName: string;
    taskCount: number;
    milestoneCount: number;
    hasEventStart: boolean;
    eventStartDate: string | null;
    milestones: Array<{
      name: string;
      dueAt: string;
      dueOffsetDays: number;
      taskCount: number;
    }>;
    tasks: Array<{
      title: string;
      milestone: string | null;
      dueAt: string;
      dueOffsetDays: number;
      priority: string;
    }>;
  }>
> {
  try {
    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true, startDate: true },
    });
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    const access = await requireEventMemberAction(event.id, 'tasks:view');
    if (!access) {
      return { success: false, error: 'Not authorized for this event' };
    }

    const template = await prisma.projectTemplate.findUnique({
      where: { id: templateId.trim() },
      select: { name: true, itemsJson: true },
    });
    if (!template) {
      return { success: false, error: 'Playbook template not found' };
    }

    const parsed = parseProjectTemplateItems(template.itemsJson);
    if (!parsed.ok) {
      return { success: false, error: parsed.error };
    }

    const eventStartDate = event.startDate
      ? event.startDate.toISOString().slice(0, 10)
      : null;

    if (!event.startDate) {
      return {
        success: true,
        data: {
          templateName: template.name,
          taskCount: parsed.items.length,
          milestoneCount: 0,
          hasEventStart: false,
          eventStartDate: null,
          milestones: [],
          tasks: [],
        },
      };
    }

    const plan = buildAnchoredPlaybookPlan(parsed.items, event.startDate);
    if (!plan) {
      return { success: false, error: 'Could not compute Playbook dates' };
    }

    return {
      success: true,
      data: {
        templateName: template.name,
        taskCount: plan.taskCount,
        milestoneCount: plan.milestoneCount,
        hasEventStart: true,
        eventStartDate,
        milestones: plan.milestones.map((m) => ({
          name: m.name,
          dueAt: m.dueAt.toISOString().slice(0, 10),
          dueOffsetDays: m.dueOffsetDays,
          taskCount: m.taskCount,
        })),
        tasks: plan.tasks.map((t) => ({
          title: t.title,
          milestone: t.milestone,
          dueAt: t.dueAt.toISOString().slice(0, 10),
          dueOffsetDays: t.dueOffsetDays,
          priority: t.priority,
        })),
      },
    };
  } catch (error) {
    log.error('previewPlaybookAction failed:', error);
    return {
      success: false,
      error: 'Preview failed',
    };
  }
}

// ─── Re-anchoring (#973 AC: explicit user choice, no silent moves) ─────────

export type ReanchorPreviewData = {
  eventStartDate: string;
  appliedAnchorDay: string | null;
  /** SHA-256 of the anchors + reviewed current timestamps + write set; apply refuses if this no longer matches. */
  proposalHash: string;
  taskChanges: Array<{
    id: string;
    title: string;
    currentStartDay: string | null;
    newStartDay: string;
    currentDueDay: string | null;
    newDueDay: string;
  }>;
  milestoneChanges: Array<{
    id: string;
    name: string;
    currentDueDay: string | null;
    newDueDay: string;
  }>;
  keptDoneCount: number;
  keptUnmatchedCount: number;
  unchangedCount: number;
};

type ReanchorStore = Pick<
  Prisma.TransactionClient,
  'event' | 'project' | 'projectTask' | 'projectMilestone'
>;

function toPreviewData(proposal: ReanchorProposal): ReanchorPreviewData {
  return {
    eventStartDate: proposal.eventStartDay,
    appliedAnchorDay: proposal.appliedAnchorDay,
    proposalHash: hashReanchorProposal(proposal),
    taskChanges: proposal.taskChanges.map((c) => ({
      id: c.id,
      title: c.title,
      currentStartDay: c.currentStartDay,
      newStartDay: c.newStartDay,
      currentDueDay: c.currentDueDay,
      newDueDay: c.newDueDay,
    })),
    milestoneChanges: proposal.milestoneChanges.map((c) => ({
      id: c.id,
      name: c.name,
      currentDueDay: c.currentDueDay,
      newDueDay: c.newDueDay,
    })),
    keptDoneCount: proposal.keptDoneCount,
    keptUnmatchedCount: proposal.keptUnmatchedCount,
    unchangedCount: proposal.unchangedCount,
  };
}

/**
 * Recompute the re-anchor proposal from `db`. Preview reads through prisma;
 * apply reads through the SERIALIZABLE transaction client so an event-date
 * change between proposal and commit cannot write dates for a stale anchor.
 */
async function computeReanchorProposal(
  db: ReanchorStore,
  slug: string,
  eventId: string,
  projectId: string
): Promise<
  | {
      ok: true;
      proposal: ReanchorProposal;
      event: { id: string; slug: string; startDate: Date };
      projectName: string;
      projectId: string;
    }
  | { ok: false; error: string }
> {
  const event = await db.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, startDate: true },
  });
  if (!event || event.id !== eventId) {
    return { ok: false, error: 'Event not found' };
  }
  if (!event.startDate) {
    return {
      ok: false,
      error: 'This event has no start date, so Playbook dates cannot be re-anchored.',
    };
  }

  const project = await db.project.findFirst({
    where: { id: projectId, eventId: event.id },
    select: {
      id: true,
      name: true,
      templateId: true,
      playbookAppliedAnchorAt: true,
      template: { select: { itemsJson: true } },
    },
  });
  if (!project) {
    return { ok: false, error: 'Project not found' };
  }
  if (!project.templateId || !project.template) {
    return {
      ok: false,
      error: 'This project was not generated from a Playbook template.',
    };
  }

  const parsed = parseProjectTemplateItems(project.template.itemsJson);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }

  const [tasks, milestones] = await Promise.all([
    db.projectTask.findMany({
      where: { projectId: project.id },
      select: {
        id: true,
        title: true,
        status: true,
        startAt: true,
        dueAt: true,
        playbookGenerated: true,
      },
    }),
    db.projectMilestone.findMany({
      where: { projectId: project.id },
      select: {
        id: true,
        name: true,
        status: true,
        dueAt: true,
        playbookGenerated: true,
      },
    }),
  ]);

  const proposal = buildReanchorProposal(
    parsed.items,
    event.startDate,
    tasks,
    milestones,
    project.playbookAppliedAnchorAt
  );
  if (!proposal) {
    return { ok: false, error: 'Could not compute re-anchored dates.' };
  }

  return {
    ok: true,
    proposal,
    event: { id: event.id, slug: event.slug, startDate: event.startDate },
    projectName: project.name,
    projectId: project.id,
  };
}

/**
 * Preview the explicit re-anchor: which incomplete Playbook items would move
 * to match the event's current start date, and what stays put (DONE,
 * retitled, or already correct). Read tier — proposes, never writes.
 */
export async function previewPlaybookReanchorAction(
  slug: string,
  eventId: string,
  projectId: string
): Promise<ActionResult<ReanchorPreviewData>> {
  try {
    const access = await requireEventMemberAction(eventId, 'tasks:view');
    if (!access) {
      return { success: false, error: 'Not authorized for this event' };
    }

    const computed = await computeReanchorProposal(
      prisma,
      slug,
      eventId,
      projectId
    );
    if (!computed.ok) {
      return { success: false, error: computed.error };
    }

    return {
      success: true,
      data: toPreviewData(computed.proposal),
    };
  } catch (error) {
    log.error('previewPlaybookReanchorAction failed:', error);
    return { success: false, error: 'Re-anchor preview failed' };
  }
}

/**
 * Apply the explicit re-anchor the organizer confirmed. Recomputes the
 * proposal inside the SERIALIZABLE transaction and refuses if the hash
 * from preview no longer matches (event date, reviewed current dates, or
 * write set changed). A legacy project with a null stored anchor is
 * baselined (anchor + provenance tags) without reporting false drift.
 * Completed and retitled items are never moved.
 */
export async function applyPlaybookReanchorAction(
  slug: string,
  eventId: string,
  projectId: string,
  proposalHash: string
): Promise<ActionResult<{ shiftedTasks: number; shiftedMilestones: number }>> {
  try {
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) {
      return { success: false, error: 'Not authorized for this event' };
    }
    const actorId = access.clerkUserId;

    const expectedHash = typeof proposalHash === 'string' ? proposalHash.trim() : '';
    if (!expectedHash) {
      return { success: false, error: STALE_REANCHOR_PLAN_ERROR };
    }

    const txResult = await withSerializableRetry(async (tx) => {
      const computed = await computeReanchorProposal(
        tx,
        slug,
        eventId,
        projectId
      );
      if (!computed.ok) {
        return { kind: 'error' as const, error: computed.error };
      }
      const { proposal, event, projectName } = computed;
      const currentHash = hashReanchorProposal(proposal);
      if (currentHash !== expectedHash) {
        return { kind: 'error' as const, error: STALE_REANCHOR_PLAN_ERROR };
      }
      if (proposal.needsBaseline) {
        await stampLegacyPlaybookBaseline(tx, {
          projectId,
          eventStartDate: event.startDate,
          taskIds: proposal.baselineTaskIds,
          milestoneIds: proposal.baselineMilestoneIds,
        });
      }
      if (!proposal.drifted) {
        return {
          kind: 'ok' as const,
          shiftedTasks: 0,
          shiftedMilestones: 0,
          event,
          projectName,
          proposal,
          wroteDates: false,
          stampedBaseline: proposal.needsBaseline,
        };
      }

      for (const change of proposal.taskChanges) {
        await tx.projectTask.update({
          where: { id: change.id },
          data: { dueAt: change.newDueAt, startAt: change.newStartAt },
        });
      }
      for (const change of proposal.milestoneChanges) {
        await tx.projectMilestone.update({
          where: { id: change.id },
          data: { dueAt: change.newDueAt },
        });
      }
      await tx.project.update({
        where: { id: projectId },
        data: { playbookAppliedAnchorAt: event.startDate },
      });

      return {
        kind: 'ok' as const,
        shiftedTasks: proposal.taskChanges.length,
        shiftedMilestones: proposal.milestoneChanges.length,
        event,
        projectName,
        proposal,
        wroteDates: true,
        stampedBaseline: proposal.needsBaseline,
      };
    });

    if (txResult.kind === 'error') {
      return { success: false, error: txResult.error };
    }

    if (txResult.wroteDates) {
      try {
        await recordActivity({
          eventId: txResult.event.id,
          name: ACTIVITY_EVENT_NAMES.projectReanchored,
          summary: `Project "${txResult.projectName}" re-anchored to event start ${txResult.event.startDate
            .toISOString()
            .slice(0, 10)}`,
          subject: { kind: 'project', id: projectId },
          fields: {
            projectId,
            shiftedTasks: txResult.shiftedTasks,
            shiftedMilestones: txResult.shiftedMilestones,
            keptDoneCount: txResult.proposal.keptDoneCount,
            keptUnmatchedCount: txResult.proposal.keptUnmatchedCount,
            proposalHash: expectedHash,
            appliedAnchorDay: txResult.proposal.eventStartDay,
          },
          actorType: 'HUMAN',
          actorId,
        });
      } catch (activityError) {
        // The date writes committed above. A failed feed write must not
        // report the re-anchor itself as failed — the organizer would
        // retry an operation that already happened.
        log.error(
          'applyPlaybookReanchorAction: activity record failed after commit:',
          activityError
        );
      }
      revalidatePath(`/organizer/events/${slug}/projects`);
      revalidatePath(`/organizer/events/${slug}/projects/${projectId}`);
    } else if (txResult.stampedBaseline) {
      revalidatePath(`/organizer/events/${slug}/projects`);
      revalidatePath(`/organizer/events/${slug}/projects/${projectId}`);
    }

    return {
      success: true,
      data: {
        shiftedTasks: txResult.shiftedTasks,
        shiftedMilestones: txResult.shiftedMilestones,
      },
    };
  } catch (error) {
    log.error('applyPlaybookReanchorAction failed:', error);
    return { success: false, error: 'Failed to re-anchor Playbook dates' };
  }
}
