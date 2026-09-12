/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  linkedSpeakerProfile,
  resolveSpeakerDisplay,
  speakerSnapshot,
  type LinkedSpeakerProfile,
} from '@/lib/speaker-display';

const snapshot = speakerSnapshot({
  photo: 'https://cdn.example.com/imported.jpg',
  company: 'Imported Co',
  jobTitle: 'Imported Title',
  bio: 'Imported bio',
  linkedinUrl: 'https://www.linkedin.com/in/imported',
  xHandle: 'imported',
  websiteUrl: 'https://imported.example.com',
});

function profile(overrides: Partial<LinkedSpeakerProfile> = {}): LinkedSpeakerProfile {
  return {
    avatarUrl: null,
    workplace: null,
    jobTitle: null,
    bio: null,
    linkedinUrl: null,
    xHandle: null,
    youtubeUrl: null,
    websiteUrl: null,
    ...overrides,
  };
}

describe('resolveSpeakerDisplay (#2001)', () => {
  it('returns the snapshot itself when the speaker has no linked profile', () => {
    expect(resolveSpeakerDisplay(snapshot, null)).toBe(snapshot);
  });

  it('keeps every snapshot field when the linked profile fields are empty', () => {
    expect(
      resolveSpeakerDisplay(snapshot, profile({ workplace: '   ', bio: '' })),
    ).toEqual(snapshot);
  });

  it('prefers each non-empty profile field and keeps the snapshot for the rest', () => {
    expect(
      resolveSpeakerDisplay(
        snapshot,
        profile({
          avatarUrl: 'https://images.example.com/me.png',
          workplace: ' Analytical Engines ',
          bio: 'My own bio',
          xHandle: '@ada',
          youtubeUrl: 'https://youtube.com/@ada',
        }),
      ),
    ).toEqual({
      photo: 'https://images.example.com/me.png',
      company: 'Analytical Engines',
      jobTitle: 'Imported Title',
      bio: 'My own bio',
      linkedinUrl: 'https://www.linkedin.com/in/imported',
      xHandle: 'ada',
      youtubeUrl: 'https://youtube.com/@ada',
      websiteUrl: 'https://imported.example.com',
    });
  });

  it.each([
    { name: 'a script URL', avatarUrl: 'javascript:alert(1)' },
    { name: 'plain http (images must be https)', avatarUrl: 'http://images.example.com/me.png' },
    { name: 'not a URL', avatarUrl: 'my photo' },
    { name: 'over 500 characters', avatarUrl: `https://images.example.com/${'a'.repeat(500)}.png` },
  ])('keeps the snapshot photo when the profile photo is $name', ({ avatarUrl }) => {
    expect(
      resolveSpeakerDisplay(snapshot, profile({ avatarUrl, jobTitle: 'Own title' })),
    ).toEqual({ ...snapshot, jobTitle: 'Own title' });
  });

  it('keeps snapshot links and handle when the profile values are invalid', () => {
    expect(
      resolveSpeakerDisplay(
        snapshot,
        profile({
          linkedinUrl: 'javascript:alert(1)',
          websiteUrl: 'ftp://files.example.com',
          xHandle: 'ada/../evil',
        }),
      ),
    ).toEqual(snapshot);
  });
});

describe('linkedSpeakerProfile', () => {
  const profiles = new Map([['user_ada', profile({ bio: 'Mine' })]]);

  it('returns the profile only for a linked id that has one', () => {
    expect(linkedSpeakerProfile(profiles, 'user_ada')).toEqual(profile({ bio: 'Mine' }));
    expect(linkedSpeakerProfile(profiles, 'user_grace')).toBeNull();
    expect(linkedSpeakerProfile(profiles, null)).toBeNull();
    expect(linkedSpeakerProfile(undefined, 'user_ada')).toBeNull();
  });
});
