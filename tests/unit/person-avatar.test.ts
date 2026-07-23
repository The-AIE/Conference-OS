/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  avatarIntrinsicSize,
  personInitials,
  resolveAvatarUrl,
  snapshotRegistrationIdentity,
  withAvatarDisplaySize,
} from '@/lib/person-avatar';

describe('person avatar fallbacks', () => {
  it('prefers an uploaded avatar, then OAuth, then no URL', () => {
    expect(resolveAvatarUrl(' https://cdn.example/custom.jpg ', 'https://oauth.example/a.jpg')).toBe(
      'https://cdn.example/custom.jpg'
    );
    expect(resolveAvatarUrl('', ' https://oauth.example/a.jpg ')).toBe(
      'https://oauth.example/a.jpg'
    );
    expect(resolveAvatarUrl('  ', null)).toBeNull();
  });

  it('creates stable initials from single and multi-part names', () => {
    expect(personInitials('Ada Lovelace')).toBe('AL');
    expect(personInitials('Grace Brewster Murray Hopper')).toBe('GH');
    expect(personInitials('Li')).toBe('LI');
    expect(personInitials('   ')).toBe('?');
  });

  it('snapshots the signed-in Clerk identity and preserves anonymous fallback', () => {
    expect(
      snapshotRegistrationIdentity(
        { id: 'user_123', imageUrl: 'https://oauth.example/a.jpg' },
        'anon_123'
      )
    ).toEqual({
      clerkUserId: 'user_123',
      avatarUrl: 'https://oauth.example/a.jpg',
    });
    expect(snapshotRegistrationIdentity(null, 'anon_123')).toEqual({
      clerkUserId: 'anon_123',
      avatarUrl: null,
    });
  });

  it('sizes Dicebear URLs and leaves other hosts alone', () => {
    expect(
      withAvatarDisplaySize(
        'https://api.dicebear.com/9.x/bottts/png?seed=Ada',
        96
      )
    ).toBe('https://api.dicebear.com/9.x/bottts/png?seed=Ada&size=96');
    expect(
      withAvatarDisplaySize('https://cdn.example.com/a.jpg', 96)
    ).toBe('https://cdn.example.com/a.jpg');
    expect(withAvatarDisplaySize(null, 96)).toBeNull();
  });

  it('infers intrinsic size from Tailwind classes', () => {
    expect(avatarIntrinsicSize('h-11 w-11')).toBe(44);
    expect(avatarIntrinsicSize('mb-3 h-20 w-20 text-xl')).toBe(80);
    expect(avatarIntrinsicSize(undefined)).toBe(48);
  });
});
