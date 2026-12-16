'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Require event membership authorization for every production-plan write, with no default-allow
 * path.
 */

import { boundedErrorFields } from '@/lib/bounded-error-fields';
import { createLogger } from '@/lib/logger';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import { requireEventMemberAction } from '@/lib/event-member';
import {
  isEventPlanDocumentKind,
  ofRecordMarkIsLegal,
  validateTaskSupersession,
} from '@/lib/event-plan-core';
import {
  FIGURE_ACK_UNAVAILABLE,
  FIGURE_ACK_VALUE_MOVED,
  figureIsUnavailable,
  parseFigureBinding,
  resolveFigureBinding,
  type FigureAckFailureCode,
} from '@/lib/event-plan-figure-core';
import { loadLiveFigureSnapshot } from '@/lib/event-plan-server';
import { withSerializableRetry } from '@/lib/prisma-retry';

const log = createLogger('slug-projects-plan-actions');

interface ActionResult<T = undefined> {
  success: boolean;
  error?: string;
  data?: T;
}

export type AcknowledgePlanFigureResult =
  | { success: true; data: { value: number | null } }
  | {
      success: false;
      error: string;
      code?: FigureAckFailureCode;
      data?: { liveValue: number | null };
    };

function isDisplayedFigureValue(
  value: unknown
): value is number | null {
  if (value === null) return true;
  return typeof value === 'number' && Number.isFinite(value);
}

// Mutations below revalidate the project-scoped page (matching
// supersedeTaskAction) when the plan has materialized a project, since
// that's where the plan view actually renders; the list page is the only
// option before a project exists.
function revalidatePlanPaths(slug: string, projectId: string | null) {
  revalidatePath(
    projectId
      ? `/organizer/events/${slug}/projects/${projectId}`
      : `/organizer/events/${slug}/projects`
  );
}

async function gatedEvent(
  slug: string,
  eventId: string,
  action: 'tasks:view' | 'tasks:manage'
) {
  const access = await requireEventMemberAction(eventId, action);
  if (!access) {
    return { ok: false as const, error: 'Not authorized for this event' };
  }
  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
  if (!event || event.id !== eventId) {
    return { ok: false as const, error: 'Event not found' };
  }
  return { ok: true as const, event, access };
}

export async function acknowledgePlanFigureAction(
  slug: string,
  eventId: string,
  planId: string,
  figureId: string,
  displayedValue: number | null
): Promise<AcknowledgePlanFigureResult> {
  try {
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const gate = await gatedEvent(slug, eventId, 'tasks:manage');
    if (!gate.ok) return { success: false, error: gate.error };

    if (!isDisplayedFigureValue(displayedValue)) {
      return { success: false, error: 'Displayed value is required' };
    }

    const figure = await prisma.eventPlanFigure.findFirst({
      where: { id: figureId, plan: { id: planId, eventId: gate.event.id } },
      select: { id: true, bindingJson: true, plan: { select: { projectId: true } } },
    });
    if (!figure) return { success: false, error: 'Figure not found' };

    const parsed = parseFigureBinding(figure.bindingJson);
    if (!parsed.ok) return { success: false, error: parsed.error };

    const snapshot = await loadLiveFigureSnapshot(gate.event.id);
    const resolved = resolveFigureBinding(parsed.binding, snapshot);

    if (figureIsUnavailable(resolved)) {
      return {
        success: false,
        error: 'Figure is unavailable and cannot be acknowledged',
        code: FIGURE_ACK_UNAVAILABLE,
        data: { liveValue: null },
      };
    }

    // Reject null live values before comparing for movement because unset capacity is unacknowledgeable
    // even when it is available. Accepting null equal to null would create an acknowledgment that
    // remains permanently unacked.
    if (resolved.value === null) {
      return {
        success: false,
        error: 'Figure has no live value to acknowledge',
        code: FIGURE_ACK_UNAVAILABLE,
        data: { liveValue: null },
      };
    }

    if (resolved.value !== displayedValue) {
      return {
        success: false,
        error: 'Figure value changed while you were reviewing',
        code: FIGURE_ACK_VALUE_MOVED,
        data: { liveValue: resolved.value },
      };
    }

    await prisma.eventPlanFigure.update({
      where: { id: figure.id },
      data: {
        acknowledgedValue: resolved.value,
        acknowledgedAt: new Date(),
        acknowledgedByClerkId: gate.access.clerkUserId,
      },
    });
    revalidatePlanPaths(slug, figure.plan.projectId);
    return { success: true, data: { value: resolved.value } };
  } catch (error) {
    log.error('acknowledgePlanFigureAction failed:', undefined, boundedErrorFields(error));
    return { success: false, error: 'Failed to acknowledge figure' };
  }
}

export async function markPlanOfRecordAction(
  slug: string,
  eventId: string,
  planId: string
): Promise<ActionResult> {
  try {
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const gate = await gatedEvent(slug, eventId, 'tasks:manage');
    if (!gate.ok) return { success: false, error: gate.error };

    const plans = await prisma.eventPlan.findMany({
      where: { eventId: gate.event.id },
      select: { id: true, isOfRecord: true, projectId: true },
    });
    const legal = ofRecordMarkIsLegal(plans, planId);
    if (!legal.ok) return { success: false, error: legal.error };

    const now = new Date();
    // Determined from inside the transaction, not the pre-transaction
    // `plans` read above: under concurrent marks, a plan that becomes
    // of-record after our read but before our serializable transaction
    // commits would otherwise never get revalidated when we unmark it.
    const affectedProjectIds = new Set<string | null>();
    await withSerializableRetry(async (tx) => {
      const previouslyOfRecord = await tx.eventPlan.findMany({
        where: { eventId: gate.event.id, isOfRecord: true, id: { not: planId } },
        select: { projectId: true },
      });
      await tx.eventPlan.updateMany({
        where: { eventId: gate.event.id, isOfRecord: true, id: { not: planId } },
        data: { isOfRecord: false },
      });
      const target = await tx.eventPlan.update({
        where: { id: planId },
        data: {
          isOfRecord: true,
          ofRecordAt: now,
          ofRecordByClerkId: gate.access.clerkUserId,
        },
        select: { projectId: true },
      });
      affectedProjectIds.add(target.projectId);
      for (const p of previouslyOfRecord) affectedProjectIds.add(p.projectId);
    });
    for (const projectId of affectedProjectIds) {
      revalidatePlanPaths(slug, projectId);
    }
    return { success: true };
  } catch (error) {
    log.error('markPlanOfRecordAction failed:', undefined, boundedErrorFields(error));
    return { success: false, error: 'Failed to mark plan of record' };
  }
}

export async function supersedeTaskAction(
  slug: string,
  eventId: string,
  projectId: string,
  taskId: string,
  successorId: string
): Promise<ActionResult> {
  try {
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const gate = await gatedEvent(slug, eventId, 'tasks:manage');
    if (!gate.ok) return { success: false, error: gate.error };

    // Read, validate, and write inside one serializable transaction - two
    // concurrent supersession requests must not both validate against the
    // same pre-write snapshot and then both succeed.
    const result = await withSerializableRetry(async (tx) => {
      const tasks = await tx.projectTask.findMany({
        where: { projectId, eventId: gate.event.id },
        select: { id: true, supersededById: true },
      });
      const legal = validateTaskSupersession({ taskId, successorId, tasks });
      if (!legal.ok) return { ok: false as const, error: legal.error };

      await tx.projectTask.update({
        where: { id: taskId },
        data: { supersededById: successorId },
      });
      return { ok: true as const };
    });
    if (!result.ok) return { success: false, error: result.error };

    revalidatePath(`/organizer/events/${slug}/projects/${projectId}`);
    return { success: true };
  } catch (error) {
    log.error('supersedeTaskAction failed:', undefined, boundedErrorFields(error));
    return { success: false, error: 'Failed to supersede task' };
  }
}

export async function recordPlanDocumentAction(
  slug: string,
  eventId: string,
  planId: string,
  input: { title?: string; kind?: string; url?: string; notes?: string }
): Promise<ActionResult<{ id: string }>> {
  try {
    const access = await requireEventMemberAction(eventId, 'tasks:manage');
    if (!access) return { success: false, error: 'Not authorized for this event' };
    const gate = await gatedEvent(slug, eventId, 'tasks:manage');
    if (!gate.ok) return { success: false, error: gate.error };

    const plan = await prisma.eventPlan.findFirst({
      where: { id: planId, eventId: gate.event.id },
      select: { id: true, projectId: true },
    });
    if (!plan) return { success: false, error: 'Plan not found' };

    const title = input.title?.trim() ?? '';
    if (!title || title.length > 200) {
      return { success: false, error: 'Document title is required (max 200 chars)' };
    }
    const kind = input.kind?.trim() ?? 'other';
    if (!isEventPlanDocumentKind(kind)) {
      return { success: false, error: 'Unknown document kind' };
    }
    const url = input.url?.trim() || null;
    if (url && url.length > 2000) {
      return { success: false, error: 'URL is too long' };
    }
    if (url) {
      // Consumers of EventPlanViewModel.documents (export, email, a future
      // redirect) may use this outside React's automatic href protection -
      // reject javascript:/data: at write time rather than trusting every
      // reader to re-validate.
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url);
      } catch {
        return { success: false, error: 'URL must be an absolute http(s) URL' };
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return { success: false, error: 'URL must use http or https' };
      }
    }
    const notes = input.notes?.trim() || null;
    if (notes && notes.length > 4000) {
      return { success: false, error: 'Notes are too long (max 4000 chars)' };
    }

    const doc = await prisma.eventPlanDocument.create({
      data: {
        planId: plan.id,
        title,
        kind,
        url,
        notes,
        generatedByClerkId: gate.access.clerkUserId,
      },
      select: { id: true },
    });
    revalidatePlanPaths(slug, plan.projectId);
    return { success: true, data: { id: doc.id } };
  } catch (error) {
    log.error('recordPlanDocumentAction failed:', undefined, boundedErrorFields(error));
    return { success: false, error: 'Failed to record document' };
  }
}
