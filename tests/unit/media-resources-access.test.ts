/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildPressKitSpeakers,
  evaluateMediaResourcesAccess,
  MEDIA_RESOURCES_ROBOTS,
  mediaAssetDownloadActivity,
  mediaResourcesPath,
  resolvePressKitDownloadTarget,
  speakerPressKitId,
  type AssembledPressKit,
  type MediaRegistrationAccessRow,
} from '@/lib/media-resources';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';

const TOKEN = 'clxxxxxxxxxxxxxxxxxxxxxx';

function approvedRow(
  overrides: Partial<MediaRegistrationAccessRow> = {}
): MediaRegistrationAccessRow {
  return {
    id: 'media_1',
    status: 'APPROVED',
    accessToken: TOKEN,
    revokedAt: null,
    outlet: 'Analytical Engine Weekly',
    firstName: 'Ada',
    lastName: 'Lovelace',
    eventId: 'evt_1',
    event: { id: 'evt_1', slug: 'test-conf', name: 'Test Conf' },
    ...overrides,
  };
}

describe('evaluateMediaResourcesAccess (#793)', () => {
  it('accepts an approved, un-revoked token for the matching event', () => {
    const result = evaluateMediaResourcesAccess({
      accessToken: TOKEN,
      eventSlug: 'test-conf',
      registration: approvedRow(),
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.registration.id).toBe('media_1');
  });

  it('denies a missing / malformed token as missing_token', () => {
    expect(
      evaluateMediaResourcesAccess({
        accessToken: '',
        eventSlug: 'test-conf',
        registration: approvedRow(),
      })
    ).toEqual({ ok: false, reason: 'missing_token' });
  });

  it('denies a nonexistent token as not_found', () => {
    expect(
      evaluateMediaResourcesAccess({
        accessToken: TOKEN,
        eventSlug: 'test-conf',
        registration: null,
      })
    ).toEqual({ ok: false, reason: 'not_found' });
  });

  it('denies a SUBMITTED registration as not_approved', () => {
    expect(
      evaluateMediaResourcesAccess({
        accessToken: TOKEN,
        eventSlug: 'test-conf',
        registration: approvedRow({ status: 'SUBMITTED' }),
      })
    ).toEqual({ ok: false, reason: 'not_approved' });
  });

  it('denies a DENIED registration as not_approved', () => {
    expect(
      evaluateMediaResourcesAccess({
        accessToken: TOKEN,
        eventSlug: 'test-conf',
        registration: approvedRow({ status: 'DENIED' }),
      })
    ).toEqual({ ok: false, reason: 'not_approved' });
  });

  it('denies a revoked token as revoked', () => {
    expect(
      evaluateMediaResourcesAccess({
        accessToken: TOKEN,
        eventSlug: 'test-conf',
        registration: approvedRow({ revokedAt: new Date('2026-08-30T00:00:00Z') }),
      })
    ).toEqual({ ok: false, reason: 'revoked' });
  });

  it('denies a token that belongs to a different event as event_mismatch', () => {
    expect(
      evaluateMediaResourcesAccess({
        accessToken: TOKEN,
        eventSlug: 'other-conf',
        registration: approvedRow(),
      })
    ).toEqual({ ok: false, reason: 'event_mismatch' });
  });
});

describe('buildPressKitSpeakers (#793)', () => {
  const start = new Date('2026-10-12T14:00:00Z');
  const end = new Date('2026-10-12T15:00:00Z');
  const eventStart = new Date('2026-10-12T00:00:00Z');
  const eventEnd = new Date('2026-10-14T23:59:59Z');

  const publishedSession = {
    id: 'sess_pub',
    title: 'Keynote',
    sessionType: 'KEYNOTE',
    startTime: start,
    endTime: end,
    speakerName: 'Grace Hopper',
    speakerTitle: 'Rear Admiral',
    speakerCompany: 'Navy',
    speakerBio: 'COBOL.',
    speakerPhoto: 'https://cdn.example/grace.jpg',
    speakers: [],
  };

  const unpublishedSession = {
    ...publishedSession,
    id: 'sess_draft',
    title: 'Secret talk',
    speakerName: 'Unpublished Person',
    speakerPhoto: 'https://cdn.example/secret.jpg',
  };

  it('includes speakers from published in-window sessions', () => {
    const speakers = buildPressKitSpeakers({
      sessions: [publishedSession],
      scheduleStatus: 'PUBLISHED',
      eventStart,
      eventEnd,
    });
    expect(speakers).toHaveLength(1);
    expect(speakers[0]?.name).toBe('Grace Hopper');
    expect(speakers[0]?.photoUrl).toBe('https://cdn.example/grace.jpg');
    expect(speakers[0]?.id).toBe(speakerPressKitId('Grace Hopper'));
  });

  it('excludes unpublished sessions that leak into the input', () => {
    // The server query already filters isPublished: true; this asserts the
    // assembler still drops a draft-schedule leak and never surfaces a
    // speaker that only exists on an unpublished talk when the schedule is
    // DRAFT.
    const speakers = buildPressKitSpeakers({
      sessions: [unpublishedSession],
      scheduleStatus: 'DRAFT',
      eventStart,
      eventEnd,
    });
    expect(speakers).toEqual([]);
  });

  it('does not include an unpublished session speaker when mixed with a published one (published-only query contract)', () => {
    const speakers = buildPressKitSpeakers({
      sessions: [publishedSession],
      scheduleStatus: 'PUBLISHED',
      eventStart,
      eventEnd,
    });
    expect(speakers.map((s) => s.name)).toEqual(['Grace Hopper']);
    expect(speakers.map((s) => s.name)).not.toContain('Unpublished Person');
  });
});

describe('press-kit download activity (#793)', () => {
  const kit: AssembledPressKit = {
    eventName: 'Test Conf',
    eventSlug: 'test-conf',
    datesLabel: 'Monday, October 12, 2026',
    timezone: 'America/New_York',
    venue: null,
    brand: {
      logoUrl: 'https://cdn.example/logo.png',
      bannerUrl: null,
      websiteUrl: null,
      xHandle: null,
      linkedinUrl: null,
      hashtag: null,
    },
    description: null,
    boilerplate: 'Boilerplate copy.',
    speakers: [
      {
        id: speakerPressKitId('Grace Hopper'),
        name: 'Grace Hopper',
        title: null,
        company: null,
        bio: null,
        photoUrl: 'https://cdn.example/grace.jpg',
        talks: [],
      },
    ],
    files: [
      {
        id: 'file_1',
        url: 'https://cdn.example/fact-sheet.pdf',
        filename: 'fact-sheet.pdf',
        kind: 'fact_sheet',
      },
    ],
  };

  it('resolves logo, headshot, and organizer file targets', () => {
    expect(resolvePressKitDownloadTarget(kit, 'logo', 'logo')?.url).toBe(
      'https://cdn.example/logo.png'
    );
    expect(
      resolvePressKitDownloadTarget(kit, 'headshot', speakerPressKitId('Grace Hopper'))
        ?.filename
    ).toBe('grace.jpg');
    expect(resolvePressKitDownloadTarget(kit, 'file', 'file_1')?.filename).toBe(
      'fact-sheet.pdf'
    );
    expect(resolvePressKitDownloadTarget(kit, 'file', 'missing')).toBeNull();
  });

  it('builds an activity row attributed to the outlet', () => {
    const target = resolvePressKitDownloadTarget(kit, 'file', 'file_1');
    expect(target).not.toBeNull();
    const input = mediaAssetDownloadActivity({
      eventId: 'evt_1',
      registration: approvedRow(),
      target: target!,
    });
    expect(input.name).toBe(ACTIVITY_EVENT_NAMES.mediaAssetDownloaded);
    expect(input.subject).toEqual({
      kind: 'media_application',
      id: 'media_1',
    });
    expect(input.fields).toEqual(
      expect.objectContaining({
        outlet: 'Analytical Engine Weekly',
        mediaRegistrationId: 'media_1',
        filename: 'fact-sheet.pdf',
        assetKind: 'file',
      })
    );
    expect(input.fields).not.toHaveProperty('email');
  });
});

describe('media resources metadata constants (#793)', () => {
  it('is noindex, nofollow', () => {
    expect(MEDIA_RESOURCES_ROBOTS).toEqual({ index: false, follow: false });
  });

  it('builds the public route under /media/resources', () => {
    expect(mediaResourcesPath('test-conf', TOKEN)).toBe(
      `/events/test-conf/media/resources/${TOKEN}`
    );
  });
});
