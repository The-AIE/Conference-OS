/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Ticket } from "lucide-react";
import { CtaBand, type EventLandingSectionsProps } from "./_shared";

export function ticketAvailabilityCopy(props: Pick<EventLandingSectionsProps, 'paidTicketSaleOpen' | 'eventType' | 'ticketCtaExternal'>) {
  return props.ticketCtaExternal ? 'Registration is open. View ticket options.' : props.paidTicketSaleOpen ? 'Tickets are on sale. Claim yours.'
    : props.eventType === 'DINNER' || props.eventType === 'MEETUP' ? 'RSVP is open. Save your place.'
    : props.eventType === 'COHORT' ? 'Enrollment is open. Save your place.'
    : 'Registration is open. Save your place.';
}

export function TicketsSection(props: EventLandingSectionsProps) {
  const title = props.ticketsSectionTitle || 'Tickets';
  const detail = !props.ticketCtaExternal && ['WEBINAR', 'DINNER', 'MEETUP'].includes(props.eventType) ? props.ticketsSectionBody : null;
  const body = [ticketAvailabilityCopy(props), detail].filter(Boolean).join(' ');
  const label =
    props.resolved.heroCtaLabel || props.registerCtaLabel || 'Register';
  const href =
    props.ticketCtaHref || `/events/${props.eventSlug}/register`;
  return (
    <CtaBand
      id="tickets-heading"
      title={title}
      body={body}
      href={href}
      label={label}
      icon={<Ticket className="h-10 w-10 text-nebula-500" />}
      resolved={props.resolved}
      external={Boolean(props.ticketCtaExternal)}
    />
  );
}
