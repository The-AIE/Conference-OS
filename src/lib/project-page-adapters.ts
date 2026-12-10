/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { ProjectListData, ProjectDetailData } from '@/lib/project-loaders';

export function toProjectListPage({ projects, doneByProject }: ProjectListData) {
  return projects.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        color: p.color,
        status: p.status,
        taskCount: p._count.tasks,
        doneCount: doneByProject.get(p.id) ?? 0,
      }));
}

export function toProjectDetailPage({ project, tasks, milestones }: ProjectDetailData) {
  return {
    project: {
        id: project.id,
        name: project.name,
        description: project.description,
        status: project.status,
      },
    tasks: tasks.map((t) => ({
        id: t.id,
        title: t.title,
        description: t.description,
        status: t.status,
        priority: t.priority,
        assigneeClerkId: t.assigneeClerkId,
        milestoneId: t.milestoneId,
        startAt: t.startAt ? t.startAt.toISOString() : null,
        dueAt: t.dueAt ? t.dueAt.toISOString() : null,
        completedAt: t.completedAt ? t.completedAt.toISOString() : null,
        blockedReason: t.blockedReason,
        sortOrder: t.sortOrder,
        tags: t.tags,
        createdAt: t.createdAt.toISOString(),
        sectionId: t.sectionId,
        sectionNumber: t.section?.sectionNumber ?? null,
        sectionTitle: t.section?.title ?? null,
        supersededById: t.supersededById,
        sourceNumber: t.sourceNumber,
      })),
    milestones: milestones.map((m) => ({
        id: m.id,
        name: m.name,
        dueAt: m.dueAt ? m.dueAt.toISOString() : null,
        status: m.status,
        sortOrder: m.sortOrder,
      })),
  };
}

export type ProjectListPageData = ReturnType<typeof toProjectListPage>;
export type ProjectDetailPageData = ReturnType<typeof toProjectDetailPage>;
