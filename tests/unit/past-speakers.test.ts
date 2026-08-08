/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { isUsableSpeakerPhoto } from '@/components/past-speakers';

/**
 * Regression coverage for the homepage "Past Speakers" bug: this gate
 * rejected allthingsai.org (and its 2025/2026 subdomains) as an
 * uncontrolled third-party host, so every speaker whose mined photo lived
 * there fell back to initials — even though IMAGE_REMOTE_HOSTS + CSP
 * img-src both allow the exact same host.
 */
describe('isUsableSpeakerPhoto', () => {
  it('accepts same-origin paths', () => {
    expect(isUsableSpeakerPhoto('/avatars/speaker.jpg')).toBe(true);
  });

  it('accepts allthingsai.org and its dated subdomains (the mined photo source)', () => {
    expect(isUsableSpeakerPhoto('https://allthingsai.org/2026/speakers/aaron-delp.jpg')).toBe(
      true
    );
    expect(
      isUsableSpeakerPhoto('https://2025.allthingsai.org/speakers/jane-doe.jpg')
    ).toBe(true);
    expect(
      isUsableSpeakerPhoto('https://2026.allthingsai.org/speakers/jane-doe.jpg')
    ).toBe(true);
    expect(
      isUsableSpeakerPhoto('https://allthingsai-org.vercel.app/speakers/jane-doe.jpg')
    ).toBe(true);
  });

  it('rejects http (mixed content)', () => {
    expect(isUsableSpeakerPhoto('http://allthingsai.org/speaker.jpg')).toBe(false);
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
