/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { ProspectusDocument, ProspectusSection } from '@/lib/content-pack';
import Link from 'next/link';

/**
 * Generic sponsorship prospectus. Every visible string comes from the
 * content pack document. This component has no install name of its own.
 */
export function PackProspectus({
  prospectus,
  eventSlug,
}: {
  prospectus: ProspectusDocument;
  eventSlug: string;
}) {
  return (
    <article className="mx-auto max-w-5xl px-4 py-12" aria-label={prospectus.title} data-testid="pack-prospectus">
      <header className="mb-10 text-center">
        {prospectus.hero ? (
          // Pack assets are served by the content-pack route, not from public/.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={prospectus.hero.src}
            alt={prospectus.hero.alt}
            className="mx-auto mb-6 h-16 w-16"
          />
        ) : null}
        <p className="text-sm font-medium text-muted-foreground">{prospectus.eyebrow}</p>
        <h1 className="mt-2 text-3xl font-bold">{prospectus.title}</h1>
        <p className="mx-auto mt-4 max-w-2xl text-muted-foreground">{prospectus.lede}</p>
        <p className="mt-3 text-sm">{prospectus.dates}</p>
        <p className="mt-6">
          <a
            href={prospectus.contact.href}
            className="inline-flex rounded-md bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground"
          >
            {prospectus.contact.label}
          </a>
        </p>
        <p className="mt-3 text-sm text-muted-foreground">{prospectus.contact.note}</p>
        {prospectus.pdf === 'database' ? (
          <p className="mt-4">
            <a href={`/events/${eventSlug}/sponsors/prospectus/pdf`} className="text-sm font-semibold underline">
              Download PDF
            </a>
          </p>
        ) : null}
      </header>
      {prospectus.nav.length > 0 ? (
        <nav aria-label="On this page" className="mb-10 flex flex-wrap justify-center gap-4 text-sm">
          {prospectus.nav.map((item) => (
            <a key={item.id} href={`#${item.id}`} className="underline">
              {item.label}
            </a>
          ))}
        </nav>
      ) : null}
      {prospectus.sections.map((section) => (
        <Section key={section.id} section={section} />
      ))}
      <p className="mt-12 text-center text-sm">
        <Link href={`/events/${eventSlug}/sponsors`} className="underline">
          Back to sponsors
        </Link>
      </p>
    </article>
  );
}

function Section({ section }: { section: ProspectusSection }) {
  return (
    <section id={section.id} className="mb-12" data-section-kind={section.kind}>
      <h2 className="text-2xl font-bold">{section.heading}</h2>
      {section.kind === 'prose' ? (
        <div className="mt-4 space-y-3 text-muted-foreground">
          {section.paragraphs.map((paragraph, index) => (
            <p key={index}>{paragraph}</p>
          ))}
        </div>
      ) : null}
      {section.kind === 'stats' ? (
        <div className="mt-4">
          {section.eyebrow ? <p className="text-sm text-muted-foreground">{section.eyebrow}</p> : null}
          <dl className="mt-4 grid gap-4 sm:grid-cols-2">
            {section.stats.map((stat) => (
              <div key={`${stat.value}-${stat.label}`}>
                <dt className="text-2xl font-bold">{stat.value}</dt>
                <dd className="text-sm text-muted-foreground">{stat.label}</dd>
              </div>
            ))}
          </dl>
          {section.note ? <p className="mt-3 text-sm text-muted-foreground">{section.note}</p> : null}
        </div>
      ) : null}
      {section.kind === 'packages' ? (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {section.packages.map((item) => (
            <div key={item.name} className="rounded-2xl border border-border p-5">
              <h3 className="text-xl font-bold">{item.name}</h3>
              <p className="mt-1 text-sm">{item.tagline}</p>
              <p className="mt-1 text-xs text-muted-foreground">{item.inventory}</p>
              <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
                {item.benefits.map((benefit, index) => (
                  <li key={index}>{benefit}</li>
                ))}
              </ul>
              <p className="mt-3 text-sm">
                {item.passes} passes · {item.scholarships} scholarships
              </p>
            </div>
          ))}
        </div>
      ) : null}
      {section.kind === 'tracks' ? (
        <ul className="mt-4 space-y-3">
          {section.tracks.map((track) => (
            <li key={track.name}>
              <h3 className="font-semibold">{track.name}</h3>
              <p className="text-sm text-muted-foreground">{track.description}</p>
            </li>
          ))}
        </ul>
      ) : null}
      {section.kind === 'days' ? (
        <ol className="mt-4 space-y-4">
          {section.days.map((day) => (
            <li key={day.date}>
              <h3 className="font-semibold">{day.title}</h3>
              <p className="text-sm text-muted-foreground">{day.date}</p>
              <ul className="mt-2 list-disc pl-5 text-sm">
                {day.items.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      ) : null}
      {section.kind === 'list' ? (
        <ul className="mt-4 space-y-3">
          {section.items.map((item) => (
            <li key={item.title}>
              <h3 className="font-semibold">{item.title}</h3>
              <p className="text-sm text-muted-foreground">{item.detail}</p>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
