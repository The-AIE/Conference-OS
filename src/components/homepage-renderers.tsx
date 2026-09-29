/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * Homepage section renderers (#1846 lane B1). Each function is the matching
 * block from `src/app/(public)/page.tsx`, lifted out as a function of
 * HomeRenderContext instead of a closure over Home's locals. Guards and JSX
 * are copied as they read in the page; this module does not load data.
 */

import Link from 'next/link';
import { format } from 'date-fns';
import { ArrowUpRight, Play } from 'lucide-react';
import type { ReactNode } from 'react';
import { CompanyMarquee } from '@/components/company-marquee';
import type { MarqueeEntry } from '@/components/company-marquee';
import { ContactForm } from '@/components/contact-form';
import { EventsDirectory } from '@/components/events-directory';
import { renderAudienceBand } from '@/components/homepage/audience-band';
import { renderCommitment } from '@/components/homepage/commitment';
import { renderFeaturedEventHero } from '@/components/homepage/featured-event-hero';
import { renderHomeHero } from '@/components/homepage/home-hero';
import { renderManifesto } from '@/components/homepage/manifesto';
import { renderPlace } from '@/components/homepage/place';
import { renderSessionLibrary } from '@/components/homepage/session-library';
import { renderSpeakers } from '@/components/homepage/speakers';
import { renderTestimonials } from '@/components/homepage/testimonials';
import { renderTickets } from '@/components/homepage/tickets';
import { renderTrackRecord } from '@/components/homepage/track-record';
import { renderTracks } from '@/components/homepage/tracks';
import { NewsletterSignupForm } from '@/components/newsletter-signup-form';
import type { PastSpeaker } from '@/components/past-speakers';
import { renderProgramDays } from '@/components/homepage/program-days';
import { SocialIcon } from '@/components/social-icon';
import { SpaceHeroBg } from '@/components/space-hero-bg';
import type { ResolvedCampaignPhase } from '@/lib/campaign-phase';
import {
  RENDERABLE_SECTION_TYPES,
  type RenderableSectionType,
} from '@/lib/homepage-compose';
import type { SectionData } from '@/lib/homepage-section-data';
import type { NavLink } from '@/lib/nav-items';
import { resolveOrganizationMark } from '@/lib/organization-mark';

export interface HomeOrg {
  heroHeadline: string | null;
  heroSubhead: string | null;
  sizzlePosterUrl: string | null;
  contactEmail: string | null;
  markSvgUrl: string | null;
  logoUrl: string | null;
  blurb: string | null;
  location: string | null;
  linkedinUrl: string | null;
  youtubeUrl: string | null;
  xUrl: string | null;
  newsletterUrl: string | null;
}

export interface HomeFeaturedEvent {
  eventType: string | null;
  name: string;
  description: string | null;
  startDate: Date;
  endDate: Date;
  /** IANA zone the event's calendar dates are read in. */
  timezone?: string | null;
  slug: string;
  scheduleStatus: 'DRAFT' | 'PUBLISHED' | null;
  /** Event row status. Calendar chips hide when this is DRAFT (#2104). */
  status?: string | null;
  /** Passed through to calendar links so they match the save-the-date page. */
  updatedAt?: Date | null;
  venue: {
    name: string;
    city: string;
    address?: string | null;
    state?: string | null;
    zip?: string | null;
  } | null;
}

export interface HomeFeaturedCaps {
  registerCtaLabel: string;
  showScheduleCta: boolean;
  scheduleCtaLabel: string;
}

export interface HomePost {
  id: string;
  slug: string;
  category: string | null;
  title: string;
  excerpt: string | null;
  publishedAt: Date | null;
  authorName: string | null;
}

export interface HomeRenderContext {
  org: HomeOrg | null;
  featured: HomeFeaturedEvent | null;
  featuredCaps: HomeFeaturedCaps;
  /** One request-scoped phase shared with the sticky public header. */
  campaignPhase: ResolvedCampaignPhase | null;
  /**
   * Where the hero's primary button goes when no campaign phase supplies a
   * CTA. On `/` it is the featured event's page; on that event's own page
   * (#1973) it is the event's registration destination, or null to omit the
   * button — the same gate the standard event hero applies. Never the
   * current page.
   */
  featuredEventCta: { href: string; external: boolean; label?: string | null } | null;
  /**
   * True when this context renders on the featured event's own page (#1973):
   * links that would point back at that page (the countdown title) render as
   * text instead.
   */
  onFeaturedEventPage: boolean;
  siteName: string;
  tagline: string | null;
  posts: HomePost[];
  pastSpeakers: PastSpeaker[];
  marqueeItems: MarqueeEntry[];
  reelUrl: string | null;
  heroBgImageUrl: string | null;
  heroBgVideoUrl: string | null;
  heroBgPosterUrl: string | null;
  hasHeroBackgroundMedia: boolean;
  sectionData: Readonly<SectionData>;
  plannedSectionTypes: ReadonlySet<string>;
  eventsColumnLinks: NavLink[];
  legalLinks: NavLink[];
}

type HomeRenderer = (
  ctx: HomeRenderContext,
  config: Record<string, unknown>,
) => ReactNode;

export const RENDERABLE: ReadonlySet<string> = new Set(RENDERABLE_SECTION_TYPES);

/**
 * Homepage-local footer anchors are only useful while the section that owns
 * their target is in the registry plan. Other organizer-configured links keep
 * their original order, label, destination, and external-link semantics.
 */
function hasPlannedHomepageTarget(
  href: string,
  plannedSectionTypes: ReadonlySet<string>,
): boolean {
  if (href === '/#events' || href === '/#past') {
    return plannedSectionTypes.has('EVENTS_DIRECTORY');
  }
  if (href === '#contact' || href === '/#contact') {
    return plannedSectionTypes.has('CONTACT');
  }
  return true;
}

export const RENDERERS: Readonly<Record<RenderableSectionType, HomeRenderer>> = {
  HERO: renderFeaturedEventHero,

  EVENTS_DIRECTORY: (_ctx, _config) => (
    <section id="events" className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
      <div className="mb-10 text-center">
        <span className="text-xs uppercase tracking-widest text-white/55">What&rsquo;s next</span>
        <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
          Upcoming <span className="text-[#66AAFF]">Events</span>
        </h2>
      </div>
      <EventsDirectory />
    </section>
  ),

  SIZZLE_REEL: (ctx, _config) => {
    if (!ctx.reelUrl) return null;
    return (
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
            href={ctx.reelUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="group relative block aspect-video overflow-hidden rounded-2xl border border-white/10 bg-space-800"
            aria-label="Play sizzle reel (opens in a new tab)"
          >
            {ctx.org?.sizzlePosterUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={ctx.org.sizzlePosterUrl}
                alt=""
                className="absolute inset-0 h-full w-full object-cover opacity-60 motion-safe:transition-opacity motion-safe:group-hover:opacity-75"
              />
            )}
            <span className="absolute inset-0 flex items-center justify-center">
              <span className="flex h-20 w-20 items-center justify-center rounded-full bg-white/95 text-space-900 shadow-[0_0_0_12px_rgba(255,255,255,0.09)] motion-safe:transition-transform motion-safe:group-hover:scale-105">
                <Play className="h-8 w-8 translate-x-0.5" fill="currentColor" />
              </span>
            </span>
          </a>
        </div>
      </section>
    );
  },

  SPONSOR_MARQUEE: (ctx, _config) => {
    if (ctx.marqueeItems.length === 0) return null;
    return (
      <section className="border-b border-white/10 bg-space-900 py-8">
        <p className="mb-4 text-center text-xs uppercase tracking-widest text-white/55">
          Participating organizations at {ctx.siteName}
        </p>
        <CompanyMarquee items={ctx.marqueeItems} />
      </section>
    );
  },

  SPEAKERS: renderSpeakers,

  NEWS: (ctx, _config) => {
    if (ctx.posts.length === 0) return null;
    return (
      <section id="news" className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
        <div className="mb-10 text-center">
          <span className="text-xs uppercase tracking-widest text-white/55">From the flight deck</span>
          <h2 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
            News &amp; <span className="text-[#66AAFF]">Notes</span>
          </h2>
        </div>
        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
          {ctx.posts.map((post) => (
            <Link
              key={post.id}
              href={`/news/${post.slug}`}
              className="flex flex-col gap-2 rounded-xl border border-white/10 bg-space-800 p-6 hover:border-nebula-400/50 motion-safe:transition motion-safe:hover:-translate-y-0.5"
            >
              {post.category && (
                <span className="font-mono-stat text-[10px] font-bold uppercase tracking-[0.14em] text-rocket-500">
                  {post.category}
                </span>
              )}
              <h3 className="text-lg font-semibold leading-snug text-white">{post.title}</h3>
              {post.excerpt && <p className="text-sm leading-relaxed text-white/50">{post.excerpt}</p>}
              <span className="mt-auto border-t border-white/[0.06] pt-4 font-mono-stat text-[10px] tracking-wide text-white/50">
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
    );
  },

  NEWSLETTER: (_ctx, _config) => (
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
  ),

  CONTACT: (ctx, _config) => {
    if (!ctx.org?.contactEmail) return null;
    return (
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
    );
  },

  SITE_DIRECTORY: (ctx, _config) => {
    const eventsColumnLinks = ctx.eventsColumnLinks.filter((link) =>
      hasPlannedHomepageTarget(link.href, ctx.plannedSectionTypes),
    );
    const showContactLink =
      Boolean(ctx.org?.contactEmail) && ctx.plannedSectionTypes.has('CONTACT');
    const organizationMark = resolveOrganizationMark(ctx.org);

    return (
      <section aria-label="Site directory" className="border-t border-white/10 bg-space-900">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:grid-cols-2 sm:px-6 lg:grid-cols-4 lg:px-8">
        <div className="sm:col-span-2 lg:col-span-1">
          {/* Preferred mark, legacy logo, or name — exactly one lockup. The
              site header consumes the same organization-mark resolver through
              getPublicBrand while retaining its downstream product fallback. */}
          {organizationMark ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={organizationMark} alt={ctx.siteName} width={40} height={40} className="mb-4 h-10 w-auto" />
          ) : (
            <p className="text-lg font-bold text-white">{ctx.siteName}</p>
          )}
          {ctx.org?.blurb && <p className="mb-4 mt-3 max-w-xs text-sm leading-relaxed text-white/55">{ctx.org.blurb}</p>}
          {ctx.org?.location && <p className="text-xs text-white/45">{ctx.org.location}</p>}

          <div className="mt-5 flex gap-2">
            {ctx.org?.linkedinUrl && (
              <a href={ctx.org.linkedinUrl} target="_blank" rel="noopener noreferrer" aria-label="LinkedIn" className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 text-white/60 transition hover:border-[#66AAFF] hover:bg-nebula-900 hover:text-white">
                <SocialIcon platform="linkedin" className="h-4 w-4" />
              </a>
            )}
            {ctx.org?.youtubeUrl && (
              <a href={ctx.org.youtubeUrl} target="_blank" rel="noopener noreferrer" aria-label="YouTube" className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 text-white/60 transition hover:border-[#66AAFF] hover:bg-nebula-900 hover:text-white">
                <SocialIcon platform="youtube" className="h-4 w-4" />
              </a>
            )}
            {ctx.org?.xUrl && (
              <a href={ctx.org.xUrl} target="_blank" rel="noopener noreferrer" aria-label="X" className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 text-white/60 transition hover:border-[#66AAFF] hover:bg-nebula-900 hover:text-white">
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
        {(ctx.posts.length > 0 || ctx.org?.newsletterUrl || showContactLink) && (
        <div>
          <h4 className="mb-4 text-[11px] font-bold uppercase tracking-[0.14em] text-white">Community</h4>
          <ul className="flex flex-col gap-3">
            {ctx.posts.length > 0 && (
              <li><Link href="/news" className="text-sm text-white/45 transition hover:text-white">News &amp; Blog</Link></li>
            )}
            {ctx.org?.newsletterUrl && (
              <li>
                <a href={ctx.org.newsletterUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm text-white/45 transition hover:text-white">
                  Newsletter <ArrowUpRight size={12} />
                </a>
              </li>
            )}
            {showContactLink && (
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
        {ctx.legalLinks.length > 0 && (
        <div>
          <h4 className="mb-4 text-[11px] font-bold uppercase tracking-[0.14em] text-white">Legal</h4>
          <ul className="flex flex-col gap-3">
            {ctx.legalLinks.map((l, index) => (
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
    );
  },
  MANIFESTO: renderManifesto,
  TRACKS: renderTracks,
  PROGRAM_DAYS: renderProgramDays,
  AUDIENCE_BAND: renderAudienceBand,
  SESSION_LIBRARY: renderSessionLibrary,
  PLACE: renderPlace,
  TESTIMONIALS: renderTestimonials,
  TICKETS: renderTickets,
  COMMITMENT: renderCommitment,
  HOME_HERO: renderHomeHero,
  TRACK_RECORD: renderTrackRecord,
};
