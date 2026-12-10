/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import { prisma } from '@/lib/db';
import { loadResolvedEventPlan } from '@/lib/event-plan-server';

/** Callers authorize the event before loading these canonical database rows. */
export async function loadProjectList(eventId: string) {
  const projects = await prisma.project.findMany({
    where: { eventId },
    orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    select: {
      id: true,
      name: true,
      description: true,
      color: true,
      status: true,
      createdAt: true,
      _count: { select: { tasks: true } },
    },
  });

  // Filter DONE tasks inside the grouped query so the database does not aggregate statuses that the
  // page discards.
  const doneCounts = await prisma.projectTask.groupBy({
    by: ['projectId'],
    where: { projectId: { in: projects.map((p) => p.id) }, status: 'DONE' },
    _count: { _all: true },
  });
  const doneByProject = new Map<string, number>(
    doneCounts.map((row) => [row.projectId, row._count._all])
  );

  return { projects, doneByProject };
}

export async function loadProjectDetail(eventId: string, projectId: string) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, eventId },
    select: {
      id: true,
      name: true,
      description: true,
      status: true,
      templateId: true,
      playbookAppliedAnchorAt: true,
      template: { select: { itemsJson: true } },
    },
  });
  if (!project) return null;
  const [tasks, milestones] = await Promise.all([
    prisma.projectTask.findMany({
      where: { projectId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        title: true,
        description: true,
        status: true,
        priority: true,
        assigneeClerkId: true,
        milestoneId: true,
        startAt: true,
        dueAt: true,
        completedAt: true,
        blockedReason: true,
        sortOrder: true,
        tags: true,
        createdAt: true,
        playbookGenerated: true,
        sectionId: true,
        supersededById: true,
        sourceNumber: true,
        section: { select: { sectionNumber: true, title: true } },
      },
    }),
    prisma.projectMilestone.findMany({
      where: { projectId },
      orderBy: [{ sortOrder: 'asc' }, { dueAt: 'asc' }],
      select: {
        id: true,
        name: true,
        dueAt: true,
        status: true,
        sortOrder: true,
        playbookGenerated: true,
      },
    }),
  ]);
  return { project, tasks, milestones };
}

/** Global persisted templates only; never seeds on an MCP read. */
export async function listProjectTemplates() {
  const rows = await prisma.projectTemplate.findMany({
    orderBy: [{ name: 'asc' }],
    select: {
      id: true,
      name: true,
      description: true,
      itemsJson: true,
    },
  });

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    itemCount: Array.isArray(row.itemsJson) ? row.itemsJson.length : 0,
  }));
}

/** A single scoped existence query must precede even the plan lookup. */
export async function loadProjectPlan(eventId: string, projectId: string) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, eventId }, select: { id: true },
  });
  if (!project) return null;
  return { plan: await loadResolvedEventPlan({ eventId, projectId }) };
}

export type ProjectListData = Awaited<ReturnType<typeof loadProjectList>>;
export type ProjectDetailData = NonNullable<Awaited<ReturnType<typeof loadProjectDetail>>>;
