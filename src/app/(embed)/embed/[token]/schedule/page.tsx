/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
      enabled: true,
      event: { select: { name: true } },
    },
  });
  if (!config?.enabled) {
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

  // #116 private-event interaction: serving via an enabled EmbedConfig with a
  // non-empty allowlist is the organizer's explicit allow. Empty allowlist and
  // disabled configs remain fail-closed below.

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
