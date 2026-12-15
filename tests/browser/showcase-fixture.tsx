/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { SpeakersSection } from "../../src/app/(public)/events/[eventSlug]/components/landing-sections/speakers";
import type { EventLandingSectionsProps } from "../../src/app/(public)/events/[eventSlug]/components/landing-sections/_shared";
import {
  CompanyMarquee,
  type MarqueeEntry,
} from "../../src/components/company-marquee";
import { ShowcaseScroller } from "../../src/components/showcase-scroller";

export function ShowcaseFixture({ count = 17 }: { count?: number }) {
  const props = {
    eventSlug: "workshop",
    visualTemplate: "orbit",
    featuredSpeakers: Array.from({ length: 8 }, (_, index) => ({
      name: `Speaker ${index}`,
      photo: null,
      title: "Builder",
      company: "Workshop",
    })),
  } as EventLandingSectionsProps;
  const items: MarqueeEntry[] = Array.from({ length: count }, (_, index) => ({
    name: `Workshop ${index}`,
    imageUrl: `/org-marks/workshop-${index}.svg`,
    kind: "company",
  }));
  return (
    <main data-visual-template="orbit" className="bg-slate-950 text-white">
      <h1 className="px-6 text-2xl">Showcase interaction fixture</h1>
      <SpeakersSection {...props} />
      <section aria-label="Companies" data-speed-proof>
        <CompanyMarquee items={items} tile="compact" />
      </section>
      <section aria-label="People" data-speed-proof>
        <CompanyMarquee items={items.map((entry) => ({ ...entry, kind: "person" }))} />
      </section>
      <section aria-label="Mixed entries">
        <CompanyMarquee
          items={[
            { name: "Cedar", imageUrl: "/cedar.svg", kind: "person" },
            ...items.slice(0, 15).map((entry, index) => index === 1 || index === 2 ? { ...entry, name: "Lanternwake Interplanetary Research Cooperative" } : entry),
          ]}
          tile="compact"
        />
      </section>
      <section aria-label="Single card" className="p-6">
        <ShowcaseScroller label="Single speaker">
          <a href="#single">Single speaker</a>
        </ShowcaseScroller>
      </section>
    </main>
  );
}
