/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Mic2 } from "lucide-react";
import { CtaBand, type EventLandingSectionsProps } from "./_shared";

export function CfpSection(props: EventLandingSectionsProps) {
  const presentation = props.cfpPresentation;
  if (!presentation || presentation.featureOff) return null;
  const { copy } = presentation;
  const href = copy.state === "open" ? `/events/${props.eventSlug}/cfp`
    : copy.showInterestList ? `/events/${props.eventSlug}/speak` : null;
  return (
    <div data-cfp-state={copy.state} data-cfp-tense={copy.tense}>
      <CtaBand
        id="cfp-heading"
        title={copy.heading}
        body={copy.body}
        href={href}
        label={copy.state === "open" ? "Submit a Talk" : "Get notified when the CFP opens"}
        icon={<Mic2 className="h-10 w-10 text-rocket-500" />}
        resolved={props.resolved}
        tone="dark"
      />
    </div>
  );
}
