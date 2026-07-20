/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, it, expect } from 'vitest';
import { parseProfileInput } from '../../src/lib/profile-validation';

describe('parseProfileInput', () => {
  it('accepts a full valid payload', () => {
    const result = parseProfileInput({
      city: 'Pittsburgh',
      state: 'PA',
      workplace: 'ConferenceOS',
      jobTitle: 'Engineer',
      bio: 'Building conference software.',
      avatarUrl: 'https://images.example.com/avatar.jpg',
      xHandle: '@mrhinkle',
      linkedinUrl: 'https://linkedin.com/in/mrhinkle',
      githubUrl: 'https://github.com/mrhinkle',
      youtubeUrl: 'https://youtube.com/@mrhinkle',
      websiteUrl: 'https://example.com',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.city).toBe('Pittsburgh');
      // Leading @ is stripped from the handle.
      expect(result.data.xHandle).toBe('mrhinkle');
      expect(result.data.linkedinUrl).toBe('https://linkedin.com/in/mrhinkle');
      expect(result.data.avatarUrl).toBe('https://images.example.com/avatar.jpg');
      expect(result.data.youtubeUrl).toBe('https://youtube.com/@mrhinkle');
    }
  });

  it('accepts a partial payload and omits fields the caller did not send', () => {
    const result = parseProfileInput({ city: 'Austin' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.city).toBe('Austin');
      expect('state' in result.data).toBe(false);
    }
  });

  it('treats empty strings as clearing the field (null)', () => {
    const result = parseProfileInput({ bio: '', linkedinUrl: '' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.bio).toBeNull();
      expect(result.data.linkedinUrl).toBeNull();
    }
  });

  it('rejects an invalid linkedinUrl', () => {
    const result = parseProfileInput({ linkedinUrl: 'not-a-url' });
    expect(result.success).toBe(false);
  });

  it('rejects an overlong whitespace-only URL clear', () => {
    expect(parseProfileInput({ linkedinUrl: ' '.repeat(301) }).success).toBe(false);
  });

  it('rejects an invalid avatarUrl', () => {
    expect(parseProfileInput({ avatarUrl: 'not-an-image-url' }).success).toBe(false);
    expect(parseProfileInput({ avatarUrl: 'javascript:alert(1)' }).success).toBe(false);
  });

  it('rejects an invalid githubUrl', () => {
    const result = parseProfileInput({ githubUrl: 'definitely not a url' });
    expect(result.success).toBe(false);
  });

  it('rejects an invalid youtubeUrl', () => {
    const result = parseProfileInput({ youtubeUrl: 'not a channel url' });
    expect(result.success).toBe(false);
  });

  it('rejects a bio over the max length', () => {
    const result = parseProfileInput({ bio: 'a'.repeat(2001) });
    expect(result.success).toBe(false);
  });

  it('rejects non-string values', () => {
    const result = parseProfileInput({ city: 12345 });
    expect(result.success).toBe(false);
  });

  it('accepts an empty object (no-op update)', () => {
    const result = parseProfileInput({});
    expect(result.success).toBe(true);
    if (result.success) {
      expect(Object.keys(result.data)).toHaveLength(0);
    }
  });
});
