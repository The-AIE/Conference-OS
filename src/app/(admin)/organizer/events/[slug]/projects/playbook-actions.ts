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
import {
  buildReanchorProposal,
  reanchorProposalFingerprint,
  type ReanchorProposal,
} from '@/lib/project-reanchor-core';
import type { Prisma } from '@prisma/client';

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
  /**
   * Write-set fingerprint of exactly this proposal. Apply requires it and
   * refuses when the recomputed proposal no longer matches, so the
   * organizer never confirms rows they did not see.
   */
  fingerprint: string;
  taskChanges: Array<{
    id: string;
    title: string;
    currentDueDay: string | null;
    newDueDay: string;
    currentStartDay: string | null;
    newStartDay: string;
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

/** Stable marker the banner uses to detect a stale-proposal refusal. */
const STALE_REANCHOR_ERROR =
  'The schedule changed since you reviewed it, so nothing was moved. Review the updated proposal and confirm again.';

/**
 * The subset of the Prisma client the proposal computation reads through.
 * Structural, so it accepts both the root client (preview) and the
 * serializable transaction client (apply) — apply's reads MUST happen
 * inside its own transaction or the writes are derived from a snapshot
 * the transaction never validated (stale-schedule class, #1193/#1217).
 */
type ReanchorDb = Pick<
  Prisma.TransactionClient,
  'event' | 'project' | 'projectTask' | 'projectMilestone'
>;

/**
 * Recompute the re-anchor proposal server-side for one template-generated
 * project. Shared by preview and apply so what the organizer confirms is
 * exactly what apply re-derives — apply never trusts client-sent rows.
 */
async function computeReanchorProposal(
  db: ReanchorDb,
  slug: string,
  eventId: string,
  projectId: string
): Promise<
  | {
      ok: true;
      proposal: ReanchorProposal;
      event: { id: string; slug: string; startDate: Date };
      projectName: string;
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
      select: { id: true, title: true, status: true, startAt: true, dueAt: true },
    }),
    db.projectMilestone.findMany({
      where: { projectId: project.id },
      select: { id: true, name: true, status: true, dueAt: true },
    }),
  ]);

  const proposal = buildReanchorProposal(
    parsed.items,
    event.startDate,
    tasks,
    milestones
  );
  if (!proposal) {
    return { ok: false, error: 'Could not compute re-anchored dates.' };
  }

  return {
    ok: true,
    proposal,
    event: { id: event.id, slug: event.slug, startDate: event.startDate },
    projectName: project.name,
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

    const { proposal, event } = computed;
    return {
      success: true,
      data: {
        eventStartDate: event.startDate.toISOString().slice(0, 10),
        fingerprint: reanchorProposalFingerprint(proposal),
        taskChanges: proposal.taskChanges.map((c) => ({
          id: c.id,
          title: c.title,
          currentDueDay: c.currentDueDay,
          newDueDay: c.newDueDay,
          currentStartDay: c.currentStartDay,
          newStartDay: c.newStartDay,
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
      },
    };
  } catch (error) {
    log.error('previewPlaybookReanchorAction failed:', error);
    return { success: false, error: 'Re-anchor preview failed' };
  }
}

/**
 * Apply the explicit re-anchor the organizer confirmed. The proposal is
 * recomputed INSIDE the serializable transaction (reads and writes in one
 * consistent snapshot — never from a pre-transaction read), and the writes
 * happen only when the recomputed write set still fingerprint-matches what
 * the organizer reviewed; otherwise nothing moves and the client is told
 * to re-review. Shifts only incomplete, unambiguously matched items onto
 * the template offsets under the current event start date. Completed and
 * retitled items are never moved (policy: no silent moves, and no moves
 * of finished work at all).
 */
export async function applyPlaybookReanchorAction(
  slug: string,
  eventId: string,
  projectId: string,
  /** Fingerprint from the preview the organizer actually reviewed. */
  expectedFingerprint: string
): Promise<ActionResult<{ shiftedTasks: number; shiftedMilestones: number }>> {
  try {
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) {
      return { success: false, error: 'Not authorized for this event' };
    }
    const actorId = access.clerkUserId;
    if (typeof expectedFingerprint !== 'string' || !expectedFingerprint) {
      return { success: false, error: 'Missing review confirmation' };
    }

    const outcome = await withSerializableRetry(async (tx) => {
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

      if (!proposal.drifted) {
        // Nothing to move any more. If the organizer just reviewed a
        // non-empty proposal, that is a stale confirmation, not a no-op.
        const fingerprint = reanchorProposalFingerprint(proposal);
        if (fingerprint !== expectedFingerprint) {
          return { kind: 'stale' as const };
        }
        return { kind: 'noop' as const };
      }

      const fingerprint = reanchorProposalFingerprint(proposal);
      if (fingerprint !== expectedFingerprint) {
        return { kind: 'stale' as const };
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
      return { kind: 'applied' as const, proposal, event, projectName };
    });

    if (outcome.kind === 'error') {
      return { success: false, error: outcome.error };
    }
    if (outcome.kind === 'stale') {
      return { success: false, error: STALE_REANCHOR_ERROR };
    }
    if (outcome.kind === 'noop') {
      return { success: true, data: { shiftedTasks: 0, shiftedMilestones: 0 } };
    }
    const { proposal, event, projectName } = outcome;

    await recordActivity({
      eventId: event.id,
      name: ACTIVITY_EVENT_NAMES.projectReanchored,
      summary: `Project "${projectName}" re-anchored to event start ${event.startDate
        .toISOString()
        .slice(0, 10)}`,
      subject: { kind: 'project', id: projectId },
      fields: {
        projectId,
        shiftedTasks: proposal.taskChanges.length,
        shiftedMilestones: proposal.milestoneChanges.length,
        keptDoneCount: proposal.keptDoneCount,
        keptUnmatchedCount: proposal.keptUnmatchedCount,
      },
      actorType: 'HUMAN',
      actorId,
    });

    revalidatePath(`/organizer/events/${slug}/projects`);
    revalidatePath(`/organizer/events/${slug}/projects/${projectId}`);
    return {
      success: true,
      data: {
        shiftedTasks: proposal.taskChanges.length,
        shiftedMilestones: proposal.milestoneChanges.length,
      },
    };
  } catch (error) {
    log.error('applyPlaybookReanchorAction failed:', error);
    return { success: false, error: 'Failed to re-anchor Playbook dates' };
  }
}
