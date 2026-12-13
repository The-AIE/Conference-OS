/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { shouldShowHeroGetTicketsCta } from '@/lib/event-hero-ctas';
import { resolveComposedHeroCta, type ComposedHeroCta } from '@/lib/featured-event-composition';
export type ExploreInput = {
  eventSlug: string; eventType: string; tracks: readonly unknown[]; sponsorsByTier: readonly unknown[];
  communityPartners?: readonly unknown[]; scheduleIsPublished?: boolean; hasPublicScheduleContent?: boolean;
  hasPublicSpeakerContent?: boolean; showScheduleCta?: boolean; sessionSignupsEnabled?: boolean;
  venue?: { name: string; city: string | null; state: string | null } | null; venueParkingInfo?: string | null;
  hasFaq?: boolean; cfpPresentation?: { featureOff: true } | { featureOff: false; copy: { state: string } } | null;
  scholarshipOpen?: boolean; ticketSaleOpen?: boolean; paidTicketSaleOpen?: boolean; capacityExhausted?: boolean;
  ticketCtaHref?: string | null; ticketCtaExternal?: boolean; registerCtaLabel?: string;
  ticketCtaKind?: 'hidden' | 'native' | 'external'; hasTicketTypes?: boolean; registrationClosed?: boolean; externalTicketConfigured?: boolean;
  resolvedTicketCta?: ComposedHeroCta | null; exploreCards?: ExploreCard[]; resolved?: { heroCtaLabel: string | null; heroCtaHref: string | null };
};
export function ticketAvailabilityCopy(props: Pick<ExploreInput, 'paidTicketSaleOpen' | 'eventType' | 'ticketCtaExternal'>) {
  return props.ticketCtaExternal ? 'Registration is open. View ticket options.' : props.paidTicketSaleOpen ? 'Tickets are on sale. Claim yours.'
    : props.eventType === 'DINNER' || props.eventType === 'MEETUP' ? 'RSVP is open. Save your place.'
    : props.eventType === 'COHORT' ? 'Enrollment is open. Save your place.'
    : 'Registration is open. Save your place.';
}
export type ExploreCard = { key: string; title: string; href: string; body: string; stat: string | null; external: boolean };
export const MIN_EXPLORE_CARDS = 3;
export function buildExploreCards(props: ExploreInput): ExploreCard[] {
  const base = `/events/${props.eventSlug}`;
  const cards: ExploreCard[] = [];
  const add = (key: string, title: string, body: string, stat: string | null = null, href = `${base}/${key}`, external = false) => cards.push({ key, title, body, stat, href, external });
  if (props.scheduleIsPublished && props.hasPublicScheduleContent && props.showScheduleCta !== false) {
    add("schedule", "Schedule", props.sessionSignupsEnabled ? "Every session by day, room and track. Build your own agenda." : "Every session by day, room and track.");
  }
  if (props.hasPublicSpeakerContent) add("speakers", "Speakers", "Who is on stage, what they work on and when to catch them.");
  if (props.scheduleIsPublished && props.tracks.length > 0) add("tracks", "Tracks", "Explore the topics that fit the work you do.", `${props.tracks.length} ${props.tracks.length === 1 ? "track" : "tracks"}`);
  if (props.sponsorsByTier.length + (props.communityPartners?.length ?? 0) > 0) add("sponsors", "Sponsors & partners", "The organizations that make the event possible.");
  if (props.venue) {
    const body = props.venueParkingInfo?.trim() ? `${props.venue.name}. Address and parking information.` : `${props.venue.name}. Address information.`;
    add("venue", "Venue & travel", body, [props.venue.city, props.venue.state].filter(Boolean).join(", ") || null);
  }
  if (props.hasFaq) add("faq", "FAQ", "Answers to what attendees ask before they register.");
  const cfp = props.cfpPresentation;
  if (cfp && !cfp.featureOff && cfp.copy.state === "open") add("cfp", "Speak", "The call for proposals is open. Pitch a session.", "Open now");
  if (props.scholarshipOpen) add("scholarships", "Scholarships", "Apply for a seat if cost stands between you and the room.", "Open now");
  const cta = props.ticketSaleOpen ? resolveLandingTicketCta(props) : null;
  if (cta) add("tickets", cta.label || props.registerCtaLabel || "Register", ticketAvailabilityCopy({ ...props, ticketCtaExternal: cta.external }), null, cta.href, cta.external);
  return cards;
}
export function resolveLandingTicketCta(props: Pick<ExploreInput, 'resolvedTicketCta' | 'registrationClosed' | 'capacityExhausted' | 'ticketCtaKind' | 'ticketCtaExternal' | 'ticketCtaHref' | 'ticketSaleOpen' | 'hasTicketTypes' | 'externalTicketConfigured' | 'resolved' | 'eventSlug'>): ComposedHeroCta | null {
  if (props.resolvedTicketCta !== undefined) return props.resolvedTicketCta;
  const kind = props.ticketCtaKind ?? (props.ticketCtaExternal ? 'external' : props.ticketSaleOpen ? 'native' : 'hidden');
  if (props.registrationClosed || (props.capacityExhausted && kind !== 'external')) return null;
  const custom = Boolean(props.resolved?.heroCtaLabel?.trim() && props.resolved?.heroCtaHref?.trim()), showRegister = shouldShowHeroGetTicketsCta({ ticketCtaKind: kind, hasTicketTypes: props.hasTicketTypes === true, customHeroCta: false });
  const cta = resolveComposedHeroCta({ showRegister, allowCustomFallback: !props.ticketSaleOpen && !props.registrationClosed && !props.externalTicketConfigured, ticketCta: { kind, href: props.ticketCtaHref || `/events/${props.eventSlug}/register` }, heroCtaLabel: props.resolved?.heroCtaLabel, heroCtaHref: props.resolved?.heroCtaHref });
  return cta && !custom && props.resolved?.heroCtaLabel?.trim() ? { ...cta, label: props.resolved.heroCtaLabel.trim() } : cta;
}
