/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { WebinarProvider } from '@prisma/client';
import {
  WEBINAR_PROVIDER_LABELS,
  getWebinarProviderLabel,
  resolveVirtualSessionJoinUrl,
  resolveVirtualSessionRegistrationUrl,
} from '../../src/lib/webinar-providers';

describe('webinar providers (#175)', () => {
  it('includes WEBINARJAM and BEEHIIV display names in the label map', () => {
    expect(WEBINAR_PROVIDER_LABELS.WEBINARJAM).toBe('WebinarJam');
    expect(WEBINAR_PROVIDER_LABELS.BEEHIIV).toBe('Beehiiv Webinars');
    expect(getWebinarProviderLabel('WEBINARJAM')).toBe('WebinarJam');
    expect(getWebinarProviderLabel('BEEHIIV')).toBe('Beehiiv Webinars');
  });

  it('exposes WEBINARJAM and BEEHIIV on the Prisma WebinarProvider enum', () => {
    expect(WebinarProvider.WEBINARJAM).toBe('WEBINARJAM');
    expect(WebinarProvider.BEEHIIV).toBe('BEEHIIV');
    expect(Object.values(WebinarProvider)).toEqual(
      expect.arrayContaining(['WEBINARJAM', 'BEEHIIV', 'ZOOM', 'LIVESTORM'])
    );
  });

  it('declares both enum values in prisma schema and migration', async () => {
    const schema = await readFile('prisma/schema.prisma', 'utf8');
    const migration = await readFile(
      'prisma/migrations/20260722025451_add_webinar_providers/migration.sql',
      'utf8'
    );

    expect(schema).toMatch(/enum WebinarProvider \{[\s\S]*WEBINARJAM[\s\S]*BEEHIIV/);
    expect(migration.trim()).toBe(
      [
        'ALTER TYPE "WebinarProvider" ADD VALUE \'WEBINARJAM\';',
        'ALTER TYPE "WebinarProvider" ADD VALUE \'BEEHIIV\';',
      ].join('\n')
    );
  });

  it('resolves WebinarJam join links: live room first, then registration', () => {
    expect(
      resolveVirtualSessionJoinUrl({
        provider: 'WEBINARJAM',
        joinUrl: 'https://event.webinarjam.com/live/room',
        registrationUrl: 'https://event.webinarjam.com/register',
      })
    ).toBe('https://event.webinarjam.com/live/room');

    expect(
      resolveVirtualSessionJoinUrl({
        provider: 'WEBINARJAM',
        joinUrl: null,
        registrationUrl: 'https://event.webinarjam.com/register',
      })
    ).toBe('https://event.webinarjam.com/register');

    expect(
      resolveVirtualSessionJoinUrl({
        provider: 'WEBINARJAM',
        joinUrl: null,
        registrationUrl: null,
      })
    ).toBeNull();
  });

  it('resolves Beehiiv links: registration/webinar page first', () => {
    expect(
      resolveVirtualSessionJoinUrl({
        provider: 'BEEHIIV',
        joinUrl: 'https://beehiiv.com/webinar/live',
        registrationUrl: 'https://beehiiv.com/webinar/page',
      })
    ).toBe('https://beehiiv.com/webinar/page');

    expect(
      resolveVirtualSessionJoinUrl({
        provider: 'BEEHIIV',
        joinUrl: 'https://beehiiv.com/webinar/page',
        registrationUrl: null,
      })
    ).toBe('https://beehiiv.com/webinar/page');

    expect(
      resolveVirtualSessionRegistrationUrl({
        provider: 'BEEHIIV',
        registrationUrl: 'https://beehiiv.com/webinar/page',
      })
    ).toBe('https://beehiiv.com/webinar/page');
  });

  it('degrades gracefully for other providers when URLs are absent', () => {
    expect(
      resolveVirtualSessionJoinUrl({
        provider: 'ZOOM',
        joinUrl: null,
        registrationUrl: null,
        streamUrl: null,
        youtubeVideoId: null,
      })
    ).toBeNull();

    expect(
      resolveVirtualSessionJoinUrl({
        provider: 'YOUTUBE_LIVE',
        youtubeVideoId: 'dQw4w9WgXcQ',
      })
    ).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  });
});
