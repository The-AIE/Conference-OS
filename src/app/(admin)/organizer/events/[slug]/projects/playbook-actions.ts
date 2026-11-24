'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
  LEGACY_ORGANIZER_PLAN_EVENT_START,
  LEGACY_ORGANIZER_PLAN_PLAYBOOK_ID,
  LEGACY_ORGANIZER_PLAN_SOURCE_KEY,
} from '@/lib/organizer-plan-import-core';
import {
  loadLiveFigureSnapshot,
  materializeEventPlan,
  parsePlanSectionsJson,
  sectionIdForTask,
} from '@/lib/event-plan-server';
import {
  curatedPlanSourceKey,
  curatedSupersededPairs,
  parsePlaybookFigures,
} from '@/lib/project-template-defaults';
import {
  anchorUtcMidnight,
  buildAnchoredPlaybookPlan,
  deriveTemplateItemsFromProject,
  parseProjectTemplateItems,
} from '@/lib/project-template-core';
import type { Prisma } from '@prisma/client';
import {
  STALE_REANCHOR_PLAN_ERROR,
  UNPROVENANCED_REANCHOR_ERROR,
  buildReanchorProposal,
  hashReanchorProposal,
  type ReanchorProposal,
} from '@/lib/project-reanchor-core';
import { toUtcDateOnly } from '@/lib/project-template-core';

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
      select: {
        id: true,
        name: true,
        description: true,
        itemsJson: true,
        sectionsJson: true,
        figuresJson: true,
      },
    });
    if (!template) {
      return { success: false, error: 'Playbook template not found' };
    }

    const parsed = parseProjectTemplateItems(template.itemsJson);
    if (!parsed.ok) {
      return { success: false, error: parsed.error };
    }

    // This id is one legacy template that only exists in older databases.
    // It keeps its source key so projects already imported from it stay guarded.
    const sourceKey =
      template.id === LEGACY_ORGANIZER_PLAN_PLAYBOOK_ID
        ? LEGACY_ORGANIZER_PLAN_SOURCE_KEY
        : curatedPlanSourceKey(template.id);
    if (sourceKey) {
      const existingPlan = await prisma.eventPlan.findUnique({
        where: {
          eventId_sourceKey: { eventId: event.id, sourceKey },
        },
        select: { id: true },
      });
      if (existingPlan) {
        return {
          success: false,
          error:
            'This plan of record is already imported for this event. Open that project instead of importing again.',
        };
      }
    }

    const planAnchor =
      template.id === LEGACY_ORGANIZER_PLAN_PLAYBOOK_ID
        ? LEGACY_ORGANIZER_PLAN_EVENT_START
        : event.startDate;
    const plan = buildAnchoredPlaybookPlan(parsed.items, planAnchor);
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

    const sectionsParsed = parsePlanSectionsJson(template.sectionsJson);
    const figuresParsed = parsePlaybookFigures(template.figuresJson);
    const sectionsDeclared =
      template.sectionsJson != null &&
      !(
        Array.isArray(template.sectionsJson) &&
        template.sectionsJson.length === 0
      );
    const figuresDeclared =
      template.figuresJson != null &&
      !(
        Array.isArray(template.figuresJson) && template.figuresJson.length === 0
      );
    if (sectionsDeclared && !sectionsParsed.ok) {
      return {
        success: false,
        error: `Playbook plan sections are invalid: ${sectionsParsed.error}`,
      };
    }
    if (figuresDeclared && !figuresParsed.ok) {
      return {
        success: false,
        error: `Playbook plan figures are invalid: ${figuresParsed.error}`,
      };
    }
    const figureSpecs = figuresParsed.ok ? figuresParsed.figures : [];
    const snapshot =
      sectionsParsed.ok && sectionsParsed.sections.length > 0
        ? await loadLiveFigureSnapshot(event.id)
        : null;
    const appliedAnchor = anchorUtcMidnight(planAnchor) ?? event.startDate;

    const result = await withSerializableRetry(async (tx) => {
      const project = await tx.project.create({
        data: {
          eventId: event.id,
          name: projectName,
          description: projectDescription,
          color,
          templateId: template.id,
          playbookAppliedAnchorAt: appliedAnchor,
          createdByClerkId: actorId,
        },
        select: { id: true },
      });

      let sectionIdByNumber = new Map<string, string>();
      if (
        sectionsParsed.ok &&
        sectionsParsed.sections.length > 0 &&
        snapshot
      ) {
        // Counted inside the transaction so serializable isolation covers
        // it - two concurrent imports for the same event must not both
        // observe 0 and both mark themselves as the plan of record.
        const ofRecordCount = await tx.eventPlan.count({
          where: { eventId: event.id, isOfRecord: true },
        });
        const materialized = await materializeEventPlan({
          tx,
          eventId: event.id,
          projectId: project.id,
          name: projectName,
          actorId,
          sourceKey,
          anchorAt: appliedAnchor,
          markOfRecord: ofRecordCount === 0,
          sections: sectionsParsed.sections,
          figures: figureSpecs,
          snapshot,
        });
        sectionIdByNumber = materialized.sectionIdByNumber;
      }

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
      const taskIdBySourceNumber = new Map<number, string>();
      for (const task of plan.tasks) {
        const milestoneId = task.milestone
          ? milestoneIdByName.get(task.milestone) ?? null
          : null;
        const row = await tx.projectTask.create({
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
            sectionId: sectionIdForTask(task, sectionIdByNumber),
            sourceNumber: task.sourceNumber,
          },
          select: { id: true, sourceNumber: true },
        });
        if (row.sourceNumber != null) {
          taskIdBySourceNumber.set(row.sourceNumber, row.id);
        }
        sortOrder += 1;
      }

      for (const pair of curatedSupersededPairs(template.id)) {
        const successorId = taskIdBySourceNumber.get(pair.sourceNumber);
        if (!successorId) continue;
        await tx.projectTask.create({
          data: {
            eventId: event.id,
            projectId: project.id,
            milestoneId: pair.milestone
              ? milestoneIdByName.get(pair.milestone) ?? null
              : null,
            title: pair.title,
            description: pair.description || null,
            status: 'TODO',
            priority: pair.priority === 'HIGH' || pair.priority === 'LOW'
              ? pair.priority
              : 'MEDIUM',
            createdByClerkId: actorId,
            sortOrder,
            tags: ['superseded'],
            playbookGenerated: true,
            sectionId: pair.sectionNumber
              ? sectionIdByNumber.get(pair.sectionNumber) ?? null
              : null,
            sourceNumber: pair.sourceNumber,
            supersededById: successorId,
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
 * Save-as-template from an existing project (#1443, reverse direction).
 *
 * Derives portable T-offset template items from a project's current tasks +
 * milestones (relative to the event start date), validates them through the
 * same {@link parseProjectTemplateItems} guard the create path uses, and
 * persists a new `ProjectTemplate` that then appears in the New-from-Playbook
 * picker. Undated tasks are skipped and reported — never guessed.
 */
export async function saveProjectAsTemplateAction(
  slug: string,
  eventId: string,
  projectId: string,
  input: { name?: string; description?: string }
): Promise<
  ActionResult<{
    templateId: string;
    templateName: string;
    taskCount: number;
    milestoneCount: number;
    skippedUndated: number;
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

    // Template write is an organizer action; same gate as create-from-Playbook.
    const access = await requireEventMemberAction(event.id, 'tasks:manage');
    if (!access) {
      return { success: false, error: 'Not authorized for this event' };
    }
    const actorId = access.clerkUserId;

    if (!event.startDate) {
      return {
        success: false,
        error:
          'This event has no start date. Set the event start date before saving a project as a Playbook template so T-offsets can be computed.',
      };
    }

    const name = input.name?.trim();
    if (!name) {
      return { success: false, error: 'Give the template a name' };
    }

    const project = await prisma.project.findFirst({
      where: { id: projectId, eventId: event.id },
      select: { id: true, name: true, description: true },
    });
    if (!project) {
      return { success: false, error: 'Project not found' };
    }

    const [tasks, milestones] = await Promise.all([
      prisma.projectTask.findMany({
        where: { projectId: project.id },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: {
          title: true,
          description: true,
          priority: true,
          milestoneId: true,
          startAt: true,
          dueAt: true,
        },
      }),
      prisma.projectMilestone.findMany({
        where: { projectId: project.id },
        select: { id: true, name: true },
      }),
    ]);

    const derived = deriveTemplateItemsFromProject(
      tasks,
      milestones,
      event.startDate
    );
    if (!derived.ok) {
      return { success: false, error: derived.error };
    }

    // Re-validate through the canonical guard (item/title/offset caps) before
    // write — the exact gate the create path enforces on read.
    const parsed = parseProjectTemplateItems(derived.items);
    if (!parsed.ok) {
      return { success: false, error: parsed.error };
    }

    const milestoneCount = new Set(
      parsed.items
        .map((item) => item.milestone)
        .filter((m): m is string => Boolean(m))
    ).size;

    const description =
      input.description?.trim() || project.description || null;

    const template = await prisma.projectTemplate.create({
      data: {
        name: name.slice(0, 160),
        description,
        itemsJson: parsed.items,
        createdByClerkId: actorId,
      },
      select: { id: true, name: true },
    });

    revalidatePath(`/organizer/events/${slug}/projects`);
    return {
      success: true,
      data: {
        templateId: template.id,
        templateName: template.name,
        taskCount: parsed.items.length,
        milestoneCount,
        skippedUndated: derived.skippedUndated,
      },
    };
  } catch (error) {
    log.error('saveProjectAsTemplateAction failed:', error);
    return { success: false, error: 'Failed to save project as template' };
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
  /** True when the project has no stored applied-anchor. Never silent. */
  needsBaseline: boolean;
  baselineTaskIds: string[];
  baselineMilestoneIds: string[];
  /** SHA-256 of the anchors + baseline ids + reviewed current timestamps + write set; apply refuses if this no longer matches. */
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
    needsBaseline: proposal.needsBaseline,
    baselineTaskIds: [...proposal.baselineTaskIds],
    baselineMilestoneIds: [...proposal.baselineMilestoneIds],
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

function utcDayOf(value: Date | string | null | undefined): string | null {
  if (value == null || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return toUtcDateOnly(d);
}

/**
 * Pin the event start date for the rest of the SERIALIZABLE transaction.
 * A plain findUnique does not hold a row lock; a concurrent date change
 * could otherwise slip between proposal and project writes.
 */
async function lockEventStartDate(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  eventId: string,
  slug: string
): Promise<{ id: string; slug: string; startDate: Date } | null> {
  const rows = await tx.$queryRaw<
    Array<{ id: string; slug: string; startDate: Date }>
  >`
    SELECT id, slug, "startDate"
    FROM "Event"
    WHERE id = ${eventId} AND slug = ${slug}
    FOR UPDATE
  `;
  return rows[0] ?? null;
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
      hasPlaybookProvenance: boolean;
      reanchorEventStart: string | Date;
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

  // Mirror the anchor import used. A project from this legacy template
  // (the id only exists in older databases) was pinned to
  // LEGACY_ORGANIZER_PLAN_EVENT_START, not this event's own startDate, so
  // comparing drift against event.startDate here would flag it as
  // permanently drifted the moment the two differ.
  const reanchorEventStart =
    project.templateId === LEGACY_ORGANIZER_PLAN_PLAYBOOK_ID
      ? LEGACY_ORGANIZER_PLAN_EVENT_START
      : event.startDate;
  const proposal = buildReanchorProposal(
    parsed.items,
    reanchorEventStart,
    tasks,
    milestones,
    project.playbookAppliedAnchorAt
  );
  if (!proposal) {
    return { ok: false, error: 'Could not compute re-anchored dates.' };
  }

  const hasPlaybookProvenance =
    tasks.some((t) => t.playbookGenerated === true) ||
    milestones.some((m) => m.playbookGenerated === true);

  return {
    ok: true,
    proposal,
    event: { id: event.id, slug: event.slug, startDate: event.startDate },
    projectName: project.name,
    projectId: project.id,
    hasPlaybookProvenance,
    reanchorEventStart,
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
 * proposal inside the SERIALIZABLE transaction (event row locked) and
 * refuses if the hash from preview no longer matches. A legacy project
 * with no stored anchor and no Playbook-generated rows is refused, not
 * title-matched into provenance. Completed and retitled items are never
 * moved. The activity write is in the same transaction as the mutation;
 * a failed audit rolls the dates back.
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
      const locked = await lockEventStartDate(tx, eventId, slug);
      if (!locked) {
        return { kind: 'error' as const, error: 'Event not found' };
      }
      if (!locked.startDate) {
        return {
          kind: 'error' as const,
          error:
            'This event has no start date, so Playbook dates cannot be re-anchored.',
        };
      }

      const computed = await computeReanchorProposal(
        tx,
        slug,
        eventId,
        projectId
      );
      if (!computed.ok) {
        return { kind: 'error' as const, error: computed.error };
      }
      const { proposal, event, projectName, hasPlaybookProvenance, reanchorEventStart } =
        computed;
      // reanchorEventStart is a Date only for the live-event-start case.
      // A legacy organizer-plan project's fixed string anchor can never race
      // with a concurrent event-date write, so this staleness check does
      // not apply to it. The hash comparison below still covers a stale
      // preview for every project.
      const lockedDay = utcDayOf(locked.startDate);
      if (reanchorEventStart instanceof Date && lockedDay !== proposal.eventStartDay) {
        return { kind: 'error' as const, error: STALE_REANCHOR_PLAN_ERROR };
      }
      const currentHash = hashReanchorProposal(proposal);
      if (currentHash !== expectedHash) {
        return { kind: 'error' as const, error: STALE_REANCHOR_PLAN_ERROR };
      }
      if (proposal.needsBaseline && !hasPlaybookProvenance) {
        return {
          kind: 'error' as const,
          error: UNPROVENANCED_REANCHOR_ERROR,
        };
      }
      if (!proposal.drifted) {
        // Never write provenance (applied-anchor or playbookGenerated)
        // on a path that reports zero shifts.
        return {
          kind: 'ok' as const,
          shiftedTasks: 0,
          shiftedMilestones: 0,
          wroteDates: false,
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
      // Legacy organizer-plan projects stay pinned to their fixed anchor
      // here too. This id is one legacy template that only exists in older
      // databases. Writing event.startDate instead would make the next
      // preview/apply cycle see permanent drift again
      // (see computeReanchorProposal).
      const appliedAnchor = anchorUtcMidnight(reanchorEventStart) ?? event.startDate;
      await tx.project.update({
        where: { id: projectId },
        data: { playbookAppliedAnchorAt: appliedAnchor },
      });

      // reanchorEventStart is a Date only when this project tracks the live
      // event start. A legacy organizer-plan project's fixed anchor is not
      // the event start, and saying so would persist a false audit record.
      const anchorLabel = reanchorEventStart instanceof Date ? 'event start' : 'Playbook anchor';
      const recorded = await recordActivity(
        {
          eventId: event.id,
          name: ACTIVITY_EVENT_NAMES.projectReanchored,
          summary: `Project "${projectName}" re-anchored to ${anchorLabel} ${appliedAnchor
            .toISOString()
            .slice(0, 10)}`,
          subject: { kind: 'project', id: projectId },
          fields: {
            projectId,
            shiftedTasks: proposal.taskChanges.length,
            shiftedMilestones: proposal.milestoneChanges.length,
            keptDoneCount: proposal.keptDoneCount,
            keptUnmatchedCount: proposal.keptUnmatchedCount,
            proposalHash: expectedHash,
            appliedAnchorDay: proposal.eventStartDay,
            needsBaseline: proposal.needsBaseline,
            baselineTaskIds: proposal.baselineTaskIds,
            baselineMilestoneIds: proposal.baselineMilestoneIds,
          },
          actorType: 'HUMAN',
          actorId,
        },
        tx
      );
      if (!recorded.ok) {
        throw new Error(recorded.error);
      }

      return {
        kind: 'ok' as const,
        shiftedTasks: proposal.taskChanges.length,
        shiftedMilestones: proposal.milestoneChanges.length,
        wroteDates: true,
      };
    });

    if (txResult.kind === 'error') {
      return { success: false, error: txResult.error };
    }

    if (txResult.wroteDates) {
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
