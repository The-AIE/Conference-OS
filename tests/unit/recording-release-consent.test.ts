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

describe('recording-release-consent', () => {
  it('builds surface-specific disclosure text including event name', () => {
    const cfp = buildRecordingPhotoReleaseText('All Things AI 2027', 'cfp');
    expect(cfp).toContain('All Things AI 2027');
    expect(cfp).toContain('speaker');
    expect(cfp.toLowerCase()).toContain('photograph');

    const vol = buildRecordingPhotoReleaseText('All Things AI 2027', 'volunteer_signup');
    expect(vol).toContain('volunteer');
  });

  it('records AttendeeConsent evidence with purpose and version', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'consent-1' });
    const db = { attendeeConsent: { create } };

    const row = await recordRecordingPhotoRelease(db as never, {
      eventId: 'evt-1',
      attendeeEmail: ' Speaker@Example.com ',
      clerkUserId: 'user_1',
      eventName: 'Demo Event',
      surface: 'cfp',
      granted: true,
      subjectId: 'cfp-sub-1',
    });

    expect(row.id).toBe('consent-1');
    expect(create).toHaveBeenCalledOnce();
    const data = create.mock.calls[0][0].data;
    expect(data.attendeeEmail).toBe('speaker@example.com');
    expect(data.purpose).toBe(RECORDING_PHOTO_RELEASE_PURPOSE);
    expect(data.consentVersion).toBe(RECORDING_PHOTO_RELEASE_VERSION);
    expect(data.granted).toBe(true);
    expect(data.consentText).toContain('Demo Event');
    expect(data.scope).toMatchObject({
      purpose: RECORDING_PHOTO_RELEASE_PURPOSE,
      surface: 'cfp',
      subjectId: 'cfp-sub-1',
    });
  });

  it('rejects non-granted calls', async () => {
    const db = { attendeeConsent: { create: vi.fn() } };
    await expect(
      recordRecordingPhotoRelease(db as never, {
        eventId: 'evt-1',
        attendeeEmail: 'a@b.com',
        eventName: 'E',
        surface: 'cfp',
        // @ts-expect-error intentional invalid grant
        granted: false,
      })
    ).rejects.toThrow(/explicitly granted/);
  });
});
