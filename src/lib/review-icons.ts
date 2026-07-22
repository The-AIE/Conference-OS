/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Review / testimonial rating icon keys stored on Event.reviewIcon.
 * Pure mapping helpers so unit tests can assert keys without mounting React.
 */

export const REVIEW_ICON_KEYS = [
  'star',
  'rocket',
  'heart',
  'sparkle',
  'thumb',
] as const;

export type ReviewIconKey = (typeof REVIEW_ICON_KEYS)[number];

export const DEFAULT_REVIEW_ICON: ReviewIconKey = 'star';

export const REVIEW_ICON_LABELS: Record<ReviewIconKey, string> = {
  star: 'Stars',
  rocket: 'Rockets',
  heart: 'Hearts',
  sparkle: 'Sparkles',
  thumb: 'Thumbs up',
};

export function isReviewIconKey(value: unknown): value is ReviewIconKey {
  return (
    typeof value === 'string' &&
    (REVIEW_ICON_KEYS as readonly string[]).includes(value)
  );
}

/**
 * Resolve a stored Event.reviewIcon value to a known key.
 * Unknown / null / empty values fall back to 'star'.
 */
export function resolveReviewIconKey(
  value: string | null | undefined
): ReviewIconKey {
  if (isReviewIconKey(value)) return value;
  return DEFAULT_REVIEW_ICON;
}

/** Clamp a rating to the 1–5 display range (null/undefined → null). */
export function clampRating(
  value: number | null | undefined
): number | null {
  if (value == null || Number.isNaN(value)) return null;
  const n = Math.round(value);
  if (n < 1) return 1;
  if (n > 5) return 5;
  return n;
}
