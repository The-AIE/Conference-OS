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
 * Section order (2026-07-27, revised for #657):
 *   hero → events directory → sizzle reel → sponsor marquee →
 *   past speakers → news → newsletter → site directory
 *
 * The directory leads because `/` is the site home and its job is to get
 * people to an event; the marketing sections support that rather than gating
 * it. It replaces the separate upcoming-events and past-events sections that
 * used to sit mid-page — `<EventsDirectory />` renders upcoming, the archive
 * and the community Meetup feed from one shared implementation, so `/` and
 * any future listing surface cannot drift apart.
 *
 * Chrome comes from the (public) layout (#657): this page moved INTO the
 * route group, so the sticky header (brand, inline search, help, account),
 * the skip link, `main#main-content` and the attribution footer are all
 * layout-owned. The page must NOT render its own skip link, `<main>`, nav
 * or copyright bar — that would duplicate landmarks and ids. The old
 * HomeNav header and footer bottom bar were deleted with this move.
 */
export const revalidate = 60;

import Link from 'next/link';
import { format } from 'date-fns';
import { Calendar, MapPin, ArrowUpRight, Play } from 'lucide-react';
import { SpaceHeroBg } from '@/components/space-hero-bg';
import { HeroBackgroundMedia } from '@/components/hero-background-media';
import { CountdownTimer } from '@/components/countdown-timer';
import { CompanyMarquee, type MarqueeEntry } from '@/components/company-marquee';
import { NewsletterSignupForm } from '@/components/newsletter-signup-form';
import { ContactForm } from '@/components/contact-form';
import { PastSpeakers, type PastSpeaker } from '@/components/past-speakers';
import { SocialIcon } from '@/components/social-icon';
import { loadHomepageData } from '@/lib/homepage-data';
import { getEventTypeCapabilities, getEventTypeLabel } from '@/lib/event-type';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import { isDemoFlagActive } from '@/lib/demo-mode';
import { getDemoEnabledEvents } from '@/lib/demo-mode-server';
import { DemoDiscovery } from '@/components/demo-discovery';
import { EventsDirectory } from '@/components/events-directory';
import {
  getSiteFooterEventsLinks,
  getSiteFooterLegalLinks,
} from '@/lib/nav-items-query';

/** Literal non-company strings that appear in real speakerCompany data. */
const NON_COMPANY_STRINGS = new Set([
  'Independent',
  'Author & Speaker',
  'Independent Researcher',
  '',
]);

export default async function Home({
  searchParams,
}: {
  searchParams?: Promise<{ demo?: string | string[] }>;
}) {
  // speakerCompanyRows is deliberately not destructured: it fed the marquee
  // with speaker employers, which came back out when the strip became a
  // sponsors-only wall. loadHomepageData still returns it for other callers.
  const {
    nextEvent,
    sponsors,
    organization,
    pastSpeakerSessions,
    posts,
  } = await loadHomepageData();

  const resolvedSearchParams = await searchParams;
  const demoActive = isDemoFlagActive(resolvedSearchParams ?? null);
  const demoEvents = demoActive ? await getDemoEnabledEvents() : [];

  // #832: organizer-configurable footer columns, falling back to the
  // shipped defaults (unchanged content) inside each getter itself.
  const [legalLinks, eventsColumnLinks] = await Promise.all([
    getSiteFooterLegalLinks(),
    getSiteFooterEventsLinks(),
  ]);

  // ─── Identity, with fallbacks so a fresh install still renders ───────
  const org = organization;
  const siteName = org?.name ?? 'ConferenceOS';
  const tagline = org?.tagline ?? null;

  // The hero leads with the explicitly featured event. If an organizer has not
  // chosen one, fall back to the next upcoming event: explicit choice beats
  // inference, but inference beats an empty hero.
  const featured = org?.featuredEvent ?? nextEvent ?? null;
  const featuredCaps = getEventTypeCapabilities(featured?.eventType);

  // ─── Marquee: sponsors only — current and past ──────────────────────
  // Speaker portraits rode this strip briefly and came back out on request:
  // this band is the sponsor wall, and the Past Speakers grid below already
  // gives the people their own surface. Speaker *employer* names are out too
  // — an employer is not a sponsor, and mixing them overstates the wall.
  //
  // Text wordmark fallbacks were dropped on request — a row of set type reads
  // as missing assets — so a sponsor without a real logo is simply not shown.
  const marqueeItems: MarqueeEntry[] = sponsors
    .filter((s) => !NON_COMPANY_STRINGS.has(s.companyName.trim()))
    .map((s) => ({
      name: s.companyName,
      // DiceBear URLs are seed placeholders, not marks — a database seeded
      // before #718/#822 may still carry them. Drop, never render.
      imageUrl: s.logoUrl && !s.logoUrl.includes('dicebear.com') ? s.logoUrl : null,
      kind: 'company' as const,
    }))
    .filter((c) => Boolean(c.imageUrl))
    // Dedupe by name: a company sponsoring more than one event has a row per
    // event and would otherwise repeat inside a single loop of the strip.
    .filter((c, i, all) => all.findIndex((o) => o.name === c.name) === i)
    .sort((a, b) => a.name.localeCompare(b.name));

  // ─── Past speakers ──────────────────────────────────────────────────
  // Curated first: when an organizer has picked speakers, show exactly those,
  // in the order they chose. Otherwise fall back to whatever recent past
  // speakers exist, so a fresh install still has a populated grid.
  //
  // Speakers are denormalised onto Session, so the curated list is names.
  // loadPastSpeakerSessionsPreview is passed those names so a featured
  // speaker outside the alphabetical top-13 is still in this map.
  const curated = org?.featuredSpeakerNames ?? [];
  const byName = new Map(
    pastSpeakerSessions
      .filter((s) => s.speakerName)
      .map((s) => [s.speakerName as string, s])
  );

  const pastSpeakers: PastSpeaker[] = (
    curated.length > 0
      ? curated.map((n) => byName.get(n)).filter((s): s is NonNullable<typeof s> => Boolean(s))
      : pastSpeakerSessions.filter((s) => s.speakerName)
  ).map((s) => ({
    name: s.speakerName as string,
    title: s.speakerTitle,
    company: s.speakerCompany,
    photo: s.speakerPhoto,
    eventSlug: s.event?.slug ?? null,
    sessionId: s.id,
  }));

  const reelUrl = org?.sizzleVideoUrl ?? null;

  // #1182: optional organizer-configured hero BACKGROUND media. When set it
  // replaces the default animated starfield behind the hero content; when all
  // three are null the hero renders exactly as before (SpaceHeroBg).
  const heroBgImageUrl = org?.heroBackgroundImageUrl ?? null;
  const heroBgVideoUrl = org?.heroBackgroundVideoUrl ?? null;
  const heroBgPosterUrl = org?.heroBackgroundPosterUrl ?? null;
  const hasHeroBackgroundMedia = Boolean(
    heroBgImageUrl || heroBgVideoUrl || heroBgPosterUrl
  );

  return (
    <div className="min-h-screen bg-space-900">
      {/* No skip link and no <main> here — the (public) layout owns both
          (WCAG 2.4.1). A second #main-content would be a duplicate id. */}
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

      {/* ─── 1. Hero — the featured event. The (public) layout's sticky
              header sits above, so the hero fills the remaining viewport
              rather than layering its own nav on top. ─────────────────── */}
      <section className="relative flex min-h-[calc(100vh-4rem)] items-center justify-center overflow-hidden" style={{ backgroundColor: '#0B1426' }}>
        {/* The animated starfield is always the base layer, so the hero is
            never empty. Configured media layers on top: an image/video covers
            it, and a video that is suppressed (reduced motion / mobile / slow
            network) with no still simply lets the starfield show through the
            scrim rather than leaving a blank hero. */}
        <SpaceHeroBg seed={42} starCount={45} shootingStarCount={2} preload />
        {hasHeroBackgroundMedia && (
          <HeroBackgroundMedia
            imageUrl={heroBgImageUrl}
            videoUrl={heroBgVideoUrl}
            posterUrl={heroBgPosterUrl}
            overlayClassName="bg-gradient-to-b from-[#0B1426]/70 via-[#0B1426]/25 to-[#0B1426]/85"
          />
        )}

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
                {featuredCaps.showScheduleCta &&
                  isSchedulePublished(featured.scheduleStatus) && (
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
      </section>

      <div>
        {/* ─── 2. Events directory — leads the page ──────────────────
             `/` is the site home and its job is to get people to an event
             (#657), so the listing comes first and the marketing sections
             below support it rather than gating it. The directory is shared
             with any other surface that needs a listing, so the two cannot
             drift; it carries the upcoming cards, the archive, and the
             community Meetup feed together. ─────────────────────────── */}
        <section id="events" className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
          <div className="mb-10 text-center">
            <span className="text-xs uppercase tracking-widest text-white/55">What&rsquo;s next</span>
            <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
              Upcoming <span className="text-[#66AAFF]">Events</span>
            </h2>
          </div>
          <EventsDirectory />
        </section>

        {/* ─── 3. Sizzle reel ────────────────────────────────────────── */}
        {reelUrl && (
          <section className="border-b border-white/10 bg-space-900 py-16 sm:py-20">
            <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
              <div className="mb-8 text-center">
                <span className="text-xs uppercase tracking-widest text-white/55">Thirty seconds</span>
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

        {/* ─── 4. Speakers & organizations marquee ──────────────────── */}
        {marqueeItems.length > 0 && (
          <section className="border-b border-white/10 bg-space-900 py-8">
            <p className="mb-4 text-center text-xs uppercase tracking-widest text-white/55">
              Participating organizations at {siteName}
            </p>
            <CompanyMarquee items={marqueeItems} />
          </section>
        )}

        {/* ─── 5. Past speakers ─────────────────────────────────────── */}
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

        {/* ─── 6. News — onsite, replacing outbound newsletter links ── */}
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

        {/* ─── 7. Newsletter ────────────────────────────────────────── */}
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

        {/* ─── 7b. Contact (#1123) — email-send-only to org.contactEmail ─ */}
        {org?.contactEmail && (
          <section
            id="contact"
            className="relative overflow-hidden border-t border-white/10 py-20 sm:py-24"
            style={{ backgroundColor: '#0B1426' }}
          >
            <SpaceHeroBg seed={257} starCount={16} shootingStarCount={0} imageOpacity={0.35} />
            <div className="relative z-10 mx-auto max-w-3xl px-4 text-center sm:px-6 lg:px-8">
              <span className="text-xs uppercase tracking-widest text-white/55">
                We read every message
              </span>
              <h2 className="mb-4 mt-3 text-3xl font-bold text-white sm:text-4xl">
                Get in <span className="text-[#66AAFF]">Touch</span>
              </h2>
              <p className="mx-auto mb-8 max-w-xl leading-relaxed text-white/50">
                Sponsoring, speaking, volunteering, partnering, or a general
                question — pick a category and we&rsquo;ll route it to the right
                inbox.
              </p>
              <div className="mx-auto max-w-lg text-left">
                <ContactForm />
              </div>
            </div>
          </section>
        )}
      </div>

      {/* ─── 8. Site directory — the fat-footer link grid. Copyright and
              product attribution are NOT here: the (public) layout footer
              renders both once, directly below this section. ──────────── */}
      <section aria-label="Site directory" className="border-t border-white/10 bg-space-900">
        <div className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:grid-cols-2 sm:px-6 lg:grid-cols-4 lg:px-8">
          <div className="sm:col-span-2 lg:col-span-1">
            {/* Logo or name, never both — matches the header's single-mark
                lockup (resolvePublicHeaderLogo). An org shows its logo by
                default; the "switch to text only" option is simply not
                setting a logo, same signal the header already uses. */}
            {org?.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={org.logoUrl} alt={siteName} width={40} height={40} className="mb-4 h-10 w-auto" />
            ) : (
              <p className="text-lg font-bold text-white">{siteName}</p>
            )}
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

          {/* #832: organizer-configurable (was 3 literal links). The listing
              lives on this page now (#657), so the shipped defaults are
              in-page anchors rather than links to /events, which 308s here. */}
          {eventsColumnLinks.length > 0 && (
          <div>
            <h4 className="mb-4 text-[11px] font-bold uppercase tracking-[0.14em] text-white">Events</h4>
            <ul className="flex flex-col gap-3">
              {eventsColumnLinks.map((l, index) => (
                <li key={`${l.href}:${l.label}:${index}`}>
                  {l.external ? (
                    <a href={l.href} target="_blank" rel="noopener noreferrer" className="text-sm text-white/45 transition hover:text-white">{l.label}</a>
                  ) : (
                    <Link href={l.href} className="text-sm text-white/45 transition hover:text-white">{l.label}</Link>
                  )}
                </li>
              ))}
            </ul>
          </div>
          )}

          {/* Hidden entirely when every entry is absent — a heading over an
              empty list reads as a broken page, not a small community. */}
          {(posts.length > 0 || org?.newsletterUrl || org?.contactEmail) && (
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
                <li>
                  <a href="#contact" className="text-sm text-white/45 transition hover:text-white">
                    Contact Us
                  </a>
                </li>
              )}
            </ul>
          </div>
          )}

          {/* #832: organizer-configurable (was the literal LEGAL_LINKS array). */}
          {legalLinks.length > 0 && (
          <div>
            <h4 className="mb-4 text-[11px] font-bold uppercase tracking-[0.14em] text-white">Legal</h4>
            <ul className="flex flex-col gap-3">
              {legalLinks.map((l, index) => (
                <li key={`${l.href}:${l.label}:${index}`}>
                  {l.external ? (
                    <a href={l.href} target="_blank" rel="noopener noreferrer" className="text-sm text-white/45 transition hover:text-white">{l.label}</a>
                  ) : (
                    <Link href={l.href} className="text-sm text-white/45 transition hover:text-white">{l.label}</Link>
                  )}
                </li>
              ))}
            </ul>
          </div>
          )}
        </div>
      </section>
    </div>
  );
}
