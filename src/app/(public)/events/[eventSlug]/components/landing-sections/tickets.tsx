/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { EXTERNAL_TICKET_REGISTRATION_COPY } from "@/lib/external-ticket";
import { Ticket } from "lucide-react";
import { CtaBand, type EventLandingSectionsProps } from "./_shared";

export function TicketsSection(props: EventLandingSectionsProps) {
  const title = props.ticketsSectionTitle || 'Tickets';
  const body =
    props.ticketsSectionBody || (props.ticketCtaExternal
      ? EXTERNAL_TICKET_REGISTRATION_COPY
      : 'Secure your seat — registration is open now.');
  const label =
    props.ticketCtaExternal
      ? props.registerCtaLabel || 'Register'
      : props.resolved.heroCtaLabel || props.registerCtaLabel || 'Register';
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
