/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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

/** #917: per-event sizzle — reuses homepage click-to-play pattern. */
