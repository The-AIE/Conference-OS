/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { buildBulkDecisionMessage } from '@/app/(admin)/organizer/events/[slug]/media/media-client';

describe('buildBulkDecisionMessage (#791 round 3 re-review)', () => {
  it('reports plain success with no email failures', () => {
    expect(
      buildBulkDecisionMessage({ success: true, updatedCount: 2 }, 'APPROVED')
    ).toEqual({ kind: 'success', text: '2 applications approved' });
  });

  it('appends the email-failure warning on an all-succeeded batch', () => {
    expect(
      buildBulkDecisionMessage(
        { success: true, updatedCount: 2, emailFailedCount: 1 },
        'APPROVED'
      )
    ).toEqual({
      kind: 'success',
      text: '2 applications approved — 1 notification email(s) failed to send. Those applicants were not notified; you may want to follow up.',
    });
  });

  it('still surfaces the email-failure warning on a mixed outcome (some rows transition-failed too)', () => {
    // The exact scenario round 3's re-review flagged: 2 transitions
    // succeed (one with a failed email), 1 transition fails outright, so
    // result.success is false — the email warning must not silently drop
    // just because the overall result isn't a clean success.
    const result = buildBulkDecisionMessage(
      {
        success: false,
        updatedCount: 2,
        errors: ['media_3: already decided'],
        emailFailedCount: 1,
      },
      'DENIED'
    );
    expect(result.kind).toBe('error');
    expect(result.text).toContain('2 updated, 1 failed');
    expect(result.text).toContain('1 notification email(s) failed to send');
  });

  it('a fully-failed batch with no successes carries no email warning', () => {
    const result = buildBulkDecisionMessage(
      { success: false, updatedCount: 0, error: 'Failed to update applications' },
      'APPROVED'
    );
    expect(result).toEqual({
      kind: 'error',
      text: 'Failed to update applications',
    });
  });
});
