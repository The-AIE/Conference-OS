/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/** A short card-ready line, not a replacement for Session.speakerBio. */
export const MAX_SPEAKER_BLURB_LENGTH = 280;

const INVALID_SPEAKER_BLURB_MESSAGE =
  `Speaker one-liner must be one line and at most ${MAX_SPEAKER_BLURB_LENGTH} characters.`;
const FORBIDDEN_LINE_OR_CONTROL_CHARACTERS =
  /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;

/**
 * Preserve organizer-authored copy exactly. Whitespace-only input is absence;
 * everything else must already satisfy the bounded single-line contract.
 */
export function normalizeSpeakerBlurb(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== 'string') {
    throw new Error(INVALID_SPEAKER_BLURB_MESSAGE);
  }
  if (value.trim().length === 0) return null;
  if (
    value.length > MAX_SPEAKER_BLURB_LENGTH ||
    FORBIDDEN_LINE_OR_CONTROL_CHARACTERS.test(value)
  ) {
    throw new Error(INVALID_SPEAKER_BLURB_MESSAGE);
  }
  return value;
}
