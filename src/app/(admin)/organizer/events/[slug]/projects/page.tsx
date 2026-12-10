/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { resolveClerkAdminRole } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { loadProjectList } from '@/lib/project-loaders';
import { toProjectListPage } from '@/lib/project-page-adapters';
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

  // Show the Team link only to site admins or verified demo viewers because that page does not admit
  // ordinary event membership.
  const adminRole = await resolveClerkAdminRole();
  const canAccessTeamPage =
    (adminRole.status === 'ok' && adminRole.role === 'admin') ||
    (await hasDemoPreviewViewAccess(event.id));

  // Use the event-scoped task permissions shared by project detail so event OWNER/ADMIN members can
  // load the list.
  const access = await requireEventScopedPageAccess(
    slug,
    event.id,
    'tasks:view',
    'tasks:manage'
  );

  const data = await loadProjectList(event.id);

  // Upsert curated playbook defaults before listing templates for the picker.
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
      projects={toProjectListPage(data)}
    />
  );
}
