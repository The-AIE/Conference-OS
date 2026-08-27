/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { Video, Play } from "lucide-react";
import { PersonAvatar } from "@/components/person-avatar";
import { type EventLandingSectionsProps } from "./_shared";

export function KeynotesSection(props: EventLandingSectionsProps) {
  const keynotes = props.keynotes ?? [];
  if (keynotes.length === 0) return null;

  return (
    <section className="bg-gray-50 py-16" aria-labelledby="keynotes-heading">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <h2
          id="keynotes-heading"
          className="mb-3 text-3xl font-bold text-gray-900"
        >
          Featured keynotes
        </h2>
        <p className="mb-10 max-w-2xl text-sm text-gray-600">
          Curated talks from the program — short clips when available.
        </p>
        <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {keynotes.map((session) => {
            const meta = [
              session.speakerTitle,
              session.speakerCompany,
            ]
              .filter(Boolean)
              .join(' · ');
            return (
              <li key={session.id}>
                <article className="flex h-full flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
                  {session.videoUrl ? (
                    <a
                      href={session.videoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="group relative block aspect-video bg-gray-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600"
                      aria-label={`Watch highlight: ${session.title}`}
                    >
                      {session.speakerPhoto ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={session.speakerPhoto}
                          alt=""
                          className="absolute inset-0 h-full w-full object-cover opacity-50 transition group-hover:opacity-60"
                        />
                      ) : null}
                      <span className="absolute inset-0 flex items-center justify-center">
                        <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white/95 text-space-900 shadow-md transition group-hover:scale-105">
                          <Play
                            className="h-6 w-6 translate-x-0.5"
                            fill="currentColor"
                            aria-hidden="true"
                          />
                        </span>
                      </span>
                    </a>
                  ) : (
                    <div
                      className="flex aspect-video items-center justify-center bg-gray-100 text-sm text-gray-500"
                      aria-label="Video coming soon"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Video className="h-5 w-5" aria-hidden="true" />
                        Highlight coming soon
                      </span>
                    </div>
                  )}
                  <div className="flex flex-1 flex-col p-5">
                    <h3 className="text-lg font-semibold text-gray-900">
                      {session.title}
                    </h3>
                    {session.speakerName ? (
                      <div className="mt-3 flex items-center gap-3">
                        <PersonAvatar
                          name={session.speakerName}
                          uploadedAvatarUrl={session.speakerPhoto}
                          className="h-9 w-9 text-xs"
                        />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-gray-800">
                            {session.speakerName}
                          </p>
                          {meta ? (
                            <p className="truncate text-xs text-gray-500">
                              {meta}
                            </p>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                    {session.description ? (
                      <p className="mt-3 line-clamp-3 text-sm text-gray-600">
                        {session.description}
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

/** #917: highlighted EventTestimonial scroller (not SessionReview). */
