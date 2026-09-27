/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { SpaceHeroBg } from "@/components/space-hero-bg";
import { HeroBackgroundMedia } from "@/components/hero-background-media";
import { ShareButtons } from "@/components/share-buttons";
import { CalendarPlus } from "lucide-react";
import Link from "next/link";
import { NewsletterSignupForm } from "@/components/newsletter-signup-form";
import { shouldShowHeroGetTicketsCta, shouldShowHeroSubmitTalkCta } from "@/lib/event-hero-ctas";
import type { PublicTicketCta } from "@/lib/external-ticket";
import { getEventTypeBadgeClassName, getEventTypeLabel } from "@/lib/event-type";
import { PrimaryCta, SecondaryCta, HeroSupportingMeta, AttendeeOrganizationsMarquee, VenueHighlight, HeroMetaGrid, type EventLandingSectionsProps } from "./_shared";

export function HeroSection(props: EventLandingSectionsProps) {
  const {
    eventSlug,
    eventId,
    eventName,
    resolved,
    eventType,
    dateRange,
    eventFormatLabel,
    venue,
    capacityAvailability,
    registrationClosed = false,
    calendarExportAvailable = false,
    ticketSaleOpen,
    ticketCtaHref = null,
    ticketCtaExternal = false,
    ticketCtaKind,
    hasTicketTypes = false,
    cfpOpen,
    attendeeOrganizations = [],
    emphasizeVenue = false,
    registerCtaLabel = 'Register',
    visualTemplate = 'orbit',
  } = props;

  // #322 / #784: availability-conditional CTAs — no dead buttons.
  // Organizer custom CTA (label + href) still wins when both are set;
  // label is forced to "Get Tickets" so the hero stays focused.
  const customHeroCta = Boolean(resolved.heroCtaLabel && resolved.heroCtaHref);
  const ticketsHref = customHeroCta
    ? resolved.heroCtaHref!
    : ticketCtaHref || `/events/${eventSlug}/register`;
  const ticketsExternal = customHeroCta
    ? /^https?:\/\//i.test(resolved.heroCtaHref || '')
    : ticketCtaExternal;

  const resolvedKind: PublicTicketCta['kind'] =
    ticketCtaKind ??
    (ticketCtaHref
      ? ticketCtaExternal
        ? 'external'
        : 'native'
      : ticketSaleOpen
        ? 'native'
        : 'hidden');

  const showTicketsCta = shouldShowHeroGetTicketsCta({
    ticketCtaKind: resolvedKind,
    hasTicketTypes,
    customHeroCta,
  });
  const showSubmitTalkCta = shouldShowHeroSubmitTalkCta({ cfpOpen });
  const isBroadside = visualTemplate === 'broadside';

  // Broadside: typographic / split magazine hero — no wallpaper, light ground.
  if (isBroadside) {
    return (
      <>
        <header
          className="vt-hero relative overflow-hidden bg-[#faf9f7]"
          aria-labelledby="event-hero-heading"
          data-hero-variant="typographic-split"
          data-testid="event-hero"
        >
          <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-24 lg:px-8">
            <div className="grid gap-12 lg:grid-cols-12 lg:gap-16">
              <div className="lg:col-span-7">
                {resolved.logoUrl && (
                  <div className="mb-8">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={resolved.logoUrl}
                      alt=""
                      width={200}
                      height={48}
                      decoding="async"
                      className="h-9 w-auto max-w-[180px] object-contain opacity-90"
                    />
                  </div>
                )}
                <p className="vt-meta-label mb-3">
                  {getEventTypeLabel(eventType)}
                </p>
                {/* #322: dominant headline; name/date/format as supporting meta. */}
                <h1
                  id="event-hero-heading"
                  className="vt-hero-display mb-4 text-4xl text-stone-950 sm:text-5xl lg:text-6xl"
                  data-testid="event-hero-headline"
                >
                  {resolved.heroHeadline}
                </h1>
                <HeroSupportingMeta
                  eventName={eventName}
                  dateRange={dateRange}
                  eventFormatLabel={eventFormatLabel}
                  variant="broadside"
                />
                {resolved.heroSubhead && (
                  <p className="vt-hero-sub mb-10 text-lg leading-relaxed text-stone-600">
                    {resolved.heroSubhead}
                  </p>
                )}
                <div className="mb-10 flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-center">
                  {showTicketsCta ? (
                    <PrimaryCta
                      href={ticketsHref}
                      resolved={resolved}
                      className="shrink-0 !rounded-sm"
                      external={ticketsExternal}
                    >
                      Get Tickets
                    </PrimaryCta>
                  ) : null}
                  {showSubmitTalkCta ? (
                    <SecondaryCta
                      href={`/events/${eventSlug}/cfp`}
                      variant="broadside"
                      className="shrink-0"
                    >
                      Submit a Talk
                    </SecondaryCta>
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <NewsletterSignupForm
                      eventSlug={eventSlug}
                      buttonLabel="Subscribe"
                      variant="default"
                    />
                  </div>
                </div>
                {!registrationClosed ? (
                  <>
                    <ShareButtons
                      eventId={eventId}
                      eventSlug={eventSlug}
                      title={eventName}
                      path={`/events/${eventSlug}`}
                      variant="card"
                    />
                    {calendarExportAvailable ? (
                      <AddToCalendarLink eventSlug={eventSlug} tone="broadside" />
                    ) : null}
                  </>
                ) : null}
              </div>
              <div className="lg:col-span-5">
                <HeroMetaGrid
                  dateRange={dateRange}
                  venue={venue}
                  capacityAvailability={capacityAvailability}
                  eventFormatLabel={eventFormatLabel}
                  emphasizeVenue={emphasizeVenue}
                  registerCtaLabel={registerCtaLabel}
                  variant="broadside"
                />
              </div>
            </div>
          </div>
        </header>

        <AttendeeOrganizationsMarquee
          items={attendeeOrganizations}
          eventName={eventName}
          variant="broadside"
        />

        {venue && emphasizeVenue ? (
          <VenueHighlight eventSlug={eventSlug} venue={venue} emphasize />
        ) : venue ? (
          <VenueHighlight
            eventSlug={eventSlug}
            venue={venue}
            emphasize={false}
          />
        ) : null}
      </>
    );
  }

  // Orbit — full-bleed layered mission-control hero (allthingsai.org style).
  return (
    <>
      {/* #1182: the banner renders only when a STILL is resolvable
          (heroPosterUrl already falls back poster → hero image → event banner).
          That guarantees the video, which is motion-/mobile-/network-gated, is
          never left as an empty band when it is suppressed; a video configured
          with no image anywhere simply shows no banner and the hero header's
          own starfield carries the page. */}
      {(resolved.heroPosterUrl || resolved.heroImageUrl) && (
        <div className="relative h-64 w-full overflow-hidden bg-gray-900 sm:h-80 md:h-96">
          <HeroBackgroundMedia
            imageUrl={resolved.heroImageUrl}
            videoUrl={resolved.heroVideoUrl}
            posterUrl={resolved.heroPosterUrl}
            overlayClassName="bg-black/40"
          />
        </div>
      )}

      <header
        className="vt-hero relative overflow-hidden"
        style={{ backgroundColor: '#0B1426' }}
        aria-labelledby="event-hero-heading"
        data-hero-variant="full-bleed-layered"
        data-testid="event-hero"
      >
        <SpaceHeroBg
          seed={100}
          starCount={90}
          shootingStarCount={2}
          imageOpacity={0.45}
          preload
        />
        <div className="relative z-10 mx-auto max-w-4xl px-4 py-16 text-center sm:px-6 sm:py-24 lg:px-8 lg:py-28">
          {resolved.logoUrl && (
            <div className="mb-8 flex justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={resolved.logoUrl}
                alt=""
                width={620}
                height={150}
                decoding="async"
                className="h-16 w-auto max-w-[min(100%,22rem)] object-contain sm:h-20 sm:max-w-[32rem]"
                data-testid="event-hero-lockup"
              />
            </div>
          )}
          <div className="mb-4 flex flex-wrap items-center justify-center gap-2">
            <span
              className={`inline-block rounded-full px-3 py-1 text-xs font-semibold tracking-wide ${getEventTypeBadgeClassName(
                eventType
              )}`}
            >
              {getEventTypeLabel(eventType)}
            </span>
          </div>
          {/* #322: dominant evocative headline (organizer-overridable). */}
          <h1
            id="event-hero-heading"
            className="vt-hero-display mx-auto mb-5 max-w-3xl text-4xl font-bold leading-tight text-white sm:text-5xl lg:text-6xl"
            data-testid="event-hero-headline"
          >
            {resolved.heroHeadline}
          </h1>
          <div className="flex justify-center">
            <HeroSupportingMeta
              eventName={eventName}
              dateRange={dateRange}
              eventFormatLabel={eventFormatLabel}
              variant="orbit"
            />
          </div>
          {resolved.heroSubhead && (
            <p className="vt-hero-sub mx-auto mb-8 max-w-2xl text-base leading-relaxed text-white/70 sm:text-lg">
              {resolved.heroSubhead}
            </p>
          )}

          {/* #322: Get Tickets (only when types exist + open) + Submit a Talk
              (only while CFP open) + subscribe. No dead buttons. Socials → footer. */}
          <div className="mb-8 flex flex-col items-center gap-4 sm:flex-row sm:flex-wrap sm:justify-center">
            {showTicketsCta ? (
              <PrimaryCta
                href={ticketsHref}
                resolved={resolved}
                className="shrink-0"
                external={ticketsExternal}
              >
                Get Tickets
              </PrimaryCta>
            ) : null}
            {showSubmitTalkCta ? (
              <SecondaryCta
                href={`/events/${eventSlug}/cfp`}
                variant="orbit"
                className="shrink-0"
              >
                Submit a Talk
              </SecondaryCta>
            ) : null}
          </div>
          <div className="mx-auto mb-8 max-w-xl">
            <NewsletterSignupForm
              eventSlug={eventSlug}
              buttonLabel="Subscribe to stay in the loop"
              variant="hero"
            />
            <p className="mt-2 text-xs text-white/50">
              Event news and speaker announcements. No spam.
            </p>
          </div>

          {/* Venue / capacity detail stays available but secondary to headline. */}
          {(venue || capacityAvailability) && (
            <div className="mx-auto max-w-3xl">
              <HeroMetaGrid
                dateRange={dateRange}
                venue={venue}
                capacityAvailability={capacityAvailability}
                eventFormatLabel={eventFormatLabel}
                emphasizeVenue={emphasizeVenue}
                registerCtaLabel={registerCtaLabel}
                variant="orbit"
              />
            </div>
          )}

          {/* #745: share only makes sense while the event is still open. */}
          {!registrationClosed ? (
            <div className="mb-2 flex flex-col items-center gap-3">
              <ShareButtons
                eventId={eventId}
                eventSlug={eventSlug}
                title={eventName}
                path={`/events/${eventSlug}`}
                variant="hero"
              />
              {calendarExportAvailable ? (
                <AddToCalendarLink eventSlug={eventSlug} tone="orbit" />
              ) : null}
            </div>
          ) : null}
        </div>
      </header>

      <AttendeeOrganizationsMarquee
        items={attendeeOrganizations}
        eventName={eventName}
        variant="orbit"
      />

      {venue && emphasizeVenue ? (
        <VenueHighlight eventSlug={eventSlug} venue={venue} emphasize />
      ) : venue ? (
        <VenueHighlight eventSlug={eventSlug} venue={venue} emphasize={false} />
      ) : null}
    </>
  );
}

/** Save-the-date calendar buttons live on /save-the-date; the hero links there. */
function AddToCalendarLink({
  eventSlug,
  tone,
}: {
  eventSlug: string;
  tone: "orbit" | "broadside";
}) {
  const className =
    tone === "orbit"
      ? "inline-flex items-center gap-1.5 text-sm font-medium text-white/80 hover:text-white hover:underline"
      : "mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-stone-700 hover:text-stone-950 hover:underline";
  return (
    <Link
      href={`/events/${eventSlug}/save-the-date#add-to-calendar`}
      className={className}
      data-testid="event-hero-add-to-calendar"
    >
      <CalendarPlus className="h-4 w-4" aria-hidden />
      Add to calendar
    </Link>
  );
}
