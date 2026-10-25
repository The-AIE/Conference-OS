/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import { isUsableSpeakerPhoto } from '@/components/past-speakers';

describe('isUsableSpeakerPhoto', () => {
  it('accepts same-origin paths', () => {
    expect(isUsableSpeakerPhoto('/avatars/speaker.jpg')).toBe(true);
  });

  it('accepts https portraits on any host', () => {
    expect(isUsableSpeakerPhoto('https://cdn.example.org/speakers/ada.png')).toBe(true);
    expect(isUsableSpeakerPhoto('https://images.example.org/speakers/ada.png')).toBe(true);
  });

  it('rejects http (mixed content)', () => {
    expect(isUsableSpeakerPhoto('http://cdn.example.org/speaker.jpg')).toBe(false);
  });

  it('rejects DiceBear placeholder bots', () => {
    expect(isUsableSpeakerPhoto('https://api.dicebear.com/7.x/bottts/svg?seed=jane')).toBe(
      false
    );
  });

  it('rejects a malformed URL rather than throwing', () => {
    expect(isUsableSpeakerPhoto('not a url')).toBe(false);
  });

  it('accepts other https hosts (this is a denylist, not an allowlist)', () => {
    expect(isUsableSpeakerPhoto('https://images.unsplash.com/photo-1.jpg')).toBe(true);
  });
});
