/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from "next/link";
import { buildExploreCards, MIN_EXPLORE_CARDS } from '@/lib/event-explore';
export { buildExploreCards, MIN_EXPLORE_CARDS } from '@/lib/event-explore';
import { getReadableTextColor, isValidHex } from "@/lib/theme";
import { ArrowUpRight, Building2, CalendarDays, CircleHelp, GraduationCap, Layers, MapPin, Megaphone, Mic, Ticket, type LucideIcon } from "lucide-react";
import { type EventLandingSectionsProps } from "./_shared";
export function ExploreSection(props: EventLandingSectionsProps) {
  const cards = buildExploreCards(props);
  const icons: Record<string, LucideIcon> = { schedule: CalendarDays, speakers: Mic, tracks: Layers, sponsors: Building2, venue: MapPin, faq: CircleHelp, cfp: Megaphone, scholarships: GraduationCap, tickets: Ticket };
  if (cards.length < MIN_EXPLORE_CARDS) return null;
  const broadside = props.visualTemplate === "broadside";
  const accent = isValidHex(props.resolved.accentColor) ? props.resolved.accentColor : null;
  return (
    <section className={`${broadside ? "bg-[#faf9f7]" : "bg-[#0B1426]"} py-16 sm:py-20`}
      aria-labelledby="explore-event-heading">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <p className={`text-xs font-semibold uppercase tracking-[0.18em] ${broadside ? "text-stone-600" : "text-white/55"}`}>
          Explore the event</p>
        <h2 id="explore-event-heading"
          className={`mt-3 max-w-3xl text-3xl sm:text-4xl ${broadside ? "vt-hero-display text-stone-950" : "font-bold text-white"}`}>
          Everything at {props.eventName}</h2>
        <ul className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {cards.map((card, index) => {
            const Icon = icons[card.key];
            // Complete the final row without leaving a hole before a wide card.
            const span = cards.length % 3 === 1 && index === cards.length - 1
              ? "lg:col-span-3"
              : cards.length % 3 === 2 && index === 0 ? "lg:col-span-2" : "lg:col-span-1";
            return (
              <li key={card.key} className={`${cards.length % 2 && index === cards.length - 1 ? "sm:col-span-2 " : ""}${span}`}>
                <Link href={card.href}
                  {...(card.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                  className={`group flex h-full min-h-40 flex-col rounded-2xl border p-6 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition motion-safe:hover:-translate-y-0.5 ${broadside ? "border-stone-300 bg-white hover:border-stone-500 focus-visible:outline-stone-700" : "border-white/10 bg-white/[0.04] hover:border-white/30 hover:bg-white/[0.08] focus-visible:outline-[#66AAFF]"}`}>
                  <div className="flex items-start justify-between gap-4">
                    <span className={`inline-flex h-11 w-11 items-center justify-center rounded-xl ${broadside ? "bg-stone-100 text-stone-700" : "bg-white/10 text-[#66AAFF]"}`}
                      style={accent ? { backgroundColor: accent, color: getReadableTextColor(accent) } : undefined}>
                      <Icon className="h-5 w-5" aria-hidden="true" />
                    </span>
                    <ArrowUpRight className={`h-5 w-5 motion-safe:transition-transform motion-safe:group-hover:-translate-y-0.5 motion-safe:group-hover:translate-x-0.5 ${broadside ? "text-stone-600 group-hover:text-stone-950" : "text-white/55 group-hover:text-white"}`}
                      aria-hidden="true"/>
                  </div>
                  <h3 className={`mt-5 text-xl font-semibold ${broadside ? "text-stone-950" : "text-white"}`}>{card.title}</h3>
                  <p className={`mt-2 text-sm leading-relaxed ${broadside ? "text-stone-600" : "text-white/65"}`}>{card.body}</p>
                  {card.stat ? <p className={`mt-auto pt-5 font-mono-stat text-xs uppercase tracking-[0.14em] ${broadside ? "text-stone-600" : "text-white/55"}`}>{card.stat}</p> : null}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
