/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { isResendConfigured, sendEmail } from '@/lib/resend';

const originalApiKey = process.env.RESEND_API_KEY;

afterEach(() => {
  if (originalApiKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = originalApiKey;
});

describe('Resend email adapter', () => {
  it('degrades gracefully and never reports a skipped send as successful', async () => {
    delete process.env.RESEND_API_KEY;
    expect(isResendConfigured()).toBe(false);
    await expect(
      sendEmail({
        to: 'attendee@example.com',
        subject: 'Event update',
        html: '<p>Update</p>',
      })
    ).resolves.toEqual({
      success: false,
      skipped: true,
      error: 'Resend not configured',
    });
  });
});
