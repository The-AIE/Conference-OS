/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import { SpeakerDirectoryClient } from "./SpeakerDirectoryClient";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  if (!event) return { title: "Event Not Found" };
  return {
    title: `Speaker Directory - ${event.name}`,
    description: `Browse all speakers across all ${event.name} events`,
  };
}

export interface DirectorySpeaker {
  name: string;
  photo: string | null;
  organization: string | null;
  jobTitle: string | null;
  linkedinUrl: string | null;
  xHandle: string | null;
  youtubeUrl: string | null;
  websiteUrl: string | null;
  talks: {
    sessionId: string;
    title: string;
    year: number;
    eventName: string;
    eventSlug: string;
    sessionType: string;
  }[];
  totalAppearances: number;
}

export default async function SpeakerDirectoryPage({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, slug: true },
  });

  if (!event) notFound();

  // Fetch ALL sessions with speakers across ALL events
  const allSessions = await prisma.session.findMany({
    where: {
      isPublished: true,
      speakerName: { not: null },
      sessionType: { notIn: ["BREAK", "LUNCH", "NETWORKING"] },
      event: { OR: [{ scheduleStatus: null }, { scheduleStatus: "PUBLISHED" }] },
    },
    include: {
      event: { select: { name: true, slug: true, startDate: true } },
      cfpSubmission: {
        select: {
          organization: true,
          jobTitle: true,
          photoUrl: true,
          linkedinUrl: true,
          xHandle: true,
          youtubeUrl: true,
          websiteUrl: true,
        },
      },
    },
    orderBy: { startTime: "desc" },
  });

  // Group by speaker name (lowercase key)
  const speakerMap = new Map<string, DirectorySpeaker>();

  for (const session of allSessions) {
    const key = session.speakerName!.toLowerCase();

    if (!speakerMap.has(key)) {
      speakerMap.set(key, {
        name: session.speakerName!,
        photo:
          session.speakerPhoto ??
          session.cfpSubmission?.photoUrl ??
          null,
        organization: session.cfpSubmission?.organization ?? null,
        jobTitle: session.cfpSubmission?.jobTitle ?? null,
        linkedinUrl: session.cfpSubmission?.linkedinUrl ?? null,
        xHandle: session.cfpSubmission?.xHandle ?? null,
        youtubeUrl: session.cfpSubmission?.youtubeUrl ?? null,
        websiteUrl: session.cfpSubmission?.websiteUrl ?? null,
        talks: [],
        totalAppearances: 0,
      });
    }

    const speaker = speakerMap.get(key)!;
    // Update photo/org/jobTitle if missing and newer data available
    if (!speaker.photo && (session.speakerPhoto || session.cfpSubmission?.photoUrl)) {
      speaker.photo = session.speakerPhoto ?? session.cfpSubmission?.photoUrl ?? null;
    }
    if (!speaker.organization && session.cfpSubmission?.organization) {
      speaker.organization = session.cfpSubmission.organization;
    }
    if (!speaker.jobTitle && session.cfpSubmission?.jobTitle) {
      speaker.jobTitle = session.cfpSubmission.jobTitle;
    }
    if (!speaker.linkedinUrl && session.cfpSubmission?.linkedinUrl) {
      speaker.linkedinUrl = session.cfpSubmission.linkedinUrl;
    }
    if (!speaker.xHandle && session.cfpSubmission?.xHandle) {
      speaker.xHandle = session.cfpSubmission.xHandle;
    }
    if (!speaker.youtubeUrl && session.cfpSubmission?.youtubeUrl) {
      speaker.youtubeUrl = session.cfpSubmission.youtubeUrl;
    }
    if (!speaker.websiteUrl && session.cfpSubmission?.websiteUrl) {
      speaker.websiteUrl = session.cfpSubmission.websiteUrl;
    }

    speaker.talks.push({
      sessionId: session.id,
      title: session.title,
      year: session.event.startDate.getFullYear(),
      eventName: session.event.name,
      eventSlug: session.event.slug,
      sessionType: session.sessionType,
    });
    speaker.totalAppearances++;
  }

  const speakers = Array.from(speakerMap.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );

  return (
    <div className="container mx-auto px-4 py-12">
      <div className="text-center mb-10">
        <h1 className="text-3xl font-bold mb-2">Speaker Directory</h1>
        <p className="text-muted-foreground">
          All speakers across every {event.name} event
        </p>
      </div>
      <SpeakerDirectoryClient speakers={speakers} currentEventSlug={event.slug} />
    </div>
  );
}
