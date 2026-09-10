/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { resolveClerkAdminRole } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  hasDemoPreviewViewAccess,
  requireEventScopedPageAccess,
} from '@/lib/event-member';
import { ensureAndListProjectTemplates } from '@/lib/project-template-seed';
import ProjectsListManager from './projects-list-manager';

interface ProjectsPageProps {
  params: Promise<{ slug: string }>;
}

export default async function ProjectsPage({ params }: ProjectsPageProps) {
  const { slug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true, startDate: true },
  });
  if (!event) notFound();

  // Team page is gated by requireAdminOrDemoEvent (site-global admin OR
  // demo-preview), not event-scoped membership. Hide the in-page Team
  // link for viewers who would bounce to /unauthorized (#1907).
  const adminRole = await resolveClerkAdminRole();
  const canAccessTeamPage =
    (adminRole.status === 'ok' && adminRole.role === 'admin') ||
    (await hasDemoPreviewViewAccess(event.id));

  // Event-scoped gate (cross-vendor review, #972 round 2) — see the sibling
  // [projectId]/page.tsx comment: OWNER/ADMIN EventMembers must be able to
  // load this list, not only site-global admin/demo.
  const access = await requireEventScopedPageAccess(
    slug,
    event.id,
    'tasks:view',
    'tasks:manage'
  );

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

  // Filter to DONE in the query itself — a fourth cross-vendor review round
  // pointed out the original groupBy aggregated every status and then threw
  // away everything except DONE in JS, doing needless DB work.
  const doneCounts = await prisma.projectTask.groupBy({
    by: ['projectId'],
    where: { projectId: { in: projects.map((p) => p.id) }, status: 'DONE' },
    _count: { _all: true },
  });
  const doneByProject = new Map<string, number>(
    doneCounts.map((row) => [row.projectId, row._count._all])
  );

  // Curated Playbooks (#973) — upsert defaults, then list for the picker.
  const templates = await ensureAndListProjectTemplates();

  return (
    <ProjectsListManager
      eventId={event.id}
      slug={event.slug}
      readOnly={access.readOnly}
      canAccessTeamPage={canAccessTeamPage}
      eventStartDate={
        event.startDate ? event.startDate.toISOString().slice(0, 10) : null
      }
      templates={templates}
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
