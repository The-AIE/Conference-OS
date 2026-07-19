/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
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

  // Build a set of speaker names for the current event
  const publicSessions = isSchedulePublished(event.scheduleStatus) ? event.sessions : [];
  const currentSpeakerNames = new Set(publicSessions.map((s) => s.speakerName!.toLowerCase()));

  // Find returning speakers: speakers who also appeared at past events
  const pastSessions = await prisma.session.findMany({
    where: {
      isPublished: true,
      speakerName: { not: null },
      sessionType: { notIn: ["BREAK", "LUNCH", "NETWORKING"] },
      event: {
        slug: { not: eventSlug },
        endDate: { lt: event.startDate },
        OR: [{ scheduleStatus: null }, { scheduleStatus: "PUBLISHED" }],
      },
    },
    include: {
      event: { select: { name: true, startDate: true } },
    },
    orderBy: { startTime: "asc" },
  });

  // Track past appearances per speaker (by lowercase name)
  const pastAppearances = new Map<
    string,
    { count: number; years: Set<number> }
  >();
  for (const ps of pastSessions) {
    const key = ps.speakerName!.toLowerCase();
    if (!currentSpeakerNames.has(key)) continue;
    if (!pastAppearances.has(key)) {
      pastAppearances.set(key, { count: 0, years: new Set() });
    }
    const entry = pastAppearances.get(key)!;
    entry.count++;
    entry.years.add(ps.event.startDate.getFullYear());
  }

  // Separate keynotes, regular speakers, and returning speakers
  const keynotes = publicSessions.filter(
    (s) => s.sessionType === "KEYNOTE"
  );
  const regularSpeakers = publicSessions.filter(
    (s) => s.sessionType !== "KEYNOTE" && !pastAppearances.has(s.speakerName!.toLowerCase())
  );
  const returningSpeakers = publicSessions.filter(
    (s) => s.sessionType !== "KEYNOTE" && pastAppearances.has(s.speakerName!.toLowerCase())
  );

  function renderGrid(
    sessions: NonNullable<typeof event>["sessions"],
    showReturning = false
  ) {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-6">
        {sessions.map((session) => {
          const pa = pastAppearances.get(
            session.speakerName!.toLowerCase()
          );
          return (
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
              eventSlug={event!.slug}
              appearances={
                showReturning && pa
                  ? pa.count + 1
                  : undefined
              }
              years={
                showReturning && pa
                  ? Array.from(pa.years).sort()
                  : undefined
              }
            />
          );
        })}
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 py-12">
      <div className="text-center mb-10">
        <h1 className="text-2xl md:text-3xl font-bold mb-2">Speakers</h1>
        <p className="text-muted-foreground mb-4">{event.name}</p>
        <Button variant="outline" size="sm" asChild>
          <Link href={`/events/${event.slug}/speakers/directory`}>
            View Speaker Directory
          </Link>
        </Button>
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
                eventSlug={event!.slug}
              />
            ))}
          </div>
        </section>
      )}

      {regularSpeakers.length > 0 && (
        <section className="mb-14">
          <h2 className="text-xl font-bold mb-6 text-center">Speakers</h2>
          {renderGrid(regularSpeakers)}
        </section>
      )}

      {returningSpeakers.length > 0 && (
        <section className="mb-14">
          <h2 className="text-xl font-bold mb-6 text-center">
            Returning Speakers
          </h2>
          {renderGrid(returningSpeakers, true)}
        </section>
      )}

      {event.sessions.length === 0 && (
        <p className="text-center text-muted-foreground py-12">
          Speakers will be announced soon. Stay tuned!
        </p>
      )}
    </div>
  );
}
