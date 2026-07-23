/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import { SpeakerCard, type SpeakerCardTalk } from "@/components/SpeakerCard";
import { isSchedulePublished } from "@/lib/schedule-visibility";
import { isSessionWithinEventWindow } from "@/lib/schedule-editor";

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
    title: `Speakers — ${event.name}`,
    description: `Meet the speakers at ${event.name}`,
  };
}

type SessionRow = {
  id: string;
  title: string;
  sessionType: string;
  startTime: Date;
  speakerName: string | null;
  speakerPhoto: string | null;
  room: { name: string } | null;
  cfpSubmission: {
    organization: string | null;
    jobTitle: string | null;
  } | null;
};

type GroupedSpeaker = {
  name: string;
  photo: string | null;
  jobTitle: string | null;
  organization: string | null;
  isKeynote: boolean;
  talks: SpeakerCardTalk[];
};

/** One card per speaker; multi-talk speakers list talks under a single name. */
function groupSpeakers(sessions: SessionRow[]): GroupedSpeaker[] {
  const byName = new Map<string, GroupedSpeaker>();

  for (const session of sessions) {
    const name = session.speakerName?.trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const talk: SpeakerCardTalk = {
      title: session.title,
      sessionType: session.sessionType,
      startTime: session.startTime.toISOString(),
      roomName: session.room?.name ?? null,
      sessionId: session.id,
    };
    const existing = byName.get(key);
    if (existing) {
      existing.talks.push(talk);
      if (session.sessionType === "KEYNOTE") existing.isKeynote = true;
      if (!existing.photo && session.speakerPhoto) {
        existing.photo = session.speakerPhoto;
      }
      if (!existing.jobTitle && session.cfpSubmission?.jobTitle) {
        existing.jobTitle = session.cfpSubmission.jobTitle;
      }
      if (!existing.organization && session.cfpSubmission?.organization) {
        existing.organization = session.cfpSubmission.organization;
      }
    } else {
      byName.set(key, {
        name,
        photo: session.speakerPhoto,
        jobTitle: session.cfpSubmission?.jobTitle ?? null,
        organization: session.cfpSubmission?.organization ?? null,
        isKeynote: session.sessionType === "KEYNOTE",
        talks: [talk],
      });
    }
  }

  return Array.from(byName.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
}

/**
 * Per-event speakers page: current event only (keynotes + speakers).
 * Cross-event directory lives at /speakers.
 */
export default async function SpeakersPage({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      sessions: {
        where: {
          isPublished: true,
          speakerName: { not: null },
          sessionType: { notIn: ["BREAK", "LUNCH", "NETWORKING"] },
        },
        include: {
          room: true,
          cfpSubmission: {
            select: {
              organization: true,
              jobTitle: true,
            },
          },
        },
        orderBy: { startTime: "asc" },
      },
    },
  });

  if (!event) notFound();

  // Match schedule/sessions: only in-window published talks so speaker cards
  // never deep-link to #session-/* targets that the schedule omits.
  const publicSessions = isSchedulePublished(event.scheduleStatus)
    ? event.sessions.filter((session) =>
        isSessionWithinEventWindow(
          session.startTime,
          session.endTime,
          event.startDate,
          event.endDate,
        ),
      )
    : [];
  const grouped = groupSpeakers(publicSessions);
  const keynotes = grouped.filter((s) => s.isKeynote);
  const regularSpeakers = grouped.filter((s) => !s.isKeynote);

  return (
    <div className="container mx-auto px-4 py-12">
      <div className="text-center mb-10">
        <h1 className="text-2xl md:text-3xl font-bold mb-2">Speakers</h1>
        <p className="text-muted-foreground mb-4">{event.name}</p>
      </div>

      {keynotes.length > 0 && (
        <section className="mb-14" aria-labelledby="keynote-speakers-heading">
          <h2
            id="keynote-speakers-heading"
            className="text-xl font-bold mb-6 text-center"
          >
            Keynote Speakers
          </h2>
          <div className="flex flex-wrap justify-center gap-6">
            {keynotes.map((speaker) => (
              <SpeakerCard
                key={speaker.name}
                speakerName={speaker.name}
                speakerPhoto={speaker.photo}
                jobTitle={speaker.jobTitle}
                organization={speaker.organization}
                talks={speaker.talks}
                eventSlug={event.slug}
              />
            ))}
          </div>
        </section>
      )}

      {regularSpeakers.length > 0 && (
        <section className="mb-14" aria-labelledby="speakers-heading">
          <h2 id="speakers-heading" className="text-xl font-bold mb-6 text-center">
            Speakers
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-6">
            {regularSpeakers.map((speaker) => (
              <SpeakerCard
                key={speaker.name}
                speakerName={speaker.name}
                speakerPhoto={speaker.photo}
                jobTitle={speaker.jobTitle}
                organization={speaker.organization}
                talks={speaker.talks}
                eventSlug={event.slug}
              />
            ))}
          </div>
        </section>
      )}

      {publicSessions.length === 0 && (
        <p className="text-center text-muted-foreground py-12">
          Speakers will be announced soon. Stay tuned!
        </p>
      )}
    </div>
  );
}
