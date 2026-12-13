/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Ticket } from "lucide-react";
import { CtaBand, type EventLandingSectionsProps } from "./_shared";

import { ticketAvailabilityCopy, resolveLandingTicketCta } from '@/lib/event-explore';

export function TicketsSection(props: EventLandingSectionsProps) {
  const title = props.ticketsSectionTitle || 'Tickets';
  const detail = !props.ticketCtaExternal && ['WEBINAR', 'DINNER', 'MEETUP', 'COHORT', 'DESTINATION'].includes(props.eventType) ? props.ticketsSectionBody : null;
  const body = detail && ['COHORT', 'DESTINATION'].includes(props.eventType) ? detail : [ticketAvailabilityCopy(props), detail].filter(Boolean).join(' ');
  const cta = resolveLandingTicketCta(props);
  if (!cta && props.ticketCtaKind !== undefined) return null;
  const label = cta?.label || props.registerCtaLabel || 'Register';
  const href = cta?.href || props.ticketCtaHref || `/events/${props.eventSlug}/register`;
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
