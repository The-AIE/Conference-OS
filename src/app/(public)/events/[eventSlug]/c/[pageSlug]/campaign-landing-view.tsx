/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from 'next/link';
import type { CampaignLandingSections } from '@/lib/campaign-landing-page';
import { isCampaignSectionPopulated } from '@/lib/campaign-landing-page';

export type CampaignLandingViewProps = {
  eventName: string;
  eventSlug: string;
  title: string;
  audienceLabel: string;
  sections: CampaignLandingSections;
  registerHref: string;
};

function RegisterCta({
  href,
  label,
}: {
  href: string;
  label: string;
}) {
  return (
    <Link
      href={href}
      className="inline-flex items-center justify-center rounded-full bg-nebula-600 px-6 py-3 font-semibold text-white hover:bg-nebula-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-400"
    >
      {label}
    </Link>
  );
}

export function CampaignLandingView({
  eventName,
  eventSlug,
  title,
  audienceLabel,
  sections,
  registerHref,
}: CampaignLandingViewProps) {
  return (
    <article className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
      <nav className="mb-8 text-sm text-gray-500">
        <Link
          href={`/events/${eventSlug}`}
          className="hover:text-nebula-600 hover:underline"
        >
          ← {eventName}
        </Link>
      </nav>

      {isCampaignSectionPopulated(sections, 'hero') && sections.hero ? (
        <header
          className="mb-12 space-y-4"
          data-campaign-section="hero"
        >
          {audienceLabel ? (
            <p className="font-mono text-xs uppercase tracking-wider text-nebula-600">
              {audienceLabel}
            </p>
          ) : null}
          {sections.hero.headline ? (
            <h1 className="text-4xl font-bold tracking-tight text-gray-900 sm:text-5xl">
              {sections.hero.headline}
            </h1>
          ) : (
            <h1 className="text-4xl font-bold tracking-tight text-gray-900 sm:text-5xl">
              {title}
            </h1>
          )}
          {sections.hero.subhead ? (
            <p className="max-w-2xl text-lg text-gray-600">
              {sections.hero.subhead}
            </p>
          ) : null}
          {sections.hero.ctaLabel ? (
            <div className="pt-2">
              <RegisterCta href={registerHref} label={sections.hero.ctaLabel} />
            </div>
          ) : null}
        </header>
      ) : (
        <header className="mb-12 space-y-3">
          {audienceLabel ? (
            <p className="font-mono text-xs uppercase tracking-wider text-nebula-600">
              {audienceLabel}
            </p>
          ) : null}
          <h1 className="text-4xl font-bold tracking-tight text-gray-900 sm:text-5xl">
            {title}
          </h1>
        </header>
      )}

      {isCampaignSectionPopulated(sections, 'proofStrip') &&
      sections.proofStrip?.items ? (
        <section
          className="mb-12 grid gap-4 sm:grid-cols-3"
          data-campaign-section="proofStrip"
          aria-label="Social proof"
        >
          {sections.proofStrip.items.map((item) => (
            <div
              key={`${item.label}-${item.value ?? ''}`}
              className="rounded-xl border border-gray-200 bg-white px-4 py-5 text-center"
            >
              {item.value ? (
                <p className="text-2xl font-semibold text-gray-900">
                  {item.value}
                </p>
              ) : null}
              <p className="mt-1 text-sm text-gray-600">{item.label}</p>
            </div>
          ))}
        </section>
      ) : null}

      {isCampaignSectionPopulated(sections, 'valueProp') && sections.valueProp ? (
        <section className="mb-12 space-y-3" data-campaign-section="valueProp">
          {sections.valueProp.headline ? (
            <h2 className="text-2xl font-semibold text-gray-900">
              {sections.valueProp.headline}
            </h2>
          ) : null}
          {sections.valueProp.body ? (
            <p className="whitespace-pre-line text-gray-700">
              {sections.valueProp.body}
            </p>
          ) : null}
        </section>
      ) : null}

      {isCampaignSectionPopulated(sections, 'faq') && sections.faq?.items ? (
        <section className="mb-12 space-y-4" data-campaign-section="faq">
          <h2 className="text-2xl font-semibold text-gray-900">FAQ</h2>
          <dl className="space-y-4">
            {sections.faq.items.map((item) => (
              <div key={item.question} className="rounded-xl border border-gray-200 bg-white p-4">
                <dt className="font-medium text-gray-900">{item.question}</dt>
                <dd className="mt-2 whitespace-pre-line text-gray-700">
                  {item.answer}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}

      {isCampaignSectionPopulated(sections, 'ctaBand') && sections.ctaBand ? (
        <section
          className="rounded-2xl bg-nebula-50 px-6 py-10 text-center"
          data-campaign-section="ctaBand"
        >
          {sections.ctaBand.headline ? (
            <h2 className="text-2xl font-semibold text-gray-900">
              {sections.ctaBand.headline}
            </h2>
          ) : null}
          {sections.ctaBand.body ? (
            <p className="mx-auto mt-3 max-w-xl text-gray-700">
              {sections.ctaBand.body}
            </p>
          ) : null}
          {sections.ctaBand.ctaLabel ? (
            <div className="mt-6">
              <RegisterCta
                href={registerHref}
                label={sections.ctaBand.ctaLabel}
              />
            </div>
          ) : null}
        </section>
      ) : null}
    </article>
  );
}
