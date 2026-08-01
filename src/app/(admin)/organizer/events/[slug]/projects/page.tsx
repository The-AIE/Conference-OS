/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import ProjectsListManager from './projects-list-manager';

interface ProjectsPageProps {
  params: Promise<{ slug: string }>;
}

export default async function ProjectsPage({ params }: ProjectsPageProps) {
  const { slug } = await params;
  const access = await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
  if (!event) notFound();

  const projects = await prisma.project.findMany({
    where: { eventId: event.id },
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

  const doneCounts = await prisma.projectTask.groupBy({
    by: ['projectId', 'status'],
    where: { projectId: { in: projects.map((p) => p.id) } },
    _count: { _all: true },
  });
  const doneByProject = new Map<string, number>();
  for (const row of doneCounts) {
    if (row.status === 'DONE') {
      doneByProject.set(row.projectId, row._count._all);
    }
  }

  return (
    <ProjectsListManager
      eventId={event.id}
      slug={event.slug}
      readOnly={access.readOnly}
      projects={projects.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        color: p.color,
        status: p.status,
        taskCount: p._count.tasks,
        doneCount: doneByProject.get(p.id) ?? 0,
      }))}
    />
  );
}
