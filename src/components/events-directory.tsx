/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The multi-event directory: upcoming conferences, community meetups, and the
 * archive of what came before.
 *
 * Extracted from the old /events page (#657) so the root page can lead with it
 * without a second implementation drifting out of sync. /events now redirects
 * here. Renders sections only — the surrounding page owns the heading and
 * chrome, because the root page and a standalone listing want different framing.
 */

import { prisma } from '@/lib/db';
import Link from 'next/link';
import { format } from 'date-fns';
import { Calendar, MapPin, Mic, Users, ArrowRight, Archive, ExternalLink, PlayCircle } from 'lucide-react';
import { fetchDisplayMeetupEvents, MEETUP_GROUP_URL } from '@/lib/meetup';
import { formatEventCardStatsLine } from '@/lib/public-availability-messaging';
import {
  eventCardFeatureImageUrl,
  eventCardHasReplays,
  eventCardLocationLabel,
  eventCardPrimaryActionLabel,
  eventCardTypeChipLabel,
} from '@/lib/event-card-presentation';
import {
  formatCardDateRange,
  recordingYoutubeId,
  youtubeThumbnailUrl,
} from '@/lib/recording-event';

export async function EventsDirectory({ mode = 'all' }: { mode?: 'all' | 'upcoming' | 'past' } = {}) {
  const now = new Date();
  const events = await prisma.event.findMany({
    where: {
      status: { in: ['PUBLISHED', 'COMPLETED'] },
      // #116: private events are unlisted (link-only).
      OR: [{ visibility: null }, { visibility: 'PUBLIC' }],
      ...(mode === 'upcoming' ? { status: 'PUBLISHED' as const, endDate: { gte: now } } : {}),
      ...(mode === 'past' ? { AND: [{ OR: [
        { status: 'COMPLETED' as const },
        { status: 'PUBLISHED' as const, endDate: { lt: now } },
      ] }] } : {}),
    },
    include: {
      venue: true,
      _count: { select: { registrations: true, sessions: true, tracks: true } },
      // #915: existence check for public session recordings (recap surface).
      sessions: {
        where: {
          isPublished: true,
          OR: [
            { recordingUrl: { not: null } },
            { virtualSession: { is: { recordingUrl: { not: null } } } },
            // Recording-backed events are keyed on the YouTube id alone, so a
            // session with only an id must still reach recordingYoutubeId().
            { virtualSession: { is: { youtubeVideoId: { not: null } } } },
          ],
        },
        select: {
          id: true,
          recordingUrl: true,
          speakerName: true,
          // Recording-backed events (src/lib/recording-event.ts) key on the id.
          virtualSession: { select: { recordingUrl: true, youtubeVideoId: true } },
        },
        take: 5,
      },
    },
    orderBy: { startDate: 'desc' },
  });

  const meetupEvents = mode === 'past' ? [] : await fetchDisplayMeetupEvents();
  // endDate, not startDate: an in-progress multi-day conference is the single
  // most important thing on the site home — it must stay in Upcoming until it
  // actually ends, not slide into the archive on day one (PR #830 review).
  const upcoming = events
    .filter((e) => e.status === 'PUBLISHED' && e.endDate >= now)
    .sort((a, b) => a.startDate.getTime() - b.startDate.getTime());
  const past = events
    .filter((e) => e.status === 'COMPLETED' || (e.status === 'PUBLISHED' && e.endDate < now))
    .sort((a, b) => b.startDate.getTime() - a.startDate.getTime());

  function EventCard({
    event,
    showRegisterCta = false,
  }: {
    event: (typeof events)[number];
    /** Upcoming list: show type-aware register CTA instead of "View Event". */
    showRegisterCta?: boolean;
  }) {
    // Events imported from before ConferenceOS existed (see
    // scripts/import-past-events.mjs) have no sessions/registrations of
    // their own — send those to the original recap/listing instead of an
    // empty in-app event page. Native ConferenceOS events always link in.
    const isUpcoming = event.status === 'PUBLISHED' && event.endDate >= now;
    // A past virtual event that is one YouTube recording (Meetup lunch and
    // learns, src/lib/meetup-recordings): the card leads to its own
    // recording-first event page, not the multi-session /recap list.
    const recordingId = showRegisterCta
      ? null
      : recordingYoutubeId({
          status: event.status,
          sessionCount: event._count.sessions,
          sessions: event.sessions,
        });
    const isPreplatformImport =
      event._count.sessions === 0 && event._count.registrations === 0 && !!event.websiteUrl && !isUpcoming;
    // #915: past cards with real recording URLs deep-link to /recap.
    const hasReplays =
      !recordingId &&
      !showRegisterCta &&
      !isPreplatformImport &&
      eventCardHasReplays({
        replaySessionCount: event.sessions.filter(
          (s) =>
            Boolean(s.recordingUrl?.trim()) ||
            Boolean(s.virtualSession?.recordingUrl?.trim())
        ).length,
      });
    const href = recordingId
      ? `/events/${event.slug}`
      : isPreplatformImport
      ? event.websiteUrl!
      : hasReplays
        ? `/events/${event.slug}/recap`
        : `/events/${event.slug}`;
    const linkProps = isPreplatformImport
      ? { target: '_blank', rel: 'noopener noreferrer' }
      : {};

    const typeChip = eventCardTypeChipLabel(event.eventType, event.status);
    const locationLabel = eventCardLocationLabel(event.venue);
    const primaryCta = recordingId ? 'Watch recording' : eventCardPrimaryActionLabel({
      isPreplatformImport,
      isUpcoming: showRegisterCta,
      eventType: event.eventType,
      hasReplays,
    });
    const featureImageUrl =
      eventCardFeatureImageUrl(event) ?? (recordingId ? youtubeThumbnailUrl(recordingId) : null);
    const presenter = recordingId ? event.sessions[0]?.speakerName?.trim() || null : null;

    // A full event navigation loads the matching public-layout brand seed.
    // #2037: no aria-label. `${primaryCta}: ${event.name}` hid the chip, date,
    // location, and CTA from the accessible name (WCAG 2.5.3). Name comes from
    // the wrapping Link's visible contents; href / target / rel stay as below.
    return (
      <a
        href={href}
        {...linkProps}
        className={`group relative rounded-xl border border-white/10 bg-space-800 p-6 shadow-sm transition-all hover:border-nebula-400/60 hover:shadow-lg hover:shadow-nebula-900/40 ${showRegisterCta ? "grid gap-6 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]" : "flex flex-col"}`}
      >
        <div className={`aspect-[16/9] w-full overflow-hidden rounded-lg bg-space-700 ${showRegisterCta ? "self-start" : "mb-4"}`}>
          {featureImageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={featureImageUrl}
              alt=""
              // #2292: cards sit below the hero; eager loads cost ~1.2 MB on first paint.
              loading="lazy"
              decoding="async"
              className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03] motion-reduce:transform-none motion-reduce:transition-none"
              data-testid="event-card-feature"
            />
          ) : (
            /*
             * Banner fallback. This was the All Things AI wordmark, which put one
             * conference's brand on every bannerless event card — including other
             * organizers' events and the demo. A typographic placeholder names the
             * event it stands in for instead, and cannot go stale when branding
             * changes. aria-hidden because the card's own <h3> already carries the
             * name to assistive tech.
             */
            <div
              aria-hidden={true}
              className="flex h-full w-full items-center justify-center bg-[#0B1426] px-6 text-center"
            >
              {/* white/60, not /40: on the #0B1426 banner, /40 composites to
                  3.81:1 — under the 4.5:1 AA floor axe now gates on `/`. */}
              <span className="line-clamp-3 text-sm font-semibold tracking-wide text-white/60 uppercase">
                {event.name}
              </span>
            </div>
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex-1">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <div className={showRegisterCta ? "text-xs font-medium text-rocket-300" : "inline-flex rounded-full bg-rocket-400/15 px-2.5 py-0.5 text-xs font-medium text-rocket-300"}>
              {typeChip}
            </div>
            {recordingId && (
              <div className="inline-flex items-center gap-1 rounded-full bg-nebula-400/15 px-2.5 py-0.5 text-xs font-medium text-nebula-300">
                <PlayCircle className="h-3.5 w-3.5" aria-hidden />
                Recording
              </div>
            )}
            {hasReplays && (
              <div className="inline-flex items-center gap-1 rounded-full bg-nebula-400/15 px-2.5 py-0.5 text-xs font-medium text-nebula-300">
                <PlayCircle className="h-3.5 w-3.5" aria-hidden />
                Watch replays
              </div>
            )}
          </div>
          <h3 className="text-xl font-semibold text-white transition-colors group-hover:text-nebula-300">
            {event.name}
          </h3>
          {event.description && <p className="mt-2 line-clamp-2 text-sm text-gray-400">{event.description}</p>}
        </div>
        <div className="mt-4 space-y-2 border-t border-white/10 pt-4">
          <div className="flex items-center gap-2 text-sm text-gray-400">
            <Calendar className="h-4 w-4 text-nebula-400" />
            {recordingId
              ? formatCardDateRange(new Date(event.startDate), new Date(event.endDate), format)
              : `${format(new Date(event.startDate), 'MMM d, yyyy')} – ${format(new Date(event.endDate), 'MMM d, yyyy')}`}
          </div>
          {locationLabel && (
            <div className="flex items-center gap-2 text-sm text-gray-400">
              <MapPin className="h-4 w-4 text-nebula-400" />
              {locationLabel}
            </div>
          )}
          {presenter && (
            <div className="flex items-center gap-2 text-sm text-gray-400">
              <Mic className="h-4 w-4 text-nebula-400" aria-hidden />
              {presenter}
            </div>
          )}
          {!isPreplatformImport && !recordingId && (
            <div className="flex items-center gap-2 text-sm text-gray-400">
              <Users className="h-4 w-4 text-nebula-400" />
              {formatEventCardStatsLine({
                registered: event._count.registrations,
                sessions: event._count.sessions,
                tracks: event._count.tracks,
              })}
            </div>
          )}
        </div>
        <div className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-nebula-300 transition-all group-hover:gap-2">
          {primaryCta} <ArrowRight className="h-4 w-4" />
        </div>
        </div>
      </a>
    );
  }

  return (
    <>
        {/* No heading of its own: the hosting page already titles this block
            ("Upcoming Events" on the site home). A second "Upcoming" h2 here
            read twice in a row to screen readers (PR #830 review). Meetups
            and Archive keep theirs — the page doesn't title those. */}
        {mode !== 'past' && <section aria-label="Upcoming events">
          {mode === 'all' && <nav aria-label="Event listings" className="mb-6 flex flex-wrap gap-6 text-sm font-medium">
            <Link href="/upcoming-events" className="inline-flex min-h-11 items-center text-nebula-300 underline-offset-4 hover:underline">Upcoming events</Link>
            <Link href="/past-events" className="inline-flex min-h-11 items-center text-nebula-300 underline-offset-4 hover:underline">Past events</Link>
          </nav>}
          {upcoming.length > 0 ? (
            <div className="grid grid-cols-1 gap-6">
              {upcoming.map((event) => (
                <EventCard key={event.id} event={event} showRegisterCta />
              ))}

            </div>
          ) : (
            <p className="text-gray-400">No upcoming events published right now — check back soon.</p>
          )}
        </section>}

        {meetupEvents.length > 0 && (
          <section className="mt-16">
            <div className="mb-6 flex items-center justify-between gap-2">
              <h2 className="text-2xl font-bold text-white">Community Meetups</h2>
              <a
                href={MEETUP_GROUP_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-sm font-medium text-nebula-300 hover:text-nebula-200"
              >
                See all on Meetup <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {meetupEvents.map((meetup) => (
                <a
                  key={meetup.id}
                  href={meetup.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group flex flex-col rounded-xl border border-white/10 bg-space-800 p-6 shadow-sm transition-all hover:border-rocket-400/60 hover:shadow-lg hover:shadow-rocket-900/40"
                >
                  <div className="mb-2 inline-flex w-fit items-center gap-1 rounded-full bg-nebula-400/15 px-2.5 py-0.5 text-xs font-medium text-nebula-300">
                    Community Meetup
                  </div>
                  <h3 className="text-lg font-semibold text-white transition-colors group-hover:text-rocket-300">
                    {meetup.title}
                  </h3>
                  <div className="mt-4 space-y-2 border-t border-white/10 pt-4">
                    <div className="flex items-center gap-2 text-sm text-gray-400">
                      <Calendar className="h-4 w-4 text-rocket-400" />
                      {format(new Date(meetup.dateTime), 'MMM d, yyyy · h:mm a')}
                    </div>
                    {meetup.location && (
                      <div className="flex items-center gap-2 text-sm text-gray-400">
                        <MapPin className="h-4 w-4 text-rocket-400" />
                        {meetup.location}
                      </div>
                    )}
                  </div>
                  <div className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-rocket-300 transition-all group-hover:gap-2">
                    View on Meetup <ExternalLink className="h-3.5 w-3.5" />
                  </div>
                </a>
              ))}
            </div>
          </section>
        )}

        {mode !== 'upcoming' && (past.length > 0 || mode === 'past') && (
          /* id="past" so links that used to reach the archive at
             /events?filter=past have a target now that /events 308s to / (#657). */
          <section id="past" aria-label="Past events" className={mode === 'all' ? 'mt-16' : undefined}>
            {mode === 'all' && <div className="mb-6 flex items-center gap-2">
              <Archive className="h-5 w-5 text-gray-500" />
              <h2 className="text-2xl font-bold text-white">Archive</h2>
            </div>}
            {past.length === 0 && <p className="text-gray-400">No past events published yet.</p>}
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {past.map((event) => (
                <EventCard key={event.id} event={event} />
              ))}
            </div>
          </section>
        )}
    </>
  );
}
