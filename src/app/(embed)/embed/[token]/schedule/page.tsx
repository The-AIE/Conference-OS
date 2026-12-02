/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { isSchedulePublished } from "@/lib/schedule-visibility";
import { isSessionWithinEventWindow } from "@/lib/schedule-editor";
import {
  buildFrameAncestorsCsp,
  clientIpFromHeaders,
  evaluateEmbedAccess,
  hostFromOriginOrReferer,
} from "@/lib/embed-access";
import { EmbedUnauthorized } from "./embed-unauthorized";
import { EmbedScheduleView } from "./embed-schedule-view";

export const dynamic = "force-dynamic";

interface EmbedSchedulePageProps {
  params: Promise<{ token: string }>;
}

export async function generateMetadata({ params }: EmbedSchedulePageProps) {
  const { token } = await params;
  const config = await prisma.embedConfig.findUnique({
    where: { token },
    select: {
      enabled: true, kind: true, allowedDomains: true, allowedCidrs: true,
      event: { select: { name: true, scheduleStatus: true } },
    },
  });
  const headerStore = await headers();
  if (!config || config.kind !== "SCHEDULE" || !isSchedulePublished(config.event.scheduleStatus) || !evaluateEmbedAccess({
    enabled: config.enabled, allowedDomains: config.allowedDomains, allowedCidrs: config.allowedCidrs,
    requestHost: hostFromOriginOrReferer(headerStore.get("origin"), headerStore.get("referer")),
    clientIp: clientIpFromHeaders(headerStore),
  }).allowed) {
    return { title: "Embed unavailable", robots: { index: false, follow: false } };
  }
  return {
    title: `Schedule — ${config.event.name}`,
    robots: { index: false, follow: false },
  };
}

export default async function EmbedSchedulePage({
  params,
}: EmbedSchedulePageProps) {
  const { token } = await params;
  if (!token || token.length < 16) {
    notFound();
  }

  const config = await prisma.embedConfig.findUnique({
    where: { token },
    include: {
      event: {
        select: {
          id: true,
          name: true,
          slug: true,
          status: true,
          scheduleStatus: true,
          timezone: true,
          startDate: true,
          endDate: true,
        },
      },
    },
  });

  if (!config || config.kind !== "SCHEDULE") {
    notFound();
  }

  // The bearer token authorizes this schedule; origin/IP and schedule publication still apply.

  const headerStore = await headers();
  const requestHost = hostFromOriginOrReferer(
    headerStore.get("origin"),
    headerStore.get("referer"),
  );
  const clientIp = clientIpFromHeaders({
    get: (name) => headerStore.get(name),
  });

  const access = evaluateEmbedAccess({
    enabled: config.enabled,
    allowedDomains: config.allowedDomains,
    allowedCidrs: config.allowedCidrs,
    requestHost,
    clientIp,
  });

  const frameAncestors = buildFrameAncestorsCsp(
    access.allowed ? config.allowedDomains : [],
  );

  if (!access.allowed) {
    return (
      <EmbedUnauthorized
        message="This embed isn't authorized for this domain."
        detail={access.reason}
        frameAncestors={frameAncestors}
      />
    );
  }

  if (!isSchedulePublished(config.event.scheduleStatus)) {
    return (
      <EmbedUnauthorized
        message="The schedule is not published yet."
        frameAncestors={frameAncestors}
        tone="info"
      />
    );
  }

  const sessions = await prisma.session.findMany({
    where: {
      eventId: config.eventId,
      isPublished: true,
    },
    select: {
      id: true,
      title: true,
      description: true,
      speakerName: true,
      speakerTitle: true,
      speakerCompany: true,
      sessionType: true,
      startTime: true,
      endTime: true,
      track: {
        select: { id: true, name: true, color: true },
      },
      room: {
        select: { name: true },
      },
    },
    orderBy: [{ startTime: "asc" }, { track: { name: "asc" } }],
  });

  const publicSessions = sessions.filter((session) =>
    isSessionWithinEventWindow(
      session.startTime,
      session.endTime,
      config.event.startDate,
      config.event.endDate,
    ),
  );

  return (
    <EmbedScheduleView
      eventName={config.event.name}
      timezone={config.event.timezone}
      sessions={publicSessions.map((s) => ({
        id: s.id,
        title: s.title,
        description: s.description,
        speakerName: s.speakerName,
        speakerTitle: s.speakerTitle,
        speakerCompany: s.speakerCompany,
        sessionType: s.sessionType,
        startTime: s.startTime.toISOString(),
        endTime: s.endTime.toISOString(),
        track: s.track,
        roomName: s.room?.name ?? null,
      }))}
      frameAncestors={frameAncestors}
    />
  );
}
