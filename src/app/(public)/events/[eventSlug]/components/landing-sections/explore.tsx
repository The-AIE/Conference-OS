/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from "next/link";
import { getReadableTextColor, isValidHex } from "@/lib/theme";
import {
  ArrowUpRight,
  Building2,
  CalendarDays,
  CircleHelp,
  GraduationCap,
  Layers,
  MapPin,
  Megaphone,
  Mic,
  Ticket,
  type LucideIcon,
} from "lucide-react";
import { type EventLandingSectionsProps } from "./_shared";

/*
 * Show the whole event site from the landing page. Each card is a real destination with real
 * data behind it; a card whose page would be empty is left out, and the section disappears
 * when fewer than three remain, so a new event never advertises pages it has not filled in.
 */

export type ExploreCard = {
  key: string;
  title: string;
  body: string;
  href: string;
  /** Short factual chip, e.g. "10 tracks". Omitted when there is nothing to count. */
  stat: string | null;
  external: boolean;
  icon: LucideIcon;
};

/** Fewer cards than this reads as a stub, not a tour of the site. */
export const MIN_EXPLORE_CARDS = 3;

function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

export function buildExploreCards(
  props: Pick<
    EventLandingSectionsProps,
    | "eventSlug"
    | "eventType"
    | "scheduleIsPublished"
    | "hasPublicScheduleContent"
    | "hasPublicSpeakerContent"
    | "showScheduleCta"
    | "sessionSignupsEnabled"
    | "featuredSpeakers"
    | "sponsorsByTier"
    | "communityPartners"
    | "tracks"
    | "venue"
    | "venueParkingInfo"
    | "ticketSaleOpen"
    | "paidTicketSaleOpen"
    | "ticketCtaHref"
    | "ticketCtaExternal"
    | "registerCtaLabel"
    | "cfpPresentation"
    | "scholarshipOpen"
    | "hasFaq"
  >,
): ExploreCard[] {
  const base = `/events/${props.eventSlug}`;
  const cards: ExploreCard[] = [];

  if (
    props.scheduleIsPublished &&
    props.hasPublicScheduleContent &&
    props.showScheduleCta !== false
  ) {
    cards.push({
      key: "schedule",
      title: "Schedule",
      body: props.sessionSignupsEnabled
        ? "Every session by day, room and track. Build your own agenda."
        : "Every session by day, room and track.",
      href: `${base}/schedule`,
      stat: null,
      external: false,
      icon: CalendarDays,
    });
  }

  if (props.hasPublicSpeakerContent) {
    cards.push({
      key: "speakers",
      title: "Speakers",
      body: "Who is on stage, what they work on and when to catch them.",
      href: `${base}/speakers`,
      stat: null,
      external: false,
      icon: Mic,
    });
  }

  if (props.scheduleIsPublished && props.tracks.length > 0) {
    cards.push({
      key: "tracks",
      title: "Tracks",
      body: "Explore the topics that fit the work you do.",
      href: `${base}/tracks`,
      stat: count(props.tracks.length, "track"),
      external: false,
      icon: Layers,
    });
  }

  const partnerCount =
    props.sponsorsByTier.length + (props.communityPartners?.length ?? 0);
  if (partnerCount > 0) {
    cards.push({
      key: "sponsors",
      title: "Sponsors & partners",
      body: "The organizations that make the event possible.",
      href: `${base}/sponsors`,
      // These arrays are capped previews, not organization totals.
      stat: null,
      external: false,
      icon: Building2,
    });
  }

  if (props.venue) {
    cards.push({
      key: "venue",
      title: "Venue & travel",
      body: props.venueParkingInfo?.trim()
        ? `${props.venue.name}. Address and parking information.`
        : `${props.venue.name}. Address information.`,
      href: `${base}/venue`,
      stat: [props.venue.city, props.venue.state].filter(Boolean).join(", ") || null,
      external: false,
      icon: MapPin,
    });
  }

  if (props.hasFaq) {
    cards.push({
      key: "faq",
      title: "FAQ",
      body: "Answers to what attendees ask before they register.",
      href: `${base}/faq`,
      stat: null,
      external: false,
      icon: CircleHelp,
    });
  }

  const cfp = props.cfpPresentation;
  if (cfp && !cfp.featureOff && cfp.copy.state === "open") {
    cards.push({
      key: "cfp",
      title: "Speak",
      body: "The call for proposals is open. Pitch a session.",
      href: `${base}/cfp`,
      stat: "Open now",
      external: false,
      icon: Megaphone,
    });
  }

  if (props.scholarshipOpen) {
    cards.push({
      key: "scholarships",
      title: "Scholarships",
      body: "Apply for a seat if cost stands between you and the room.",
      href: `${base}/scholarships`,
      stat: "Open now",
      external: false,
      icon: GraduationCap,
    });
  }

  if (props.ticketSaleOpen) {
    cards.push({
      key: "tickets",
      title: props.registerCtaLabel ?? "Register",
      body: props.paidTicketSaleOpen
        ? "Tickets are on sale. Claim yours."
        : props.eventType === "DINNER" || props.eventType === "MEETUP"
          ? "RSVP is open. Save your place."
          : props.eventType === "COHORT"
            ? "Enrollment is open. Save your place."
            : "Registration is open. Save your place.",
      href: props.ticketCtaHref ?? `${base}/register`,
      stat: null,
      external: Boolean(props.ticketCtaExternal),
      icon: Ticket,
    });
  }

  return cards;
}

export function ExploreSection(props: EventLandingSectionsProps) {
  const cards = buildExploreCards(props);
  if (cards.length < MIN_EXPLORE_CARDS) return null;
  const broadside = props.visualTemplate === "broadside";
  const accent = isValidHex(props.resolved.accentColor) ? props.resolved.accentColor : null;

  return (
    <section
      className={`${broadside ? "bg-[#faf9f7]" : "bg-[#0B1426]"} py-16 sm:py-20`}
      aria-labelledby="explore-event-heading"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <p className={`text-xs font-semibold uppercase tracking-[0.18em] ${broadside ? "text-stone-600" : "text-white/55"}`}>
          Explore the event
        </p>
        <h2
          id="explore-event-heading"
          className={`mt-3 max-w-3xl text-3xl sm:text-4xl ${broadside ? "vt-hero-display text-stone-950" : "font-bold text-white"}`}
        >
          Everything at {props.eventName}
        </h2>
        <ul className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {cards.map((card, index) => {
            const Icon = card.icon;
            // Complete the final row without leaving a hole before a wide card.
            const span = cards.length % 3 === 1 && index === cards.length - 1
              ? "lg:col-span-3"
              : cards.length % 3 === 2 && index === 0 ? "lg:col-span-2" : undefined;
            return (
              <li key={card.key} className={span}>
                <Link
                  href={card.href}
                  {...(card.external
                    ? { target: "_blank", rel: "noopener noreferrer" }
                    : {})}
                  className={`group flex h-full min-h-40 flex-col rounded-2xl border p-6 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition motion-safe:hover:-translate-y-0.5 ${broadside ? "border-stone-300 bg-white hover:border-stone-500 focus-visible:outline-stone-700" : "border-white/10 bg-white/[0.04] hover:border-white/30 hover:bg-white/[0.08] focus-visible:outline-[#66AAFF]"}`}
                >
                  <div className="flex items-start justify-between gap-4">
                    <span
                      className={`inline-flex h-11 w-11 items-center justify-center rounded-xl ${broadside ? "bg-stone-100 text-stone-700" : "bg-white/10 text-[#66AAFF]"}`}
                      style={accent ? { backgroundColor: accent, color: getReadableTextColor(accent) } : undefined}
                    >
                      <Icon className="h-5 w-5" aria-hidden="true" />
                    </span>
                    <ArrowUpRight
                      className={`h-5 w-5 motion-safe:transition-transform motion-safe:group-hover:-translate-y-0.5 motion-safe:group-hover:translate-x-0.5 ${broadside ? "text-stone-600 group-hover:text-stone-950" : "text-white/55 group-hover:text-white"}`}
                      aria-hidden="true"
                    />
                  </div>
                  <h3 className={`mt-5 text-xl font-semibold ${broadside ? "text-stone-950" : "text-white"}`}>
                    {card.title}
                  </h3>
                  <p className={`mt-2 text-sm leading-relaxed ${broadside ? "text-stone-600" : "text-white/65"}`}>
                    {card.body}
                  </p>
                  {card.stat ? (
                    <p className={`mt-auto pt-5 font-mono-stat text-xs uppercase tracking-[0.14em] ${broadside ? "text-stone-600" : "text-white/55"}`}>
                      {card.stat}
                    </p>
                  ) : null}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
