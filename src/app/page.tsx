/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * Home: this IS allthingsai.org's homepage, ported onto ConferenceOS — not
 * a landing page pitching "ConferenceOS" as a product. Copy, stats, and
 * section structure are ported from github.com/mrhinkle/allthingsai-org
 * (client/src/pages/Home.tsx and its section components) wherever it's
 * real, sourced content; only the countdown, past-speakers, company
 * marquee, and 2026 recap chart pull live from this platform's own DB —
 * those are additive, not replacements for the real site's copy.
 */
// Was `dynamic = 'force-dynamic'`: every request (including each of
// Lighthouse CI's 3 repeated runs per URL) re-ran all 6 Prisma queries
// below against Neon with zero caching, which is the dominant cause of
// the homepage's Lighthouse performance-category failure (LCP 3.8-6.4s
// against a 2500ms budget, perf score 0.49-0.84 against a 0.85 floor —
// see PR #19 CI run 2026-07-17). Nothing on this page is per-request
// personalized (no auth-scoped data), so ISR is safe: revalidate every
// 60s, which lets the 2nd/3rd Lighthouse run — and real traffic — hit
// Next's cache instead of a cold Neon round-trip every time.
export const revalidate = 60;

import Link from 'next/link';
import { format } from 'date-fns';
import { Calendar, MapPin, Users, ArrowRight, Lightbulb, Handshake, GraduationCap, Zap, Globe, ArrowUpRight } from 'lucide-react';
import { SpaceHeroBg } from '@/components/space-hero-bg';
import { SpaceBackground } from '@/components/space-background';
import { HomeNav } from '@/components/home-nav';
import { CountdownTimer } from '@/components/countdown-timer';
import { CompanyMarquee, type MarqueeCompany } from '@/components/company-marquee';
import { NewsletterSignupForm } from '@/components/newsletter-signup-form';
import { PastSpeakers, type PastSpeaker } from '@/components/past-speakers';
import { EventSummaryChart } from '@/components/event-summary-chart';
import { SocialIcon } from '@/components/social-icon';
import { pastSpeakers as portedPastSpeakers } from '@/lib/past-speakers-data';
import { getCompanyLogoUrl } from '@/lib/company-logos';
import { formatEventCardStatsLine } from '@/lib/public-availability-messaging';
import { ATA_LOGO_URL } from '@/lib/brand';
import { loadHomepageData } from '@/lib/homepage-data';
import { isDemoFlagActive } from '@/lib/demo-mode';
import { getDemoEnabledEvents } from '@/lib/demo-mode-server';
import { DemoDiscovery } from '@/components/demo-discovery';

// Literal, non-company placeholder strings that show up in real
// speakerCompany data (e.g. a speaker who's a solo consultant, or a
// comedian booked for a lighter session) — filtered out of the company
// marquee since they aren't companies to represent as logos.
const NON_COMPANY_STRINGS = new Set(['Independent', 'Author & Speaker', 'Independent Researcher', '']);

// ─── Real, ported copy (github.com/mrhinkle/allthingsai-org) ──────────
const reasons = [
  { icon: Users, title: 'Practitioner-First', desc: 'Built by and for the people actually building, deploying, and governing AI systems — not just talking about them.' },
  { icon: Lightbulb, title: 'Actionable Content', desc: 'Every session, workshop, and newsletter delivers practical takeaways you can apply on Monday morning. No fluff, no vendor pitches.' },
  { icon: Handshake, title: 'Genuine Community', desc: 'From Fortune 500 leaders to indie builders, our community connects people across every level of AI adoption.' },
  { icon: GraduationCap, title: 'World-Class Speakers', desc: 'Leaders from McKinsey, IBM, Google, Amazon, Apple, Netflix, and Meta share real-world experience — not slide decks.' },
  { icon: Zap, title: 'Year-Round Engagement', desc: 'Monthly meetups, weekly newsletters, and an active community keep you connected between conferences.' },
  { icon: Globe, title: 'Part of a Bigger Network', desc: 'Backed by All Things Open and The AIE Network — reaching 250,000+ professionals with AI education and resources.' },
];

const faqs = [
  {
    q: 'What makes All Things AI different from other AI conferences?',
    a: 'All Things AI is built specifically for practitioners and business users, focusing on actionable content rather than hype or vendor pitches. Unlike many other AI conferences, our events and community emphasize real-world execution, AI governance, and practical training. We bring together a genuine community of over 5,000 members — from Fortune 500 leaders to independent builders — all committed to substance over noise.',
  },
  {
    q: 'Does All Things AI offer AI training for business professionals?',
    a: 'Yes. We provide comprehensive AI training tailored for business leaders, developers, and practitioners. Through our annual conference workshops and year-round community events, professionals can access hands-on training in areas like AI for DevOps, AI Agents, and AI business strategy. Our training focuses on practical frameworks you can apply immediately to your organization.',
  },
  {
    q: 'How can I join the All Things AI community?',
    a: 'You can join our community of over 5,000 AI practitioners by subscribing to our weekly newsletter at news.allthingsai.org. We deliver actionable insights, news, and updates on upcoming AI events and meetups. Membership keeps you connected with industry leaders from companies like McKinsey, IBM, Google, Amazon, and Apple year-round.',
  },
  {
    q: 'Are presentation slides and recordings available after the conference?',
    a: 'Yes. We make presentation decks and session recordings available to registered attendees after our conferences. This allows you to review the technical and business strategies shared by our world-class speakers at your own pace. Specific access details are emailed to attendees shortly after the event concludes.',
  },
  {
    q: 'How can I speak at or sponsor a future All Things AI event?',
    a: 'We are always looking for practitioners with real-world AI experience to speak, as well as forward-thinking companies to partner with us. If you are interested in speaking opportunities or sponsorship packages, please reach out through our contact page at allthingsai.org/contact. We prioritize substance and real-world impact over traditional vendor pitches.',
  },
  {
    q: 'When and where is the next All Things AI conference?',
    a: 'The 3rd Annual All Things AI Conference takes place March 22–23, 2027, in Durham, North Carolina. The event is hosted across two premier venues: the historic Carolina Theatre and the Durham Convention Center. Day 1 features intensive hands-on workshops and Day 2 is a full conference day with keynotes, breakout sessions, and lightning talks across 6 tracks.',
  },
  {
    q: 'What types of AI workshops and training sessions are offered?',
    a: 'We offer both full-day and half-day hands-on AI workshops led by industry experts. Past workshops have covered AI for Business Professionals, AI for DevOps, building autonomous AI Agents, enterprise RAG pipelines, workforce transformation, and AI-powered automation. These sessions are designed to give you practical, applicable skills — not just theory.',
  },
  {
    q: 'Who are the typical speakers at All Things AI?',
    a: "Our speakers are hand-selected practitioners from the world's leading companies, including McKinsey, IBM, Google, Amazon, Microsoft, Red Hat, Apple, Netflix, Meta, and Fidelity Investments. Every speaker is chosen for their real-world experience building, deploying, and governing AI systems. Past speakers include CTOs, VPs of AI/ML, senior engineers, and research leaders.",
  },
];

const stats = [
  { value: '5,000+', label: 'Community Members' },
  { value: '1,600+', label: '2025 Attendees' },
  { value: '6', label: 'Conference Tracks' },
  { value: '3', label: 'Active Meetup Groups' },
];

const newsItems = [
  {
    title: 'All Things AI 2026 Event Summary',
    href: 'https://news.allthingsai.org/p/all-things-ai-2026-event-summary',
  },
  {
    title: 'Browse the full newsletter archive',
    href: 'https://news.allthingsai.org/archive',
  },
  {
    title: 'Subscribe for weekly AI news & event updates',
    href: 'https://news.allthingsai.org',
  },
];

const sessionTypePriority: Record<string, number> = {
  KEYNOTE: 0,
  PANEL: 1,
  TALK: 2,
  LIGHTNING: 3,
  WORKSHOP: 4,
};

export default async function Home({
  searchParams,
}: {
  searchParams?: Promise<{ demo?: string | string[] }>;
}) {
  const {
    events,
    nextEvent,
    latestEventWithSessions,
    sponsors,
    speakerCompanyRows,
    speakerSessions,
  } = await loadHomepageData();

  // Demo Mode discovery: when ?demo is present, show only explicitly
  // demo-enabled events in a discovery modal. The flag is UI-only — it
  // never grants auth or access.
  const resolvedSearchParams = await searchParams;
  const demoActive = isDemoFlagActive(resolvedSearchParams ?? null);
  const demoEvents = demoActive ? await getDemoEnabledEvents() : [];

  // Company marquee: real sponsor + speaker-company names, minus literal
  // non-company placeholder strings, rendered with a real logo where we
  // have a sponsor-provided logoUrl or a confidently-mapped domain —
  // otherwise falls back to text (see company-marquee.tsx).
  const sponsorLogoByName = new Map(sponsors.map((s) => [s.companyName, s.logoUrl]));
  const companyNames = Array.from(
    new Set([
      ...sponsors.map((s) => s.companyName),
      ...speakerCompanyRows.map((s) => s.speakerCompany as string),
    ])
  )
    .filter((name) => !NON_COMPANY_STRINGS.has(name.trim()))
    .sort((a, b) => a.localeCompare(b));
  const marqueeCompanies: MarqueeCompany[] = companyNames.map((name) => ({
    name,
    logoUrl: sponsorLogoByName.get(name) ?? getCompanyLogoUrl(name),
  }));

  // "Past Speakers" — the real, ported All Things AI 2025/2026 roster
  // (src/lib/past-speakers-data.ts), not ConferenceOS-native data. Capped
  // to the ~16 the real site itself curates as "featured" for a
  // homepage-scale highlight.
  const featuredPastSpeakers: PastSpeaker[] = portedPastSpeakers
    .filter((s) => s.featured)
    .map((s) => ({ name: s.name, title: s.title, company: s.company, photo: s.photo }));

  // "2027 Speakers" — separate from the past-speakers highlight above:
  // this pulls live from THIS platform's own DB, scoped specifically to
  // the upcoming All Things AI 2027 event (nextEvent), not "most recent
  // event with any published sessions."
  const upcomingSpeakers: PastSpeaker[] = [];
  if (nextEvent) {
    const sorted = [...speakerSessions].sort(
      (a, b) => (sessionTypePriority[a.sessionType] ?? 9) - (sessionTypePriority[b.sessionType] ?? 9)
    );
    const seen = new Set<string>();
    for (const s of sorted) {
      if (!s.speakerName || seen.has(s.speakerName)) continue;
      seen.add(s.speakerName);
      upcomingSpeakers.push({ name: s.speakerName, title: s.speakerTitle, company: s.speakerCompany, photo: s.speakerPhoto });
      if (upcomingSpeakers.length >= 10) break;
    }
  }

  return (
    <div className="ata-theme min-h-screen bg-space-900">
      {/* Skip link — homepage is outside (public) layout so it must own WCAG 2.4.1 */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-space-900 focus:shadow-lg focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-nebula-500"
      >
        Skip to main content
      </a>

      {/* Demo Mode discovery modal — shown only when ?demo is present */}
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
      {/* Hero — real allthingsai.org copy: headline, "Produced by" badge,
          newsletter form as the primary CTA, real social-proof line. */}
      <header id="subscribe" className="relative flex min-h-screen items-center justify-center overflow-hidden" style={{ backgroundColor: '#0B1426' }}>
        <HomeNav />
        <SpaceHeroBg seed={42} starCount={45} shootingStarCount={2} preload />

        <div className="relative z-10 max-w-4xl mx-auto px-4 sm:px-6 text-center pt-24 sm:pt-28 pb-16 sm:pb-20">
          <div className="inline-flex flex-wrap items-center justify-center gap-3 px-5 py-2.5 mb-8 border border-white/10 rounded-full bg-white/5 backdrop-blur-sm">
            <span className="text-white/50 text-[11px] tracking-wide uppercase">Produced by</span>
            <span className="h-5 w-px bg-white/15" />
            <a
              href="https://allthingsopen.org"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="All Things Open"
              className="opacity-60 transition-opacity duration-200 hover:opacity-100"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/sponsors/allthingsopen.svg" alt="" className="h-5 sm:h-6" />
            </a>
            <span className="text-white/55 text-xs">&amp;</span>
            <a
              href="https://theaie.net"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="The AIE Network"
              className="opacity-60 transition-opacity duration-200 hover:opacity-100"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/sponsors/aie-network-white.svg" alt="" className="h-4 sm:h-5" />
            </a>
          </div>

          <h1 className="text-white text-4xl sm:text-6xl lg:text-7xl font-bold leading-tight max-w-3xl mx-auto mb-6">
            Your <span className="text-[#66AAFF]">Launchpad</span> for <span className="text-[#66AAFF]">AI</span> in Business.
          </h1>

          <p className="text-white/60 text-base sm:text-lg max-w-xl mx-auto mb-8">
            The community for AI practitioners and users — news, events, and insights delivered to your inbox.
          </p>

          <div className="mx-auto max-w-lg">
            <NewsletterSignupForm />
          </div>

          <p className="mt-3 text-white/55 text-sm">
            Join <span className="font-mono-stat font-medium text-white/60">5,000+</span> AI practitioners and technologists
          </p>
        </div>

        <div className="absolute bottom-0 left-0 right-0 h-32 bg-gradient-to-t from-[#0B1426] to-transparent" />
      </header>

      {/* Sessions ribbon */}
      {latestEventWithSessions && (
        <section className="bg-[#b93700] text-white">
          <div className="mx-auto max-w-7xl px-6 py-4 text-center text-sm font-semibold sm:px-8 sm:text-base">
            Want to see the talks from {latestEventWithSessions.name}?{' '}
            <Link href={`/events/${latestEventWithSessions.slug}/sessions`} className="underline decoration-white/70 underline-offset-4 transition hover:text-white/90">
              See the {latestEventWithSessions.name} session recap
            </Link>{' '}
            for slides and recordings as they become available.
          </div>
        </section>
      )}

      {/* Save the date — real copy style, live data from the next published event */}
      {nextEvent && (
        <section className="relative overflow-hidden" style={{ backgroundColor: '#0B1426' }}>
          <div className="absolute inset-0 bg-gradient-to-br from-[#001a4d]/70 via-[#002266]/50 to-[#0044CC]/60" />
          <SpaceBackground starCount={25} shootingStarCount={1} showConstellations={true} seed={137} />
          <div className="absolute inset-0 bg-gradient-to-r from-[#0B1426]/40 via-transparent to-[#0B1426]/40" />

          <div className="relative z-10 mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
            <div className="grid items-center gap-10 lg:grid-cols-2 lg:gap-16">
              <div>
                <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs uppercase tracking-widest text-white/60">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-green-400" />
                  Save the Date
                </div>
                <h2 className="mb-4 text-white" style={{ fontSize: 'clamp(1.75rem, 4vw, 2.75rem)', fontWeight: 800, lineHeight: 1.1 }}>
                  All Things AI
                  <br />
                  <span className="text-[#66AAFF]">{nextEvent.name}</span>
                </h2>
                <div className="mb-8 space-y-3">
                  <div className="flex items-center gap-3 text-sm text-white/70">
                    <Calendar className="h-4 w-4 shrink-0 text-[#66AAFF]" />
                    {format(new Date(nextEvent.startDate), 'MMMM d')}–{format(new Date(nextEvent.endDate), 'd, yyyy')}
                  </div>
                  {nextEvent.venue && (
                    <div className="flex items-center gap-3 text-sm text-white/70">
                      <MapPin className="h-4 w-4 shrink-0 text-[#66AAFF]" />
                      {nextEvent.venue.name}, {nextEvent.venue.city}, {nextEvent.venue.state}
                    </div>
                  )}
                </div>
                <p className="mb-8 max-w-md text-base leading-relaxed text-white/50">
                  Two days of world-class content — workshops, keynotes, lightning talks, and sessions across 6 tracks.
                  1,600 attended in 2025. 2,900 showed up in 2026 and we sold out. We&rsquo;re going to be bursting at the seams — in the best possible way.
                </p>
                <Link href={`/events/${nextEvent.slug}`} className="inline-flex items-center gap-2 text-sm font-medium text-[#66AAFF] hover:text-white">
                  More about {nextEvent.name} <ArrowRight className="h-4 w-4" />
                </Link>
              </div>
              <div className="flex flex-col items-center lg:items-end">
                <CountdownTimer
                  targetDate={nextEvent.startDate.toISOString()}
                  eventName={nextEvent.name}
                  eventHref={`/events/${nextEvent.slug}`}
                />
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Company marquee — real sponsors + speaker companies from events on the platform */}
      {marqueeCompanies.length > 0 && (
        <section className="border-b border-white/10 bg-space-900 py-6">
          <p className="mb-3 text-center text-xs uppercase tracking-widest text-white/55">Companies represented at All Things AI</p>
          <CompanyMarquee companies={marqueeCompanies} />
        </section>
      )}

      <main id="main-content" tabIndex={-1} className="outline-none">
        {/* Past speakers — real, ported All Things AI 2025/2026 roster */}
        {featuredPastSpeakers.length > 0 && (
          <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
            <div className="mb-10 text-center">
              <span className="text-xs uppercase tracking-widest text-white/55">Real Practitioners, Real Talks</span>
              <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
                Past <span className="text-[#66AAFF]">Speakers</span>
              </h2>
            </div>
            <PastSpeakers speakers={featuredPastSpeakers} />
          </section>
        )}

        {/* Speakers for the upcoming event — live from this platform's DB */}
        {upcomingSpeakers.length > 0 && nextEvent && (
          <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
            <div className="mb-10 text-center">
              <span className="text-xs uppercase tracking-widest text-white/55">Who&rsquo;s Taking the Stage Next</span>
              <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
                Speakers for <span className="text-[#66AAFF]">{nextEvent.name}</span>
              </h2>
            </div>
            <PastSpeakers speakers={upcomingSpeakers} />
          </section>
        )}

        {/* Stats — real All Things AI community numbers */}
        <section className="border-y border-[#0055FF]/10 bg-white/[0.02] py-4">
          <div className="mx-auto max-w-5xl px-4">
            <div className="grid grid-cols-2 lg:grid-cols-4">
              {stats.map((stat) => (
                <div key={stat.label} className="px-4 py-6 text-center">
                  <div className="font-mono-stat mb-1 text-3xl font-bold text-[#66AAFF] sm:text-4xl">{stat.value}</div>
                  <div className="text-sm font-medium uppercase tracking-wider text-white/55">{stat.label}</div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 2026 recap — real registration funnel and event metrics */}
        <section id="recap" className="border-b border-white/10 bg-space-900 py-16 sm:py-20">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mb-10 text-center">
              <span className="text-xs uppercase tracking-widest text-white/55">The Real Numbers</span>
              <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
                All Things AI 2026, <span className="text-[#66AAFF]">By the Numbers</span>
              </h2>
            </div>
            <EventSummaryChart />
          </div>
        </section>

        {/* In the news */}
        <section className="mx-auto max-w-4xl px-4 py-16 sm:px-6 lg:px-8">
          <div className="mb-8 text-center">
            <span className="text-xs uppercase tracking-widest text-white/55">In the News</span>
            <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">What&rsquo;s Happening</h2>
          </div>
          <div className="divide-y divide-white/10 rounded-xl border border-white/10 bg-white/[0.03]">
            {newsItems.map((item) => (
              <a
                key={item.href}
                href={item.href}
                target="_blank"
                rel="noopener noreferrer"
                className="group flex items-center justify-between gap-4 px-6 py-4 transition-colors duration-150 hover:bg-white/[0.04]"
              >
                <span className="text-sm font-medium text-white/80 group-hover:text-white sm:text-base">{item.title}</span>
                <ArrowUpRight className="h-4 w-4 shrink-0 text-white/55 transition-colors duration-150 group-hover:text-[#66AAFF]" />
              </a>
            ))}
          </div>
        </section>

        {/* Upcoming All Things AI events */}
        <section id="events" className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
          {events.length > 0 ? (
            <>
              <div className="mb-8 flex items-end justify-between">
                <div>
                  <h2 className="mb-2 text-2xl font-bold text-white">Upcoming Events</h2>
                  <p className="text-gray-400">Conferences and meetups you can register for.</p>
                </div>
                <Link href="/events" className="hidden text-sm font-medium text-[#66AAFF] hover:text-white sm:inline-flex items-center gap-1">
                  View all &amp; archive <ArrowRight className="h-4 w-4" />
                </Link>
              </div>
              <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
                {events.map((event) => (
                  <Link
                    key={event.id}
                    href={`/events/${event.slug}`}
                    aria-label={`View ${event.name}`}
                    className="group relative flex flex-col rounded-xl border border-white/10 bg-space-800 p-6 shadow-sm transition-all hover:border-nebula-400/60 hover:shadow-lg hover:shadow-nebula-900/40"
                  >
                    <div className="mb-4 h-40 w-full overflow-hidden rounded-lg bg-space-700">
                      {event.bannerUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={event.bannerUrl} alt={event.name} className="h-full w-full object-cover" />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center bg-[#0B1426] p-8">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={ATA_LOGO_URL}
                            alt="All Things AI"
                            className="h-8 w-auto opacity-70 brightness-0 invert"
                          />
                        </div>
                      )}
                    </div>
                    <div className="flex-1">
                      <div className="mb-2 inline-flex rounded-full bg-rocket-400/15 px-2.5 py-0.5 text-xs font-medium text-rocket-300">
                        {event.status}
                      </div>
                      <h3 className="text-xl font-semibold text-white transition-colors group-hover:text-nebula-300">
                        {event.name}
                      </h3>
                      {event.description && (
                        <p className="mt-2 line-clamp-2 text-sm text-gray-400">{event.description}</p>
                      )}
                    </div>
                    <div className="mt-4 space-y-2 border-t border-white/10 pt-4">
                      <div className="flex items-center gap-2 text-sm text-gray-400">
                        <Calendar className="h-4 w-4 text-nebula-400" />
                        {format(new Date(event.startDate), 'MMM d, yyyy')}
                        {' – '}
                        {format(new Date(event.endDate), 'MMM d, yyyy')}
                      </div>
                      {event.venue && (
                        <div className="flex items-center gap-2 text-sm text-gray-400">
                          <MapPin className="h-4 w-4 text-nebula-400" />
                          {event.venue.name}, {event.venue.city}, {event.venue.state}
                        </div>
                      )}
                      <div className="flex items-center gap-2 text-sm text-gray-400">
                        <Users className="h-4 w-4 text-nebula-400" />
                        {formatEventCardStatsLine({
                          registered: event._count.registrations,
                          sessions: event._count.sessions,
                          tracks: event._count.tracks,
                        })}
                      </div>
                    </div>
                    <div className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-nebula-300 transition-all group-hover:gap-2">
                      View Event <ArrowRight className="h-4 w-4" />
                    </div>
                  </Link>
                ))}
              </div>
              <div className="mt-6 text-center sm:hidden">
                <Link href="/events" className="text-sm font-medium text-[#66AAFF] hover:text-white">
                  View all events &amp; archive →
                </Link>
              </div>
            </>
          ) : (
            <div className="py-16 text-center">
              <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-nebula-500/15">
                <Calendar className="h-8 w-8 text-nebula-400" />
              </div>
              <h2 className="mb-2 text-2xl font-bold text-white">No Published Events Yet</h2>
              <p className="text-gray-400">Check back soon.</p>
            </div>
          )}
        </section>

        {/* Why All Things AI — real copy */}
        <section id="about" className="bg-[#0d1a30] py-16 sm:py-20">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mb-12 text-center">
              <span className="text-xs uppercase tracking-widest text-white/55">Substance Over Hype, Community Over Noise</span>
              <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
                Why <span className="text-[#66AAFF]">All Things AI</span>
              </h2>
              <p className="mx-auto mt-3 max-w-xl text-white/50">
                The AI landscape is noisy. We cut through it with a community that values substance, inclusivity, and real-world impact over hype.
              </p>
            </div>
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {reasons.map((reason) => {
                const Icon = reason.icon;
                return (
                  <div
                    key={reason.title}
                    className="group rounded-lg border border-white/10 bg-white/[0.03] p-6 transition-all duration-150 hover:border-[#66AAFF]/30"
                  >
                    <div className="mb-4 flex h-10 w-10 items-center justify-center rounded bg-[#0055FF]/10 transition-colors duration-150 group-hover:bg-[#0055FF]/20">
                      <Icon size={20} className="text-[#66AAFF]" />
                    </div>
                    <h3 className="mb-2 text-base font-bold text-white">{reason.title}</h3>
                    <p className="text-sm leading-relaxed text-white/50">{reason.desc}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* FAQ — real, verbatim */}
        <section className="bg-space-900 py-16 sm:py-20">
          <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
            <div className="mb-12 text-center">
              <span className="text-xs uppercase tracking-widest text-white/55">Your Questions, Answered</span>
              <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
                Frequently Asked <span className="text-[#66AAFF]">Questions</span>
              </h2>
            </div>
            <div className="divide-y divide-white/10">
              {faqs.map((faq) => (
                <details key={faq.q} className="group py-5">
                  <summary className="flex cursor-pointer list-none items-center justify-between text-base font-semibold text-white sm:text-lg">
                    {faq.q}
                    <span className="ml-4 text-white/55 transition-transform duration-150 group-open:rotate-45">+</span>
                  </summary>
                  <p className="mt-3 text-[15px] leading-relaxed text-white/60">{faq.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* Stay in the loop — second newsletter CTA, real copy */}
        <section className="relative overflow-hidden py-20 sm:py-28" style={{ backgroundColor: '#0B1426' }}>
          <SpaceHeroBg seed={256} starCount={20} shootingStarCount={1} imageOpacity={0.4} />
          <div className="relative z-10 mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 text-center">
            <span className="text-xs uppercase tracking-widest text-white/55">Your Weekly Edge in the AI Race</span>
            <h2 className="mt-3 mb-4 text-3xl font-bold text-white sm:text-4xl">
              Stay in the <span className="text-[#66AAFF]">Loop</span>
            </h2>
            <p className="mx-auto mb-8 max-w-xl leading-relaxed text-white/50">
              Get the latest All Things AI news, event updates, and community insights delivered directly to your inbox. Join 5,000+ AI practitioners.
            </p>
            <div className="mx-auto max-w-lg">
              <NewsletterSignupForm />
            </div>
            <p className="text-xs text-white/55">No spam, unsubscribe anytime.</p>
          </div>
        </section>
      </main>

      {/* Footer — real allthingsai.org structure and links */}
      <footer className="relative overflow-hidden border-t border-white/10 bg-space-900">
        <SpaceBackground starCount={15} shootingStarCount={0} showConstellations={false} seed={512} />

        <div className="relative z-10 border-b border-white/8">
          <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:px-8">
            <div className="text-center">
              <p className="mb-5 text-xs uppercase tracking-[0.2em] text-white/55">Produced by</p>
              <div className="flex flex-wrap items-center justify-center gap-6 sm:gap-10">
                <a
                  href="https://allthingsopen.org"
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="All Things Open"
                  className="opacity-60 transition-opacity duration-200 hover:opacity-100"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/sponsors/allthingsopen.svg" alt="" className="h-10 sm:h-12" />
                </a>
                <span className="text-2xl font-light text-white/55">&amp;</span>
                <a
                  href="https://theaie.net"
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="The AIE Network"
                  className="opacity-60 transition-opacity duration-200 hover:opacity-100"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/sponsors/aie-network-white.svg" alt="" className="h-7 sm:h-9" />
                </a>
              </div>
            </div>
          </div>
        </div>

        <div className="relative z-10 mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:px-8">
          <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-4 lg:gap-8">
            <div className="sm:col-span-2 lg:col-span-1">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={ATA_LOGO_URL}
                alt="All Things AI"
                width={140}
                height={28}
                className="mb-4 h-7 w-auto brightness-0 invert"
              />
              <p className="mb-4 max-w-xs text-sm leading-relaxed text-white/55">
                The community for AI practitioners and users focused on technologies, processes, and people.
              </p>
              <p className="text-xs text-white/55">Durham, North Carolina</p>
            </div>

            <div>
              <h4 className="mb-4 text-sm font-bold uppercase tracking-wider text-white">Conference</h4>
              <ul className="space-y-3">
                <li>
                  <a href="https://2026.allthingsai.org" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm text-white/50 transition-colors duration-150 hover:text-white">
                    2026 Conference <ArrowUpRight size={12} />
                  </a>
                </li>
                <li>
                  <a href="https://2025.allthingsai.org" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm text-white/50 transition-colors duration-150 hover:text-white">
                    2025 Conference <ArrowUpRight size={12} />
                  </a>
                </li>
                <li>
                  <Link href="/events" className="text-sm text-white/50 transition-colors duration-150 hover:text-white">
                    Full Archive
                  </Link>
                </li>
              </ul>
            </div>

            <div>
              <h4 className="mb-4 text-sm font-bold uppercase tracking-wider text-white">Community</h4>
              <ul className="space-y-3">
                <li>
                  <a href="https://news.allthingsai.org" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm text-white/50 transition-colors duration-150 hover:text-white">
                    Newsletter <ArrowUpRight size={12} />
                  </a>
                </li>
                <li>
                  <a href="https://www.meetup.com/all-things-ai-live/" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm text-white/50 transition-colors duration-150 hover:text-white">
                    Meetups <ArrowUpRight size={12} />
                  </a>
                </li>
                <li>
                  <a href="https://allthingsai.org/partners" target="_blank" rel="noopener noreferrer" className="text-sm text-white/50 transition-colors duration-150 hover:text-white">
                    Community Partners
                  </a>
                </li>
                <li>
                  <a href="mailto:info@allthingsai.org" className="text-sm text-white/50 transition-colors duration-150 hover:text-white">
                    Contact Us
                  </a>
                </li>
              </ul>
            </div>

            <div>
              <h4 className="mb-4 text-sm font-bold uppercase tracking-wider text-white">Connect</h4>
              <ul className="space-y-3">
                <li>
                  <a href="mailto:info@allthingsai.org" className="text-sm text-white/50 transition-colors duration-150 hover:text-white">
                    info@allthingsai.org
                  </a>
                </li>
                <li>
                  <a href="https://www.linkedin.com/company/all-things-ai-live/" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-sm text-white/50 transition-colors duration-150 hover:text-white">
                    <SocialIcon platform="linkedin" className="h-4 w-4" /> LinkedIn
                  </a>
                </li>
                <li>
                  <a href="https://www.youtube.com/@AllThingsAILive" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-sm text-white/50 transition-colors duration-150 hover:text-white">
                    <SocialIcon platform="youtube" className="h-4 w-4" /> YouTube
                  </a>
                </li>
                <li>
                  <a href="https://x.com/allthingsailive" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-sm text-white/50 transition-colors duration-150 hover:text-white">
                    <SocialIcon platform="x" className="h-4 w-4" /> X (Twitter)
                  </a>
                </li>
              </ul>
            </div>
          </div>
        </div>

        <div className="relative z-10 border-t border-white/8">
          <div className="mx-auto max-w-6xl px-4 py-5 sm:px-6 lg:px-8">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="text-xs text-white/55">&copy; 2026 All Things AI. All rights reserved.</div>
              <div className="flex items-center gap-4">
                <a href="https://allthingsopen.org" target="_blank" rel="noopener noreferrer" className="text-xs text-white/55 transition-colors duration-150 hover:text-white/50">
                  All Things Open
                </a>
                <span className="text-white/55" aria-hidden="true">|</span>
                <a href="https://theaie.net" target="_blank" rel="noopener noreferrer" className="text-xs text-white/55 transition-colors duration-150 hover:text-white/50">
                  The AIE Network
                </a>
              </div>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
