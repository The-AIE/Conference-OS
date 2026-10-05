/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import { eventSlugFromPathname } from '../../src/lib/public-brand';

describe('eventSlugFromPathname (#1127)', () => {
  it('returns empty string for site-level paths', () => {
    expect(eventSlugFromPathname('/')).toBe('');
    expect(eventSlugFromPathname('/about')).toBe('');
    expect(eventSlugFromPathname('/events')).toBe('');
    expect(eventSlugFromPathname('/events/')).toBe('');
    expect(eventSlugFromPathname('/news/foo')).toBe('');
  });

  it('extracts the event slug from public event routes', () => {
    expect(eventSlugFromPathname('/events/ai-space-jam')).toBe('ai-space-jam');
    expect(eventSlugFromPathname('/events/ai-space-jam/')).toBe('ai-space-jam');
    expect(eventSlugFromPathname('/events/ai-space-jam/schedule')).toBe(
      'ai-space-jam'
    );
    expect(eventSlugFromPathname('/events/foo-bar/register')).toBe('foo-bar');
  });

  it('does not treat organizer event paths as public event slugs', () => {
    // Organizer lives outside (public); pathname still must not mis-parse.
    expect(eventSlugFromPathname('/organizer/events/ai-space-jam')).toBe('');
  });
});
