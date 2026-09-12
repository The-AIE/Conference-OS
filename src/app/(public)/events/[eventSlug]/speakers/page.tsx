/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import { SpeakerCard, type SpeakerCardTalk } from "@/components/speaker-card";
import { isSchedulePublished } from "@/lib/schedule-visibility";
import { isSessionWithinEventWindow } from "@/lib/schedule-editor";
import { resolveVisualTemplate } from "@/lib/visual-templates";
import {
  linkedSpeakerProfile,
  resolveSpeakerDisplay,
  soleLinkedAccount,
  speakerSnapshot,
  type LinkedSpeakerProfiles,
} from "@/lib/speaker-display";
import { loadLinkedSpeakerProfiles } from "@/lib/speaker-linked-profiles";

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
  speakerClerkUserId: string | null;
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
  clerkUserId: string | null;
  /** Every session's link in this name group; see soleLinkedAccount. */
  linkedAccounts: Array<string | null>;
};

/** #2001: a linked speaker's own profile fields win, field by field. */
function withLinkedProfile(
  speaker: GroupedSpeaker,
  profiles: LinkedSpeakerProfiles,
): GroupedSpeaker {
  const profile = linkedSpeakerProfile(profiles, speaker.clerkUserId);
  if (!profile) return speaker;
  const display = resolveSpeakerDisplay(
    speakerSnapshot({
      photo: speaker.photo,
      jobTitle: speaker.jobTitle,
      company: speaker.organization,
    }),
    profile,
  );
  return {
    ...speaker,
    photo: display.photo,
    jobTitle: display.jobTitle,
    organization: display.company,
  };
}

/** One card per speaker; multi-talk speakers list talks under a single name. */
function groupSpeakers(
  sessions: SessionRow[],
  profiles: LinkedSpeakerProfiles,
): GroupedSpeaker[] {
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
      existing.linkedAccounts.push(session.speakerClerkUserId);
    } else {
      byName.set(key, {
        name,
        photo: session.speakerPhoto,
        jobTitle: session.cfpSubmission?.jobTitle ?? null,
        organization: session.cfpSubmission?.organization ?? null,
        isKeynote: session.sessionType === "KEYNOTE",
        talks: [talk],
        clerkUserId: null,
        linkedAccounts: [session.speakerClerkUserId],
      });
    }
  }

  // #2001: a same-name group linked to two different accounts shows snapshots.
  return Array.from(byName.values(), (speaker) =>
    withLinkedProfile(
      { ...speaker, clerkUserId: soleLinkedAccount(speaker.linkedAccounts) },
      profiles,
    ),
  ).sort((a, b) =>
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
  const profiles = await loadLinkedSpeakerProfiles(
    publicSessions.map((session) => session.speakerClerkUserId),
  );
  const grouped = groupSpeakers(publicSessions, profiles);
  const keynotes = grouped.filter((s) => s.isKeynote);
  const regularSpeakers = grouped.filter((s) => !s.isKeynote);
  const visualTemplate = resolveVisualTemplate(event.features);
  const isBroadside = visualTemplate === "broadside";

  return (
    <div
      className={
        isBroadside
          ? "mx-auto max-w-4xl px-4 py-16 sm:px-6"
          : "container mx-auto px-4 py-12"
      }
      data-speaker-variant={
        isBroadside ? "portrait-editorial" : "flip-dense"
      }
    >
      <div className={isBroadside ? "mb-12" : "mb-10 text-center"}>
        <h1
          className={
            isBroadside
              ? "vt-hero-display mb-3 text-4xl text-stone-950 sm:text-5xl"
              : "mb-2 text-2xl font-bold md:text-3xl"
          }
        >
          Speakers
        </h1>
        <p
          className={
            isBroadside
              ? "text-base text-stone-600"
              : "mb-4 text-muted-foreground"
          }
        >
          {event.name}
        </p>
      </div>

      {keynotes.length > 0 && (
        <section className="mb-14" aria-labelledby="keynote-speakers-heading">
          <h2
            id="keynote-speakers-heading"
            className={
              isBroadside
                ? "vt-meta-label mb-6"
                : "mb-6 text-center text-xl font-bold"
            }
          >
            Keynote Speakers
          </h2>
          <div
            className={
              isBroadside
                ? "divide-y divide-stone-200"
                : "flex flex-wrap justify-center gap-6"
            }
          >
            {keynotes.map((speaker) => (
              <SpeakerCard
                key={speaker.name}
                speakerName={speaker.name}
                speakerPhoto={speaker.photo}
                jobTitle={speaker.jobTitle}
                organization={speaker.organization}
                talks={speaker.talks}
                eventSlug={event.slug}
                visualTemplate={visualTemplate}
              />
            ))}
          </div>
        </section>
      )}

      {regularSpeakers.length > 0 && (
        <section className="mb-14" aria-labelledby="speakers-heading">
          <h2
            id="speakers-heading"
            className={
              isBroadside
                ? "vt-meta-label mb-6"
                : "mb-6 text-center text-xl font-bold"
            }
          >
            Speakers
          </h2>
          <div
            className={
              isBroadside
                ? "divide-y divide-stone-200"
                : "grid grid-cols-1 gap-6 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"
            }
          >
            {regularSpeakers.map((speaker) => (
              <SpeakerCard
                key={speaker.name}
                speakerName={speaker.name}
                speakerPhoto={speaker.photo}
                jobTitle={speaker.jobTitle}
                organization={speaker.organization}
                talks={speaker.talks}
                eventSlug={event.slug}
                visualTemplate={visualTemplate}
              />
            ))}
          </div>
        </section>
      )}

      {publicSessions.length === 0 && (
        <p className="py-12 text-center text-muted-foreground">
          Speakers will be announced soon. Stay tuned!
        </p>
      )}
    </div>
  );
}
