/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Film } from "lucide-react";
import { CtaBand, type EventLandingSectionsProps } from "./_shared";

export function RecapSection(props: EventLandingSectionsProps) {
  return (
    <CtaBand
      id="recap-heading"
      title="Event Recap"
      body="Relive highlights, session recordings, and attendee reviews."
      href={`/events/${props.eventSlug}/recap`}
      label="View Recap"
      icon={<Film className="h-10 w-10 text-rocket-500" />}
      resolved={props.resolved}
      tone="dark"
    />
  );
}

/** The per-event sizzle section in sizzle.tsx reuses the homepage click-to-play player. */
