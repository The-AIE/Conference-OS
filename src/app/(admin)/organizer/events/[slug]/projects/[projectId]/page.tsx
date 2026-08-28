/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/db';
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

  // Event-scoped gate (cross-vendor review, #972 round 2): the site-global
  // admin|demo-only requireAdminOrDemoEvent blocked event OWNER/ADMIN members
  // even though the drawer's own server actions already enforce event-scoped
  // tasks:view / tasks:manage — this let a legitimate member pass the event
  // workspace layout only to be redirected off the page itself.
  const access = await requireEventScopedPageAccess(
    slug,
    event.id,
    'tasks:view',
    'tasks:manage'
  );

  const project = await prisma.project.findFirst({
    where: { id: projectId, eventId: event.id },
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
  if (!project) notFound();

  const [tasks, milestones, members, viewer, plan] = await Promise.all([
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
    listEventMembers(event.id),
    getCurrentUser(),
    loadResolvedEventPlan({ eventId: event.id, projectId: project.id }),
  ]);

  // #973 re-anchoring: for a Playbook-generated project, detect incomplete
  // provenance-tagged items whose dates no longer match the template offsets
  // under the event's current start date (i.e. the event date changed after
  // generation / last shift). The banner offers an explicit shift-or-keep
  // choice; nothing moves silently. Drift is derived from the stored
  // applied-anchor, not from localStorage.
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
      project={{
        id: project.id,
        name: project.name,
        description: project.description,
        status: project.status,
      }}
      tasks={tasks.map((t) => ({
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
      }))}
      milestones={milestones.map((m) => ({
        id: m.id,
        name: m.name,
        dueAt: m.dueAt ? m.dueAt.toISOString() : null,
        status: m.status,
        sortOrder: m.sortOrder,
      }))}
      members={members
        .filter((m) => m.userId)
        .map((m) => ({ clerkUserId: m.userId as string, email: m.email, role: m.role }))}
      plan={plan}
      />
    </>
  );
}
