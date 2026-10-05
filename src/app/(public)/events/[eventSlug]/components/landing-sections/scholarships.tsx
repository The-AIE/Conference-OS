/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { GraduationCap } from "lucide-react";
import { CtaBand, type EventLandingSectionsProps } from "./_shared";

export function ScholarshipsSection(props: EventLandingSectionsProps) {
  return (
    <CtaBand
      id="scholarships-heading"
      title="Scholarships"
      body="Need support to attend? Apply for a scholarship."
      href={`/events/${props.eventSlug}/scholarships`}
      label="Apply for Scholarship"
      icon={<GraduationCap className="h-10 w-10 text-nebula-500" />}
      resolved={props.resolved}
    />
  );
}
