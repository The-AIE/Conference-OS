/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

/**
 * CRM deliverable checklists (#895).
 * Design decisions (settled 2026-07-28):
 * 1. CrmDeliverable is canonical — CrmTask stays organizer-internal.
 * 2. Absorbs F-6 (AssetDeadline never built); 7/3/1 is default chaser cadence.
 * 3. Benefit-driven generation links eventSponsorId/sponsorBenefitId but does
 *    NOT auto-couple to SponsorBenefitStatus.used.
 * 4. Kinds: ASSET | DECISION. Intake is manual mark RECEIVED only.
 */

import type {
  CrmDeliverableKind,
  CrmDeliverableStatus,
  CrmSubjectKind,
} from '@prisma/client';
import { prisma } from '@/lib/db';

export type DeliverableItemInput = {
  name: string;
  description?: string | null;
  kind?: CrmDeliverableKind;
  dueOffsetDays?: number | null;
};

export type TemplateItemsJson = DeliverableItemInput[];

export const DEFAULT_CHASER_CADENCE_DAYS = 7; // first of 7/3/1 schedule (PR2)

export async function listDeliverablesForSubject(input: {
  eventId: string;
  subjectKind: CrmSubjectKind;
  subjectId: string;
}) {
  return prisma.crmDeliverable.findMany({
    where: {
      eventId: input.eventId,
      subjectKind: input.subjectKind,
      subjectId: input.subjectId,
    },
    orderBy: [{ status: 'asc' }, { dueAt: 'asc' }, { name: 'asc' }],
  });
}

/**
 * Cross-role aggregation for person/org profiles via email + subject ids.
 */
export async function listDeliverablesForContact(input: {
  eventId: string;
  subjectRefs: Array<{ subjectKind: CrmSubjectKind; subjectId: string }>;
  eventSponsorId?: string | null;
}) {
  const or: Array<Record<string, unknown>> = [];
  for (const ref of input.subjectRefs) {
    or.push({
      subjectKind: ref.subjectKind,
      subjectId: ref.subjectId,
    });
  }
  if (input.eventSponsorId) {
    or.push({ eventSponsorId: input.eventSponsorId });
  }
  if (or.length === 0) return [];
  return prisma.crmDeliverable.findMany({
    where: { eventId: input.eventId, OR: or },
    orderBy: [{ status: 'asc' }, { dueAt: 'asc' }],
    take: 200,
  });
}

export function deliverableProgress(
  items: Array<{ status: CrmDeliverableStatus }>,
): { total: number; complete: number; label: string } {
  const total = items.length;
  const complete = items.filter(
    (i) => i.status === 'RECEIVED' || i.status === 'WAIVED',
  ).length;
  return {
    total,
    complete,
    label: total === 0 ? 'No deliverables' : `${complete} of ${total} complete`,
  };
}

export async function createDeliverable(input: {
  eventId: string;
  subjectKind: CrmSubjectKind;
  subjectId: string;
  name: string;
  description?: string | null;
  kind?: CrmDeliverableKind;
  dueAt?: Date | null;
  reminderCadenceDays?: number | null;
  eventSponsorId?: string | null;
  sponsorBenefitId?: string | null;
  templateId?: string | null;
  caseId?: string | null;
}) {
  return prisma.crmDeliverable.create({
    data: {
      eventId: input.eventId,
      subjectKind: input.subjectKind,
      subjectId: input.subjectId,
      name: input.name.trim().slice(0, 200),
      description: input.description?.trim() || null,
      kind: input.kind ?? 'ASSET',
      dueAt: input.dueAt ?? null,
      reminderCadenceDays:
        input.reminderCadenceDays ?? DEFAULT_CHASER_CADENCE_DAYS,
      eventSponsorId: input.eventSponsorId ?? null,
      sponsorBenefitId: input.sponsorBenefitId ?? null,
      templateId: input.templateId ?? null,
      caseId: input.caseId ?? null,
      status: 'PENDING',
    },
  });
}

export async function updateDeliverableStatus(input: {
  eventId: string;
  deliverableId: string;
  status: CrmDeliverableStatus;
}) {
  const row = await prisma.crmDeliverable.findFirst({
    where: { id: input.deliverableId, eventId: input.eventId },
    select: { id: true },
  });
  if (!row) return null;
  return prisma.crmDeliverable.update({
    where: { id: row.id },
    data: { status: input.status },
  });
}

export async function createDeliverableTemplate(input: {
  eventId: string;
  name: string;
  appliesToRole?: CrmSubjectKind | null;
  sponsorBenefitId?: string | null;
  items: TemplateItemsJson;
}) {
  return prisma.crmDeliverableTemplate.create({
    data: {
      eventId: input.eventId,
      name: input.name.trim().slice(0, 120),
      appliesToRole: input.appliesToRole ?? null,
      sponsorBenefitId: input.sponsorBenefitId ?? null,
      itemsJson: input.items,
    },
  });
}

/**
 * Apply a template to a CRM subject: materialize each itemsJson row.
 */
export async function applyDeliverableTemplate(input: {
  eventId: string;
  templateId: string;
  subjectKind: CrmSubjectKind;
  subjectId: string;
  eventSponsorId?: string | null;
  baseDueAt?: Date | null;
}) {
  const template = await prisma.crmDeliverableTemplate.findFirst({
    where: { id: input.templateId, eventId: input.eventId },
  });
  if (!template) return { created: 0 };
  const items = Array.isArray(template.itemsJson)
    ? (template.itemsJson as TemplateItemsJson)
    : [];
  let created = 0;
  const base = input.baseDueAt ?? new Date();
  for (const item of items) {
    if (!item?.name) continue;
    const dueOffset =
      typeof item.dueOffsetDays === 'number' ? item.dueOffsetDays : null;
    const dueAt =
      dueOffset != null
        ? new Date(base.getTime() + dueOffset * 86400000)
        : null;
    await createDeliverable({
      eventId: input.eventId,
      subjectKind: input.subjectKind,
      subjectId: input.subjectId,
      name: item.name,
      description: item.description ?? null,
      kind: item.kind === 'DECISION' ? 'DECISION' : 'ASSET',
      dueAt,
      eventSponsorId: input.eventSponsorId ?? null,
      sponsorBenefitId: template.sponsorBenefitId,
      templateId: template.id,
    });
    created += 1;
  }
  return { created };
}

/**
 * Benefit-driven generation: for each benefit on the EventSponsor's tier
 * that has a deliverable template, apply it. Does NOT touch SponsorBenefitStatus.
 */
export async function generateDeliverablesForEventSponsor(input: {
  eventId: string;
  eventSponsorId: string;
}) {
  const es = await prisma.eventSponsor.findFirst({
    where: { id: input.eventSponsorId, eventId: input.eventId },
    select: {
      id: true,
      tierId: true,
      tier: {
        select: {
          // Structured benefit lines (not the legacy Json `benefits` blob)
          benefitItems: { select: { id: true, name: true } },
        },
      },
    },
  });
  if (!es) return { created: 0, templates: 0 };

  const benefitIds = es.tier.benefitItems.map((b) => b.id);
  if (benefitIds.length === 0) return { created: 0, templates: 0 };

  const templates = await prisma.crmDeliverableTemplate.findMany({
    where: {
      eventId: input.eventId,
      sponsorBenefitId: { in: benefitIds },
    },
  });

  let created = 0;
  for (const t of templates) {
    const result = await applyDeliverableTemplate({
      eventId: input.eventId,
      templateId: t.id,
      subjectKind: 'EVENT_SPONSOR',
      subjectId: es.id,
      eventSponsorId: es.id,
    });
    created += result.created;
  }
  return { created, templates: templates.length };
}

/** Default speaker pack (absorbs F-6 7/3/1 intent as due offsets). */
export const DEFAULT_SPEAKER_PACK_ITEMS: TemplateItemsJson = [
  { name: 'Headshot', kind: 'ASSET', dueOffsetDays: 21 },
  { name: 'Bio', kind: 'ASSET', dueOffsetDays: 21 },
  { name: 'Session slides', kind: 'ASSET', dueOffsetDays: 7 },
  { name: 'Recording consent', kind: 'DECISION', dueOffsetDays: 14 },
];
