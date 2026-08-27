/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { Mic2 } from "lucide-react";
import { CtaBand, type EventLandingSectionsProps } from "./_shared";

export function CfpSection(props: EventLandingSectionsProps) {
  return (
    <CtaBand
      id="cfp-heading"
      title="Call for Proposals"
      body="Share your talk idea with our community. Submissions are open."
      href={`/events/${props.eventSlug}/cfp`}
      label="Submit a Talk"
      icon={<Mic2 className="h-10 w-10 text-rocket-500" />}
      resolved={props.resolved}
      tone="dark"
    />
  );
}
