/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  bodiesRequiringLicenseIds,
  CE_OPERATING_RUNBOOK,
  isCreditBodyKind,
  runCePreflight,
  type CreditBodyKindValue,
  type PreflightCheck,
} from '@/lib/ce-readiness';
import CeReadinessClient from './ce-readiness-client';

interface PageProps {
  params: Promise<{ slug: string }>;
}

export default async function CeReadinessPage({ params }: PageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });

  if (!event) {
    notFound();
  }

  const programs = await prisma.ceProgram.findMany({
    where: { eventId: event.id },
    orderBy: { createdAt: 'asc' },
    include: {
      approvals: { orderBy: { createdAt: 'asc' } },
      roles: { orderBy: { createdAt: 'asc' } },
    },
  });

  const serialized = programs.map((program) => {
    const approvals = program.approvals.map((a) => ({
      id: a.id,
      body: a.body,
      bodyName: a.bodyName,
      providerLegalName: a.providerLegalName,
      providerExternalId: a.providerExternalId,
      activityExternalId: a.activityExternalId,
      status: a.status,
      approvedAt: a.approvedAt ? a.approvedAt.toISOString() : null,
      expiresAt: a.expiresAt ? a.expiresAt.toISOString() : null,
      applicationDeadline: a.applicationDeadline
        ? a.applicationDeadline.toISOString()
        : null,
      reportingDeadline: a.reportingDeadline
        ? a.reportingDeadline.toISOString()
        : null,
      evidenceUrl: a.evidenceUrl,
      notes: a.notes,
    }));

    const roles = program.roles.map((r) => ({
      id: r.id,
      role: r.role,
      email: r.email,
      name: r.name,
      clerkUserId: r.clerkUserId,
    }));

    const liveChecks = runCePreflight({
      name: program.name,
      description: program.description,
      attendeeCopy: program.attendeeCopy,
      policiesAcknowledged: false,
      hasLearningDesign: Boolean(program.description?.trim()),
      approvals: approvals.map((a) => ({
        body: a.body as CreditBodyKindValue,
        bodyName: a.bodyName,
        status: a.status,
        providerLegalName: a.providerLegalName,
        providerExternalId: a.providerExternalId,
        activityExternalId: a.activityExternalId,
        expiresAt: a.expiresAt,
        approvedAt: a.approvedAt,
        evidenceUrl: a.evidenceUrl,
        applicationDeadline: a.applicationDeadline,
        reportingDeadline: a.reportingDeadline,
      })),
      roles: roles.map((r) => ({ role: r.role, email: r.email })),
    });

    const stored = program.preflightJson;
    const storedChecks: PreflightCheck[] | null = Array.isArray(stored)
      ? (stored as PreflightCheck[])
      : null;

    const intendedBodies = approvals
      .map((a) => a.body)
      .filter(isCreditBodyKind) as CreditBodyKindValue[];

    return {
      id: program.id,
      name: program.name,
      description: program.description,
      status: program.status,
      attendeeCopy: program.attendeeCopy,
      createdAt: program.createdAt.toISOString(),
      updatedAt: program.updatedAt.toISOString(),
      approvals,
      roles,
      liveChecks,
      storedChecks,
      licenseBodies: bodiesRequiringLicenseIds(intendedBodies),
    };
  });

  return (
    <CeReadinessClient
      eventId={event.id}
      slug={event.slug}
      eventName={event.name}
      programs={serialized}
      runbook={[...CE_OPERATING_RUNBOOK]}
    />
  );
}
