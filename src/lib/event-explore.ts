/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { prisma } from "@/lib/db";
import { MIN_EXPLORE_CARDS } from "@/lib/event-page-config";
import { getEventTypeCapabilities } from "@/lib/event-type";
import { publicEventSponsorWhere } from "@/lib/public-sponsors";
import { isSchedulePublished, type ScheduleVisibilityState } from "@/lib/schedule-visibility";
import {
  EXTERNAL_TICKET_REGISTRATION_COPY,
  type PublicTicketCta,
} from "@/lib/external-ticket";

export type ExploreCard = {
  key: string;
  title: string;
  body: string;
  href: string;
};
type ExploreEvent = {
  id: string; slug: string; status: string; visibility: string | null;
  eventType: string; scheduleStatus: ScheduleVisibilityState; startDate: Date; endDate: Date;
  venue: { name: string; address: string } | null;
};

/** Only existence previews: one bounded row per destination, never a roster. */
export async function loadEventExplore(input: {
  event: ExploreEvent;
  ticketCta: PublicTicketCta;
  showTickets: boolean | Promise<boolean>;
}): Promise<ExploreCard[]> {
  const { event } = input;
  // Direct event pages may be unlisted; discovery eligibility is not page access.
  if (!["PUBLISHED", "COMPLETED"].includes(event.status) ||
      (event.visibility != null && !["PUBLIC", "UNLISTED"].includes(event.visibility))) return [];
  const typeCapabilities = getEventTypeCapabilities(event.eventType);
  const [sessions, speakers, speakerRows, faqItems, sponsors, showTickets] = await Promise.all([
    isSchedulePublished(event.scheduleStatus)
      ? prisma.session.findMany({
        where: {
          eventId: event.id,
          isPublished: true,
          title: { not: "" },
          startTime: { gte: event.startDate },
          endTime: { lte: event.endDate },
        },
        orderBy: [{ startTime: "asc" }, { id: "asc" }],
        take: 1,
        select: { title: true },
      })
      : [],
    // A destination check needs no bios, profiles, or CFP data. In particular it cannot
    // substitute another person's profile for an owned speaker snapshot or transfer a speaker roster.
    isSchedulePublished(event.scheduleStatus)
      ? prisma.session.findMany({
        where: {
          eventId: event.id,
          isPublished: true,
          startTime: { gte: event.startDate },
          endTime: { lte: event.endDate },
          sessionType: { notIn: ["BREAK", "LUNCH", "NETWORKING"] },
          speakerName: { not: "" },
        },
        orderBy: [{ startTime: "asc" }, { id: "asc" }],
        take: 1,
        select: { speakerName: true },
      })
      : [],
    isSchedulePublished(event.scheduleStatus)
      ? prisma.sessionSpeaker.findMany({
        where: {
          name: { not: "" },
          session: {
            eventId: event.id,
            isPublished: true,
            startTime: { gte: event.startDate },
            endTime: { lte: event.endDate },
            sessionType: { notIn: ["BREAK", "LUNCH", "NETWORKING"] },
          },
        },
        orderBy: [{ displayOrder: "asc" }, { id: "asc" }],
        take: 1,
        select: { name: true },
      })
      : [],
    prisma.faqItem.findMany({
      where: { eventId: event.id, isPublished: true, question: { not: "" }, answer: { not: "" } },
      orderBy: [{ displayOrder: "asc" }, { id: "asc" }], take: 1,
      select: { question: true, answer: true },
    }),
    typeCapabilities.showSponsors ? prisma.eventSponsor.findMany({
      where: { eventId: event.id, AND: [publicEventSponsorWhere(), { sponsor: { companyName: { not: "" } } }] },
      orderBy: { id: "asc" }, take: 1, select: { sponsor: { select: { companyName: true } } },
    }) : [],
    input.showTickets,
  ]);
  const cards: ExploreCard[] = [];
  function add(key: string, title: string, body: string) {
    cards.push({ key, title, body, href: `/events/${encodeURIComponent(event.slug)}/${key}` });
  }
  if (sessions[0]?.title.trim())
    add(
      "schedule",
      "Explore the schedule",
      "Browse the published event program.",
    );
  if (
    speakers.some((session) => session.speakerName?.trim()) ||
    speakerRows.some((speaker) => speaker.name.trim())
  ) {
    add(
      "speakers",
      "Meet the speakers",
      "Discover the people presenting at this event.",
    );
  }
  if (sponsors.some((row) => row.sponsor.companyName.trim()))
    add(
      "sponsors",
      "Meet the sponsors",
      "Discover the organizations supporting this event.",
    );
  if (event.venue?.name.trim() && event.venue.address.trim())
    add(
      "venue",
      "Plan your visit",
      "Find venue details and travel information.",
    );
  if (faqItems.some((item) => item.question.trim() && item.answer.trim()))
    add(
      "faq",
      "Read the event FAQ",
      "Find answers to common event questions.",
    );
  if (showTickets && input.ticketCta.kind !== "hidden")
    cards.push({
      key: "tickets",
      title: "View ticket options",
      body: input.ticketCta.kind === "external" ? EXTERNAL_TICKET_REGISTRATION_COPY : "Browse available tickets and register for this event.",
      href: input.ticketCta.href,
    });
  return cards.length >= MIN_EXPLORE_CARDS ? cards : [];
}
