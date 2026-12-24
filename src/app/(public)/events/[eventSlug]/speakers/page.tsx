/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from "next/link";
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import { SpeakerCard, type SpeakerCardTalk } from "@/components/speaker-card";
import { normalizeOptionalDate } from "@/lib/optional-date";
import { buildCfpInvitationCopy, buildSpeakerLineupCopy, resolveCfpPublicPresentation } from "@/lib/cfp-public-copy";
import { getEventTypeCapabilities } from "@/lib/event-type";
import { isSchedulePublished } from "@/lib/schedule-visibility";
import { isSessionWithinEventWindow } from "@/lib/schedule-editor";
import { resolveVisualTemplate } from "@/lib/visual-templates";
import { directorySpeakerIdentities } from "@/lib/public-speaker-people";
import {
  linkedSpeakerProfile,
  resolvePublicSpeakerDisplay as resolveSpeakerDisplay,
  soleLinkedAccount,
  speakerSnapshot,
  publicSpeakerNameKey,
  type LinkedSpeakerProfiles,
} from "@/lib/speaker-display";
import { loadLinkedSpeakerProfiles } from "@/lib/speaker-linked-profiles";
import { EVENT_METADATA_SELECT, eventSubpageMetadata } from "@/lib/event-metadata";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: EVENT_METADATA_SELECT,
  });
  if (!event) return { title: "Event Not Found" };
  return eventSubpageMetadata(
    event,
    "Speakers",
    "/speakers",
    `Meet the speakers at ${event.name}`
  );
}

type SessionRow = {
  id: string;
  title: string;
  sessionType: string;
  startTime: Date;
  speakerName: string | null;
  speakerTitle?: string | null;
  speakerCompany?: string | null;
  speakerPhoto: string | null;
  speakerClerkUserId: string | null;
  speakers?: ReadonlyArray<{
    name: string;
    title?: string | null;
    company?: string | null;
    imageUrl?: string | null;
    linkedinUrl?: string | null;
    bio?: string | null;
    displayOrder?: number | null;
    clerkUserId?: string | null;
  }> | null;
  room: { name: string } | null;
  cfpSubmission: {
    clerkUserId: string | null;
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

/** Use the linked speaker profile only for missing owned snapshot fields. */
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
    const talk: SpeakerCardTalk = {
      title: session.title,
      sessionType: session.sessionType,
      startTime: session.startTime.toISOString(),
      roomName: session.room?.name ?? null,
      sessionId: session.id,
    };
    for (const person of directorySpeakerIdentities(session)) {
      const key = publicSpeakerNameKey(person.name);
      if (!key) continue;
      const existing = byName.get(key);
      if (existing) {
        if (!existing.talks.some((item) => item.sessionId === session.id)) {
          existing.talks.push(talk);
        }
        if (session.sessionType === "KEYNOTE") existing.isKeynote = true;
        // Keep the first snapshot when accounts differ, even if a field is blank.
        const sameAccount = existing.linkedAccounts[0] === person.clerkUserId;
        if (sameAccount && !existing.photo && person.photo) existing.photo = person.photo;
        if (sameAccount && !existing.jobTitle && person.jobTitle) existing.jobTitle = person.jobTitle;
        if (sameAccount && !existing.organization && person.organization) {
          existing.organization = person.organization;
        }
        existing.linkedAccounts.push(person.clerkUserId);
      } else {
        byName.set(key, {
          name: person.name,
          photo: person.photo,
          jobTitle: person.jobTitle,
          organization: person.organization,
          isKeynote: session.sessionType === "KEYNOTE",
          talks: [talk],
          clerkUserId: null,
          linkedAccounts: [person.clerkUserId],
        });
      }
    }
  }

  // Use snapshots when a same-name group links to multiple accounts, avoiding an ambiguous profile
  // attribution.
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
          sessionType: { notIn: ["BREAK", "LUNCH", "NETWORKING"] },
          OR: [
            { speakerName: { not: null } },
            { speakers: { some: {} } },
          ],
        },
        include: {
          room: true,
          speakers: { orderBy: [{ displayOrder: "asc" }, { id: "asc" }] },
          cfpSubmission: {
            select: {
              eventId: true, clerkUserId: true, firstName: true, lastName: true,
              organization: true,
              jobTitle: true,
            },
          },
        },
        orderBy: [{ startTime: "asc" }, { id: "asc" }],
      },
    },
  });

  if (!event) notFound();

  // Match schedule/sessions: only in-window published talks so speaker cards
  // never deep-link to #session-/* targets that the schedule omits.
  const publicSessions = isSchedulePublished(event.scheduleStatus) &&
    ['PUBLISHED', 'COMPLETED'].includes(event.status) &&
    (event.visibility == null || event.visibility === 'PUBLIC')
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
    publicSessions.flatMap((session) => [
      session.speakerClerkUserId,
      ...(session.speakers ?? []).map((row) => row.clerkUserId),
    ]),
  );
  const grouped = groupSpeakers(publicSessions, profiles);
  const keynotes = grouped.filter((s) => s.isKeynote);
  const regularSpeakers = grouped.filter((s) => !s.isKeynote);
  const visualTemplate = resolveVisualTemplate(event.features);
  const isBroadside = visualTemplate === "broadside";
  const now = new Date();
  const showCfp = getEventTypeCapabilities(event.eventType).showCfp;
  const presentation = resolveCfpPublicPresentation({
    showCfp,
    cfpOpen: event.cfpOpen,
    cfpCloseDate: event.cfpCloseDate,
    status: event.status,
    endDate: event.endDate,
    now,
  });
  const copy = presentation.featureOff ? null : presentation.copy;
  const invitation = copy?.state === "open" ? buildCfpInvitationCopy({
    eventName: event.name,
    eventSlug: event.slug,
    cfpCloseDate: event.cfpCloseDate,
    startDate: event.startDate,
    timezone: event.timezone,
  }) : null;
  // Preserve the existing roster wording for terminal events. CFP status and CTAs come from copy.
  const endDate = normalizeOptionalDate(event.endDate);
  const terminalEvent = event.status === "CANCELLED" || event.status === "COMPLETED" ||
    (endDate != null && now.getTime() > endDate.getTime());
  const showPendingLineup = copy != null && copy.state !== "open" && !terminalEvent && publicSessions.length === 0;
  const showEmptyRoster = copy != null && terminalEvent && publicSessions.length === 0;
  const showSpeakersComingSoon = presentation.featureOff && publicSessions.length === 0;

  return (
    <div
      className={
        isBroadside
          ? "mx-auto max-w-4xl px-4 py-16 sm:px-6"
          : "container mx-auto px-4 py-12"
      }
      data-cfp-state={copy?.state}
      data-cfp-tense={copy?.tense}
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

      {invitation ? (
        <section
          className={
            isBroadside
              ? "mb-12 rounded-xl border border-stone-300 bg-white p-6 sm:p-8"
              : "mx-auto mb-10 max-w-3xl rounded-xl border border-nebula-200 bg-nebula-50/60 p-6 text-center sm:p-8"
          }
          aria-labelledby="cfp-invitation-heading"
          data-cfp-invitation="open"
        >
          <h2
            id="cfp-invitation-heading"
            className={
              isBroadside
                ? "text-3xl text-stone-950"
                : "text-2xl font-bold text-gray-900"
            }
          >
            {invitation.heading}
          </h2>
          <p
            className={
              isBroadside ? "mt-3 text-stone-700" : "mt-3 text-gray-700"
            }
          >
            {invitation.body}
          </p>
          <p className="mt-3 text-gray-700">{copy?.body}</p>
          <div
            className={
              isBroadside
                ? "mt-5 flex flex-col gap-3 sm:flex-row sm:items-center"
                : "mt-5 flex flex-col items-center gap-3 sm:flex-row sm:justify-center"
            }
          >
            <Link
              href={`/events/${event.slug}/cfp`}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-nebula-600 px-6 py-2 font-semibold text-white hover:bg-nebula-700"
            >
              Submit a talk
            </Link>
            <Link
              href="/profile"
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-gray-300 bg-white px-6 py-2 font-semibold text-gray-800 hover:bg-gray-50"
            >
              Create or manage your profile
            </Link>
          </div>
          <p
            className={
              isBroadside ? "mt-4 text-sm text-stone-600" : "mt-4 text-sm text-gray-600"
            }
          >
            {invitation.lineup}
          </p>
        </section>
      ) : showPendingLineup ? (
        <p className="py-8 text-center text-muted-foreground">{buildSpeakerLineupCopy(event)}</p>
      ) : showEmptyRoster ? (
        <p className="py-8 text-center text-muted-foreground">
          No speakers are listed for this event.
        </p>
      ) : showSpeakersComingSoon ? (
        <p className="py-8 text-center text-muted-foreground">
          Speakers will be announced soon.
        </p>
      ) : null}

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

      {copy?.state === "closed" && (
        <section className="mx-auto mt-8 max-w-3xl p-6 text-center" aria-labelledby="cfp-status-heading">
          <h2 id="cfp-status-heading" className="text-2xl font-bold">{copy.heading}</h2>
          <p className="mt-3 text-gray-700">{copy.body}</p>
        </section>
      )}

      {copy?.showInterestList && (
        <section
          className="mx-auto mt-8 max-w-3xl rounded-xl border border-nebula-200 bg-nebula-50/60 p-6 sm:p-8"
          aria-labelledby="speak-cta-heading"
        >
          <h2 id="speak-cta-heading" className="text-2xl font-bold text-gray-900">
            Speak at {event.name}
          </h2>
          <p className="mt-3 text-gray-700">
            We want talks from people who have shipped AI at work: what you
            built, what broke, and what you would do differently. Our audience is
            practitioners, buyers, and the executives who sign off, so the best
            talks give them something they can use on Monday.
          </p>
          <p className="mt-3 text-gray-700">
            Create a free speaker account, add your profile, and submit your
            talk. A strong proposal is a specific story from work: what you
            built, what broke, and what you would do differently.
          </p>
          <p className="mt-3 text-gray-700">{copy.body}</p>
          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
            <Link
              href={`/events/${event.slug}/speak`}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-nebula-600 px-6 py-2 font-semibold text-white hover:bg-nebula-700"
            >
              Get notified when the CFP opens
            </Link>
          </div>
        </section>
      )}
    </div>
  );
}
