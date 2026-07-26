/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * Public homepage — the ConferenceOS default template.
 *
 * This file used to BE allthingsai.org: the name, FAQ, stats, news links and
 * speaker roster were string literals compiled into the page. That is exactly
 * why the codebase served one conference and only one. Everything
 * identity-shaped now comes from the `Organization` singleton and the
 * database, so standing up a second site is a data change, not a fork.
 *
 * Absence is a first-class state. On a fresh install there is no Organization
 * row, no events, no posts and no sizzle reel — every section below hides
 * itself rather than rendering an empty shell, and the page still returns 200.
 * `loadHomepageData()` swallows database errors for the same reason: a missing
 * table must degrade, not 500.
 *
 * Section order is client-approved (2026-07-26):
 *   hero → sizzle reel → organizations → past speakers → upcoming events →
 *   past events → news → newsletter → footer
 * The reel sits directly beneath the hero because the film is the strongest
 * argument the page has, and it should run before anything asks the reader to
 * scroll further.
 */
export const revalidate = 60;

import Link from 'next/link';
import { format } from 'date-fns';
import { Calendar, MapPin, Users, ArrowRight, ArrowUpRight, Play, Clock } from 'lucide-react';
import { SpaceHeroBg } from '@/components/space-hero-bg';
import { HomeNav } from '@/components/home-nav';
import { CountdownTimer } from '@/components/countdown-timer';
import { CompanyMarquee, type MarqueeCompany } from '@/components/company-marquee';
import { NewsletterSignupForm } from '@/components/newsletter-signup-form';
import { PastSpeakers, type PastSpeaker } from '@/components/past-speakers';
import { SocialIcon } from '@/components/social-icon';
import { loadHomepageData } from '@/lib/homepage-data';
import { formatEventCardStatsLine } from '@/lib/public-availability-messaging';
import { getEventTypeCapabilities, getEventTypeLabel } from '@/lib/event-type';
import { isDemoFlagActive } from '@/lib/demo-mode';
import { getDemoEnabledEvents } from '@/lib/demo-mode-server';
import { DemoDiscovery } from '@/components/demo-discovery';

/** Literal non-company strings that appear in real speakerCompany data. */
const NON_COMPANY_STRINGS = new Set([
  'Independent',
  'Author & Speaker',
  'Independent Researcher',
  '',
]);

/** Legal routes rendered in the footer. */
const LEGAL_LINKS = [
  { label: 'Terms of Service', href: '/terms' },
  { label: 'Privacy Policy', href: '/privacy' },
  { label: 'Cookie Policy', href: '/cookies' },
  { label: 'Code of Conduct', href: '/code-of-conduct' },
  { label: 'Accessibility', href: '/accessibility' },
  { label: 'Refunds & Transfers', href: '/refunds' },
];

export default async function Home({
  searchParams,
}: {
  searchParams?: Promise<{ demo?: string | string[] }>;
}) {
  const {
    events,
    nextEvent,
    sponsors,
    speakerCompanyRows,
    organization,
    pastEvents,
    pastSpeakerSessions,
    posts,
  } = await loadHomepageData();

  const resolvedSearchParams = await searchParams;
  const demoActive = isDemoFlagActive(resolvedSearchParams ?? null);
  const demoEvents = demoActive ? await getDemoEnabledEvents() : [];

  // ─── Identity, with fallbacks so a fresh install still renders ───────
  const org = organization;
  const siteName = org?.name ?? 'ConferenceOS';
  const tagline = org?.tagline ?? null;

  // The hero leads with the explicitly featured event. If an organizer has not
  // chosen one, fall back to the next upcoming event: explicit choice beats
  // inference, but inference beats an empty hero.
  const featured = org?.featuredEvent ?? nextEvent ?? null;
  const featuredCaps = getEventTypeCapabilities(featured?.eventType);

  // ─── Organizations: real logos only ─────────────────────────────────
  // Text wordmark fallbacks were dropped on request — a row of set type reads
  // as missing assets. A sponsor without a logoUrl is simply not shown.
  const sponsorLogoByName = new Map(sponsors.map((s) => [s.companyName, s.logoUrl]));
  const marqueeCompanies: MarqueeCompany[] = Array.from(
    new Set([
      ...sponsors.map((s) => s.companyName),
      ...speakerCompanyRows.map((s) => s.speakerCompany as string),
    ])
  )
    .filter((name) => !NON_COMPANY_STRINGS.has(name.trim()))
    .map((name) => ({ name, logoUrl: sponsorLogoByName.get(name) ?? null }))
    .filter((c) => Boolean(c.logoUrl))
    .sort((a, b) => a.name.localeCompare(b.name));

  // ─── Past speakers ──────────────────────────────────────────────────
  // Curated first: when an organizer has picked speakers, show exactly those,
  // in the order they chose. Otherwise fall back to whatever recent past
  // speakers exist, so a fresh install still has a populated grid.
  //
  // Speakers are denormalised onto Session, so the curated list is names.
  const curated = org?.featuredSpeakerNames ?? [];
  const byName = new Map(
    pastSpeakerSessions
      .filter((s) => s.speakerName)
      .map((s) => [s.speakerName as string, s])
  );

  const pastSpeakers: PastSpeaker[] = (
    curated.length > 0
      ? curated.map((n) => byName.get(n)).filter((s): s is NonNullable<typeof s> => Boolean(s))
      : pastSpeakerSessions.filter((s) => s.speakerName).slice(0, 12)
  ).map((s) => ({
    name: s.speakerName as string,
    title: s.speakerTitle,
    company: s.speakerCompany,
    photo: s.speakerPhoto,
  }));

  const upcoming = events.filter((e) => new Date(e.endDate) >= new Date());
  const reelUrl = org?.sizzleVideoUrl ?? null;

  return (
    <div className="ata-theme min-h-screen bg-space-900">
      {/* Skip link — the homepage sits outside the (public) layout, so it must
          own WCAG 2.4.1 itself. Preserved from #635; do not remove. */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-space-900 focus:shadow-lg focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-nebula-500"
      >
        Skip to main content
      </a>

      {demoActive && (
        <DemoDiscovery
          events={demoEvents.map((e: { id: string; slug: string; name: string; description: string | null; startDate: Date; endDate: Date }) => ({
            id: e.id,
            slug: e.slug,
            name: e.name,
            description: e.description,
            startDate: e.startDate.toISOString(),
            endDate: e.endDate.toISOString(),
          }))}
        />
      )}

      {/* ─── 1. Hero — the featured event ───────────────────────────── */}
      <header className="relative flex min-h-screen items-center justify-center overflow-hidden" style={{ backgroundColor: '#0B1426' }}>
        <HomeNav siteName={siteName} logoUrl={org?.logoUrl} contactEmail={org?.contactEmail} />
        <SpaceHeroBg seed={42} starCount={45} shootingStarCount={2} preload />

        <div className="relative z-10 mx-auto max-w-4xl px-4 pb-16 pt-24 text-center sm:px-6 sm:pb-20 sm:pt-28">
          {featured ? (
            <>
              <div className="mb-4 inline-flex items-center gap-2 font-mono-stat text-[11px] uppercase tracking-[0.16em] text-white/60">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-green-400" />
                {getEventTypeLabel(featured.eventType)}
              </div>

              <h1 className="mx-auto mb-6 max-w-3xl text-4xl font-bold leading-tight text-white sm:text-6xl lg:text-7xl">
                {org?.heroHeadline ?? featured.name}
              </h1>

              {(org?.heroSubhead ?? featured.description) && (
                <p className="mx-auto mb-8 max-w-xl text-base text-white/60 sm:text-lg">
                  {org?.heroSubhead ?? featured.description}
                </p>
              )}

              <div className="mb-9 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm text-white/70">
                <span className="inline-flex items-center gap-2">
                  <Calendar className="h-4 w-4 shrink-0 text-[#66AAFF]" />
                  {format(new Date(featured.startDate), 'MMMM d')}
                  {'–'}
                  {format(new Date(featured.endDate), 'd, yyyy')}
                </span>
                {featured.venue && (
                  <span className="inline-flex items-center gap-2">
                    <MapPin className="h-4 w-4 shrink-0 text-[#66AAFF]" />
                    {featured.venue.name}, {featured.venue.city}
                  </span>
                )}
              </div>

              <div className="mb-9 flex justify-center">
                <CountdownTimer
                  targetDate={new Date(featured.startDate).toISOString()}
                  eventName={featured.name}
                  eventHref={`/events/${featured.slug}`}
                />
              </div>

              <div className="flex flex-wrap items-center justify-center gap-3">
                <Link
                  href={`/events/${featured.slug}`}
                  className="inline-flex items-center gap-2 rounded-full bg-[#b93700] px-7 py-3.5 text-sm font-bold text-white transition hover:brightness-110"
                >
                  {featuredCaps.registerCtaLabel}
                </Link>
                {featuredCaps.showScheduleCta && (
                  <Link
                    href={`/events/${featured.slug}/schedule`}
                    className="inline-flex items-center gap-2 rounded-full border border-[#66AAFF]/40 bg-[#66AAFF]/5 px-7 py-3.5 text-sm font-bold text-[#66AAFF] transition hover:bg-[#66AAFF]/15"
                  >
                    {featuredCaps.scheduleCtaLabel}
                  </Link>
                )}
              </div>
            </>
          ) : (
            /* No featured event and nothing upcoming. Say so plainly rather
               than rendering a hero full of empty slots. */
            <>
              <h1 className="mb-6 text-4xl font-bold leading-tight text-white sm:text-6xl">{siteName}</h1>
              {tagline && <p className="mx-auto mb-8 max-w-xl text-white/60 sm:text-lg">{tagline}</p>}
              <p className="text-white/50">No events are published yet. Check back soon.</p>
            </>
          )}
        </div>

        <div className="absolute bottom-0 left-0 right-0 h-32 bg-gradient-to-t from-[#0B1426] to-transparent" />
      </header>

      <main id="main-content" tabIndex={-1} className="outline-none">
        {/* ─── 2. Sizzle reel — directly under the hero ─────────────── */}
        {reelUrl && (
          <section className="border-b border-white/10 bg-space-900 py-16 sm:py-20">
            <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
              <div className="mb-8 text-center">
                <span className="text-xs uppercase tracking-widest text-white/55">Ninety seconds</span>
                <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
                  What It Actually <span className="text-[#66AAFF]">Feels</span> Like
                </h2>
              </div>
              {/* Click-to-play: only the poster frame loads, so the film never
                  competes with the hero for LCP. */}
              <a
                href={reelUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="group relative block aspect-video overflow-hidden rounded-2xl border border-white/10 bg-space-800"
              >
                {org?.sizzlePosterUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={org.sizzlePosterUrl}
                    alt=""
                    className="absolute inset-0 h-full w-full object-cover opacity-60 transition group-hover:opacity-75"
                  />
                )}
                <span className="absolute inset-0 flex items-center justify-center">
                  <span className="flex h-20 w-20 items-center justify-center rounded-full bg-white/95 text-space-900 shadow-[0_0_0_12px_rgba(255,255,255,0.09)] transition group-hover:scale-105">
                    <Play className="h-8 w-8 translate-x-0.5" fill="currentColor" />
                  </span>
                </span>
              </a>
            </div>
          </section>
        )}

        {/* ─── 3. Organizations ─────────────────────────────────────── */}
        {marqueeCompanies.length > 0 && (
          <section className="border-b border-white/10 bg-space-900 py-8">
            <p className="mb-4 text-center text-xs uppercase tracking-widest text-white/55">
              Organizations represented at {siteName}
            </p>
            <CompanyMarquee companies={marqueeCompanies} />
          </section>
        )}

        {/* ─── 4. Past speakers ─────────────────────────────────────── */}
        {pastSpeakers.length > 0 && (
          <section className="bg-[#0d1a30] py-16 sm:py-20">
            <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
              <div className="mb-10 text-center">
                <span className="text-xs uppercase tracking-widest text-white/55">Practitioners, not panelists</span>
                <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
                  Past <span className="text-[#66AAFF]">Speakers</span>
                </h2>
              </div>
              <PastSpeakers speakers={pastSpeakers} />
              <p className="mt-10 text-center">
                <Link
                  href="/speakers"
                  className="inline-flex items-center gap-2 rounded-full border border-[#66AAFF]/40 bg-[#66AAFF]/5 px-6 py-3 text-sm font-bold text-[#66AAFF] transition hover:bg-[#66AAFF]/15"
                >
                  View all speakers
                </Link>
              </p>
            </div>
          </section>
        )}

        {/* ─── 5. Upcoming events ───────────────────────────────────── */}
        {upcoming.length > 0 && (
          <section id="events" className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
            <div className="mb-10 text-center">
              <span className="text-xs uppercase tracking-widest text-white/55">What&rsquo;s next</span>
              <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
                Upcoming <span className="text-[#66AAFF]">Events</span>
              </h2>
            </div>
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {upcoming.map((event) => {
                const caps = getEventTypeCapabilities(event.eventType);
                return (
                  <Link
                    key={event.id}
                    href={`/events/${event.slug}`}
                    aria-label={`View ${event.name}`}
                    className="group flex flex-col overflow-hidden rounded-xl border border-white/10 bg-space-800 transition-all hover:-translate-y-0.5 hover:border-nebula-400/60 hover:shadow-lg hover:shadow-nebula-900/40"
                  >
                    {/* Feature image. A card without one reads as dead, so a
                        gradient stands in rather than a blank box. */}
                    <div className="relative flex h-40 items-end overflow-hidden bg-gradient-to-br from-nebula-900 to-space-700">
                      {event.bannerUrl && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={event.bannerUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
                      )}
                      <span className="absolute inset-0 bg-gradient-to-t from-space-900/85 to-transparent" />
                      <span className="relative z-10 w-full px-4 pb-3 font-mono-stat text-[10px] uppercase tracking-[0.16em] text-white/70">
                        {getEventTypeLabel(event.eventType)}
                      </span>
                    </div>

                    <div className="flex flex-1 flex-col gap-2 p-5">
                      <h3 className="text-lg font-semibold text-white transition-colors group-hover:text-nebula-300">
                        {event.name}
                      </h3>
                      {event.description && (
                        <p className="line-clamp-2 text-sm text-gray-400">{event.description}</p>
                      )}
                      <div className="mt-auto flex flex-col gap-2 border-t border-white/[0.06] pt-4 text-sm text-gray-400">
                        <span className="flex items-center gap-2">
                          <Calendar className="h-4 w-4 shrink-0 text-nebula-400" />
                          {format(new Date(event.startDate), 'MMM d, yyyy')}
                        </span>
                        {event.venue ? (
                          <span className="flex items-center gap-2">
                            <MapPin className="h-4 w-4 shrink-0 text-nebula-400" />
                            {event.venue.name}, {event.venue.city}
                          </span>
                        ) : (
                          <span className="flex items-center gap-2">
                            <Clock className="h-4 w-4 shrink-0 text-nebula-400" />
                            Online
                          </span>
                        )}
                        <span className="flex items-center gap-2">
                          <Users className="h-4 w-4 shrink-0 text-nebula-400" />
                          {formatEventCardStatsLine({
                            registered: event._count.registrations,
                            sessions: event._count.sessions,
                            tracks: event._count.tracks,
                          })}
                        </span>
                      </div>
                      <span className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-nebula-300 transition-all group-hover:gap-2">
                        {caps.registerCtaLabel} <ArrowRight className="h-4 w-4" />
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>
          </section>
        )}

        {/* ─── 6. Past events — deliberately quieter than the cards
                 above, so the eye lands on "upcoming" first ─────────── */}
        {pastEvents.length > 0 && (
          <section id="past" className="bg-[#0d1a30] py-16 sm:py-20">
            <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
              <div className="mb-10 text-center">
                <span className="text-xs uppercase tracking-widest text-white/55">The archive</span>
                <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
                  Past <span className="text-[#66AAFF]">Events</span>
                </h2>
              </div>
              <div className="overflow-hidden rounded-xl border border-white/10">
                {pastEvents.map((event) => (
                  <Link
                    key={event.id}
                    href={`/events/${event.slug}`}
                    className="flex items-center gap-5 border-b border-white/[0.06] px-5 py-4 transition last:border-b-0 hover:bg-white/[0.03]"
                  >
                    <span className="hidden h-[52px] w-[88px] shrink-0 overflow-hidden rounded bg-gradient-to-br from-space-700 to-space-900 sm:block">
                      {event.bannerUrl && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={event.bannerUrl} alt="" className="h-full w-full object-cover" />
                      )}
                    </span>
                    <span className="flex-1">
                      <span className="block text-base font-semibold text-white">{event.name}</span>
                      {/* white/50, not white/45. This section's background is
                          #0d1a30 rather than the page's darker space-900, and
                          at 12px white/45 composites to #7a818d for 4.43:1 —
                          under the 4.5:1 WCAG AA floor. white/50 gives 5.20:1.
                          The sibling "Recap" label below already uses /50. */}
                      <span className="mt-0.5 block text-xs text-white/50">
                        {format(new Date(event.startDate), 'yyyy')}
                        {event.venue ? ` · ${event.venue.city}` : ''}
                        {event._count.sessions > 0 ? ` · ${event._count.sessions} sessions` : ''}
                      </span>
                    </span>
                    <span className="hidden font-mono-stat text-[10px] uppercase tracking-[0.14em] text-white/50 sm:inline">
                      Recap
                    </span>
                  </Link>
                ))}
              </div>
              <p className="mt-8 text-center">
                <Link href="/events" className="text-sm font-medium text-[#66AAFF] hover:text-white">
                  Browse the full archive →
                </Link>
              </p>
            </div>
          </section>
        )}

        {/* ─── 7. News — onsite, replacing outbound newsletter links ── */}
        {posts.length > 0 && (
          <section id="news" className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
            <div className="mb-10 text-center">
              <span className="text-xs uppercase tracking-widest text-white/55">From the flight deck</span>
              <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
                News &amp; <span className="text-[#66AAFF]">Notes</span>
              </h2>
            </div>
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {posts.map((post) => (
                <Link
                  key={post.id}
                  href={`/news/${post.slug}`}
                  className="flex flex-col gap-2 rounded-xl border border-white/10 bg-space-800 p-6 transition hover:-translate-y-0.5 hover:border-nebula-400/50"
                >
                  {post.category && (
                    <span className="font-mono-stat text-[10px] font-bold uppercase tracking-[0.14em] text-rocket-500">
                      {post.category}
                    </span>
                  )}
                  <h3 className="text-lg font-semibold leading-snug text-white">{post.title}</h3>
                  {post.excerpt && <p className="text-sm leading-relaxed text-white/45">{post.excerpt}</p>}
                  <span className="mt-auto border-t border-white/[0.06] pt-4 font-mono-stat text-[10px] tracking-wide text-white/45">
                    {post.publishedAt ? format(new Date(post.publishedAt), 'MMM d, yyyy') : ''}
                    {post.authorName ? ` · ${post.authorName}` : ''}
                  </span>
                </Link>
              ))}
            </div>
            <p className="mt-10 text-center">
              <Link href="/news" className="text-sm font-medium text-[#66AAFF] hover:text-white">
                Read all posts →
              </Link>
            </p>
          </section>
        )}

        {/* ─── 8. Newsletter ────────────────────────────────────────── */}
        <section id="subscribe" className="relative overflow-hidden py-20 sm:py-24" style={{ backgroundColor: '#0B1426' }}>
          <SpaceHeroBg seed={256} starCount={20} shootingStarCount={1} imageOpacity={0.4} />
          <div className="relative z-10 mx-auto max-w-3xl px-4 text-center sm:px-6 lg:px-8">
            <span className="text-xs uppercase tracking-widest text-white/55">One email, no noise</span>
            <h2 className="mb-4 mt-3 text-3xl font-bold text-white sm:text-4xl">
              Stay in the <span className="text-[#66AAFF]">Loop</span>
            </h2>
            <p className="mx-auto mb-8 max-w-xl leading-relaxed text-white/50">
              Event news, session drops, and speaker announcements.
            </p>
            <div className="mx-auto max-w-lg">
              <NewsletterSignupForm />
            </div>
            <p className="mt-3 text-xs text-white/55">No spam, unsubscribe anytime.</p>
          </div>
        </section>
      </main>

      {/* ─── 9. Footer ──────────────────────────────────────────────── */}
      <footer className="border-t border-white/10 bg-space-900">
        <div className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:grid-cols-2 sm:px-6 lg:grid-cols-4 lg:px-8">
          <div className="sm:col-span-2 lg:col-span-1">
            {org?.logoUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={org.logoUrl} alt={siteName} width={40} height={40} className="mb-4 h-10 w-auto" />
            )}
            <p className="text-lg font-bold text-white">{siteName}</p>
            {org?.blurb && <p className="mb-4 mt-3 max-w-xs text-sm leading-relaxed text-white/55">{org.blurb}</p>}
            {org?.location && <p className="text-xs text-white/45">{org.location}</p>}

            <div className="mt-5 flex gap-2">
              {org?.linkedinUrl && (
                <a href={org.linkedinUrl} target="_blank" rel="noopener noreferrer" aria-label="LinkedIn" className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 text-white/60 transition hover:border-[#66AAFF] hover:bg-nebula-900 hover:text-white">
                  <SocialIcon platform="linkedin" className="h-4 w-4" />
                </a>
              )}
              {org?.youtubeUrl && (
                <a href={org.youtubeUrl} target="_blank" rel="noopener noreferrer" aria-label="YouTube" className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 text-white/60 transition hover:border-[#66AAFF] hover:bg-nebula-900 hover:text-white">
                  <SocialIcon platform="youtube" className="h-4 w-4" />
                </a>
              )}
              {org?.xUrl && (
                <a href={org.xUrl} target="_blank" rel="noopener noreferrer" aria-label="X" className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 text-white/60 transition hover:border-[#66AAFF] hover:bg-nebula-900 hover:text-white">
                  <SocialIcon platform="x" className="h-4 w-4" />
                </a>
              )}
            </div>
          </div>

          <div>
            <h4 className="mb-4 text-[11px] font-bold uppercase tracking-[0.14em] text-white">Events</h4>
            <ul className="flex flex-col gap-3">
              <li><Link href="/events" className="text-sm text-white/45 transition hover:text-white">Upcoming Events</Link></li>
              <li><Link href="/events?filter=past" className="text-sm text-white/45 transition hover:text-white">Past Events</Link></li>
              <li><Link href="/speakers" className="text-sm text-white/45 transition hover:text-white">Speakers</Link></li>
            </ul>
          </div>

          <div>
            <h4 className="mb-4 text-[11px] font-bold uppercase tracking-[0.14em] text-white">Community</h4>
            <ul className="flex flex-col gap-3">
              {posts.length > 0 && (
                <li><Link href="/news" className="text-sm text-white/45 transition hover:text-white">News &amp; Blog</Link></li>
              )}
              {org?.newsletterUrl && (
                <li>
                  <a href={org.newsletterUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm text-white/45 transition hover:text-white">
                    Newsletter <ArrowUpRight size={12} />
                  </a>
                </li>
              )}
              {org?.contactEmail && (
                <li><a href={`mailto:${org.contactEmail}`} className="text-sm text-white/45 transition hover:text-white">Contact Us</a></li>
              )}
            </ul>
          </div>

          <div>
            <h4 className="mb-4 text-[11px] font-bold uppercase tracking-[0.14em] text-white">Legal</h4>
            <ul className="flex flex-col gap-3">
              {LEGAL_LINKS.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} className="text-sm text-white/45 transition hover:text-white">{l.label}</Link>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="border-t border-white/[0.06]">
          <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-5 text-xs text-white/45 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
            <span>&copy; {new Date().getFullYear()} {siteName}. All rights reserved.</span>
            {/*
              Product attribution, linked. This install runs on ConferenceOS and
              the footer is where that belongs — it stays out of the event
              branding above, which is organizer-owned.
            */}
            <a
              href="https://conferenceos.io"
              target="_blank"
              rel="noopener noreferrer"
              className="font-mono-stat inline-flex items-center gap-1 text-[10px] tracking-[0.1em] uppercase transition hover:text-white"
            >
              Powered by conferenceos.io <ArrowUpRight size={10} aria-hidden={true} />
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
