/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { loadProjectDetail } from '@/lib/project-loaders';
import { toProjectDetailPage } from '@/lib/project-page-adapters';
import { listEventMembers, requireEventScopedPageAccess } from '@/lib/event-member';
import {
  buildReanchorProposal,
  hashReanchorProposal,
} from '@/lib/project-reanchor-core';
import { loadResolvedEventPlan } from '@/lib/event-plan-server';
import { parseProjectTemplateItems } from '@/lib/project-template-core';
import ProjectBoardManager from './project-board-manager';
import ReanchorBanner from './reanchor-banner';

interface ProjectPageProps {
  params: Promise<{ slug: string; projectId: string }>;
  searchParams: Promise<{ taskId?: string }>;
}

export default async function ProjectPage({ params, searchParams }: ProjectPageProps) {
  const { slug, projectId } = await params;
  const { taskId } = await searchParams;

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true, startDate: true },
  });
  if (!event) notFound();

  // Use event-scoped tasks:view and tasks:manage access so event OWNER/ADMIN members admitted by the
  // workspace can reach the same controls their actions authorize.
  const access = await requireEventScopedPageAccess(
    slug,
    event.id,
    'tasks:view',
    'tasks:manage'
  );

  const data = await loadProjectDetail(event.id, projectId);
  if (!data) notFound();
  const { project, tasks, milestones } = data;
  const pageData = toProjectDetailPage(data);
  const [members, viewer, plan] = await Promise.all([
    listEventMembers(event.id),
    getCurrentUser(),
    loadResolvedEventPlan({ eventId: event.id, projectId: project.id }),
  ]);

  // Derive template-date drift from stored applied-anchor provenance and the current event start.
  // Offer an explicit shift-or-keep choice for incomplete generated items instead of silently moving
  // dates.
  let driftedCount = 0;
  let proposalHash = '';
  if (!access.readOnly && project.templateId && project.template) {
    const parsedItems = parseProjectTemplateItems(project.template.itemsJson);
    if (parsedItems.ok) {
      const proposal = buildReanchorProposal(
        parsedItems.items,
        event.startDate,
        tasks.map((t) => ({
          id: t.id,
          title: t.title,
          status: t.status,
          startAt: t.startAt,
          dueAt: t.dueAt,
          playbookGenerated: t.playbookGenerated,
        })),
        milestones.map((m) => ({
          id: m.id,
          name: m.name,
          status: m.status,
          dueAt: m.dueAt,
          playbookGenerated: m.playbookGenerated,
        })),
        project.playbookAppliedAnchorAt
      );
      if (proposal?.drifted) {
        driftedCount =
          proposal.taskChanges.length + proposal.milestoneChanges.length;
        proposalHash = hashReanchorProposal(proposal);
      }
    }
  }

  return (
    <>
      {driftedCount > 0 && event.startDate && (
        <ReanchorBanner
          slug={event.slug}
          eventId={event.id}
          projectId={project.id}
          eventStartDay={event.startDate.toISOString().slice(0, 10)}
          proposalHash={proposalHash}
          driftedCount={driftedCount}
        />
      )}
      <ProjectBoardManager
      eventId={event.id}
      slug={event.slug}
      eventStartAt={event.startDate.toISOString()}
      readOnly={access.readOnly}
      viewerClerkUserId={viewer?.id ?? null}
      initialTaskId={taskId ?? null}
      project={pageData.project}
      tasks={pageData.tasks}
      milestones={pageData.milestones}
      members={members
        .filter((m) => m.userId)
        .map((m) => ({ clerkUserId: m.userId as string, email: m.email, role: m.role }))}
      plan={plan}
      />
    </>
  );
}
