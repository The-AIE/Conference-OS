/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReactNode } from 'react';
import {
  mediaAssetDownloadPath,
  mediaResourceFileKindLabel,
  type AssembledPressKit,
} from '@/lib/media-resources';

function DownloadLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      className="inline-flex min-h-11 items-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 underline-offset-4 hover:bg-slate-50 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600"
    >
      {children}
    </a>
  );
}

export function MediaResourcesView({
  kit,
  accessToken,
  outlet,
}: {
  kit: AssembledPressKit;
  accessToken: string;
  outlet: string;
}) {
  const download = (kind: 'logo' | 'banner' | 'headshot' | 'file', id: string) =>
    mediaAssetDownloadPath(kit.eventSlug, accessToken, kind, id);

  const venueLine = kit.venue
    ? [
        kit.venue.name,
        kit.venue.address,
        [kit.venue.city, kit.venue.state, kit.venue.zip]
          .filter(Boolean)
          .join(', '),
        kit.venue.country,
      ]
        .filter(Boolean)
        .join(' · ')
    : null;

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white dark:from-slate-950 dark:to-slate-900">
      <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6 sm:py-16">
        <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
          Press kit for {outlet}
        </p>
        <div className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-center">
          {kit.brand.logoUrl ? (
            // Event-managed brand asset; host is organizer-controlled.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={kit.brand.logoUrl}
              alt={`${kit.eventName} logo`}
              className="h-16 w-auto max-w-[12rem] object-contain"
            />
          ) : null}
          <div className="min-w-0">
            <h1 className="text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
              {kit.eventName} media resources
            </h1>
            {kit.datesLabel ? (
              <p className="mt-2 text-slate-600 dark:text-slate-300">
                {kit.datesLabel}
                {kit.timezone ? (
                  <span className="text-slate-500"> ({kit.timezone})</span>
                ) : null}
              </p>
            ) : null}
          </div>
        </div>

        {kit.brand.logoUrl || kit.brand.bannerUrl ? (
          <section aria-labelledby="brand-heading" className="mt-10">
            <h2
              id="brand-heading"
              className="text-xl font-semibold text-slate-900 dark:text-white"
            >
              Brand assets
            </h2>
            <ul className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
              {kit.brand.logoUrl ? (
                <li>
                  <DownloadLink href={download('logo', 'logo')}>
                    Download logo
                  </DownloadLink>
                </li>
              ) : null}
              {kit.brand.bannerUrl ? (
                <li>
                  <DownloadLink href={download('banner', 'banner')}>
                    Download banner
                  </DownloadLink>
                </li>
              ) : null}
            </ul>
            {kit.brand.bannerUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={kit.brand.bannerUrl}
                alt={`${kit.eventName} banner`}
                className="mt-4 w-full rounded-lg object-cover"
              />
            ) : null}
          </section>
        ) : null}

        {(venueLine || kit.brand.websiteUrl || kit.brand.hashtag) && (
          <section aria-labelledby="facts-heading" className="mt-10">
            <h2
              id="facts-heading"
              className="text-xl font-semibold text-slate-900 dark:text-white"
            >
              Event facts
            </h2>
            <dl className="mt-4 space-y-3 text-slate-700 dark:text-slate-300">
              {kit.datesLabel ? (
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
                    Dates
                  </dt>
                  <dd className="mt-1">{kit.datesLabel}</dd>
                </div>
              ) : null}
              {venueLine ? (
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
                    Venue
                  </dt>
                  <dd className="mt-1">{venueLine}</dd>
                </div>
              ) : null}
              {kit.brand.websiteUrl ? (
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
                    Website
                  </dt>
                  <dd className="mt-1">
                    <a
                      href={kit.brand.websiteUrl}
                      className="min-h-11 text-nebula-700 underline underline-offset-4 hover:text-nebula-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600"
                    >
                      {kit.brand.websiteUrl}
                    </a>
                  </dd>
                </div>
              ) : null}
              {kit.brand.hashtag ? (
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
                    Hashtag
                  </dt>
                  <dd className="mt-1">{kit.brand.hashtag}</dd>
                </div>
              ) : null}
            </dl>
          </section>
        )}

        {(kit.boilerplate || kit.description) && (
          <section aria-labelledby="boilerplate-heading" className="mt-10">
            <h2
              id="boilerplate-heading"
              className="text-xl font-semibold text-slate-900 dark:text-white"
            >
              Boilerplate
            </h2>
            {kit.boilerplate ? (
              <p className="mt-4 whitespace-pre-wrap text-slate-700 dark:text-slate-300">
                {kit.boilerplate}
              </p>
            ) : null}
            {kit.description && kit.description !== kit.boilerplate ? (
              <p className="mt-4 whitespace-pre-wrap text-slate-700 dark:text-slate-300">
                {kit.description}
              </p>
            ) : null}
          </section>
        )}

        {kit.speakers.length > 0 ? (
          <section aria-labelledby="speakers-heading" className="mt-10">
            <h2
              id="speakers-heading"
              className="text-xl font-semibold text-slate-900 dark:text-white"
            >
              Speakers
            </h2>
            <ul className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2">
              {kit.speakers.map((speaker) => (
                <li
                  key={speaker.id}
                  className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800"
                >
                  <article>
                    <div className="flex gap-4">
                      {speaker.photoUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={speaker.photoUrl}
                          alt={`Headshot of ${speaker.name}`}
                          className="h-20 w-20 shrink-0 rounded-full object-cover"
                        />
                      ) : (
                        <div
                          className="flex h-20 w-20 shrink-0 items-center justify-center rounded-full bg-slate-200 text-lg font-semibold text-slate-600 dark:bg-slate-700 dark:text-slate-200"
                          aria-hidden="true"
                        >
                          {speaker.name.slice(0, 1)}
                        </div>
                      )}
                      <div className="min-w-0">
                        <h3 className="font-semibold text-slate-900 dark:text-white">
                          {speaker.name}
                        </h3>
                        {[speaker.title, speaker.company]
                          .filter(Boolean)
                          .join(' · ') ? (
                          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                            {[speaker.title, speaker.company]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        ) : null}
                      </div>
                    </div>
                    {speaker.bio ? (
                      <p className="mt-3 text-sm text-slate-700 dark:text-slate-300">
                        {speaker.bio}
                      </p>
                    ) : null}
                    {speaker.talks.length > 0 ? (
                      <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-slate-600 dark:text-slate-400">
                        {speaker.talks.map((talk) => (
                          <li key={talk.sessionId}>{talk.title}</li>
                        ))}
                      </ul>
                    ) : null}
                    {speaker.photoUrl ? (
                      <div className="mt-4">
                        <DownloadLink href={download('headshot', speaker.id)}>
                          Download headshot
                        </DownloadLink>
                      </div>
                    ) : null}
                  </article>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {kit.files.length > 0 ? (
          <section aria-labelledby="files-heading" className="mt-10">
            <h2
              id="files-heading"
              className="text-xl font-semibold text-slate-900 dark:text-white"
            >
              Organizer files
            </h2>
            <ul className="mt-4 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800">
              {kit.files.map((file) => (
                <li
                  key={file.id}
                  className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <p className="font-medium text-slate-900 dark:text-white">
                      {file.filename}
                    </p>
                    <p className="text-sm text-slate-500">
                      {mediaResourceFileKindLabel(file.kind)}
                    </p>
                  </div>
                  <DownloadLink href={download('file', file.id)}>
                    Download
                  </DownloadLink>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </main>
    </div>
  );
}
