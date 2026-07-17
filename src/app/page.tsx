/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import Link from 'next/link';
import { format } from 'date-fns';
import { Calendar, MapPin, Users, ArrowRight, Lightbulb, Handshake, GraduationCap, Zap, Globe, Sparkles } from 'lucide-react';
import { SpaceHeroBg } from '@/components/space-hero-bg';
import { SpaceBackground } from '@/components/space-background';
import { HomeNav } from '@/components/home-nav';
import { CountdownTimer } from '@/components/countdown-timer';
import { EventSummaryChart } from '@/components/event-summary-chart';
import { CompanyMarquee } from '@/components/company-marquee';
import { NewsletterSignupForm } from '@/components/newsletter-signup-form';

const reasons = [
  { icon: Users, title: 'Practitioner-First', desc: 'Built for the people actually running conferences — CFP to check-in — not just talking about it.' },
  { icon: Lightbulb, title: 'Agent-Native', desc: 'A real service layer, audit log, and domain-event outbox mean an AI agent can operate this platform, not just a human.' },
  { icon: Handshake, title: 'Everything Under One Roof', desc: 'Ticketing, CFP, scholarships, sponsors, check-in, and analytics — no bolted-together stack of five SaaS tools.' },
  { icon: GraduationCap, title: 'Built on a Real Conference', desc: 'Proven running All Things AI — thousands of registrations, dozens of speakers, real revenue through Stripe.' },
  { icon: Zap, title: 'Fast, Accessible Pages', desc: 'Every public page is built to load fast and hold a WCAG 2.1 AA bar — not an afterthought.' },
  { icon: Globe, title: 'Open Infrastructure', desc: 'Next.js, Prisma, Postgres, Stripe — the pieces you already trust, wired together for one job.' },
];

const faqs = [
  {
    q: 'What makes ConferenceOS different from a generic event platform?',
    a: 'ConferenceOS is built specifically for running a conference end-to-end — CFP review, speaker communications, scholarships, sponsor management, ticketing, and check-in all live in one system with one source of truth, instead of stitching together five separate tools.',
  },
  {
    q: 'Is this platform actually used to run a real conference?',
    a: 'Yes. ConferenceOS powers All Things AI, a community and conference for AI practitioners and business users. The registration funnel, speaker roster, and sponsor data on this page are real figures from the 2026 event.',
  },
  {
    q: 'Can I submit a talk or apply for a scholarship?',
    a: 'Each event run on ConferenceOS has its own CFP and scholarship application flow, open on that event’s page while submissions are open. Check the event listing for what’s currently accepting applications.',
  },
  {
    q: 'How can I sponsor an event or speak at one?',
    a: 'Reach out through the specific event you’re interested in — each event page lists sponsorship tiers and CFP status. We prioritize practitioners with real-world experience and partners who add real value, not vendor pitches.',
  },
  {
    q: 'Is my registration and payment data secure?',
    a: 'Payments run through Stripe — ConferenceOS never stores card numbers. Access to attendee and financial data is role-gated and audit-logged.',
  },
];

export default async function Home() {
  const [events, allEvents, nextEvent, sponsors, speakerCompanyRows] = await Promise.all([
    prisma.event.findMany({
      where: { status: 'PUBLISHED' },
      include: {
        venue: true,
        _count: { select: { registrations: true, sessions: true, tracks: true } },
      },
      orderBy: { startDate: 'asc' },
    }),
    prisma.event.findMany({ include: { _count: { select: { registrations: true } } } }),
    prisma.event.findFirst({
      where: { status: 'PUBLISHED', startDate: { gt: new Date() } },
      orderBy: { startDate: 'asc' },
    }),
    prisma.sponsor.findMany({ select: { companyName: true } }),
    prisma.session.findMany({
      where: { isPublished: true, speakerCompany: { not: null } },
      select: { speakerCompany: true },
      distinct: ['speakerCompany'],
    }),
  ]);

  const companies = Array.from(
    new Set([
      ...sponsors.map((s) => s.companyName),
      ...speakerCompanyRows.map((s) => s.speakerCompany as string),
    ])
  ).sort((a, b) => a.localeCompare(b));

  return (
    <div className="ata-theme min-h-screen bg-space-900">
      {/* Hero — matches allthingsai.org's HeroSection: deep space bg, animated
          stars, eyebrow pill, huge Verdana headline with a blue-accent word,
          rounded-full CTAs. Minimal nav overlays the top, no login surfaced. */}
      <header className="relative min-h-[80vh] flex items-center justify-center overflow-hidden" style={{ backgroundColor: '#0B1426' }}>
        <HomeNav />
        <SpaceHeroBg seed={42} starCount={110} shootingStarCount={3} />

        <div className="relative z-10 max-w-4xl mx-auto px-4 sm:px-6 text-center pt-24 sm:pt-28 pb-16 sm:pb-20">
          <div className="inline-flex items-center gap-2 px-4 py-1.5 mb-8 border border-white/10 rounded-full bg-white/5 backdrop-blur-sm">
            <span className="w-2 h-2 rounded-full bg-[#0055FF] animate-pulse" />
            <span className="text-white/60 text-xs tracking-wide uppercase">Agent-Native Conference Platform</span>
          </div>

          <h1 className="text-white text-5xl sm:text-6xl lg:text-7xl font-bold leading-tight max-w-3xl mx-auto mb-6">
            Your <span className="text-[#66AAFF]">Launchpad</span> for Running Conferences.
          </h1>

          <p className="text-white/60 text-base sm:text-lg max-w-xl mx-auto mb-10">
            CFP to check-in, built with Next.js, Prisma, and Stripe. The engine behind All Things AI.
          </p>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
            <Link
              href="/events"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-7 py-3.5 bg-[#0055FF] text-white font-semibold text-base rounded-full hover:bg-[#0044CC] active:bg-[#0033AA] transition-colors duration-150"
            >
              View Events
              <ArrowRight className="h-4 w-4" />
            </Link>
            <a
              href="#recap"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-7 py-3.5 border border-white/20 text-white font-semibold text-base rounded-full hover:bg-white/10 transition-colors duration-150"
            >
              <Sparkles className="h-4 w-4" />
              See the 2026 Recap
            </a>
          </div>
        </div>

        <div className="absolute bottom-0 left-0 right-0 h-32 bg-gradient-to-t from-[#0B1426] to-transparent" />
      </header>

      {/* Countdown to the next real, published event */}
      {nextEvent && (
        <section className="relative overflow-hidden border-y border-white/10 py-12" style={{ backgroundColor: '#0B1426' }}>
          <SpaceBackground starCount={30} shootingStarCount={0} showConstellations={false} seed={77} />
          <div className="relative z-10">
            <CountdownTimer
              targetDate={nextEvent.startDate.toISOString()}
              eventName={nextEvent.name}
              eventHref={`/events/${nextEvent.slug}`}
            />
          </div>
        </section>
      )}

      {/* Company marquee — real sponsors + speaker companies from events run on the platform */}
      {companies.length > 0 && (
        <section className="border-b border-white/10 bg-space-900 py-6">
          <p className="mb-3 text-center text-xs uppercase tracking-widest text-white/30">Companies represented at events on ConferenceOS</p>
          <CompanyMarquee companies={companies} />
        </section>
      )}

      <main>
        {/* Platform stats */}
        <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
          <div className="rounded-xl border border-white/10 bg-gradient-to-r from-nebula-900/60 to-space-800 p-8">
            <div className="grid gap-8 text-center sm:grid-cols-4">
              <div>
                <div className="font-mono-stat text-3xl font-bold text-[#66AAFF]">{allEvents.length}</div>
                <div className="text-sm text-gray-400 uppercase tracking-wider">Events</div>
              </div>
              <div>
                <div className="font-mono-stat text-3xl font-bold text-[#66AAFF]">
                  {allEvents.reduce((sum, e) => sum + e._count.registrations, 0)}
                </div>
                <div className="text-sm text-gray-400 uppercase tracking-wider">Registrations</div>
              </div>
              <div>
                <div className="font-mono-stat text-3xl font-bold text-[#66AAFF]">34</div>
                <div className="text-sm text-gray-400 uppercase tracking-wider">API Routes</div>
              </div>
              <div>
                <div className="font-mono-stat text-3xl font-bold text-[#66AAFF]">24+</div>
                <div className="text-sm text-gray-400 uppercase tracking-wider">Database Models</div>
              </div>
            </div>
          </div>
        </section>

        {/* 2026 event recap — real interactive chart */}
        <section id="recap" className="border-y border-white/10 bg-space-900 py-16 sm:py-20">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mb-10 text-center">
              <span className="text-xs uppercase tracking-widest text-white/30">The Real Numbers</span>
              <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
                All Things AI 2026, <span className="text-[#66AAFF]">By the Numbers</span>
              </h2>
              <p className="mx-auto mt-3 max-w-xl text-white/50">
                A real recap of the conference this platform runs — not sample data.
              </p>
            </div>
            <EventSummaryChart />
          </div>
        </section>

        {/* Upcoming Events */}
        <section id="events" className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
          {events.length > 0 ? (
            <>
              <div className="mb-8 flex items-end justify-between">
                <div>
                  <h2 className="mb-2 text-2xl font-bold text-white">Upcoming Events</h2>
                  <p className="text-gray-400">Browse published conferences and events.</p>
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
                    className="group relative flex flex-col rounded-xl border border-white/10 bg-space-800 p-6 shadow-sm transition-all hover:border-nebula-400/60 hover:shadow-lg hover:shadow-nebula-900/40"
                  >
                    {event.bannerUrl && (
                      <div className="mb-4 h-40 w-full overflow-hidden rounded-lg bg-space-700">
                        <img src={event.bannerUrl} alt={event.name} className="h-full w-full object-cover" />
                      </div>
                    )}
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
                        {event._count.registrations} registered · {event._count.sessions} sessions · {event._count.tracks} tracks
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

        {/* Why ConferenceOS */}
        <section id="about" className="bg-[#0d1a30] py-16 sm:py-20">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mb-12 text-center">
              <span className="text-xs uppercase tracking-widest text-white/30">Substance Over Hype</span>
              <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
                Why <span className="text-[#66AAFF]">ConferenceOS</span>
              </h2>
              <p className="mx-auto mt-3 max-w-xl text-white/50">
                Real infrastructure for running a real conference — not a demo.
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

        {/* FAQ */}
        <section className="bg-space-900 py-16 sm:py-20">
          <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
            <div className="mb-12 text-center">
              <span className="text-xs uppercase tracking-widest text-white/30">Your Questions, Answered</span>
              <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
                Frequently Asked <span className="text-[#66AAFF]">Questions</span>
              </h2>
            </div>
            <div className="divide-y divide-white/10">
              {faqs.map((faq) => (
                <details key={faq.q} className="group py-5">
                  <summary className="flex cursor-pointer list-none items-center justify-between text-base font-semibold text-white sm:text-lg">
                    {faq.q}
                    <span className="ml-4 text-white/30 transition-transform duration-150 group-open:rotate-45">+</span>
                  </summary>
                  <p className="mt-3 text-[15px] leading-relaxed text-white/60">{faq.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* Stay in the loop — newsletter signup */}
        <section className="relative overflow-hidden py-20 sm:py-28" style={{ backgroundColor: '#0B1426' }}>
          <SpaceHeroBg seed={256} starCount={50} shootingStarCount={2} imageOpacity={0.4} />
          <div className="relative z-10 mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 text-center">
            <span className="text-xs uppercase tracking-widest text-white/30">Your Weekly Edge</span>
            <h2 className="mt-3 mb-4 text-3xl font-bold text-white sm:text-4xl">
              Stay in the <span className="text-[#66AAFF]">Loop</span>
            </h2>
            <p className="mx-auto mb-8 max-w-xl leading-relaxed text-white/50">
              Get updates on ConferenceOS and the events built on it — including All Things AI — delivered to your inbox.
            </p>
            <div className="mx-auto max-w-lg">
              <NewsletterSignupForm />
            </div>
            <p className="text-xs text-white/25">No spam, unsubscribe anytime.</p>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="relative overflow-hidden border-t border-white/10 bg-space-900 py-10">
        <SpaceBackground starCount={25} shootingStarCount={0} showConstellations={false} seed={512} />
        <div className="relative z-10 mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col items-center gap-4 text-center">
            <div className="flex flex-wrap justify-center gap-x-6 gap-y-2 text-sm text-gray-400">
              <Link href="/events" className="hover:text-white">Events</Link>
              <a href="https://github.com/mrhinkle/conference-os/releases" target="_blank" rel="noopener noreferrer" className="hover:text-white">News</a>
              <a href="#about" className="hover:text-white">About</a>
              <a href="https://github.com/mrhinkle/conference-os" target="_blank" rel="noopener noreferrer" className="hover:text-white">GitHub</a>
            </div>
            <p className="text-sm text-gray-400">
              &copy; 2026 Mark R. Hinkle. All Rights Reserved. · Built by{' '}
              <a href="https://github.com/mrhinkle" className="text-nebula-400 underline underline-offset-2 hover:text-nebula-300">
                Mark Hinkle
              </a>
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}
