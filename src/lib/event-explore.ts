/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { prisma } from "@/lib/db";
import { publicEventListingWhere } from "@/lib/public-event-listing";
import { publicEventSponsorWhere } from "@/lib/public-sponsors";
import { publicEventNav, isNavGroup } from "@/lib/public-event-nav";
import { isSchedulePublished } from "@/lib/schedule-visibility";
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
export const MIN_EXPLORE_CARDS = 3;

/** Only existence previews: one row per destination, no roster or per-card reads. */
export async function loadEventExplore(input: {
  eventId: string;
  ticketCta: PublicTicketCta;
  showTickets: boolean;
}): Promise<ExploreCard[]> {
  const event = await prisma.event.findUnique({
    where: { id: input.eventId, AND: [publicEventListingWhere()] },
    select: {
      slug: true,
      scheduleStatus: true,
      startDate: true,
      endDate: true,
      venue: { select: { name: true, address: true } },
      faqItems: {
        where: {
          isPublished: true,
          question: { not: "" },
          answer: { not: "" },
        },
        orderBy: [{ displayOrder: "asc" }, { id: "asc" }],
        take: 1,
        select: { question: true, answer: true },
      },
      sponsors: {
        where: {
          AND: [
            publicEventSponsorWhere(),
            { sponsor: { companyName: { not: "" } } },
          ],
        },
        orderBy: { id: "asc" },
        take: 1,
        select: { sponsor: { select: { companyName: true } } },
      },
    },
  });
  if (!event) return [];
  const sessions = isSchedulePublished(event.scheduleStatus)
    ? await prisma.session.findMany({
        where: {
          eventId: input.eventId,
          isPublished: true,
          title: { not: "" },
          startTime: { gte: event.startDate },
          endTime: { lte: event.endDate },
        },
        orderBy: [{ startTime: "asc" }, { id: "asc" }],
        take: 1,
        select: { title: true },
      })
    : [];
  // A destination check needs no bios, profiles, or CFP data. In particular it cannot
  // substitute another person's profile for an owned speaker snapshot or transfer a speaker roster.
  const speakers = isSchedulePublished(event.scheduleStatus)
    ? await prisma.session.findMany({
        where: {
          eventId: input.eventId,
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
    : [];
  const speakerRows = isSchedulePublished(event.scheduleStatus)
    ? await prisma.sessionSpeaker.findMany({
        where: {
          name: { not: "" },
          session: {
            eventId: input.eventId,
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
    : [];
  const links = publicEventNav(event.slug).flatMap((entry) =>
    isNavGroup(entry) ? entry.children : [entry],
  );
  const cards: ExploreCard[] = [];
  function add(key: string, title: string, body: string, navLabel: string) {
    const href = links.find((link) => link.label === navLabel)?.href;
    if (href) cards.push({ key, title, body, href });
  }
  if (sessions[0]?.title.trim())
    add(
      "schedule",
      "Explore the schedule",
      "Browse the published event program.",
      "Schedule",
    );
  if (
    speakers.some((session) => session.speakerName?.trim()) ||
    speakerRows.some((speaker) => speaker.name.trim())
  ) {
    add(
      "speakers",
      "Meet the speakers",
      "Discover the people presenting at this event.",
      "Speakers",
    );
  }
  if (event.sponsors.some((row) => row.sponsor.companyName.trim()))
    add(
      "sponsors",
      "Meet the sponsors",
      "Discover the organizations supporting this event.",
      "Sponsors",
    );
  if (event.venue?.name.trim() && event.venue.address.trim())
    add(
      "venue",
      "Plan your visit",
      "Find venue details and travel information.",
      "Venue & Travel",
    );
  if (event.faqItems.some((item) => item.question.trim() && item.answer.trim()))
    add(
      "faq",
      "Read the event FAQ",
      "Find answers to common event questions.",
      "FAQ",
    );
  if (input.showTickets && input.ticketCta.kind !== "hidden")
    cards.push({
      key: "tickets",
      title: "View ticket options",
      body: EXTERNAL_TICKET_REGISTRATION_COPY,
      href: input.ticketCta.href,
    });
  return cards.length >= MIN_EXPLORE_CARDS ? cards : [];
}
