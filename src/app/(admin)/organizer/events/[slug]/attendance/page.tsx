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
  AttendanceDeskClient,
  type ExceptionRow,
  type SessionOption,
} from './attendance-client';

interface PageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ session?: string; status?: string }>;
}

export default async function AttendanceDeskPage({
  params,
  searchParams,
}: PageProps) {
  const { slug } = await params;
  const sp = await searchParams;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true, timezone: true },
  });
  if (!event) notFound();

  const statusFilter =
    sp.status === 'RESOLVED' ||
    sp.status === 'DISMISSED' ||
    sp.status === 'ALL' ||
    sp.status === 'OPEN'
      ? sp.status
      : 'OPEN';

  const [exceptions, sessions, openCount] = await Promise.all([
    prisma.attendanceException.findMany({
      where: {
        eventId: event.id,
        ...(statusFilter === 'ALL' ? {} : { status: statusFilter }),
      },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
      take: 200,
    }),
    prisma.session.findMany({
      where: { eventId: event.id },
      select: {
        id: true,
        title: true,
        startTime: true,
        endTime: true,
        isPublished: true,
      },
      orderBy: { startTime: 'asc' },
    }),
    prisma.attendanceException.count({
      where: { eventId: event.id, status: 'OPEN' },
    }),
  ]);

  const registrationIds = Array.from(
    new Set(exceptions.map((e) => e.registrationId))
  );
  const registrations =
    registrationIds.length > 0
      ? await prisma.registration.findMany({
          where: { id: { in: registrationIds }, eventId: event.id },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            checkInAt: true,
          },
        })
      : [];
  const regById = new Map(registrations.map((r) => [r.id, r]));
  const sessionById = new Map(sessions.map((s) => [s.id, s]));

  const exceptionRows: ExceptionRow[] = exceptions.map((ex) => {
    const reg = regById.get(ex.registrationId);
    const session = ex.sessionId ? sessionById.get(ex.sessionId) : null;
    return {
      id: ex.id,
      kind: ex.kind,
      status: ex.status as ExceptionRow['status'],
      sessionId: ex.sessionId,
      sessionTitle: session?.title ?? null,
      registrationId: ex.registrationId,
      attendeeName: reg
        ? `${reg.firstName} ${reg.lastName}`.trim()
        : 'Unknown',
      attendeeEmail: reg?.email ?? '',
      eventCheckInAt: reg?.checkInAt ? reg.checkInAt.toISOString() : null,
      detail: (ex.detail as Record<string, unknown> | null) ?? null,
      resolutionNote: ex.resolutionNote,
      resolvedByClerkId: ex.resolvedByClerkId,
      resolvedAt: ex.resolvedAt ? ex.resolvedAt.toISOString() : null,
      createdAt: ex.createdAt.toISOString(),
    };
  });

  const sessionOptions: SessionOption[] = sessions.map((s) => ({
    id: s.id,
    title: s.title,
    startTime: s.startTime.toISOString(),
    endTime: s.endTime.toISOString(),
    isPublished: s.isPublished,
  }));

  return (
    <AttendanceDeskClient
      event={{
        id: event.id,
        slug: event.slug,
        name: event.name,
        timezone: event.timezone,
      }}
      exceptions={exceptionRows}
      sessions={sessionOptions}
      openCount={openCount}
      initialStatusFilter={statusFilter}
      initialSessionId={sp.session ?? sessionOptions[0]?.id ?? ''}
    />
  );
}
