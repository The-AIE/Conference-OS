/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  clampRating,
  DEFAULT_REVIEW_ICON,
  isReviewIconKey,
  REVIEW_ICON_KEYS,
  resolveReviewIconKey,
} from '../../src/lib/review-icons';
import { getReviewIconComponent } from '../../src/components/rating';
import { Heart, Rocket, Sparkles, Star, ThumbsUp } from 'lucide-react';

describe('review icon mapping', () => {
  it('exposes the five configured icon keys', () => {
    expect([...REVIEW_ICON_KEYS]).toEqual([
      'star',
      'rocket',
      'heart',
      'sparkle',
      'thumb',
    ]);
  });

  it('resolves known keys and falls back to star', () => {
    expect(resolveReviewIconKey('star')).toBe('star');
    expect(resolveReviewIconKey('rocket')).toBe('rocket');
    expect(resolveReviewIconKey('heart')).toBe('heart');
    expect(resolveReviewIconKey('sparkle')).toBe('sparkle');
    expect(resolveReviewIconKey('thumb')).toBe('thumb');
    expect(resolveReviewIconKey(null)).toBe(DEFAULT_REVIEW_ICON);
    expect(resolveReviewIconKey(undefined)).toBe('star');
    expect(resolveReviewIconKey('')).toBe('star');
    expect(resolveReviewIconKey('banana')).toBe('star');
  });

  it('type-guards valid keys only', () => {
    expect(isReviewIconKey('star')).toBe(true);
    expect(isReviewIconKey('thumb')).toBe(true);
    expect(isReviewIconKey('stars')).toBe(false);
    expect(isReviewIconKey(1)).toBe(false);
  });

  it('maps keys to lucide icon components', () => {
    expect(getReviewIconComponent('star')).toBe(Star);
    expect(getReviewIconComponent('rocket')).toBe(Rocket);
    expect(getReviewIconComponent('heart')).toBe(Heart);
    expect(getReviewIconComponent('sparkle')).toBe(Sparkles);
    expect(getReviewIconComponent('thumb')).toBe(ThumbsUp);
  });

  it('clamps ratings into 1–5', () => {
    expect(clampRating(null)).toBeNull();
    expect(clampRating(undefined)).toBeNull();
    expect(clampRating(3)).toBe(3);
    expect(clampRating(0)).toBe(1);
    expect(clampRating(9)).toBe(5);
    expect(clampRating(3.6)).toBe(4);
  });
});
