/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  RECORDING_PHOTO_RELEASE_PURPOSE,
  RECORDING_PHOTO_RELEASE_VERSION,
  buildRecordingPhotoReleaseText,
  recordRecordingPhotoRelease,
} from '@/lib/recording-release-consent';

function createConsentDb() {
  const rows: Array<Record<string, unknown>> = [];
  const create = vi.fn(
    async ({
      data,
      select,
    }: {
      data: Record<string, unknown>;
      select?: { id?: boolean };
    }) => {
      const row = { id: `consent_${rows.length + 1}`, ...data };
      rows.push(row);
      if (select?.id) return { id: row.id };
      return row;
    }
  );
  return {
    rows,
    attendeeConsent: { create },
  };
}

describe('recording-release-consent', () => {
  it('builds surface-specific disclosure text including event name', () => {
    const cfp = buildRecordingPhotoReleaseText('All Things AI 2027', 'cfp');
    expect(cfp).toContain('All Things AI 2027');
    expect(cfp).toContain('as a speaker / session participant');
    expect(cfp).not.toContain('as a volunteer');
    expect(cfp.toLowerCase()).toContain('photograph');

    const vol = buildRecordingPhotoReleaseText(
      'All Things AI 2027',
      'volunteer_signup'
    );
    expect(vol).toContain('All Things AI 2027');
    expect(vol).toContain('as a volunteer');
    expect(vol).not.toContain('as a speaker / session participant');

    const fallback = buildRecordingPhotoReleaseText('   ', 'cfp');
    expect(fallback).toContain('this event');
    expect(fallback).toContain('as a speaker / session participant');
  });

  it('records AttendeeConsent evidence with purpose and version', async () => {
    const db = createConsentDb();

    const row = await recordRecordingPhotoRelease(db as never, {
      eventId: 'evt-1',
      attendeeEmail: ' Speaker@Example.com ',
      clerkUserId: 'user_1',
      eventName: 'Demo Event',
      surface: 'cfp',
      granted: true,
      subjectId: 'cfp-sub-1',
      sourceIp: '203.0.113.10',
    });

    expect(row.id).toBe('consent_1');
    expect(db.attendeeConsent.create).toHaveBeenCalledOnce();
    const persisted = db.rows[0];
    expect(persisted).toMatchObject({
      id: 'consent_1',
      eventId: 'evt-1',
      clerkUserId: 'user_1',
      attendeeEmail: 'speaker@example.com',
      purpose: RECORDING_PHOTO_RELEASE_PURPOSE,
      consentVersion: RECORDING_PHOTO_RELEASE_VERSION,
      granted: true,
      sourceIp: '203.0.113.10',
      consentText: buildRecordingPhotoReleaseText('Demo Event', 'cfp'),
      scope: {
        purpose: RECORDING_PHOTO_RELEASE_PURPOSE,
        surface: 'cfp',
        consentVersion: RECORDING_PHOTO_RELEASE_VERSION,
        subjectId: 'cfp-sub-1',
      },
    });
  });

  it('persists custom disclosure text and version on the evidence row', async () => {
    const db = createConsentDb();
    await recordRecordingPhotoRelease(db as never, {
      eventId: 'evt-2',
      attendeeEmail: 'ada@example.com',
      eventName: 'Demo Event',
      surface: 'volunteer_signup',
      granted: true,
      consentText: 'Custom release text',
      consentVersion: '2026-09-16.custom',
      subjectId: 'vol-1',
    });
    expect(db.rows[0]).toMatchObject({
      eventId: 'evt-2',
      consentText: 'Custom release text',
      consentVersion: '2026-09-16.custom',
      scope: {
        purpose: RECORDING_PHOTO_RELEASE_PURPOSE,
        surface: 'volunteer_signup',
        consentVersion: '2026-09-16.custom',
        subjectId: 'vol-1',
      },
    });
  });

  it('rejects non-granted calls', async () => {
    const db = createConsentDb();
    const hostile = [false, undefined, null, 0, 1, 'true'] as const;
    for (const granted of hostile) {
      await expect(
        recordRecordingPhotoRelease(db as never, {
          eventId: 'evt-1',
          attendeeEmail: 'a@b.com',
          eventName: 'E',
          surface: 'cfp',
          granted: granted as never,
        })
      ).rejects.toThrow(/explicitly granted/);
    }
    expect(db.rows).toHaveLength(0);
    expect(db.attendeeConsent.create).not.toHaveBeenCalled();
  });

  it('rejects empty, whitespace-only, and missing-@ emails before insertion', async () => {
    const db = createConsentDb();
    for (const attendeeEmail of ['', '   ', 'not-an-email']) {
      await expect(
        recordRecordingPhotoRelease(db as never, {
          eventId: 'evt-1',
          attendeeEmail,
          eventName: 'E',
          surface: 'cfp',
          granted: true,
        })
      ).rejects.toThrow(/Valid email is required/);
    }
    expect(db.rows).toHaveLength(0);
    expect(db.attendeeConsent.create).not.toHaveBeenCalled();
  });

  it('appends a second concurrent grant without rewriting the first evidence row', async () => {
    const db = createConsentDb();
    const base = {
      eventId: 'evt-1',
      attendeeEmail: 'ada@example.com',
      eventName: 'Demo Event',
      surface: 'cfp' as const,
      granted: true as const,
    };
    const [first, second] = await Promise.all([
      recordRecordingPhotoRelease(db as never, {
        ...base,
        consentText: 'first text',
        consentVersion: 'v1',
        subjectId: 's1',
      }),
      recordRecordingPhotoRelease(db as never, {
        ...base,
        consentText: 'second text',
        consentVersion: 'v2',
        subjectId: 's2',
      }),
    ]);
    expect(first.id).not.toBe(second.id);
    expect(db.rows).toHaveLength(2);
    expect(db.rows.map((row) => row.consentText)).toEqual([
      'first text',
      'second text',
    ]);
    expect(db.rows[0]?.consentVersion).toBe('v1');
    expect(db.rows[1]?.consentVersion).toBe('v2');
  });
});
