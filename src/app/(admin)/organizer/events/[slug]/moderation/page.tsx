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
  DEFAULT_PEER_MESSAGE_DAILY_LIMIT,
  resolveDailyLimit,
} from '@/lib/message-safety';
import {
  ModerationClient,
  type ModerationReportRow,
} from './moderation-client';

export default async function PeerMessageModerationPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      slug: true,
      peerMessageDailyLimit: true,
    },
  });
  if (!event) notFound();

  const rows = await prisma.messageReport.findMany({
    where: { eventId: event.id },
    orderBy: { createdAt: 'desc' },
    take: 200,
    include: {
      message: {
        select: {
          id: true,
          body: true,
          status: true,
          createdAt: true,
          fromRegistrationId: true,
          toRegistrationId: true,
        },
      },
      reporter: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          organization: true,
        },
      },
      reported: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          organization: true,
          peerMessagingDisabled: true,
        },
      },
    },
  });

  const reports: ModerationReportRow[] = rows.map((r) => ({
    id: r.id,
    status: r.status,
    reason: r.reason,
    actionTaken: r.actionTaken,
    resolutionNote: r.resolutionNote,
    createdAt: r.createdAt.toISOString(),
    resolvedAt: r.resolvedAt?.toISOString() ?? null,
    message: {
      id: r.message.id,
      body: r.message.body,
      status: r.message.status,
      createdAt: r.message.createdAt.toISOString(),
      fromRegistrationId: r.message.fromRegistrationId,
      toRegistrationId: r.message.toRegistrationId,
    },
    reporter: {
      id: r.reporter.id,
      firstName: r.reporter.firstName,
      lastName: r.reporter.lastName,
      organization: r.reporter.organization,
    },
    reported: {
      id: r.reported.id,
      firstName: r.reported.firstName,
      lastName: r.reported.lastName,
      organization: r.reported.organization,
      peerMessagingDisabled: r.reported.peerMessagingDisabled,
    },
  }));

  const dailyLimit =
    resolveDailyLimit(event.peerMessageDailyLimit) ||
    DEFAULT_PEER_MESSAGE_DAILY_LIMIT;

  return (
    <ModerationClient
      event={{ id: event.id, name: event.name, slug: event.slug }}
      reports={reports}
      dailyLimit={dailyLimit}
    />
  );
}
