/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import { SpeakerCard } from "@/components/SpeakerCard";
import { isSchedulePublished } from "@/lib/schedule-visibility";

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
    title: `Speakers - ${event.name}`,
    description: `Meet the speakers at ${event.name}`,
  };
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

  const publicSessions = isSchedulePublished(event.scheduleStatus)
    ? event.sessions
    : [];
  const keynotes = publicSessions.filter((s) => s.sessionType === "KEYNOTE");
  const regularSpeakers = publicSessions.filter(
    (s) => s.sessionType !== "KEYNOTE"
  );

  return (
    <div className="container mx-auto px-4 py-12">
      <div className="text-center mb-10">
        <h1 className="text-2xl md:text-3xl font-bold mb-2">Speakers</h1>
        <p className="text-muted-foreground mb-4">{event.name}</p>
      </div>

      {keynotes.length > 0 && (
        <section className="mb-14">
          <h2 className="text-xl font-bold mb-6 text-center">
            Keynote Speakers
          </h2>
          <div className="flex flex-wrap justify-center gap-6">
            {keynotes.map((session) => (
              <SpeakerCard
                key={session.id}
                speakerName={session.speakerName!}
                speakerPhoto={session.speakerPhoto}
                jobTitle={session.cfpSubmission?.jobTitle}
                organization={session.cfpSubmission?.organization}
                talkTitle={session.title}
                sessionType={session.sessionType}
                startTime={session.startTime.toISOString()}
                roomName={session.room?.name ?? null}
                sessionId={session.id}
                eventSlug={event.slug}
              />
            ))}
          </div>
        </section>
      )}

      {regularSpeakers.length > 0 && (
        <section className="mb-14">
          <h2 className="text-xl font-bold mb-6 text-center">Speakers</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-6">
            {regularSpeakers.map((session) => (
              <SpeakerCard
                key={session.id}
                speakerName={session.speakerName!}
                speakerPhoto={session.speakerPhoto}
                jobTitle={session.cfpSubmission?.jobTitle}
                organization={session.cfpSubmission?.organization}
                talkTitle={session.title}
                sessionType={session.sessionType}
                startTime={session.startTime.toISOString()}
                roomName={session.room?.name ?? null}
                sessionId={session.id}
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
