/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import { prisma } from "@/lib/db";
import {
  buildRegistrationSystemTimeline,
  mergeCrmTimeline,
  resolvePipelineStage,
  type CrmSubjectKindValue,
  type CrmTimelineItem,
} from "@/lib/crm/local-core";
import {
  resolveCrmSubject,
  type CrmSubjectDetail,
} from "@/lib/crm/subject";
import type { CrmSubjectKind } from "@prisma/client";

export async function loadCrmSubjectEnrichment(
  eventId: string,
  kind: CrmSubjectKindValue,
  subjectId: string,
) {
  const subjectKind = kind as CrmSubjectKind;
  const [notes, tasks, tags, activities] = await Promise.all([
    prisma.crmNote.findMany({
      where: { eventId, subjectKind, subjectId },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
    prisma.crmTask.findMany({
      where: { eventId, subjectKind, subjectId },
      orderBy: [
        { completedAt: "asc" },
        { dueAt: "asc" },
        { createdAt: "desc" },
      ],
      take: 100,
    }),
    prisma.crmTagAssignment.findMany({
      where: { eventId, subjectKind, subjectId },
      select: {
        id: true,
        tag: { select: { id: true, name: true, color: true } },
      },
      orderBy: { createdAt: "asc" },
    }),
    prisma.crmActivity.findMany({
      where: { eventId, subjectKind, subjectId },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
  ]);

  return {
    notes: notes.map((n) => ({
      id: n.id,
      body: n.body,
      createdAt: n.createdAt.toISOString(),
      createdByClerkId: n.createdByClerkId,
    })),
    tasks: tasks.map((t) => ({
      id: t.id,
      title: t.title,
      dueAt: t.dueAt?.toISOString() ?? null,
      completedAt: t.completedAt?.toISOString() ?? null,
      createdAt: t.createdAt.toISOString(),
    })),
    tags: tags.map((a) => ({
      assignmentId: a.id,
      id: a.tag.id,
      name: a.tag.name,
      color: a.tag.color,
    })),
    activities: activities.map((a) => ({
      id: a.id,
      kind: a.kind,
      summary: a.summary,
      createdAt: a.createdAt.toISOString(),
      actorClerkId: a.actorClerkId,
    })),
  };
}

export async function buildSubjectTimeline(
  eventId: string,
  kind: CrmSubjectKindValue,
  subjectId: string,
  detail: CrmSubjectDetail,
): Promise<CrmTimelineItem[]> {
  const crmRows = await prisma.crmActivity.findMany({
    where: {
      eventId,
      subjectKind: kind as CrmSubjectKind,
      subjectId,
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  const crmItems: CrmTimelineItem[] = crmRows.map((a) => ({
    id: a.id,
    kind: a.kind,
    summary: a.summary,
    at: a.createdAt,
    source: "crm" as const,
  }));

  let systemItems: CrmTimelineItem[] = [];

  if (kind === "REGISTRATION") {
    const reg = await prisma.registration.findFirst({
      where: { id: subjectId, eventId },
      select: {
        id: true,
        createdAt: true,
        checkInAt: true,
        status: true,
        email: true,
      },
    });
    if (reg) {
      const broadcasts = await prisma.broadcastRecipient.findMany({
        where: {
          registrationId: reg.id,
          broadcast: { eventId, sentAt: { not: null } },
        },
        select: {
          id: true,
          broadcast: { select: { subject: true, sentAt: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 20,
      });
      systemItems = buildRegistrationSystemTimeline({
        registrationId: reg.id,
        createdAt: reg.createdAt,
        checkInAt: reg.checkInAt,
        status: reg.status,
        broadcastHits: broadcasts
          .filter((b) => b.broadcast.sentAt)
          .map((b) => ({
            id: b.id,
            sentAt: b.broadcast.sentAt!,
            subject: b.broadcast.subject,
          })),
      });
    }
  } else if (kind === "EVENT_SPONSOR") {
    const es = await prisma.eventSponsor.findFirst({
      where: { id: subjectId, eventId },
      select: {
        id: true,
        createdAt: true,
        paid: true,
        pipelineStage: true,
      },
    });
    if (es) {
      systemItems.push({
        id: `deal-created-${es.id}`,
        kind: "deal_created",
        summary: "Sponsor deal created",
        at: es.createdAt,
        source: "system",
      });
      if (es.paid) {
        systemItems.push({
          id: `deal-paid-${es.id}`,
          kind: "paid",
          summary: "Marked paid",
          at: es.createdAt,
          source: "system",
        });
      }
      const stage = resolvePipelineStage({
        paid: es.paid,
        pipelineStage: es.pipelineStage,
      });
      systemItems.push({
        id: `deal-stage-${es.id}`,
        kind: "stage",
        summary: `Pipeline stage: ${stage}`,
        at: es.createdAt,
        source: "system",
      });
    }
  } else {
    systemItems.push({
      id: `subject-${kind}-${subjectId}`,
      kind: "record",
      summary: `${detail.roles[0] ?? kind} record`,
      at: new Date(0),
      source: "system",
    });
  }

  return mergeCrmTimeline(systemItems, crmItems);
}

/** Subject detail + notes/tasks/tags/activities + merged timeline. */
export async function getCrmSubjectBundle(
  eventId: string,
  kind: string,
  subjectId: string,
) {
  const detail = await resolveCrmSubject(eventId, kind, subjectId);
  if (!detail) return null;
  const enrichment = await loadCrmSubjectEnrichment(
    eventId,
    detail.kind,
    subjectId,
  );
  const timeline = await buildSubjectTimeline(
    eventId,
    detail.kind,
    subjectId,
    detail,
  );
  return {
    subject: detail,
    notes: enrichment.notes,
    tasks: enrichment.tasks,
    tags: enrichment.tags,
    activities: enrichment.activities,
    timeline: timeline.map((t) => ({
      id: t.id,
      kind: t.kind,
      summary: t.summary,
      at: t.at.toISOString(),
      source: t.source,
    })),
  };
}
