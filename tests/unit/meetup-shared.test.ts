/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('Meetup shared constants are environment-free', () => {
  it('exports only the karma keys as constants and reads no environment', async () => {
    vi.stubEnv('MEETUP_GROUP_SLUG', 'example-conf');
    vi.resetModules();
    const mod = await import('../../src/lib/meetup-shared');
    expect(mod.MEETUP_MEMBER_KARMA_KEY).toBe('meetup_member');
    expect(mod.MEETUP_ATTENDANCE_KARMA_KEY).toBe('meetup_attendance');
    expect('MEETUP_GROUP_SLUG' in mod).toBe(false);
    expect('MEETUP_GROUP_URL' in mod).toBe(false);
    expect('MEETUP_ICAL_URL' in mod).toBe(false);
    const source = readFileSync(
      path.join(process.cwd(), 'src/lib/meetup-shared.ts'),
      'utf8',
    );
    expect(source).not.toContain('process.env');
  });

  it('throws when the slug is missing, blank, or malformed', async () => {
    const { requireMeetupGroupSlug, meetupGroupUrl, meetupIcalUrl } = await import(
      '../../src/lib/meetup-shared'
    );
    expect(() => requireMeetupGroupSlug(undefined)).toThrow(/MEETUP_GROUP_SLUG is not configured/);
    expect(() => requireMeetupGroupSlug(null)).toThrow(/is not configured/);
    expect(() => requireMeetupGroupSlug('')).toThrow(/is not configured/);
    expect(() => requireMeetupGroupSlug('   ')).toThrow(/is not configured/);
    expect(() => requireMeetupGroupSlug('Example Conf')).toThrow(/is not configured/);
    expect(() => requireMeetupGroupSlug('../x')).toThrow(/is not configured/);
    expect(() => requireMeetupGroupSlug('example_conf')).toThrow(/is not configured/);
    expect(() => meetupGroupUrl('')).toThrow(/is not configured/);
    expect(() => meetupIcalUrl('not a slug')).toThrow(/is not configured/);
  });

  it('accepts a lowercase slug and builds its URLs from that slug', async () => {
    const { requireMeetupGroupSlug, optionalMeetupGroupSlug, meetupGroupUrl, meetupIcalUrl } =
      await import('../../src/lib/meetup-shared');
    expect(requireMeetupGroupSlug('  example-conf  ')).toBe('example-conf');
    expect(optionalMeetupGroupSlug('bad slug')).toBe('');
    expect(optionalMeetupGroupSlug(undefined)).toBe('');
    expect(meetupGroupUrl('example-conf')).toBe('https://www.meetup.com/example-conf/');
    expect(meetupIcalUrl('example-conf')).toBe(
      'https://www.meetup.com/example-conf/events/ical/'
    );
  });
});
