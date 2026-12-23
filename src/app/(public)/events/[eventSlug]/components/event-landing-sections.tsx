/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { ReactNode } from "react";
import { type EventPageSectionKey } from "@/lib/event-page-config";
import { type EventLandingSectionsProps } from "./landing-sections/_shared";
import { HeroSection } from "./landing-sections/hero";
import { AboutSection } from "./landing-sections/about";
import { SpeakersSection } from "./landing-sections/speakers";
import { SponsorsSection } from "./landing-sections/sponsors";
import { TracksSection } from "./landing-sections/tracks";
import { ScheduleSection } from "./landing-sections/schedule";
import { TicketsSection } from "./landing-sections/tickets";
import { CfpSection } from "./landing-sections/cfp";
import { ScholarshipsSection } from "./landing-sections/scholarships";
import { RecapSection } from "./landing-sections/recap";
import { SizzleSection } from "./landing-sections/sizzle";
import { KeynotesSection } from "./landing-sections/keynotes";
import { ReviewsSection } from "./landing-sections/reviews";
import { ExploreSection } from "./landing-sections/explore";
import { TravelSection } from "./landing-sections/travel";

export type { FeaturedSpeaker } from "./landing-sections/_shared";
export type { FeaturedSession } from "./landing-sections/_shared";
export type { KeynoteCard } from "./landing-sections/_shared";
export type { SponsorCard } from "./landing-sections/_shared";
export type { CommunityPartnerCard } from "./landing-sections/_shared";
export type { TrackCard } from "./landing-sections/_shared";
export type { LandingVenue } from "./landing-sections/_shared";
export type { EventLandingSectionsProps } from "./landing-sections/_shared";

const SECTION_RENDERERS: Record<
  EventPageSectionKey,
  (props: EventLandingSectionsProps) => ReactNode
> = {
  hero: (p) => <HeroSection {...p} />,
  about: (p) => <AboutSection resolved={p.resolved} />,
  schedule: (p) => <ScheduleSection {...p} />,
  speakers: (p) => <SpeakersSection {...p} />,
  sponsors: (p) => <SponsorsSection {...p} />,
  tickets: (p) => <TicketsSection {...p} />,
  cfp: (p) => <CfpSection {...p} />,
  scholarships: (p) => <ScholarshipsSection {...p} />,
  tracks: (p) => <TracksSection {...p} />,
  sizzle: (p) => <SizzleSection {...p} />,
  keynotes: (p) => <KeynotesSection {...p} />,
  reviews: (p) => <ReviewsSection {...p} />,
  recap: (p) => <RecapSection {...p} />,
  explore: (p) => <ExploreSection cards={p.exploreCards} />,
  travel: (p) => <TravelSection {...p} />,
};

export function EventLandingSections(props: EventLandingSectionsProps) {
  return (
    <>
      {props.resolved.sections.map((key) => {
        const render = SECTION_RENDERERS[key];
        return <div key={key}>{render(props)}</div>;
      })}
    </>
  );
}
