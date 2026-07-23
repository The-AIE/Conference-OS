/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { eventPageTitle, TITLE_SEP } from '@/lib/page-title';

describe('eventPageTitle', () => {
  it('uses an em dash separator', () => {
    expect(TITLE_SEP).toBe(' — ');
    expect(eventPageTitle('Speakers', 'AI Space Jam')).toBe(
      'Speakers — AI Space Jam'
    );
    expect(eventPageTitle('Schedule', 'AI Space Jam')).toBe(
      'Schedule — AI Space Jam'
    );
  });

  it('falls back to the page label alone', () => {
    expect(eventPageTitle('Recap')).toBe('Recap');
    expect(eventPageTitle('Recap', null)).toBe('Recap');
  });
});
