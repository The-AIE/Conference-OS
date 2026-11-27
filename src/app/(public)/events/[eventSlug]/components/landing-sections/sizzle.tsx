/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { SizzleReel } from "@/components/sizzle-reel";
import { type EventLandingSectionsProps } from "./_shared";

export function SizzleSection(props: EventLandingSectionsProps) {
  const videoUrl = props.sizzleVideoUrl?.trim();
  if (!videoUrl) return null;
  return (
    <SizzleReel
      videoUrl={videoUrl}
      posterUrl={props.sizzlePosterUrl}
      tone="light"
      eyebrow="Watch"
      heading="What it actually feels like"
    />
  );
}

/** #917: featured (isFeatured) talks grid with highlight/recording video. */
