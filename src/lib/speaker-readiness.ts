/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { presentText } from "@/lib/success-checklists/types";

/**
 * Shared speaker-readiness gaps for the portal checklist and the organizer
 * Speaker Readiness report. Both surfaces must agree on confirmation, bio,
 * photo, slides, and AV needs for the same talk.
 */

export type SpeakerReadinessFields = {
  status: string;
  bio: string | null;
  photoUrl: string | null;
  slidesUrl: string | null;
  avNeeds: string | null;
  sessionSlidesUrl?: string | null;
};

export type SpeakerReadinessState = {
  confirmedOk: boolean;
  bioOk: boolean;
  photoOk: boolean;
  slidesOk: boolean;
  avOk: boolean;
  gaps: string[];
  ready: boolean;
};

export function speakerReadinessState(
  input: SpeakerReadinessFields,
): SpeakerReadinessState {
  const confirmedOk = input.status === "CONFIRMED";
  const bioOk = presentText(input.bio);
  const photoOk = presentText(input.photoUrl);
  const slidesOk =
    presentText(input.slidesUrl) || presentText(input.sessionSlidesUrl ?? null);
  const avOk = presentText(input.avNeeds);

  const gaps: string[] = [];
  if (!confirmedOk) gaps.push("confirmed");
  if (!bioOk) gaps.push("bio");
  if (!photoOk) gaps.push("photo");
  if (!slidesOk) gaps.push("slides");
  if (!avOk) gaps.push("AV needs");

  return {
    confirmedOk,
    bioOk,
    photoOk,
    slidesOk,
    avOk,
    gaps,
    ready: gaps.length === 0,
  };
}
