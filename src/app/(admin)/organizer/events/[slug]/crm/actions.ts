'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { appError, mapDatabaseError } from "@/lib/errors";
import { revalidatePath } from 'next/cache';
import type { CrmSubjectKind } from '@prisma/client';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import {
  isValidCrmNoteBody,
  isValidCrmTagName,
  isValidCrmTaskTitle,
  isCrmSubjectKind,
  normalizeCrmNoteBody,
  normalizeCrmTagName,
  normalizeCrmTaskTitle,
} from '@/lib/crm/local-core';
import { resolveCrmSubject } from '@/lib/crm/subject';
import { recordCrmActivity } from '@/lib/crm/activity';
import { setCrmPipelineStage } from '@/lib/crm/pipeline-command';
import {
  resolveSubjectKindKey,
  subjectKindWriteFields,
  toLegacySubjectKind,
} from '@/lib/crm/registry';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import { recordActivity } from '@/lib/activity-write-server';
import {
  acceptCrmContactCollision,
  CRM_COLLISION_SOURCES,
  ensureCrmContact,
  ensureCrmContactLink,
  getSiteOrganizationId,
  partnerSelfLinkSubjectId,
  recordCrmContactCollision,
  rejectCrmContactCollision,
  skipCrmContactCollision,
} from '@/lib/crm/contact-spine';
import {
  CRM_COLLISION_SNAPSHOT_SELECT,
  crmCollisionSnapshotFingerprint,
  crmCollisionSourceFingerprint,
} from '@/lib/crm/local-core';
import {
  planProspectCsvImport,
  type ProspectCsvColumnMapping,
  type ProspectCsvImportPlan,
} from '@/lib/crm/prospect-import';
import {
  enrichCrmContact,
  ENRICHMENT_DISABLED_REASON,
  ENRICHMENT_FAILURE_MESSAGE,
  reportEnrichmentFailure,
} from '@/lib/crm/enrichment';

const log = createLogger("slug-crm-actions");

interface ActionResult {
  success: boolean;
  error?: string;
  message?: string;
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

/** Keep one activity key stable for a retried client transition request. */
function sponsorStageTransitionRequestId(value?: string): string {
  const candidate = value?.trim();
  return candidate && candidate.length <= 64
    ? candidate
    : crypto.randomUUID();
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
    const clerkUserId = await requireEventPermission('event:manage', { eventSlug: slug });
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
        ...subjectKindWriteFields(subject.kind),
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
    log.error('addCrmNoteAction failed:', error);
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
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const note = await prisma.crmNote.findFirst({
      where: { id: noteId, eventId: event.id },
      select: {
        id: true,
        subjectKind: true,
        subjectKindKey: true,
        subjectId: true,
      },
    });
    if (!note) return { success: false, error: 'Note not found' };

    await prisma.crmNote.delete({ where: { id: note.id } });
    const noteKindKey = resolveSubjectKindKey({
      subjectKindKey: note.subjectKindKey,
      subjectKind: note.subjectKind,
    });
    refreshCrm(
      slug,
      noteKindKey ? toLegacySubjectKind(noteKindKey) : note.subjectKind,
      note.subjectId,
    );
    return { success: true };
  } catch (error) {
    log.error('deleteCrmNoteAction failed:', error);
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
    const clerkUserId = await requireEventPermission('event:manage', { eventSlug: slug });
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
        ...subjectKindWriteFields(subject.kind),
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
    log.error('addCrmTaskAction failed:', error);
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
    const clerkUserId = await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const task = await prisma.crmTask.findFirst({
      where: { id: taskId, eventId: event.id },
      select: {
        id: true,
        subjectKind: true,
        subjectKindKey: true,
        subjectId: true,
        title: true,
      },
    });
    if (!task) return { success: false, error: 'Task not found' };

    const taskKindKey = resolveSubjectKindKey({
      subjectKindKey: task.subjectKindKey,
      subjectKind: task.subjectKind,
    });
    const taskKind = taskKindKey
      ? toLegacySubjectKind(taskKindKey)
      : task.subjectKind;

    await prisma.crmTask.update({
      where: { id: task.id },
      data: { completedAt: completed ? new Date() : null },
    });

    if (completed) {
      await recordCrmActivity({
        eventId: event.id,
        subjectKind: taskKind,
        subjectId: task.subjectId,
        kind: 'task_completed',
        summary: `Task completed: ${task.title}`,
        actorClerkId: clerkUserId,
        payload: { taskId: task.id },
      });
    }

    refreshCrm(slug, taskKind, task.subjectId);
    return { success: true };
  } catch (error) {
    log.error('completeCrmTaskAction failed:', error);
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
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const task = await prisma.crmTask.findFirst({
      where: { id: taskId, eventId: event.id },
      select: {
        id: true,
        subjectKind: true,
        subjectKindKey: true,
        subjectId: true,
      },
    });
    if (!task) return { success: false, error: 'Task not found' };

    await prisma.crmTask.delete({ where: { id: task.id } });
    const deletedTaskKey = resolveSubjectKindKey({
      subjectKindKey: task.subjectKindKey,
      subjectKind: task.subjectKind,
    });
    refreshCrm(
      slug,
      deletedTaskKey ? toLegacySubjectKind(deletedTaskKey) : task.subjectKind,
      task.subjectId,
    );
    return { success: true };
  } catch (error) {
    log.error('deleteCrmTaskAction failed:', error);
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
    const clerkUserId = await requireEventPermission('event:manage', { eventSlug: slug });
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
        ...subjectKindWriteFields(subject.kind),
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
    log.error('assignCrmTagAction failed:', error);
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
    const clerkUserId = await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const assignment = await prisma.crmTagAssignment.findFirst({
      where: { id: assignmentId, eventId: event.id },
      select: {
        id: true,
        subjectKind: true,
        subjectKindKey: true,
        subjectId: true,
        tag: { select: { name: true, id: true } },
      },
    });
    if (!assignment) return { success: false, error: 'Tag assignment not found' };

    await prisma.crmTagAssignment.delete({ where: { id: assignment.id } });

    const assignmentKey = resolveSubjectKindKey({
      subjectKindKey: assignment.subjectKindKey,
      subjectKind: assignment.subjectKind,
    });
    const assignmentKind = assignmentKey
      ? toLegacySubjectKind(assignmentKey)
      : assignment.subjectKind;

    await recordCrmActivity({
      eventId: event.id,
      subjectKind: assignmentKind,
      subjectId: assignment.subjectId,
      kind: 'tag_removed',
      summary: `Tag removed: ${assignment.tag.name}`,
      actorClerkId: clerkUserId,
      payload: { tagId: assignment.tag.id },
    });

    refreshCrm(slug, assignmentKind, assignment.subjectId);
    return { success: true };
  } catch (error) {
    log.error('removeCrmTagAction failed:', error);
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
  amountCents?: number | null,
  expectedCloseAtIso?: string | null,
  transitionRequestId?: string,
): Promise<ActionResult> {
  try {
    const clerkUserId = await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const result = await setCrmPipelineStage({
      eventId: event.id,
      eventSponsorId,
      stage,
      amountCents,
      expectedCloseAtIso,
      actorClerkId: clerkUserId,
      dryRun: false,
    });
    if (!result.ok) return { success: false, error: result.error };
    if (result.dryRun) {
      return { success: false, error: 'Pipeline stage update was not applied' };
    }
    const applied = result.applied;
    const transitionId = sponsorStageTransitionRequestId(
      transitionRequestId,
    );

    // Record the pipeline change in the organizer's DomainEvent feed, which is separate from the
    // CrmActivity subject timeline.
    await recordActivity({
      eventId: event.id,
      name: ACTIVITY_EVENT_NAMES.sponsorStageChanged,
      summary: `Sponsor pipeline → ${applied.stage}`,
      subject: { kind: 'event_sponsor', id: applied.eventSponsorId },
      fields: {
        stage: applied.stage,
        paid: applied.paid,
        previousStage: applied.previousStage,
      },
      actorType: 'HUMAN',
      actorId: clerkUserId,
      // Only immutable request identity belongs in the key. A retry can observe
      // a different previousStage after the first write has already applied.
      idempotencyKey: `${ACTIVITY_EVENT_NAMES.sponsorStageChanged}:${applied.eventSponsorId}:${transitionId}`,
    });

    refreshCrm(slug, 'EVENT_SPONSOR', applied.eventSponsorId);
    return { success: true };
  } catch (error) {
    log.error('setPipelineStageAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to update pipeline stage',
    };
  }
}

/** Preview the prospect CSV without writes so organizers can inspect collisions before applying it. */
const MAX_PROSPECT_CSV_CHARS = 2_000_000;

export type ProspectCsvImportDefaults = {
  roleHint?: string | null;
  tags?: string[];
};

export async function previewProspectCsvAction(
  slug: string,
  csvText: string,
  mappingJson?: string | null,
  defaults?: ProspectCsvImportDefaults | null,
): Promise<
  | { success: true; plan: ProspectCsvImportPlan }
  | { success: false; error: string }
> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    if (typeof csvText !== 'string' || csvText.length > MAX_PROSPECT_CSV_CHARS) {
      return { success: false, error: 'CSV too large or invalid' };
    }
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const organizationId = await getSiteOrganizationId();
    if (!organizationId) {
      return {
        success: false,
        error: 'Site Organization is not configured — cannot import contacts',
      };
    }

    let mapping: ProspectCsvColumnMapping | null = null;
    if (mappingJson) {
      try {
        mapping = JSON.parse(mappingJson) as ProspectCsvColumnMapping;
      } catch {
        return { success: false, error: 'Invalid column mapping JSON' };
      }
    }

    const existing = await prisma.crmContact.findMany({
      where: { organizationId },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        companyName: true,
      },
    });
    const existingByEmail = new Map(existing.map((c) => [c.email, c]));

    const plan = planProspectCsvImport({
      csvText,
      mapping,
      existingByEmail,
      defaultRoleHint: defaults?.roleHint,
      defaultTags: defaults?.tags,
    });
    if ('ok' in plan && plan.ok === false) {
      return { success: false, error: plan.error };
    }
    return { success: true, plan: plan as ProspectCsvImportPlan };
  } catch (error) {
    log.error('previewProspectCsvAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Preview failed',
    };
  }
}

/**
 * Apply the previewed prospect CSV while storing full collision payloads for an explicit decision
 * instead of merging automatically. A failed row must not abort the rest of the batch.
 */
export async function applyProspectCsvAction(
  slug: string,
  csvText: string,
  mappingJson?: string | null,
  defaults?: ProspectCsvImportDefaults | null,
): Promise<
  | {
      success: true;
      created: number;
      linked: number;
      skipped: number;
      collisions: number;
      malformed: number;
      failed: number;
    }
  | { success: false; error: string }
> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    if (typeof csvText !== 'string' || csvText.length > MAX_PROSPECT_CSV_CHARS) {
      return { success: false, error: 'CSV too large or invalid' };
    }
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const organizationId = await getSiteOrganizationId();
    if (!organizationId) {
      return {
        success: false,
        error: 'Site Organization is not configured — cannot import contacts',
      };
    }

    let mapping: ProspectCsvColumnMapping | null = null;
    if (mappingJson) {
      try {
        mapping = JSON.parse(mappingJson) as ProspectCsvColumnMapping;
      } catch {
        return { success: false, error: 'Invalid column mapping JSON' };
      }
    }

    const existing = await prisma.crmContact.findMany({
      where: { organizationId },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        companyName: true,
      },
    });
    const existingByEmail = new Map(existing.map((c) => [c.email, c]));

    const planResult = planProspectCsvImport({
      csvText,
      mapping,
      existingByEmail,
      defaultRoleHint: defaults?.roleHint,
      defaultTags: defaults?.tags,
    });
    if ('ok' in planResult && planResult.ok === false) {
      return { success: false, error: planResult.error };
    }
    const plan = planResult as ProspectCsvImportPlan;

    let created = 0;
    let linked = 0;
    let skipped = 0;
    let collisions = 0;
    let malformed = 0;
    let failed = 0;

    for (const row of plan.rows) {
      try {
        if (row.action === 'malformed') {
          malformed++;
          continue;
        }
        if (row.action === 'skip') {
          skipped++;
          continue;
        }
        if (row.action === 'collision') {
          const existingId = row.existingContactId;
          if (existingId) {
            const existing = existingByEmail.get(row.prospect.email);
            await recordCrmContactCollision({
              organizationId,
              contactId: existingId,
              source: CRM_COLLISION_SOURCES.csvImport,
              sourceLabel: `csv:${slug}:line:${row.lineNumber}`,
              sourceFingerprint: crmCollisionSourceFingerprint({
                source: CRM_COLLISION_SOURCES.csvImport,
                subjectKind: 'PARTNER',
                subjectId: `${row.prospect.email}:${event.id}`,
              }),
              incomingEmail: row.prospect.email,
              incomingFirstName: row.prospect.firstName,
              incomingLastName: row.prospect.lastName,
              incomingPhone: row.prospect.phone,
              incomingCompanyName: row.prospect.companyName,
              incomingJobTitle: row.prospect.jobTitle,
              incomingTags: row.prospect.tags,
              incomingRoleHints: row.prospect.roleHints,
              incomingSubjectKind: 'PARTNER',
              incomingSubjectId: `${row.prospect.email}:${event.id}`,
              incomingEventId: event.id,
              existingFirstName: existing?.firstName ?? null,
              existingLastName: existing?.lastName ?? null,
            });
          }
          collisions++;
          continue;
        }

        const ensured = await ensureCrmContact({
          organizationId,
          email: row.prospect.email,
          firstName: row.prospect.firstName,
          lastName: row.prospect.lastName,
          companyName: row.prospect.companyName,
          jobTitle: row.prospect.jobTitle,
          phone: row.prospect.phone,
          tags: row.prospect.tags,
          roleHints: row.prospect.roleHints,
          source: 'import',
          isProspect: true,
        });

        if (ensured.status === 'invalid_email') {
          malformed++;
          continue;
        }
        if (ensured.status === 'collision') {
          await recordCrmContactCollision({
            organizationId,
            contactId: ensured.contactId,
            source: CRM_COLLISION_SOURCES.csvImport,
            sourceLabel: `csv:${slug}:line:${row.lineNumber}`,
            sourceFingerprint: crmCollisionSourceFingerprint({
              source: CRM_COLLISION_SOURCES.csvImport,
              subjectKind: 'PARTNER',
              subjectId: `${row.prospect.email}:${event.id}`,
            }),
            incomingEmail: row.prospect.email,
            incomingFirstName: row.prospect.firstName,
            incomingLastName: row.prospect.lastName,
            incomingPhone: row.prospect.phone,
            incomingCompanyName: row.prospect.companyName,
            incomingJobTitle: row.prospect.jobTitle,
            incomingTags: row.prospect.tags,
            incomingRoleHints: row.prospect.roleHints,
            incomingSubjectKind: 'PARTNER',
            incomingSubjectId: `${row.prospect.email}:${event.id}`,
            incomingEventId: event.id,
            existingFirstName: ensured.existingFirstName,
            existingLastName: ensured.existingLastName,
          });
          collisions++;
          continue;
        }

        await ensureCrmContactLink({
          contactId: ensured.contactId,
          eventId: event.id,
          subjectKind: 'PARTNER',
          subjectId: partnerSelfLinkSubjectId(ensured.contactId, event.id),
        });

        if (row.action === 'create' || ensured.status === 'created') created++;
        else linked++;
      } catch (rowError) {
        failed++;
        log.error('applyProspectCsvAction row failed:', rowError);
      }
    }

    refreshCrm(slug);
    return {
      success: true,
      created,
      linked,
      skipped,
      collisions,
      malformed,
      failed,
    };
  } catch (error) {
    log.error('applyProspectCsvAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Import failed',
    };
  }
}

/**
 * Accept a stored collision by recording its accepted status before updating the contact and
 * creating the link in one transaction; all three changes commit or roll back together. This
 * operation does not merge or split identities.
 */
export async function acceptCrmContactCollisionAction(
  slug: string,
  collisionId: string,
  expectedSnapshotFingerprint?: string | null,
): Promise<ActionResult> {
  const userId = await requireEventPermission('event:manage', { eventSlug: slug });
  try {
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    if (!collisionId || typeof collisionId !== 'string') {
      return { success: false, error: 'Collision id required' };
    }
    // Require the snapshot fingerprint at the action boundary so an omitted value cannot authorize a
    // decision on unseen server state.
    if (!expectedSnapshotFingerprint || !expectedSnapshotFingerprint.trim()) {
      return {
        success: false,
        error: 'Missing snapshot fingerprint — refresh and try again.',
      };
    }
    const result = await acceptCrmContactCollision({
      collisionId,
      resolvedByUserId: userId,
      expectedSnapshotFingerprint,
    });
    if (!result.ok) return { success: false, error: result.error };
    refreshCrm(slug);
    return {
      success: true,
      id: result.contactId,
      message:
        result.linkStatus === 'created'
          ? 'Collision accepted — contact linked'
          : 'Collision accepted — link already existed',
    };
  } catch (error) {
    // Keep the cause for server debugging; the logger serializes only this safe error and stack.
    log.error('acceptCrmContactCollisionAction failed', appError(mapDatabaseError(error)?.code ?? 'ERR_API_004', { cause: error }));
    return { success: false, error: 'Accept failed' };
  }
}

/**
 * Record rejection without changing identities. The collision flag is the only representation of
 * two people sharing an email.
 */
export async function rejectCrmContactCollisionAction(
  slug: string,
  collisionId: string,
  expectedSnapshotFingerprint?: string | null,
): Promise<ActionResult> {
  const userId = await requireEventPermission('event:manage', { eventSlug: slug });
  try {
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    if (!collisionId || typeof collisionId !== 'string') {
      return { success: false, error: 'Collision id required' };
    }
    if (!expectedSnapshotFingerprint || !expectedSnapshotFingerprint.trim()) {
      return {
        success: false,
        error: 'Missing snapshot fingerprint — refresh and try again.',
      };
    }
    const result = await rejectCrmContactCollision({
      collisionId,
      resolvedByUserId: userId,
      expectedSnapshotFingerprint,
    });
    if (!result.ok) return { success: false, error: result.error };
    refreshCrm(slug);
    return { success: true, message: 'Collision rejected' };
  } catch (error) {
    // Keep the cause for server debugging; the logger serializes only this safe error and stack.
    log.error('rejectCrmContactCollisionAction failed', appError(mapDatabaseError(error)?.code ?? 'ERR_API_004', { cause: error }));
    return { success: false, error: 'Reject failed' };
  }
}

/**
 * Record who deferred the collision and when without merging or splitting identities. This keeps an
 * explicit skip distinguishable from an ignored collision.
 */
export async function skipCrmContactCollisionAction(
  slug: string,
  collisionId: string,
  expectedSnapshotFingerprint?: string | null,
): Promise<ActionResult> {
  const userId = await requireEventPermission('event:manage', { eventSlug: slug });
  try {
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    if (!collisionId || typeof collisionId !== 'string') {
      return { success: false, error: 'Collision id required' };
    }
    if (!expectedSnapshotFingerprint || !expectedSnapshotFingerprint.trim()) {
      return {
        success: false,
        error: 'Missing snapshot fingerprint — refresh and try again.',
      };
    }
    const result = await skipCrmContactCollision({
      collisionId,
      resolvedByUserId: userId,
      expectedSnapshotFingerprint,
    });
    if (!result.ok) return { success: false, error: result.error };
    refreshCrm(slug);
    return { success: true, message: 'Collision skipped for now' };
  } catch (error) {
    // Keep the cause for server debugging; the logger serializes only this safe error and stack.
    log.error('skipCrmContactCollisionAction failed', appError(mapDatabaseError(error)?.code ?? 'ERR_API_004', { cause: error }));
    return { success: false, error: 'Skip failed' };
  }
}

export type CrmCollisionReviewRow = {
  id: string;
  status: string;
  source: string;
  sourceLabel: string | null;
  incomingEmail: string;
  incomingFirstName: string | null;
  incomingLastName: string | null;
  incomingCompanyName: string | null;
  incomingJobTitle: string | null;
  /** Show the incoming phone in the modal because acceptance applies it to the contact. */
  incomingPhone: string | null;
  incomingTags: string[];
  incomingRoleHints: string[];
  existingFirstName: string | null;
  existingLastName: string | null;
  createdAt: string;
  /**
   * Return this fingerprint unchanged on same-person, different-person, or skip decisions for the
   * server freshness check. The digest includes internal link fields without exposing them.
   */
  snapshotFingerprint: string;
};

const CRM_COLLISION_QUEUE_CEILING = 5_000;

/**
 * List collisions for the deployment's organization, as contacts share identity across events.
 * Report truncation so a bounded result cannot make an unresolved backlog appear empty.
 */
export async function listCrmContactCollisionsAction(
  slug: string,
): Promise<
  | { success: true; rows: CrmCollisionReviewRow[]; truncated: boolean }
  | { success: false; error: string }
> {
  await requireEventPermission('event:manage', { eventSlug: slug });
  try {
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    const organizationId = await getSiteOrganizationId();
    if (!organizationId) return { success: true, rows: [], truncated: false };

    // Fetch one row beyond the ceiling to distinguish a full page from a truly truncated queue.
    const fetched = await prisma.crmContactCollision.findMany({
      where: {
        organizationId,
        status: { in: ['open', 'skipped'] },
      },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
      take: CRM_COLLISION_QUEUE_CEILING + 1,
      select: {
        id: true,
        status: true,
        createdAt: true,
        ...CRM_COLLISION_SNAPSHOT_SELECT,
      },
    });
    const truncated = fetched.length > CRM_COLLISION_QUEUE_CEILING;
    const rows = truncated ? fetched.slice(0, CRM_COLLISION_QUEUE_CEILING) : fetched;
    if (truncated) {
      log.error(
        `listCrmContactCollisionsAction: hit the ${CRM_COLLISION_QUEUE_CEILING}-row ` +
          `ceiling — unresolved collisions beyond this ` +
          `page are not shown.`,
      );
    }
    return {
      success: true,
      truncated,
      rows: rows.map((r): CrmCollisionReviewRow => ({
        id: r.id,
        status: r.status,
        source: r.source,
        sourceLabel: r.sourceLabel,
        incomingEmail: r.incomingEmail,
        incomingFirstName: r.incomingFirstName,
        incomingLastName: r.incomingLastName,
        incomingCompanyName: r.incomingCompanyName,
        incomingJobTitle: r.incomingJobTitle,
        incomingPhone: r.incomingPhone,
        incomingTags: r.incomingTags,
        incomingRoleHints: r.incomingRoleHints,
        existingFirstName: r.existingFirstName,
        existingLastName: r.existingLastName,
        createdAt: r.createdAt.toISOString(),
        snapshotFingerprint: crmCollisionSnapshotFingerprint(r),
      })),
    };
  } catch (error) {
    // Keep the cause for server debugging; the logger serializes only this safe error and stack.
    log.error('listCrmContactCollisionsAction failed', appError(mapDatabaseError(error)?.code ?? 'ERR_API_004', { cause: error }));
    return { success: false, error: 'Failed to load collisions' };
  }
}

// Enrich CRM contacts without replacing their manually entered fields.

/**
 * Organizer-triggered manual re-enrich. Replaces the 1:1 enrichment row;
 * never mutates the entered CrmContact fields.
 */
export async function reEnrichCrmContactAction(
  slug: string,
  contactId: string,
  kind?: string,
  subjectId?: string,
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    if (!contactId || typeof contactId !== 'string') {
      return { success: false, error: 'Contact id required' };
    }

    const contact = await prisma.crmContact.findUnique({
      where: { id: contactId },
      select: { id: true },
    });
    if (!contact) return { success: false, error: 'Contact not found' };

    const result = await enrichCrmContact(contact.id);
    if (!result.ok) {
      // Only fixed local conditions may cross this boundary unchanged.
      return {
        success: false,
        error:
          result.error === ENRICHMENT_DISABLED_REASON || result.error === 'Contact not found'
            ? result.error
            : ENRICHMENT_FAILURE_MESSAGE,
      };
    }

    if (kind && subjectId) {
      refreshCrm(slug, kind, subjectId);
    } else {
      refreshCrm(slug);
    }
    return {
      success: true,
      id: result.enrichmentId,
      message: result.created ? 'Enrichment created' : 'Enrichment refreshed',
    };
  } catch {
    // No raw exception or subject metadata may enter enrichment logs.
    reportEnrichmentFailure('thrown_exception');
    return {
      success: false,
      error: ENRICHMENT_FAILURE_MESSAGE,
    };
  }
}

// Keep deliverable mutations scoped to the current event and refresh the affected CRM views.

function refreshCrmSubject(slug: string, kind: string, id: string) {
  revalidatePath(`/organizer/events/${slug}/crm`);
  revalidatePath(`/organizer/events/${slug}/crm/people/${kind}/${id}`);
  revalidatePath(`/organizer/events/${slug}/crm/orgs`);
}

export async function createCrmDeliverableAction(
  slug: string,
  input: {
    subjectKind: string;
    subjectId: string;
    name: string;
    kind?: string;
    description?: string;
  }
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    if (!isCrmSubjectKind(input.subjectKind)) {
      return { success: false, error: 'Invalid subject kind' };
    }
    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!event) return { success: false, error: 'Event not found' };
    // Require the subject to belong to this event before creating its deliverable.
    const subject = await assertSubject(
      event.id,
      input.subjectKind,
      input.subjectId,
    );
    if (!subject.ok) return { success: false, error: subject.error };
    const { createDeliverable } = await import('@/lib/crm/deliverables');
    const row = await createDeliverable({
      eventId: event.id,
      subjectKind: subject.kind,
      subjectId: input.subjectId,
      name: input.name,
      kind: input.kind === 'DECISION' ? 'DECISION' : 'ASSET',
      description: input.description,
      eventSponsorId:
        subject.kind === 'EVENT_SPONSOR' ? input.subjectId : null,
    });
    refreshCrmSubject(slug, input.subjectKind, input.subjectId);
    return { success: true, id: row.id };
  } catch (error) {
    // eslint-disable-next-line no-console -- the failure log is asserted by tests.
    console.error('createCrmDeliverableAction failed:', error);
    return { success: false, error: 'Failed to create deliverable' };
  }
}

export async function setCrmDeliverableStatusAction(
  slug: string,
  deliverableId: string,
  status: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const allowed = ['PENDING', 'RECEIVED', 'WAIVED', 'OVERDUE'] as const;
    if (!(allowed as readonly string[]).includes(status)) {
      return { success: false, error: 'Invalid status' };
    }
    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!event) return { success: false, error: 'Event not found' };
    const { updateDeliverableStatus } = await import('@/lib/crm/deliverables');
    const row = await updateDeliverableStatus({
      eventId: event.id,
      deliverableId,
      status: status as (typeof allowed)[number],
    });
    if (!row) return { success: false, error: 'Deliverable not found' };
    revalidatePath(`/organizer/events/${slug}/crm`);
    return { success: true, id: row.id };
  } catch (error) {
    log.error('setCrmDeliverableStatusAction failed:', error);
    return { success: false, error: 'Failed to update deliverable' };
  }
}

export async function applySpeakerPackTemplateAction(
  slug: string,
  subjectKind: string,
  subjectId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    if (!isCrmSubjectKind(subjectKind)) {
      return { success: false, error: 'Invalid subject kind' };
    }
    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!event) return { success: false, error: 'Event not found' };
    // Verify event ownership before creating or applying the speaker checklist.
    const subject = await assertSubject(event.id, subjectKind, subjectId);
    if (!subject.ok) return { success: false, error: subject.error };
    const {
      createDeliverableTemplate,
      applyDeliverableTemplate,
      DEFAULT_SPEAKER_PACK_ITEMS,
    } = await import('@/lib/crm/deliverables');
    // Find or create event-level Speaker pack template
    let template = await prisma.crmDeliverableTemplate.findFirst({
      where: {
        eventId: event.id,
        name: 'Speaker pack',
        appliesToRole: 'SPEAKER',
      },
      select: { id: true },
    });
    if (!template) {
      template = await createDeliverableTemplate({
        eventId: event.id,
        name: 'Speaker pack',
        appliesToRole: 'SPEAKER',
        items: DEFAULT_SPEAKER_PACK_ITEMS,
      });
    }
    const result = await applyDeliverableTemplate({
      eventId: event.id,
      templateId: template.id,
      subjectKind: subject.kind,
      subjectId,
    });
    refreshCrmSubject(slug, subjectKind, subjectId);
    if (result.alreadyApplied) {
      return {
        success: true,
        message: 'Speaker pack already applied (skipped duplicate)',
      };
    }
    return {
      success: true,
      message: `Applied speaker pack (${result.created} items)`,
    };
  } catch (error) {
    // eslint-disable-next-line no-console -- the failure log is asserted by tests.
    console.error('applySpeakerPackTemplateAction failed:', error);
    return { success: false, error: 'Failed to apply template' };
  }
}

export async function generateSponsorDeliverablesAction(
  slug: string,
  eventSponsorId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!event) return { success: false, error: 'Event not found' };
    // Require the sponsor relationship to belong to this event before generating deliverables.
    const subject = await assertSubject(
      event.id,
      'EVENT_SPONSOR',
      eventSponsorId,
    );
    if (!subject.ok) return { success: false, error: subject.error };
    const { generateDeliverablesForEventSponsor } = await import(
      '@/lib/crm/deliverables'
    );
    const result = await generateDeliverablesForEventSponsor({
      eventId: event.id,
      eventSponsorId,
    });
    refreshCrmSubject(slug, 'EVENT_SPONSOR', eventSponsorId);
    return {
      success: true,
      message: `Generated ${result.created} deliverable(s) from ${result.templates} template(s)`,
    };
  } catch (error) {
    // eslint-disable-next-line no-console -- the failure log is asserted by tests.
    console.error('generateSponsorDeliverablesAction failed:', error);
    return { success: false, error: 'Failed to generate deliverables' };
  }
}
