/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from "next/link";
import { PersonAvatar } from "@/components/person-avatar";
import { ShowcaseScroller } from "@/components/showcase-scroller";
import { SpeakerTradingCardFace } from "@/components/speaker-portrait-frame";
import { slugify } from "@/lib/slug";
import { speakerProfileHref } from "@/lib/speaker-session-href";
import { type EventLandingSectionsProps } from "./_shared";

export function SpeakersSection(props: EventLandingSectionsProps) {
  const { eventSlug, featuredSpeakers, visualTemplate = 'orbit' } = props;
  if (featuredSpeakers.length === 0) return null;
  const isBroadside = visualTemplate === 'broadside';
  return (
    <section
      className={
        isBroadside ? 'bg-[#faf9f7] py-20' : 'bg-[#0B1426] py-16'
      }
      aria-labelledby="featured-speakers-heading"
      data-speaker-variant={
        isBroadside ? 'portrait-editorial' : 'flip-dense'
      }
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mb-10 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <h2
            id="featured-speakers-heading"
            className={
              isBroadside
                ? 'vt-hero-display text-3xl text-stone-950 sm:text-4xl'
                : 'text-3xl font-bold text-white'
            }
          >
            Featured Speakers
          </h2>
          <Link
            href={`/events/${eventSlug}/speakers`}
            className={
              isBroadside
                ? 'inline-flex min-h-11 items-center text-sm font-medium text-stone-700 underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-700'
                : 'inline-flex min-h-11 items-center text-sm font-semibold text-[#66AAFF] hover:text-[#8fc2ff] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#66AAFF]'
            }
          >
            See all speakers →
          </Link>
        </div>
        {isBroadside ? (
          <ul className="grid grid-cols-1 gap-10 sm:grid-cols-2 lg:grid-cols-3">
            {featuredSpeakers.map((speaker) => {
              const subtitle = [speaker.title, speaker.company]
                .filter(Boolean)
                .join(' · ');
              const profileHref = speakerProfileHref(
                eventSlug,
                slugify(speaker.name),
              );
              return (
                <li key={speaker.name}>
                  <article className="vt-speaker-card flex h-full flex-col gap-4 border-b border-stone-200 pb-8 sm:flex-row sm:items-start">
                    <PersonAvatar
                      name={speaker.name}
                      uploadedAvatarUrl={speaker.photo}
                      className="h-28 w-28 shrink-0 text-2xl ring-1 ring-stone-200 sm:h-32 sm:w-32 sm:text-3xl"
                    />
                    <div className="min-w-0 flex-1">
                      <h3 className="vt-hero-display text-xl text-stone-950">
                        <Link
                          href={profileHref}
                          className="underline-offset-4 hover:underline"
                        >
                          {speaker.name}
                        </Link>
                      </h3>
                      {subtitle ? (
                        <p className="mt-2 text-sm leading-relaxed text-stone-600">
                          {subtitle}
                        </p>
                      ) : null}
                    </div>
                  </article>
                </li>
              );
            })}
          </ul>
        ) : (
          // One swipeable row instead of a grid several screens tall: the
          // visitor sees the lineup at a glance and the page keeps moving.
          <ShowcaseScroller label="Featured speakers" tone="dark">
            {featuredSpeakers.map((speaker) => {
              const subtitle = [speaker.title, speaker.company]
                .filter(Boolean)
                .join(' · ');
              const profileHref = speakerProfileHref(
                eventSlug,
                slugify(speaker.name),
              );
              return (
                  <Link
                    key={speaker.name}
                    href={profileHref}
                    className="vt-speaker-card block focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600"
                  >
                    <SpeakerTradingCardFace
                      name={speaker.name}
                      photo={speaker.photo}
                      subtitle={subtitle || null}
                      heading={
                        <h3 className="text-sm font-semibold leading-tight text-white sm:text-base">
                          {speaker.name}
                        </h3>
                      }
                    />
                  </Link>
              );
            })}
          </ShowcaseScroller>
        )}
      </div>
    </section>
  );
}
