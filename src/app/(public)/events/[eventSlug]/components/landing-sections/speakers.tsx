/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from "next/link";
import { PersonAvatar } from "@/components/person-avatar";
import { type EventLandingSectionsProps } from "./_shared";

export function SpeakersSection(props: EventLandingSectionsProps) {
  const { eventSlug, featuredSpeakers, visualTemplate = 'orbit' } = props;
  if (featuredSpeakers.length === 0) return null;
  const isBroadside = visualTemplate === 'broadside';
  return (
    <section
      className={
        isBroadside ? 'bg-[#faf9f7] py-20' : 'bg-gray-50 py-16'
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
                : 'text-3xl font-bold text-gray-900'
            }
          >
            Featured Speakers
          </h2>
          <Link
            href={`/events/${eventSlug}/speakers`}
            className={
              isBroadside
                ? 'inline-flex min-h-11 items-center text-sm font-medium text-stone-700 underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-700'
                : 'inline-flex min-h-11 items-center text-sm font-semibold text-nebula-600 hover:text-nebula-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600'
            }
          >
            See all speakers →
          </Link>
        </div>
        <ul
          className={
            isBroadside
              ? 'grid grid-cols-1 gap-10 sm:grid-cols-2 lg:grid-cols-3'
              : 'grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4'
          }
        >
          {featuredSpeakers.map((speaker) => {
            const subtitle = [speaker.title, speaker.company]
              .filter(Boolean)
              .join(' · ');
            return (
              <li key={speaker.name}>
                <article
                  className={
                    isBroadside
                      ? 'vt-speaker-card flex h-full flex-col gap-4 border-b border-stone-200 pb-8 sm:flex-row sm:items-start'
                      : 'vt-speaker-card flex h-full flex-col items-center rounded-xl border border-gray-200 bg-white p-5 text-center shadow-sm'
                  }
                >
                  <PersonAvatar
                    name={speaker.name}
                    uploadedAvatarUrl={speaker.photo}
                    className={
                      isBroadside
                        ? 'h-28 w-28 shrink-0 text-2xl ring-1 ring-stone-200 sm:h-32 sm:w-32 sm:text-3xl'
                        : 'mb-3 h-20 w-20 text-xl ring-2 ring-nebula-100 sm:h-24 sm:w-24 sm:text-2xl'
                    }
                  />
                  <div className={isBroadside ? 'min-w-0 flex-1' : ''}>
                    <h3
                      className={
                        isBroadside
                          ? 'vt-hero-display text-xl text-stone-950'
                          : 'text-sm font-semibold text-gray-900 sm:text-base'
                      }
                    >
                      {speaker.name}
                    </h3>
                    {subtitle ? (
                      <p
                        className={
                          isBroadside
                            ? 'mt-2 text-sm leading-relaxed text-stone-600'
                            : 'mt-1 line-clamp-2 text-xs text-gray-600 sm:text-sm'
                        }
                      >
                        {subtitle}
                      </p>
                    ) : null}
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
