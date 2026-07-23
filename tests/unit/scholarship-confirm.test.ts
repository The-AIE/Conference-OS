/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  resolveScholarshipConfirmState,
  scholarshipEventHref,
} from '@/lib/scholarship-confirm';

describe('scholarship confirm gate (#382)', () => {
  it('bare visit (no application id) shows no-application, not success', () => {
    const state = resolveScholarshipConfirmState({
      eventSlug: 'ai-space-jam',
      applicationId: undefined,
    });
    expect(state.kind).toBe('no-application');
    expect(state.eventSlug).toBe('ai-space-jam');
  });

  it('post-submit visit with application id shows success + real slug', () => {
    const state = resolveScholarshipConfirmState({
      eventSlug: 'ai-space-jam',
      applicationId: 'app_abc123',
    });
    expect(state).toEqual({
      kind: 'success',
      applicationId: 'app_abc123',
      eventSlug: 'ai-space-jam',
    });
  });

  it('never produces /events/undefined links from missing params', () => {
    const bare = resolveScholarshipConfirmState({
      eventSlug: undefined,
      applicationId: undefined,
    });
    expect(bare.kind).toBe('no-application');
    expect(bare.eventSlug).toBe('');
    expect(scholarshipEventHref(bare.eventSlug)).toBe('/');
    expect(scholarshipEventHref(bare.eventSlug, '/scholarships')).toBe('/');

    const stringUndefined = resolveScholarshipConfirmState({
      eventSlug: 'undefined',
      applicationId: 'x',
    });
    expect(stringUndefined.kind).toBe('no-application');
    expect(scholarshipEventHref(stringUndefined.eventSlug)).toBe('/');
  });

  it('slug-correct links for success state', () => {
    const state = resolveScholarshipConfirmState({
      eventSlug: 'ai-space-jam',
      applicationId: 'app_1',
    });
    expect(state.kind).toBe('success');
    if (state.kind !== 'success') return;
    expect(scholarshipEventHref(state.eventSlug)).toBe(
      '/events/ai-space-jam'
    );
    expect(scholarshipEventHref(state.eventSlug, '/scholarships')).toBe(
      '/events/ai-space-jam/scholarships'
    );
    expect(
      scholarshipEventHref(state.eventSlug, '/scholarships/apply')
    ).toBe('/events/ai-space-jam/scholarships/apply');
  });
});
